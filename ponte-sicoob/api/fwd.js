// Ponte Sicoob (Vercel, São Paulo): repassa ao Sicoob, com o certificado A1 da JDFER (mTLS),
// as chamadas do servidor do app (Cloudflare). O Sicoob passou a recusar chamadas vindas da Cloudflare em 05/12/2026.
//
// Variáveis no Vercel (marcar SÓ "Production"):
//   SICOOB_PFX_B64    arquivo .pfx em base64
//   SICOOB_PFX_SENHA  senha do .pfx
//   PONTE_CHAVE       segredo compartilhado com o Worker (mesmo valor de SICOOB_PONTE_CHAVE no Cloudflare)
//   PONTE_SO_ASSINADO 'sim' = recusa o modo antigo (chave no header). Ligar depois que o Worker novo estiver no ar.
//
// SEGURANÇA (dez/2026):
//   • Cada pedido vem ASSINADO (HMAC-SHA256 com a PONTE_CHAVE) sobre horário + método + endereço + corpo.
//     A chave nunca trafega; um pedido capturado não serve para outra coisa e vence em 2 minutos.
//   • A chave NÃO é aceita na URL (?chave=) — ela iria parar nos logs.
//   • Só fala com o Sicoob, e só nas rotas que o app usa (lista PERMITIDO abaixo).
//   • Registra no log de cada chamada só método, rota e status (nunca corpo, token ou chave).
const https = require('https');
const crypto = require('crypto');
const forge = require('node-forge');   // lê o .pfx exportado pelo Windows (criptografia antiga que o Node não abre)

// host → rotas permitidas (método + começo do caminho)
const PERMITIDO = {
  'auth.sicoob.com.br': [['POST', '/auth/realms/cooperado/protocol/openid-connect/token']],
  'api.sicoob.com.br': [
    ['*', '/pix/api/v2/'],
    ['*', '/cobranca-bancaria/v3/'],
    ['GET', '/conta-corrente/v4/'],
    ['GET', '/conta-corrente/v3/'],
    ['GET', '/pagamentos/v3/'],
    ['POST', '/pagamentos/v3/boletos/pagamentos/'],
  ],
};
const JANELA_MS = 120000;   // assinatura vale 2 minutos
const vistos = new Map();   // assinaturas já usadas (impede repetir o mesmo pedido)

function rotaPermitida(u, metodo) {
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
  const regras = PERMITIDO[u.hostname];
  if (!regras) return false;
  const p = u.pathname;
  if (p.includes('..') || p.includes('//') || /%2e|%2f|%5c/i.test(p)) return false;
  return regras.some(([m, pre]) => (m === '*' || m === metodo) && p.startsWith(pre));
}

let AGENTE = null;
function agente() {
  if (AGENTE) return AGENTE;
  // VPS (IP fixo): o servidor.js passa o .pfx já regravado pelo openssl (AES-256), que o Node abre direto
  if (process.env.PONTE_PFX_ARQ) {
    const fs = require('fs');
    AGENTE = new https.Agent({ pfx: fs.readFileSync(process.env.PONTE_PFX_ARQ), passphrase: String(process.env.PONTE_PFX_SENHA || ''), keepAlive: true });
    return AGENTE;
  }
  const der = forge.util.decode64(String(process.env.SICOOB_PFX_B64 || '').replace(/\s+/g, ''));
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), String(process.env.SICOOB_PFX_SENHA || '').trim());
  const chaves = (p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []).concat(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []);
  const certs = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  if (!chaves.length || !certs.length) throw new Error('O .pfx não tem a chave ou o certificado.');
  // certificado da JDFER primeiro (o que casa com a chave), depois a cadeia
  const pub = forge.pki.setRsaPublicKey(chaves[0].key.n, chaves[0].key.e);
  const fp = k => forge.pki.getPublicKeyFingerprint(k, { encoding: 'hex' });
  const meu = certs.find(c => fp(c.cert.publicKey) === fp(pub)) || certs[0];
  const pem = [meu].concat(certs.filter(c => c !== meu)).map(c => forge.pki.certificateToPem(c.cert)).join('');
  AGENTE = new https.Agent({ key: forge.pki.privateKeyToPem(chaves[0].key), cert: pem, keepAlive: true });
  return AGENTE;
}

