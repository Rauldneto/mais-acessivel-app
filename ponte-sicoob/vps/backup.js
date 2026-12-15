// Backup do app Mais Acessível (Raul, 15/12/2026): todo dia às 12h e às 19h (timer ponte-backup.timer).
// Guarda SEMPRE só os 2 backups mais novos: o novo entra e o mais antigo sai.
//
// O que vai no backup:
//   1) a memória do servidor do app (Cloudflare KV "BLING_KV"): histórico de baixas, retornos, conciliações, DDA, configurações;
//   2) o banco do app (Firebase Realtime Database): usuários, ponto, cadastros — se a chave do Firebase foi configurada.
// Fica fora o que é descartável e se refaz sozinho (logins do Sicoob, cópias do extrato, avisos já enviados).
//
// Arquivo: /var/backups/mais-acessivel/mais-acessivel-AAAA-MM-DD-HHhMM.json.gz.enc
//   = JSON → gzip → criptografado com a SENHA DO BACKUP (openssl AES-256-CBC, PBKDF2 200 mil voltas).
//   Abrir em qualquer computador com openssl (no Windows vem com o Git):
//   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in ARQUIVO.enc -out backup.json.gz
//
// Configuração (só o root lê): /etc/mais-backup/backup.env  — criada por: sudo ponte-backup-config
//   BACKUP_SENHA, FIREBASE_URL, FIREBASE_SECRET (opcional). A memória vem do servidor do app (/backup/kv),
//   com pedido assinado pela chave da ponte (a mesma que o Worker já usa) — sem chave da Cloudflare.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const PASTA = process.env.BACKUP_PASTA || '/var/backups/mais-acessivel';
const MANTER = 2;

function env(n, obrig) { const v = String(process.env[n] || '').trim(); if (obrig && !v) throw new Error('Falta ' + n + ' em /etc/mais-backup/backup.env (rode: sudo ponte-backup-config)'); return v; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

const WORKER = String(process.env.WORKER_URL || 'https://bling.rauldias.workers.dev').replace(/\/+$/, '');
function chavePonte() {
  const dir = process.env.CREDENTIALS_DIRECTORY || '/etc/ponte-sicoob';
  return fs.readFileSync(path.join(dir, 'ponte.chave'), 'utf8').trim();
}
function assinar(chave, ts, url) {
  const crypto = require('crypto');
  const hc = crypto.createHash('sha256').update('', 'utf8').digest('hex');
  return crypto.createHmac('sha256', chave).update(ts + '\nGET\n' + url + '\n' + hc, 'utf8').digest('hex');
}
async function pagina(cursor) {
  const url = WORKER + '/backup/kv' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '');
  for (let t = 0; t < 4; t++) {
    const ts = String(Date.now());
    const r = await fetch(url, { headers: { 'x-ponte-ts': ts, 'x-ponte-assinatura': assinar(chavePonte(), ts, url) } }).catch(e => null);
    const j = r && await r.json().catch(() => null);
    if (j && j.ok) return j;
    if (j && /autorizado/.test(String(j.erro))) throw new Error('O servidor do app recusou o backup (assinatura). Falta publicar a versão nova do servidor do app?');
    await sleep(3000 * (t + 1));
  }
  throw new Error('O servidor do app não respondeu ao backup.');
}
async function lerKV() {
  const kv = {}; let cursor = null, paginas = 0;
  do {
    const j = await pagina(cursor);
    Object.assign(kv, j.itens || {});
    cursor = j.fim ? null : j.cursor;
    if (++paginas > 400) throw new Error('Memória grande demais (mais de 400 páginas) — avise o Claude.');
  } while (cursor);
  return kv;
}

async function lerFirebase() {
  const url = env('FIREBASE_URL'), seg = env('FIREBASE_SECRET');
  if (!url || !seg) return { pulado: 'chave do Firebase não configurada' };
  const r = await fetch(url.replace(/\/+$/, '') + '/.json?auth=' + encodeURIComponent(seg));
  if (!r.ok) throw new Error('Firebase ' + r.status);
  return await r.json();
}

function gravarStatus(st) {
  try { fs.writeFileSync(path.join(PASTA, 'status.json'), JSON.stringify(st)); fs.chmodSync(path.join(PASTA, 'status.json'), 0o644); } catch (e) {}
}
function lista() {
  return fs.readdirSync(PASTA).filter(n => /^mais-acessivel-.*\.enc$/.test(n)).sort()
    .map(n => { const s = fs.statSync(path.join(PASTA, n)); return { arquivo: n, bytes: s.size, em: s.mtimeMs }; });
}

async function principal() {
  fs.mkdirSync(PASTA, { recursive: true });
  const ini = Date.now();
  const st = { inicio: ini };
  try {
    const senha = env('BACKUP_SENHA', 1);
    const [kv, firebase] = await Promise.all([lerKV(), lerFirebase().catch(e => ({ erro: String(e.message || e) }))]);
    const dados = { app: 'Mais Acessível / JDFER', quando: new Date(ini).toISOString(), kv, firebase };
    const br = new Date(ini - 3 * 3600e3).toISOString();
    const nome = 'mais-acessivel-' + br.slice(0, 10) + '-' + br.slice(11, 13) + 'h' + br.slice(14, 16) + '.json.gz.enc';
    const tmp = path.join(PASTA, '.tmp.json.gz');
    fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(JSON.stringify(dados), 'utf8'), { level: 9 }), { mode: 0o600 });
    execFileSync('openssl', ['enc', '-aes-256-cbc', '-pbkdf2', '-iter', '200000', '-salt', '-in', tmp, '-out', path.join(PASTA, nome), '-pass', 'env:BACKUP_SENHA'], { env: Object.assign({}, process.env, { BACKUP_SENHA: senha }) });
    fs.unlinkSync(tmp);
    // permissões: o Caddy (grupo caddy) lê, para o PC baixar; ninguém mais
    try { execFileSync('chown', ['root:caddy', path.join(PASTA, nome)]); } catch (e) {}
    fs.chmodSync(path.join(PASTA, nome), 0o640);
    // só os 2 mais novos
    const arqs = lista();
    for (const a of arqs.slice(0, Math.max(0, arqs.length - MANTER))) fs.unlinkSync(path.join(PASTA, a.arquivo));
    const fica = lista();
    fs.writeFileSync(path.join(PASTA, 'lista.json'), JSON.stringify(fica));
    try { execFileSync('chown', ['root:caddy', path.join(PASTA, 'lista.json')]); } catch (e) {}
    fs.chmodSync(path.join(PASTA, 'lista.json'), 0o640);
    Object.assign(st, { ok: true, fim: Date.now(), arquivo: nome, itensMemoria: Object.keys(kv).length, firebase: firebase && (firebase.pulado || firebase.erro) ? (firebase.pulado || 'erro: ' + firebase.erro) : 'ok', guardados: fica });
    console.log(JSON.stringify({ backup: 'ok', arquivo: nome, itens: Object.keys(kv).length, ms: Date.now() - ini }));
  } catch (e) {
    Object.assign(st, { ok: false, fim: Date.now(), erro: String(e.message || e).slice(0, 300) });
    try { st.guardados = lista(); } catch (x) {}
    console.log(JSON.stringify({ backup: 'ERRO', erro: st.erro }));
    gravarStatus(st);
    process.exit(1);
  }
  gravarStatus(st);
}
principal();
