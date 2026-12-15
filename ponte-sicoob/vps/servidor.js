// Ponte Sicoob na VPS (IP fixo, São Paulo). Usa o MESMO código da ponte do Vercel (../api/fwd.js):
// assinatura HMAC, janela de 2 min, sem repetição e lista fechada de rotas do Sicoob.
//
// Roda atrás do Caddy (HTTPS). Escuta só em 127.0.0.1 — de fora, só se chega pelo Caddy.
// Segredos chegam pelo systemd (LoadCredential), em arquivos que só este serviço lê:
//   $CREDENTIALS_DIRECTORY/a1.pfx     certificado A1 da JDFER (regravado pelo openssl, AES-256)
//   $CREDENTIALS_DIRECTORY/a1.senha   senha do .pfx
//   $CREDENTIALS_DIRECTORY/ponte.chave segredo compartilhado com o Worker (SICOOB_PONTE_CHAVE)
//
// Rotas:  POST /api/fwd  → repassa ao Sicoob (exige assinatura)
//         GET  /saude    → { ok, certDias, acessos } — sem segredo (só números); usado pelo vigia do Worker e pela tela do app
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CRED = process.env.CREDENTIALS_DIRECTORY || process.env.PONTE_CRED_DIR || '/etc/ponte-sicoob';
const ler = n => fs.readFileSync(path.join(CRED, n), 'utf8').trim();

process.env.PONTE_PFX_ARQ = path.join(CRED, 'a1.pfx');
process.env.PONTE_PFX_SENHA = ler('a1.senha');
process.env.PONTE_CHAVE = ler('ponte.chave');
process.env.PONTE_SO_ASSINADO = 'sim';          // na VPS não existe o modo antigo (chave no header)

const handler = require('../api/fwd.js');
const contador = require('./contador.js');   // contador e freio de acessos ao Sicoob
handler.antes = contador.antes;

// Validade do A1 (dias que faltam) — lida uma vez na partida
let CERT_DIAS = null;
try {
  const { execFileSync } = require('child_process');
  const pem = execFileSync('openssl', ['pkcs12', '-in', process.env.PONTE_PFX_ARQ, '-nokeys', '-clcerts', '-passin', 'env:PONTE_PFX_SENHA'], { env: process.env, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const x = new crypto.X509Certificate(pem);
  CERT_DIAS = Math.floor((Date.parse(x.validTo) - Date.now()) / 86400e3);
} catch (e) { console.log(JSON.stringify({ ponte: 'aviso: não consegui ler a validade do A1' })); }

// Aviso: um IP que erra a assinatura 20 vezes em 10 min gera UMA linha de alerta no log.
// (Não bloqueia: o Worker sai por IPs do Cloudflare que outros clientes também usam — bloquear por IP
//  deixaria um terceiro travar a ponte. A assinatura já recusa tudo o que não vem do Worker.)
const ERROS = new Map();
function anotarErro(ip) {
  const agora = Date.now();
  let e = ERROS.get(ip);
  if (!e || agora - e.ini > 600e3) e = { ini: agora, n: 0 };
  if (++e.n === 20) console.log(JSON.stringify({ ponte: 'ALERTA: 20 pedidos recusados em 10 min', ip }));
  ERROS.set(ip, e);
  if (ERROS.size > 5000) for (const [k, v] of ERROS) if (agora - v.ini > 600e3) ERROS.delete(k);
}

const LIMITE = 256 * 1024;
const srv = http.createServer((req, res) => {
  const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
  const enviar = (st, obj) => { res.statusCode = st; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(obj)); };
  const url = String(req.url || '').split('?')[0];

  if (req.method === 'GET' && url === '/saude') {
    let backup = null; try { backup = JSON.parse(fs.readFileSync('/var/backups/mais-acessivel/status.json', 'utf8')); } catch (e) {}
    return enviar(200, { ok: true, certDias: CERT_DIAS, acessos: contador.resumo(), backup });
  }
  if (url !== '/api/fwd') return enviar(404, { erro: 'Não encontrado.' });

  const partes = []; let tam = 0;
  req.on('data', c => { tam += c.length; if (tam > LIMITE) { enviar(413, { erro: 'Pedido grande demais.' }); req.destroy(); } else partes.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    req.body = Buffer.concat(partes).toString('utf8');
    // adaptador: o fwd.js foi escrito para o Vercel (res.status().json())
    const r = {
      setHeader: (k, v) => res.setHeader(k, v),
      status(st) { return { json(obj) { if (st === 401) anotarErro(ip); enviar(st, obj); } }; },
    };
    try { handler(req, r); } catch (e) { console.log(JSON.stringify({ ponte: 'erro interno', msg: String(e && e.message) })); enviar(500, { erro: 'Erro interno.' }); }
  });
});
srv.headersTimeout = 15000;
srv.requestTimeout = 40000;
srv.listen(Number(process.env.PORTA || 8787), '127.0.0.1', () => console.log(JSON.stringify({ ponte: 'no ar', porta: Number(process.env.PORTA || 8787), certDias: CERT_DIAS })));