function chamar(url, metodo, headers, corpo) {
  return new Promise((ok, erro) => {
    let u;
    try { u = new URL(url); } catch (e) { return erro(new Error('Endereço inválido.')); }
    metodo = String(metodo || 'GET').toUpperCase();
    if (!rotaPermitida(u, metodo)) return erro(new Error('Rota não permitida: ' + metodo + ' ' + u.hostname + u.pathname));
    const r = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: metodo, headers: headers || {}, agent: agente(), timeout: 25000 }, res => {
      const b = [];
      res.on('data', c => b.push(c));
      res.on('end', () => ok({ status: res.statusCode, headers: { 'content-type': res.headers['content-type'] || '', server: res.headers.server || '' }, corpo: Buffer.concat(b).toString('utf8') }));
    });
    r.on('error', erro);
    r.on('timeout', () => r.destroy(new Error('Sicoob não respondeu em 25 s')));
    if (corpo) r.write(corpo);
    r.end();
  });
}

function segredo() { return String(process.env.PONTE_CHAVE || '').trim(); }
function iguais(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// Texto assinado: "<ms>\n<MÉTODO>\n<url>\n<sha256 hex do corpo>"  (mesma regra no Worker)
function textoAssinado(ts, metodo, url, corpo) {
  return ts + '\n' + String(metodo || 'GET').toUpperCase() + '\n' + String(url || '') + '\n' + crypto.createHash('sha256').update(String(corpo || ''), 'utf8').digest('hex');
}
function assinar(chave, texto) { return crypto.createHmac('sha256', chave).update(texto, 'utf8').digest('hex'); }

// Devolve null se o pedido está autorizado, ou o motivo da recusa
function conferir(req, b) {
  const k = segredo();
  if (k.length < 32) return 'ponte sem configuração';
  const ts = String(req.headers['x-ponte-ts'] || ''), sig = String(req.headers['x-ponte-assinatura'] || '').toLowerCase();
  if (ts || sig) {
    const n = Number(ts);
    if (!/^\d{13}$/.test(ts) || Math.abs(Date.now() - n) > JANELA_MS) return 'horário fora da janela';
    if (!/^[0-9a-f]{64}$/.test(sig) || !iguais(sig, assinar(k, textoAssinado(ts, b.metodo, b.url, b.corpo)))) return 'assinatura inválida';
    const agora = Date.now();
    for (const [s, ate] of vistos) if (ate < agora) vistos.delete(s);
    if (vistos.has(sig)) return 'pedido repetido';
    vistos.set(sig, agora + JANELA_MS);
    return null;
  }
  // modo antigo (só a chave no header) — aceito na transição até PONTE_SO_ASSINADO=sim
  if (String(process.env.PONTE_SO_ASSINADO || '').trim().toLowerCase() === 'sim') return 'pedido sem assinatura';
  return iguais(String(req.headers['x-ponte-chave'] || '').trim(), k) ? null : 'chave inválida';
}

function lerCorpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(typeof req.body === 'string' ? req.body : '{}') || {}; } catch (e) { return null; }
}

function handler(req, res) {
  const t0 = Date.now();
  const fim = (st, obj, nota) => {
    console.log(JSON.stringify({ ponte: nota || '', st, ms: Date.now() - t0 }));
    res.setHeader('Cache-Control', 'no-store');
    return res.status(st).json(obj);
  };
  if (req.method !== 'POST') return fim(405, { erro: 'Use POST.' }, 'metodo ' + req.method);
  const b = lerCorpo(req);
  if (!b || typeof b.url !== 'string') return fim(400, { erro: 'Pedido inválido.' }, 'corpo invalido');
  const recusa = conferir(req, b);
  let rota = '';
  try { const u = new URL(b.url); rota = String(b.metodo || 'GET').toUpperCase() + ' ' + u.hostname + u.pathname; } catch (e) {}
  if (recusa) return fim(401, { erro: 'Não autorizado.' }, 'RECUSADO: ' + recusa + ' ' + rota);
  // Freio de acessos (só na VPS: servidor.js liga module.exports.antes = contador.antes)
  const freio = typeof module.exports.antes === 'function' ? module.exports.antes(b) : null;
  if (freio) return fim(200, { status: 429, headers: { 'content-type': 'application/json', server: 'ponte-freio' }, corpo: JSON.stringify({ error: 'freio_ponte', error_description: freio }), freio: true }, 'FREIO ' + rota);
  return chamar(b.url, b.metodo, b.headers, b.corpo)
    .then(r => fim(200, r, rota + ' -> ' + r.status))
    .catch(e => fim(200, { erro: String((e && e.message) || e) }, rota + ' -> erro'));
}

module.exports = handler;
module.exports._teste = { rotaPermitida, textoAssinado, assinar, conferir, vistos };
