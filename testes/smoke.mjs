// Teste de fumaça do app (trava de segurança da correção automática de chamados).
// Abre o index.html num Chrome sem tela, como ADMIN e como COLABORADOR, passa por todas as abas
// e falha se alguma tela der erro de JavaScript ou abrir vazia.
// Firebase e IA são SIMULADOS aqui dentro: o teste não lê nem grava nada de verdade.
// Uso:  npm i --no-save playwright && npx playwright install --with-deps chromium && node testes/smoke.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const RAIZ = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORTA = 8099;
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };

const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(RAIZ, p);
  if (!f.startsWith(RAIZ) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORTA);

// Banco simulado. uid de cada usuário = o próprio login (o token simulado também).
// aclAbas já vem preenchido para o colaborador 'teste' (no app de verdade o admin grava ao abrir o app).
function novoBanco() {
  return {
    usuarios: { u1: { usuario: 'teste', uid: 'teste', ativo: true, role: 'user', abas: ['frete', 'mod10', 'mod8'] }, u2: { usuario: 'raul', uid: 'raul', ativo: true, role: 'admin' } },
    acl: { raul: 'admin', teste: 'user', gerente: 'user', outro: 'user' },
    loginEmail: { raul: 'raul@usuarios.maisacessivel.app', teste: 'teste@usuarios.maisacessivel.app' },
    aclAbas: { teste: { frete: true, mod10: true, mod8: true, mod18: true, mod25: true, mod32: true }, gerente: { frete: true, mod10: true, mod18: true, mod25: true, mod32: true }, outro: { frete: true, mod10: true, mod18: true, mod25: true, mod32: true } }
  };
}

// ---- Regras do Firebase (firebase-regras.json) aplicadas no banco simulado ----
// Simulação simples do Realtime Database: .read/.write em cascata (basta um nível liberar),
// filho com nome vale antes do $curinga, PATCH confere cada caminho gravado. (.validate não é simulado.)
const REGRAS = JSON.parse(fs.readFileSync(path.join(RAIZ, 'firebase-regras.json'), 'utf8')).rules;
function snap(db, ps) { const v = ler(db, ps); return { exists: () => v !== null && v !== undefined, val: () => (v === undefined ? null : v), child: p => snap(db, ps.concat(String(p).split('/').filter(Boolean))), parent: () => snap(db, ps.slice(0, -1)) }; }
const EMAILS = {}; // uid -> e-mail do login (simula auth.token.email)
function avaliar(expr, ctx) {
  if (expr === true || expr === false) return expr;
  expr = expr.split(".replace('.', ',')").join(".split('.').join(',')"); // no Firebase o replace troca todas as ocorrências
  const nomes = Object.keys(ctx.vars);
  try { return !!new Function('auth', 'root', 'data', 'newData', ...nomes, 'return (' + expr + ');')(ctx.auth, ctx.root, ctx.data, ctx.newData, ...nomes.map(n => ctx.vars[n])); } catch (e) { return false; }
}
function pode(db, ps, op, uid, novo) {
  const root = snap(db, []), auth = uid ? { uid, token: { email: EMAILS[uid] || (uid + '@usuarios.maisacessivel.app') } } : null, vars = {};
  let no = REGRAS;
  for (let i = 0; i <= ps.length; i++) {
    if (no && no['.' + op] !== undefined && avaliar(no['.' + op], { auth, root, vars, data: snap(db, ps.slice(0, i)), newData: { val: () => novo, exists: () => novo != null, hasChildren: () => true, child: () => ({ isNumber: () => true }), isBoolean: () => true } })) return true;
    if (i === ps.length || !no) break;
    const k = ps[i];
    if (no[k]) no = no[k];
    else { const cur = Object.keys(no).find(x => x.startsWith('$')); if (cur) { vars[cur] = k; no = no[cur]; } else no = null; }
  }
  return false;
}
function partes(url) { return new URL(url).pathname.replace(/\.json$/, '').split('/').filter(Boolean); }
function ler(db, ps) { let d = db; for (const k of ps) { if (!d || typeof d !== 'object' || !(k in d)) return null; d = d[k]; } return d; }
function gravar(db, ps, v) { let d = db; ps.slice(0, -1).forEach(k => { d = d[k] = d[k] || {}; }); d[ps[ps.length - 1]] = v; }

const ABAS = ['inicio', 'frete', 'mod10', 'mod2', 'mod7', 'mod8', 'mod9', 'mod3', 'mod4', 'mod5', 'mod11', 'mod12', 'mod13', 'mod20', 'mod14', 'mod15', 'mod16', 'mod17', 'mod18', 'mod19', 'mod22', 'mod25', 'mod32', 'mod33'];
// Aba nova que ainda pode estar só na versão do Raul: entra no teste quando o app testado já a tem
const TEM36 = fs.readFileSync(path.join(RAIZ, 'index.html'), 'utf8').includes('function renderEntradaNF(');
if (TEM36) ABAS.push('mod36');
const falhas = [];

