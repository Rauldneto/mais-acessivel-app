// Teste do ✅ Check Proposta quando o Bling recusa o cadastro do cliente (chamados #14, #15 e #17).
// Roda o content.js da extensão com Bling e Firebase SIMULADOS (não lê nem grava nada de verdade).
// Uso:  node testes/check-cadastro.mjs [pasta da extensão]   (sem pasta: extensao-vendas e, se existir, extensao-vendas-teste)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const RAIZ = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const pastas = process.argv[2] ? [process.argv[2]] : ['extensao-vendas', 'extensao-vendas-teste'].filter(p => fs.existsSync(path.join(RAIZ, p)));
const COMPLETO = '/Api/v3/contatos/123', FICHA = '/Api/v3/contatos/listagem/123';
const cad = { id: 123, nome: 'CLIENTE TESTE', cpf_cnpj: '04.451.758/0001-05', celular: '(62) 98888-7777', fone: '', email: 'a@b.com' };
const ficha = { ...cad, cnpj: cad.cpf_cnpj }; delete ficha.cpf_cnpj;
const selo = { ts: Date.now(), u: 'Luis' };

async function check(pasta, rotas, confirmado) {
  const campos = { idContato: '123', contato: 'CLIENTE TESTE', numeroProposta: '1' };
  const el = n => (n in campos ? { value: campos[n], options: [], selectedIndex: -1 } : null);
  const nome = s => (String(s).match(/name="?([^"\]]+)/) || [])[1];
  const nada = () => {};
  const ctx = {
    console, URL, setInterval: nada, clearInterval: nada, clearTimeout: nada, setTimeout: f => { queueMicrotask(f); },
    location: { pathname: '/orcamentos.php', hash: '#edit/1', href: 'https://www.bling.com.br/orcamentos.php#edit/1' },
    document: { querySelector: s => el(nome(s)), querySelectorAll: s => (el(nome(s)) ? [el(nome(s))] : []), getElementById: el, addEventListener: nada, body: { innerText: '' } },
    chrome: { runtime: { onMessage: { addListener: nada }, getManifest: () => ({}), sendMessage: nada }, storage: { local: { get: (k, f) => f({}), set: nada }, onChanged: { addListener: nada } } },
    fetch: async url => {
      const p = String(url), r = p in rotas ? rotas[p] : /cadastroConfirmado\/123\.json/.test(p) ? (confirmado ? selo : null) : /firebase/.test(p) ? null : 404;
      return typeof r === 'number' ? { ok: false, status: r, json: async () => ({}) } : { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(r)) };
    }
  };
  ctx.window = ctx.self = ctx.globalThis = ctx; ctx.addEventListener = nada;
  vm.createContext(ctx);
  const marca = 'window.__maContentLoaded = true;', js = fs.readFileSync(path.resolve(RAIZ, pasta, 'content.js'), 'utf8');
  if (!js.includes(marca)) throw new Error('content.js mudou o começo; ajuste este teste');
  vm.runInContext(js.replace(marca, marca + ' window.checarProposta = checarProposta;'), ctx);
  return (await ctx.checarProposta()).itens.filter(i => i.grupo === 'Cliente');
}

let falhas = 0;
for (const pasta of pastas) {
  const casos = [
    ['Bling normal: pergunta aparece', { [COMPLETO]: { data: cad } }, false, L => L[0].status === 'ok' && L[1].status === 'erro' && L[1].cad.id === '123'],
    ['HTTP 400, abre pela ficha: pergunta aparece e não acusa falta de CNPJ', { [COMPLETO]: 400, [FICHA]: { data: ficha } }, false, L => L[0].status === 'ok' && L[1].status === 'erro' && !!L[1].cad],
    ['HTTP 400, abre pela ficha, já confirmado: tudo certo', { [COMPLETO]: 400, [FICHA]: { data: ficha } }, true, L => L.length === 2 && L.every(i => i.status === 'ok')],
    ['Ficha sem CNPJ: continua acusando', { [COMPLETO]: 400, [FICHA]: { data: { ...ficha, cnpj: '' } } }, true, L => L[0].status === 'erro' && /CPF\/CNPJ/.test(L[0].msg)],
    ['Os dois falham, não confirmado: erro (não dá PROPOSTA COMPLETA)', { [COMPLETO]: 400, [FICHA]: 400 }, false, L => L.length === 1 && L[0].status === 'erro' && /HTTP 400/.test(L[0].msg)],
    ['Os dois falham, já confirmado: só aviso', { [COMPLETO]: 400, [FICHA]: 400 }, true, L => L.length === 1 && L[0].status === 'aviso']
  ];
  for (const [nome, rotas, conf, ok] of casos) {
    let L, bom = false;
    try { L = await check(pasta, rotas, conf); bom = !!ok(L); } catch (e) { L = e.stack; }
    if (!bom) falhas++;
    console.log((bom ? '✅ ' : '❌ ') + pasta + ' · ' + nome + (bom ? '' : '\n   ' + (typeof L === 'string' ? L : JSON.stringify(L))));
  }
}
process.exit(falhas ? 1 : 0);
