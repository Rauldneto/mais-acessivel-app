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
//   CF_API_TOKEN, CF_ACCOUNT_ID, CF_KV_ID, FIREBASE_URL, FIREBASE_SECRET (opcional), BACKUP_SENHA
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const PASTA = process.env.BACKUP_PASTA || '/var/backups/mais-acessivel';
const MANTER = 2;
const FORA = [/^sicoob:token/, /^extr:/, /^alerta:/, /^lembrete:/, /^state:/, /^vigia:/, /^dda:trava:/, /^recente:/];
const MAX_LEITURAS = 40000;   // proteção do limite diário de leituras do plano grátis da Cloudflare (100 mil/dia)

function env(n, obrig) { const v = String(process.env[n] || '').trim(); if (obrig && !v) throw new Error('Falta ' + n + ' em /etc/mais-backup/backup.env (rode: sudo ponte-backup-config)'); return v; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function cf(caminho, init) {
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + env('CF_ACCOUNT_ID', 1) + '/storage/kv/namespaces/' + env('CF_KV_ID', 1) + caminho;
  for (let t = 0; t < 4; t++) {
    const r = await fetch(url, Object.assign({}, init, { headers: Object.assign({ Authorization: 'Bearer ' + env('CF_API_TOKEN', 1), 'Content-Type': 'application/json' }, (init || {}).headers) }));
    if (r.status === 429 || r.status >= 500) { await sleep(2000 * (t + 1)); continue; }
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.success === false) throw new Error('Cloudflare ' + r.status + ': ' + JSON.stringify((j && j.errors) || '').slice(0, 200));
    return j;
  }
  throw new Error('Cloudflare não respondeu (limite ou fora do ar).');
}

async function lerKV() {
  const nomes = []; let cursor = '';
  do {
    const j = await cf('/keys?limit=1000' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    for (const k of j.result || []) if (!FORA.some(re => re.test(k.name))) nomes.push(k.name);
    cursor = (j.result_info && j.result_info.cursor) || '';
  } while (cursor);
  if (nomes.length > MAX_LEITURAS) throw new Error('A memória tem ' + nomes.length + ' itens (acima de ' + MAX_LEITURAS + '): backup suspenso para não estourar o limite da Cloudflare. Avise o Claude.');
  const kv = {};
  for (let i = 0; i < nomes.length; i += 100) {
    const lote = nomes.slice(i, i + 100);
    const j = await cf('/bulk/get', { method: 'POST', body: JSON.stringify({ keys: lote, type: 'text' }) });
    const vals = (j.result && j.result.values) || {};
    for (const k of lote) if (vals[k] != null) kv[k] = vals[k];
  }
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