async function sessao(browser, usuario, role, abas, banco, celular) {
  const ctx = await browser.newContext(celular ? { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, permissions: ['camera', 'geolocation'], geolocation: { latitude: -16.68, longitude: -49.25 } } : { viewport: { width: 1300, height: 900 } });
  const db = banco || novoBanco();
  await ctx.addInitScript(([s]) => {
    if (window !== window.top) return; // só a página principal (quadros internos não têm acesso ao localStorage)
    try {
      localStorage.setItem('maisacessivel_session', JSON.stringify(s));
      localStorage.setItem('maisacessivel_fbauth', JSON.stringify({ uid: s.usuario, email: 't@t', idToken: s.usuario, refreshToken: 'r', exp: Date.now() + 1e9 }));
    } catch (e) {}
  }, [{ usuario, role, abas }]);
  await ctx.route('**/*', async (route, req) => {
    const u = req.url();
    if (u.startsWith('http://localhost:' + PORTA)) return route.continue();
    if (u.includes('firebaseio.com')) {
      const ps = partes(u), m = req.method(); let r = null;
      const corpo = () => { try { return JSON.parse(req.postData() || 'null'); } catch (e) { return null; } };
      const uid = new URL(u).searchParams.get('auth');
      const negar = (op, p) => { negados.push(m + ' /' + p.join('/')); return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Permission denied"}', headers: { 'Access-Control-Allow-Origin': '*' } }); };
      if (m === 'GET' && !pode(db, ps, 'read', uid)) return negar('read', ps);
      if (m === 'PUT' || m === 'DELETE') { if (!pode(db, ps, 'write', uid, m === 'PUT' ? corpo() : null)) return negar('write', ps); }
      if (m === 'POST' && !pode(db, ps.concat('-novo'), 'write', uid, corpo())) return negar('write', ps);
      if (m === 'PATCH') { const c = corpo() || {}; const ruim = Object.keys(c).find(k => !pode(db, ps.concat(k.split('/')), 'write', uid, c[k])); if (ruim) return negar('write', ps.concat(ruim.split('/'))); }
      const sv = v => Array.isArray(v) ? v.map(sv) : (v && typeof v === 'object') ? (v['.sv'] === 'timestamp' ? Date.now() : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sv(x)]))) : v;
      if (m === 'GET') r = ler(db, ps);
      else if (m === 'PUT') { r = sv(corpo()); gravar(db, ps, r); }
      else if (m === 'DELETE') { const pai = ler(db, ps.slice(0, -1)); if (pai && typeof pai === 'object') delete pai[ps[ps.length - 1]]; r = null; }
      else if (m === 'POST') { const k = '-T' + Date.now() + Math.random().toString(36).slice(2, 6); gravar(db, ps.concat(k), sv(corpo())); r = { name: k }; }
      else if (m === 'PATCH') {
        const c = corpo() || {};
        if (Object.keys(c).some(k => k.includes('/'))) { // atualização em vários caminhos (como o Firebase faz)
          for (const [k, v] of Object.entries(c)) { const pk = ps.concat(k.split('/')); if (v === null) { const pai = ler(db, pk.slice(0, -1)); if (pai) delete pai[pk[pk.length - 1]]; } else gravar(db, pk, v); }
          r = c;
        } else { r = Object.assign(ler(db, ps) || {}, c); gravar(db, ps, r); }
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r), headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    if (u.includes('workers.dev')) {
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ ok: true, content: [{ type: 'text', text: '{}' }], usage: { input_tokens: 1, output_tokens: 1 } }) });
    }
    return route.abort();
  });
  const page = await ctx.newPage();
  const erros = [], negados = [];
  page.on('pageerror', e => erros.push(String(e && e.message || e)));
  page.on('dialog', d => d.dismiss().catch(() => {}));
  await page.goto(`http://localhost:${PORTA}/index.html`);
  await page.waitForTimeout(2500);
  return { ctx, page, erros, negados, db };
}

async function conferirAbas(rotulo, s, abas) {
  if (s.erros.length) falhas.push(`[${rotulo}] erro ao abrir o app: ${s.erros.join(' | ')}`);
  const logado = await s.page.evaluate(() => typeof STATE !== 'undefined' && !!STATE.auth);
  if (!logado) { falhas.push(`[${rotulo}] o app não entrou logado`); return; }
  for (const id of abas) {
    const antes = s.erros.length;
    await s.page.evaluate(m => { try { irParaModulo(m); } catch (e) { setTimeout(() => { throw e; }); } }, id);
    await s.page.waitForTimeout(700);
    const info = await s.page.evaluate(() => {
      const main = document.querySelector('#app main');
      return { mod: STATE.modulo, txt: main ? main.innerText.trim().length : -1 };
    });
    if (s.erros.length > antes) falhas.push(`[${rotulo}] aba ${id}: ${s.erros.slice(antes).join(' | ')}`);
    else if (info.mod === id && info.txt <= 0) falhas.push(`[${rotulo}] aba ${id} abriu vazia`);
  }
}

const browser = await chromium.launch({ args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'], executablePath: process.env.CHROME || undefined });
try {
  const adm = await sessao(browser, 'raul', 'admin', null);
  await conferirAbas('admin', adm, ABAS);
  // Ao abrir como admin, o app grava em aclAbas as abas de cada usuário (é o que as regras do Firebase conferem)
  {
    const aa = adm.db.aclAbas && adm.db.aclAbas.teste;
    if (!aa || !aa.mod8 || !aa.frete || aa.mod13 || aa.mod2) falhas.push('[admin] aclAbas do colaborador não foi gravado certo: ' + JSON.stringify(aa));
    if (adm.negados.length) falhas.push('[admin] o banco recusou: ' + [...new Set(adm.negados)].join(', '));
  }
  // Reportar Problema: formulário e painel
  await adm.page.evaluate(() => { RPP.aba = 'chamados'; irParaModulo('mod18'); });
  await adm.page.waitForTimeout(800);
  await adm.page.evaluate(() => { RPP.aba = 'aprendizado'; rppDraw(); });
  await adm.page.waitForTimeout(500);
  if (adm.erros.length) falhas.push('[admin] painel de chamados: ' + adm.erros.join(' | '));
  // Conciliação contas a Receber: sub-abas de boletos (sem Worker: mostram aviso, mas não podem quebrar)
  await adm.page.evaluate(() => { irParaModulo('mod17'); });
  await adm.page.waitForTimeout(600);
  for (const v of ['bol', 'sim', 'pag', 'conc', '']) {
    const antes = adm.erros.length;
    await adm.page.evaluate(k => { BLG.view = k; CCR.rel = k === 'sim' ? [{ tipo: 'auto', dia: '2026-07-09', nossoNumero: '1', pago: 10, tarifa: 1.6, acoes: ['x'] }, { tipo: 'sem', dia: '2026-07-09', nossoNumero: '2', pago: 5, tarifa: 1.6, sugestoes: [] }] : CCR.rel; blgDraw(); }, v);
    await adm.page.waitForTimeout(300);
    if (adm.erros.length > antes) falhas.push('[admin] conciliação sub-aba ' + (v || 'vendas') + ': ' + adm.erros.slice(antes).join(' | '));
  }

  // Chat: admin abre a conversa com o colaborador e envia uma mensagem
  {
    const antes = adm.erros.length;
    const ok = await adm.page.evaluate(async () => {
      irParaModulo('mod25'); await new Promise(r => setTimeout(r, 600));
      const it = document.querySelector('.cht-it[data-com="teste"]'); if (!it) return 'colaborador não aparece na lista';
      it.click(); await new Promise(r => setTimeout(r, 600));
      document.querySelector('#chtTxt').value = 'Teste de mensagem'; await chtEnviar(); await new Promise(r => setTimeout(r, 300));
      return document.querySelector('.cht-m.eu') ? '' : 'mensagem enviada não apareceu';
    });
    if (ok) falhas.push('[admin] chat: ' + ok);
    // anexo: foto vira miniatura com botão de salvar
    const okArq = await adm.page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 20, 20);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      await chtEnviarArqs([new File([blob], 'print.png', { type: 'image/png' }), new File(['%PDF-1.4 teste'], 'orcamento.pdf', { type: 'application/pdf' })]);
      return document.querySelector('.cht-img') && document.querySelectorAll('.cht-sv').length >= 2 ? '' : 'anexo não apareceu na conversa';
    });
    if (okArq) falhas.push('[admin] chat: ' + okArq);
    if (adm.erros.length > antes) falhas.push('[admin] chat: ' + adm.erros.slice(antes).join(' | '));
  }

  // RH (ponto interno): cadastra funcionário, lança batidas, salva e confere a folha do mês
  {
    const antes = adm.erros.length;
    const r = await adm.page.evaluate(async () => {
      const espera = ms => new Promise(r => setTimeout(r, ms));
      irParaModulo('mod33'); await espera(700);
      RH.aba = 'funcs'; rhDraw(); document.querySelector('#rhNovoF').click(); await espera(100);
      document.querySelector('#rhFnome').value = 'Fulano de Teste'; document.querySelector('#rhFmat').value = '9'; document.querySelector('#rhFadm').value = '2026-01-01';
      document.querySelector('#rhFsalvar').click(); await espera(600);
      const f = rhFuncs()[0]; if (!f) return 'funcionário não foi salvo';
      const dia = '2026-12-01'; // terça
      RH.aba = 'lancar'; RH.dia = dia; rhDraw();
      rhSetEdit(dia + '|' + f.id, ['08:20', '12:00', '14:00', '18:00'], 'teste');
      rhSetEdit('2026-12-02|' + f.id, ['07:58', '12:00', '14:00', '18:05'], null);
      rhSalvarPontos(); await espera(700);
      if (!RH.d.pontos[dia] || !RH.d.pontos[dia][f.id]) return 'batidas não gravaram';
      await rhCarregar(); await espera(300);
      const r1 = rhCalc(f, dia), r2 = rhCalc(f, '2026-12-02');
      if (r1.trab !== 460 || r1.saldo !== -20 || r1.atraso !== 20) return 'cálculo do dia 01 errado: ' + JSON.stringify(r1);
      if (r2.trab !== 487 || r2.saldo !== 0) return 'tolerância de 10 min não aplicada: ' + JSON.stringify(r2);
      RH.aba = 'folha'; RH.mes = '2026-12'; RH.func = f.id; rhDraw(); await espera(200);
      if (!document.querySelector('.rh-tb')) return 'folha de ponto não abriu';
      RH.aba = 'aus'; rhDraw(); document.querySelector('#rhFerNac').click(); await espera(600);
      if (!rhAusencia('2026-12-25', f.id)) return 'feriado de Natal não entrou';
      if (rhCalc(f, '2026-12-25').prev !== 0) return 'feriado não zerou o previsto';
      RH.aba = 'painel'; rhDraw(); await espera(200);
      return document.querySelector('.rh-cards') ? '' : 'painel não abriu';
    });
    if (r) falhas.push('[admin] RH: ' + r);
    if (adm.erros.length > antes) falhas.push('[admin] RH: ' + adm.erros.slice(antes).join(' | '));
  }

  const col = await sessao(browser, 'teste', 'user', ['frete', 'mod10', 'mod8']);
  await conferirAbas('colaborador', col, ['inicio', 'frete', 'mod10', 'mod8', 'mod18', 'mod25', 'mod32']);
  const temForm = await col.page.evaluate(() => { rppAbrir(); return !!document.querySelector('#rppTela') && !!document.querySelector('#rppAconteceu'); });
  if (!temForm) falhas.push('[colaborador] formulário Reportar Problema não abriu');
  const temTodos = await col.page.evaluate(async () => { irParaModulo('mod25'); await new Promise(r => setTimeout(r, 600)); return !!document.querySelector('.cht-it[data-conv="todos"]') && !!document.querySelector('.cht-it[data-com="raul"]'); });
  if (!temTodos) falhas.push('[colaborador] chat sem "Todos" ou sem os colegas na lista');
  const vePrivado = await col.page.evaluate(() => !!document.querySelector('[data-aba=chamados]'));
  if (vePrivado) falhas.push('[colaborador] está vendo o painel de Chamados do admin');
  if (await col.page.evaluate(() => { irParaModulo('mod33'); return !!document.querySelector('.rh'); })) falhas.push('[colaborador] está vendo a aba RH (só admin)');
  // Regras do banco: o colaborador não lê dados de abas que não tem, nem de admin
  {
    const lidos = await col.page.evaluate(async () => {
      const r = {};
      for (const n of ['rh', 'financeiro', 'formacaoPreco', 'controle', 'acessos', 'aclAbas', 'acl', 'historicoAnaliseCredito', 'cotacoesCompra', 'leadsOnline', 'bling_token']) r[n] = (await fetch(FIREBASE_DB + '/' + n + '.json')).status;
      r.minhaAcl = (await fetch(FIREBASE_DB + '/acl/teste.json')).status;
      r.produtos = (await fetch(FIREBASE_DB + '/produtos.json')).status;
      return r;
    });
    const abertos = Object.keys(lidos).filter(k => !['minhaAcl', 'produtos'].includes(k) && lidos[k] !== 401);
    if (abertos.length) falhas.push('[colaborador] conseguiu ler dados protegidos: ' + abertos.join(', '));
    if (lidos.minhaAcl !== 200 || lidos.produtos !== 200) falhas.push('[colaborador] não conseguiu ler o que precisa: ' + JSON.stringify(lidos));
    const neg = [...new Set(col.negados)].filter(x => !/\/(rh|financeiro|formacaoPreco|controle|acessos|aclAbas|acl|historicoAnaliseCredito|cotacoesCompra|leadsOnline|bling_token)(\.json)?$/.test(x));
    if (process.env.SMOKE_NEGADOS) console.log('colaborador negados:', neg);
  }
  if (await col.page.evaluate(() => { irParaModulo('mod32'); return !!document.querySelector('[data-aba=nova]'); })) falhas.push('[colaborador] está vendo "Nova ocorrência" (só gestor/admin)');

  // Abas que antes eram só do admin (Raul, 17/12/2026): liberou no cadastro = a pessoa vê e usa o conteúdo (tela + banco).
  {
    const EXADM = ['mod11', 'mod12', 'mod13', 'mod14', 'mod15', 'mod16', 'mod19', 'mod23', 'mod27', 'mod28', 'mod33', 'mod35'].concat(TEM36 ? ['mod36'] : []);
    const banco = novoBanco();
    banco.usuarios.u3 = { usuario: 'gerente', uid: 'gerente', ativo: true, role: 'user', abas: ['_v2', 'frete', 'mod10'].concat(EXADM) };
    EXADM.forEach(m => { banco.aclAbas.gerente[m] = true; });
    const lib = await sessao(browser, 'gerente', 'user', ['_v2', 'frete', 'mod10'].concat(EXADM), banco);
    await conferirAbas('liberado', lib, ['mod11', 'mod12', 'mod13', 'mod14', 'mod15', 'mod16', 'mod19', 'mod23', 'mod27', 'mod28', 'mod33', 'mod35']);
    const vazias = await lib.page.evaluate(async ids => {
      const r = [];
      for (const id of ids) { irParaModulo(id); await new Promise(x => setTimeout(x, 1500)); const m = document.querySelector('#app main'); if (STATE.modulo !== id || !m || m.innerText.trim().length < 20) r.push(id); }
      return r;
    }, EXADM);
    if (vazias.length) falhas.push('[liberado] aba liberada abriu vazia: ' + vazias.join(', '));
    const neg = [...new Set(lib.negados)].filter(x => /\/(rh|financeiro|formacaoPreco|controle|leilao_sites|energiaSolar\w*|firewall)(\/|\.json|$)/.test(x));
    if (neg.length) falhas.push('[liberado] o banco recusou dados de aba liberada: ' + neg.join(', '));
    const sem = await sessao(browser, 'outro', 'user', ['_v2', 'frete', 'mod10'], banco);
    const ve = await sem.page.evaluate(async ids => { const r = []; for (const id of ids) { irParaModulo(id); await new Promise(x => setTimeout(x, 400)); const m = document.querySelector('#app main'); if (STATE.modulo === id && m && m.innerText.trim().length > 0) r.push(id); } return r; }, EXADM);
    if (ve.length) falhas.push('[sem liberação] abriu aba que não foi marcada: ' + ve.join(', '));
  }

  // Ponto no celular (mod34): admin liga o funcionário ao login → colaborador registra (câmera aparece, nada de foto é gravado)
  {
    const banco = novoBanco();
    const adm2 = await sessao(browser, 'raul', 'admin', null, banco);
    await adm2.ctx.route('https://identitytoolkit.googleapis.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ localId: 'novofuncionario', idToken: 'x', refreshToken: 'r', expiresIn: '3600' }) }));
    const r1 = await adm2.page.evaluate(async () => {
      const espera = ms => new Promise(r => setTimeout(r, ms));
      irParaModulo('mod33'); await espera(800); RH.aba = 'funcs'; rhDraw(); await espera(800);
      document.querySelector('#rhNovoF').click(); await espera(300);
      document.querySelector('#rhFnome').value = 'Colaborador Teste';
      // o usuário 'teste' (já cadastrado no app) virou funcionário sozinho ao abrir o RH
      if (!rhFuncs(true).some(f => f.login === 'teste' && f.uid === 'teste')) return 'usuário do app não virou funcionário: ' + JSON.stringify(rhFuncs(true));
      document.querySelector('#rhFcanc').click(); await espera(200);
      // funcionário novo, sem usuário no app: o cadastro já cria o usuário só do ponto
      document.querySelector('#rhNovoF').click(); await espera(300);
      document.querySelector('#rhFnome').value = 'Novo Funcionario'; document.querySelector('#rhFnome').dispatchEvent(new Event('input'));
      if (document.querySelector('#rhFlogin').value !== 'novofuncionario') return 'não sugeriu o usuário pelo nome: ' + document.querySelector('#rhFlogin').value;
      document.querySelector('#rhFsenha').value = 'senha123'; document.querySelector('#rhFsalvar').click(); await espera(2000);
      if (RH.fEdit) return 'não salvou (usuário novo): ' + RH.msg;
      return '';
    });
    if (r1) falhas.push('[admin] ponto celular: ' + r1);
    const abasT = Object.values(banco.usuarios).find(u => u.usuario === 'teste').abas || [];
    if (!abasT.includes('mod34')) falhas.push('[admin] ligar ao login não liberou "Meu ponto": ' + JSON.stringify(abasT));
    if (!(banco.rh && banco.rh.meu && banco.rh.meu.teste)) falhas.push('[admin] rh/meu do colaborador não foi gravado');
    if (!(banco.aclAbas.teste && banco.aclAbas.teste.mod34)) falhas.push('[admin] aclAbas sem mod34: ' + JSON.stringify(banco.aclAbas.teste));
    { const nv = Object.values(banco.usuarios).find(u => u.usuario === 'novofuncionario');
      if (!nv || !nv.soPonto || nv.uid !== 'novofuncionario') falhas.push('[admin] cadastro não criou o usuário só do ponto: ' + JSON.stringify(nv));
      if (JSON.stringify(banco.aclAbas.novofuncionario) !== '{"mod34":true}') falhas.push('[admin] usuário só do ponto com abas a mais: ' + JSON.stringify(banco.aclAbas.novofuncionario));
      if (banco.acl.novofuncionario !== 'user') falhas.push('[admin] usuário só do ponto sem acl');
      if (!(banco.rh.meu && banco.rh.meu.novofuncionario)) falhas.push('[admin] rh/meu do usuário novo não gravou'); }
    // link exclusivo: /ponto/ (página separada). Entra com usuário e senha (login simulado) e registra.
    const cel = await sessao(browser, 'teste', 'user', abasT, banco, true);
    await cel.ctx.route('https://identitytoolkit.googleapis.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ localId: 'teste', idToken: 'teste', refreshToken: 'r', expiresIn: '3600' }) }));
    await cel.page.goto(`http://localhost:${PORTA}/ponto/`); await cel.page.waitForTimeout(800);
    const r2 = await cel.page.evaluate(async () => {
      const espera = ms => new Promise(r => setTimeout(r, ms));
      if (!document.querySelector('#u')) return 'tela de login do ponto não abriu';
      document.querySelector('#u').value = 'teste'; document.querySelector('#s').value = 'senha123'; document.querySelector('#ok').click();
      for (let i = 0; i < 20 && !document.querySelector('#bater'); i++) await espera(300);
      if (!document.querySelector('#bater')) return 'depois do login não apareceu o botão de registrar: ' + document.body.innerText.slice(0, 200);
      document.querySelector('#bater').click();
      for (let i = 0; i < 30 && !(document.querySelector('#vid') && document.querySelector('#vid').videoWidth); i++) await espera(300);
      if (!document.querySelector('#vid') || !document.querySelector('#vid').videoWidth) return 'câmera não abriu';
      document.querySelector('#foto').click(); for (let i = 0; i < 40 && (PONTO.env || PONTO.cam); i++) await espera(300);
      if (!PONTO.comp) return 'não registrou: ' + PONTO.msg;
      if (PONTO.stream) return 'câmera continuou ligada depois de registrar';
      return '';
    });
    if (r2) falhas.push('[colaborador celular] ' + r2);
    if (process.env.SMOKE_FOTOS) { await cel.page.screenshot({ path: process.env.SMOKE_FOTOS + '/celular-registrado.png', fullPage: true }); await cel.page.evaluate(() => { PONTO.bat = {}; const b = document.querySelector('#bater'); if (b) b.click(); }); await cel.page.waitForTimeout(2500); await cel.page.screenshot({ path: process.env.SMOKE_FOTOS + '/celular-camera.png' }); }
    const bt = banco.rh && banco.rh.batidas && banco.rh.batidas.teste, k = bt && Object.keys(bt)[0];
    if (!k || typeof bt[k].t !== 'number' || Object.keys(bt[k]).join() !== 't') falhas.push('[colaborador celular] registro não gravou só a hora: ' + JSON.stringify(bt));
    if (banco.rh.fotos) falhas.push('[colaborador celular] gravou foto (não deveria)');
    const r3 = await cel.page.evaluate(async k => {
      const st = async (u, o) => (await fetch('https://maisacessivel-1d0ad-default-rtdb.firebaseio.com' + u + '?auth=teste', o)).status;
      return { apagar: await st('/rh/batidas/teste/' + k + '.json', { method: 'DELETE' }), mudar: await st('/rh/batidas/teste/' + k + '.json', { method: 'PUT', body: '{"t":1}' }), pontos: await st('/rh/pontos.json'), funcionarios: await st('/rh/funcionarios.json'), outro: await st('/rh/batidas/raul.json') };
    }, k);
    if (Object.values(r3).some(x => x !== 401)) falhas.push('[colaborador celular] conseguiu mexer no que não podia: ' + JSON.stringify(r3));
    const r4 = await adm2.page.evaluate(async () => { await rhCarregar(); RH.aba = 'lancar'; RH.dia = rhHoje(); rhDraw(); const f = rhFuncs().find(x => x.login === 'teste'); const row = [...document.querySelectorAll('.rh-row')].find(r => r.innerText.includes(f.nome)); return !!row && /📱\d\d:\d\d/.test(row.innerText) && rhBatidas(rhHoje(), f.id).length === 1; });
    if (!r4) falhas.push('[admin] registro do celular não aparece em Lançar pontos');
    // usuário do app sem funcionário vira funcionário sozinho ao abrir o RH
    banco.usuarios.u9 = { usuario: 'vendedor', nome: 'Vendedor Um', uid: 'vendedor', ativo: true, role: 'user', abas: ['frete', '_v2'] };
    banco.acl.vendedor = 'user';
    const r5 = await adm2.page.evaluate(async () => { await rhCarregar(); await new Promise(r => setTimeout(r, 1500)); return rhFuncs(true).filter(f => f.login === 'vendedor').map(f => f.nome + '|' + f.uid); });
    if (JSON.stringify(r5) !== '["Vendedor Um|vendedor"]') falhas.push('[admin] usuário do app não virou funcionário: ' + JSON.stringify(r5));
    if (!(banco.usuarios.u9.abas || []).includes('mod34')) falhas.push('[admin] funcionário importado sem o ponto liberado');
    // 1º acesso: cadastro sem senha → a pessoa cria a senha no link do ponto → o admin conclui
    const r6 = await adm2.page.evaluate(async () => {
      const espera = ms => new Promise(r => setTimeout(r, ms));
      RH.aba = 'funcs'; rhDraw(); document.querySelector('#rhNovoF').click(); await espera(300);
      const n = document.querySelector('#rhFnome'); n.value = 'Fulano Novo'; n.dispatchEvent(new Event('input'));
      document.querySelector('#rhFsalvar').click(); await espera(2000);
      return RH.fEdit ? 'não salvou: ' + RH.msg : '';
    });
    if (r6) falhas.push('[admin] 1º acesso: ' + r6);
    if (!(banco.convitesPonto && banco.convitesPonto.fulanonovo && banco.convitesPonto.fulanonovo.email)) falhas.push('[admin] cadastro sem senha não criou o convite de 1º acesso');
    const cel2 = await sessao(browser, 'ninguem', 'user', [], banco, true);
    await cel2.ctx.route('https://identitytoolkit.googleapis.com/**', r => { const b = JSON.parse(r.request().postData() || '{}'), uid = String(b.email).split('.')[0] + '-novo'; EMAILS[uid] = b.email;
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ localId: uid, idToken: uid, refreshToken: 'r', expiresIn: '3600', email: b.email }) }); });
    const criar = async (usuario) => { await cel2.page.goto(`http://localhost:${PORTA}/ponto/`); await cel2.page.waitForTimeout(600);
      return cel2.page.evaluate(async u => { const espera = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('#criar').click(); await espera(200);
        document.querySelector('#u2').value = u; document.querySelector('#s2').value = 'nova123'; document.querySelector('#s3').value = 'nova123'; document.querySelector('#ok2').click();
        for (let i = 0; i < 20 && !document.querySelector('#bater'); i++) await espera(300);
        return document.querySelector('#bater') ? '' : 'depois de criar a senha não entrou: ' + document.body.innerText.slice(0, 200); }, usuario); };
    const r7 = await criar('fulanonovo');
    if (r7) falhas.push('[1º acesso] ' + r7);
    if (banco.acl['fulanonovo-novo'] !== 'user' || !(banco.convitesPonto.fulanonovo || {}).uid) falhas.push('[1º acesso] não gravou o acesso: ' + JSON.stringify({ acl: banco.acl['fulanonovo-novo'], conv: banco.convitesPonto.fulanonovo }));
    await adm2.page.evaluate(async () => { await rhCarregar(); await new Promise(r => setTimeout(r, 2000)); });
    { const u = Object.values(banco.usuarios).find(x => x.usuario === 'fulanonovo'), f = Object.values(banco.rh.funcionarios).find(x => x.login === 'fulanonovo');
      if (!u || u.uid !== 'fulanonovo-novo' || !u.soPonto) falhas.push('[1º acesso] admin não concluiu o usuário: ' + JSON.stringify(u));
      if (!f || f.uid !== 'fulanonovo-novo') falhas.push('[1º acesso] funcionário não ficou ligado: ' + JSON.stringify(f));
      if (banco.convitesPonto.fulanonovo) falhas.push('[1º acesso] convite não foi apagado'); }
    // esqueci a senha: pede → admin autoriza → cria a senha nova → admin conclui (registros antigos continuam no funcionário)
    await cel2.page.goto(`http://localhost:${PORTA}/ponto/`); await cel2.page.evaluate(() => { localStorage.clear(); }); await cel2.page.goto(`http://localhost:${PORTA}/ponto/`); await cel2.page.waitForTimeout(600);
    const r8 = await cel2.page.evaluate(async () => { document.querySelector('#u').value = 'teste'; document.querySelector('#esqueci').click(); await new Promise(r => setTimeout(r, 1500)); return document.querySelector('#e').textContent; });
    if (!(banco.pedidosSenha && banco.pedidosSenha.teste)) falhas.push('[esqueci senha] pedido não gravou: ' + r8);
    const r9 = await adm2.page.evaluate(async () => { await rhCarregar(); await new Promise(r => setTimeout(r, 1200)); RH.aba = 'funcs'; rhDraw();
      const b = document.querySelector('[data-pa-aut="teste"]'); if (!b) return 'pedido não aparece para o admin'; window.confirm = () => true; b.click(); await new Promise(r => setTimeout(r, 1200)); return ''; });
    if (r9) falhas.push('[esqueci senha] ' + r9);
    if (!(banco.convitesPonto.teste && !banco.pedidosSenha.teste)) falhas.push('[esqueci senha] autorizar não liberou');
    await cel2.page.evaluate(() => { localStorage.clear(); });
    const r10 = await criar('teste');
    if (r10) falhas.push('[esqueci senha] ' + r10);
    const r11 = await adm2.page.evaluate(async () => { await rhCarregar(); await new Promise(r => setTimeout(r, 2000)); const f = rhFuncs(true).find(x => x.login === 'teste'); return { uid: f.uid, ant: f.uidsAnt, regs: rhBatidas(rhHoje(), f.id).length }; });
    { const u = Object.values(banco.usuarios).find(x => x.usuario === 'teste');
      if (u.uid !== 'teste-novo' || banco.acl.teste || banco.acl['teste-novo'] !== 'user') falhas.push('[esqueci senha] admin não trocou o login: ' + JSON.stringify({ uid: u.uid, aclVelho: banco.acl.teste, aclNovo: banco.acl['teste-novo'] }));
      if (r11.uid !== 'teste-novo' || !(r11.ant || []).includes('teste') || r11.regs !== 1) falhas.push('[esqueci senha] funcionário perdeu o histórico: ' + JSON.stringify(r11));
      if (!(banco.aclAbas['teste-novo'] || {}).mod34 || !(banco.aclAbas['teste-novo'] || {}).frete) falhas.push('[esqueci senha] abas do usuário não voltaram: ' + JSON.stringify(banco.aclAbas['teste-novo'])); }
    if (cel2.erros.length) falhas.push('[ponto 1º acesso] erro de JavaScript: ' + cel2.erros.join(' | '));
    [adm2, cel].forEach(x => { if (x.erros.length) falhas.push('[ponto celular] erro de JavaScript: ' + x.erros.join(' | ')); });
  }

  // Ocorrências: gestor registra (com print) → só o colaborador recebe aviso e justifica → gestor encerra
  {
    const banco = novoBanco();
    banco.usuarios.u3 = { usuario: 'gerente', nome: 'Gerente', ativo: true, role: 'gestor' };
    banco.usuarios.u4 = { usuario: 'outro', ativo: true, role: 'user' };
    const ges = await sessao(browser, 'gerente', 'gestor', null, banco);
    const r1 = await ges.page.evaluate(async () => {
      irParaModulo('mod32'); await new Promise(r => setTimeout(r, 900));
      if (!document.querySelector('#ocr_para')) return 'formulário não abriu';
      document.querySelector('#ocr_para').value = 'teste'; document.querySelector('#ocr_area').value = 'bling';
      document.querySelector('#ocr_tit').value = 'Pedido sem frete'; document.querySelector('#ocr_desc').value = 'Lançou o pedido 123 no Bling sem o valor do frete.';
      const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 20, 20);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      await ocrAddFotos([new File([blob], 'print.png', { type: 'image/png' })]);
      await ocrEnviar();
      return OCR.msgTipo === 'ok' ? '' : 'não enviou: ' + OCR.msg;
    });
    if (r1) falhas.push('[gestor] ocorrência: ' + r1);
    const col2 = await sessao(browser, 'teste', 'user', ['frete'], banco);
    const r2 = await col2.page.evaluate(async () => {
      await new Promise(r => setTimeout(r, 4500));
      if (!document.querySelector('#ocrToast')) return 'colaborador não recebeu o aviso';
      document.querySelector('#ocrToast .rpp-toast-v').click(); await new Promise(r => setTimeout(r, 900));
      if (!document.querySelector('.ocr-fotos img')) return 'imagem não aparece para o colaborador';
      const ta = document.querySelector('#ocr_just'); if (!ta) return 'campo de justificativa não apareceu';
      ta.value = 'Esqueci de conferir o frete, vou revisar antes de salvar.'; document.querySelector('#ocrJust').click();
      await new Promise(r => setTimeout(r, 900));
      return OCR.lista[0].status === 'just' ? '' : 'justificativa não gravou';
    });
    if (r2) falhas.push('[colaborador] ocorrência: ' + r2);
    const outro = await sessao(browser, 'outro', 'user', ['frete'], banco);
    const r3 = await outro.page.evaluate(async () => { await new Promise(r => setTimeout(r, 4500)); irParaModulo('mod32'); await new Promise(r => setTimeout(r, 900));
      return document.querySelector('#ocrToast') || document.querySelector('.rpp-li[data-k]') ? 'outro colaborador está vendo a ocorrência' : ''; });
    if (r3) falhas.push('[outro] ' + r3);
    const r4 = await ges.page.evaluate(async () => {
      await ocrCarregar(); OCR.aba = 'enviadas'; OCR.filtro = 'just'; OCR.sel = OCR.lista[0].k; ocrDraw(); await new Promise(r => setTimeout(r, 300));
      const b = document.querySelector('#ocrFim'); if (!b) return 'botão encerrar não apareceu';
      document.querySelector('#ocr_obs').value = 'Ok, atenção daqui pra frente.'; b.click(); await new Promise(r => setTimeout(r, 900));
      return OCR.lista[0].status === 'fim' ? '' : 'não encerrou';
    });
    if (r4) falhas.push('[gestor] encerrar: ' + r4);
    [ges, col2, outro].forEach(s => { if (s.erros.length) falhas.push('[ocorrências] erro de JavaScript: ' + s.erros.join(' | ')); });
  }
} catch (e) {
  falhas.push('Teste quebrou: ' + (e && e.message || e));
} finally {
  await browser.close();
  srv.close();
}

if (falhas.length) {
  console.log('❌ TESTE FALHOU:\n- ' + falhas.join('\n- '));
  process.exit(1);
}
console.log('✅ Teste de fumaça ok: todas as abas abriram sem erro (admin e colaborador).');
