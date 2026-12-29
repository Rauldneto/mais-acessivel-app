if (!window.__maContentLoaded) {
window.__maContentLoaded = true;
// content.js — lê os campos da proposta do Bling e responde ao popup.
// v1.3: sem botões flutuantes; tudo acontece pelo popup da extensão.

function fld(n) {
  var e = document.querySelector('[name="' + n + '"]');
  return e ? (e.value || '').trim() : '';
}

function textoSelect(n) {
  var e = document.querySelector('[name="' + n + '"]');
  if (!e || !e.options || e.selectedIndex < 0) return '';
  return (e.options[e.selectedIndex].text || '').trim();
}

function numX(s) { if (typeof s === 'number') return s; var t = String(s || '').trim(); return /^-?\d+(\.\d+)?$/.test(t) ? parseFloat(t) : numBR(t); } // aceita 2636.00 e 2.636,00
function numBR(s) {
  return parseFloat(String(s || '').replace(/\./g, '').replace(',', '.')) || 0;
}

function telaDeProposta() {
  var url = window.location.href;
  return url.indexOf('orcamentos.php') !== -1 && /#(edit|add)/.test(url);
}

function coletarDados() {
  var url = window.location.href;
  var num = fld('numeroProposta');
  var mUrl = url.match(/[#\/](\d{10,})/);
  var idProposta = mUrl ? mUrl[1] : '';

  var dados = {
    emBling: url.includes('bling.com.br'),
    emProposta: telaDeProposta() && !!(num || idProposta),
    numeroProposta: num,
    idProposta: idProposta,
    nomeVendedor: fld('nomeVendedor'),
    nomeContato: fld('contato'),
    pesoBruto: fld('pesoBruto'),
    totalOrcamento: fld('totalOrcamento'),
    qtdVolumes: fld('qtdVolumes'),
    campoTotalQtds: fld('campoTotalQtds'),
    frete_modalidade: fld('frete_modalidade'),
    idContato: fld('idContato'),
    etiqueta_cep: fld('etiqueta_cep'),
    etiqueta_endereco: fld('etiqueta_endereco'),
    etiqueta_numero: fld('etiqueta_numero'),
    etiqueta_complemento: fld('etiqueta_complemento'),
    etiqueta_bairro: fld('etiqueta_bairro'),
    etiqueta_municipio: fld('etiqueta_municipio'),
    etiqueta_uf: fld('etiqueta_uf'),
    itens: []
  };

  var prods = document.querySelectorAll('[name="itens[produto][]"]');
  var qtds  = document.querySelectorAll('[name="itens[quantidade][]"]');
  var cods  = document.querySelectorAll('[name="itens[codigo][]"]');
  var pus   = document.querySelectorAll('[name="itens[precounitario][]"]');
  prods.forEach(function(el, i) {
    dados.itens.push({
      produto: { descricao: el.value },
      quantidade: qtds[i] ? parseFloat(qtds[i].value) || 1 : 1,
      codigo: cods[i] ? cods[i].value : '',
      precoUnitario: pus[i] ? pus[i].value : ''
    });
  });

  return dados;
}

// ====================== CHECK PROPOSTA ======================
// Regras do checklist da Mais Acessível. Para mudar uma regra, mexa aqui.
var REGRAS = {
  lojaEsperada: 'mais acessivel',
  validadeDias: 5,
  formaPix: 'pix - venda',           // forma obrigatória quando a condição é 0 ou PIX
  formaPixExcecao: 'pix - bling conta' // só se a diretoria estiver ausente
};

// Boleto: a única forma aceita é "BOLETO BLING-CONTA" (qualquer outro boleto é erro)
function chaveForma(t) { return norm(t).replace(/[^a-z0-9]/g, ''); }
function boletoErrado(nome) { var k = chaveForma(nome); return k.indexOf('boleto') !== -1 && k !== 'boletoblingconta'; }
var FORMAS_NOME = null;
async function carregarFormas() {
  if (FORMAS_NOME) return FORMAS_NOME;
  try { var l = await finListas(); FORMAS_NOME = {}; (l.formas || []).forEach(function(o) { FORMAS_NOME[o.id] = o.nome; }); } catch (e) { FORMAS_NOME = {}; }
  return FORMAS_NOME;
}
function norm(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

// status: 'ok' | 'erro' (bloqueia) | 'aviso' (só alerta)
function item(grupo, campo, status, msg) {
  return { grupo: grupo, campo: campo, status: status, msg: msg || '' };
}

// Regra do frete (tabela da diretoria). Qualquer combinação fora dela = erro.
//  Cortesia               + CIF + frete = 0
//  Transp. Mais Acessivel + CIF + frete > 0   (v2.1.6: o nome certo é "Transp. Mais Acessivel", escolhido na lista)
//  Transportadora (coleta)+ CIF + frete > 0
//  FOB - Retirada na loja + FOB + frete = 0
//  Transportadora (coleta)+ FOB + frete = 0
function regraFrete(transp, mod, frete) {
  var t = norm(transp);
  var nome = /cortesia/.test(t) ? 'cortesia' : /retir/.test(t) ? 'retirada' : /mais acessivel/.test(t) ? 'mais' : 'transp';
  var rot = { cortesia: 'Cortesia', retirada: 'Retirada na loja', mais: 'Transp. Mais Acessivel', transp: 'Transportadora' }[nome];
  if (vazio(transp)) return { ok: false, msg: 'Informe o transportador: Cortesia, Transp. Mais Acessivel, FOB - Retirada na loja ou a transportadora que vai coletar' };
  if (nome === 'mais' && !/^transp/.test(t)) return { ok: false, copiar: 'Transp. Mais Acessivel', msg: 'Transportador "' + transp.trim() + '" está errado. O padrão é "Transp. Mais Acessivel": copie no botão abaixo, cole no campo Transportador e escolha na lista.' };
  if (mod !== 'R' && mod !== 'D') return { ok: false, msg: 'Frete por conta: use CIF ou FOB' };
  if (nome === 'transp' && !t.replace(/\b(cif|fob|frete|por conta|do|da|de)\b/g, '').replace(/[^a-z0-9]/g, ''))
    return { ok: false, msg: 'Transportador "' + transp.trim() + '" não é um nome: informe a transportadora que vai coletar (ou Cortesia / Transp. Mais Acessivel / FOB - Retirada na loja)' };
  var cif = mod === 'R', valor = frete > 0;
  if (nome === 'cortesia') {
    if (!cif) return { ok: false, msg: 'Cortesia: o frete deve ser CIF' };
    if (valor) return { ok: false, msg: 'Cortesia: o valor do frete deve ser R$ 0,00' };
  } else if (nome === 'retirada') {
    if (cif) return { ok: false, msg: 'Retirada na loja: o frete deve ser FOB' };
    if (valor) return { ok: false, msg: 'Retirada na loja: o valor do frete deve ser R$ 0,00' };
  } else if (cif && !valor) {
    return { ok: false, msg: rot + ' com frete CIF: informe o valor do frete (maior que 0)' };
  } else if (!cif && nome === 'mais') {
    return { ok: false, msg: 'Transp. Mais Acessivel entregando: o frete deve ser CIF com valor' };
  } else if (!cif && valor) {
    return { ok: false, msg: 'Frete FOB: o valor do frete deve ser R$ 0,00 (o cliente paga a transportadora)' };
  }
  return { ok: true, msg: rot + ' · ' + (cif ? 'CIF' : 'FOB') + ' · R$ ' + frete.toFixed(2).replace('.', ',') };
}

// "Endereço de entrega diferente da cobrança" marcado: frete > 0 => CIF; frete = 0 => FOB (Cortesia é exceção).
function regraEntrega(mod, frete, transp) {
  // Cortesia é exceção: vale a regra da Cortesia (CIF + R$ 0,00), conferida em regraFrete
  if (/cortesia/.test(norm(transp))) return { ok: true, msg: 'Cortesia (exceção) · CIF · R$ 0,00' };
  if (frete > 0) return mod === 'R' ? { ok: true, msg: 'CIF · R$ ' + frete.toFixed(2).replace('.', ',') }
    : { ok: false, msg: 'Entrega em outro endereço com valor de frete: o frete deve ser CIF' };
  return mod === 'D' ? { ok: true, msg: 'FOB · frete R$ 0,00' }
    : { ok: false, msg: 'Entrega em outro endereço com frete zerado: o frete deve ser FOB' };
}

function vazio(v) { return !v || !String(v).trim(); }

// Aguarda o Bling terminar de carregar a proposta (evita checar com campos ainda vazios)
async function aguardarFormulario() {
  var ultimo = '';
  for (var t = 0; t < 16; t++) {
    var pronto = fld('numeroProposta') && fld('idContato') &&
      document.querySelectorAll('[name="parcelas[nroDias][]"]').length > 0;
    var assinatura = [fld('numeroProposta'), fld('idContato'), fld('idVendedor'), fld('validade'),
      fld('transportador'), fld('qtdVolumes'), fld('observacaoInterna').length,
      document.querySelectorAll('[name="parcelas[nroDias][]"]').length].join('|');
    if (pronto && assinatura === ultimo) return true; // estável por 2 leituras seguidas
    ultimo = assinatura;
    await new Promise(function(res) { setTimeout(res, 400); });
  }
  return false;
}

// ====================== CAMPANHA: CADASTRO CONFIRMADO (v2.6.9) ======================
// Cada cliente é perguntado UMA vez: "o cadastro (telefone/e-mail) está atualizado?".
// Quem responde fica registrado como RESPONSÁVEL pelos dados (selo em cadastroConfirmado/{idContato}).
// O mesmo cliente não é cobrado 2x: vale o ID do contato e também o CPF/CNPJ (cadastroConfirmadoDoc/{doc} -> idContato),
// assim um cadastro duplicado da mesma empresa não pergunta de novo.
var CAD_NO = 'cadastroConfirmado', CAD_DOC = 'cadastroConfirmadoDoc';
function cadDig(s) { var d = String(s || '').replace(/\D/g, ''); if (d.length === 13 && d.indexOf('55') === 0) d = d.slice(2); if (d.length === 12 && d.indexOf('0') === 0) d = d.slice(1); return d; }
function cadFmt(s) { var d = cadDig(s); if (d.length === 11) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7); if (d.length === 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6); return String(s || '').trim(); }
function cadDoc(s) { var d = String(s || '').replace(/\D/g, ''); return (d.length === 11 || d.length === 14) ? d : ''; }
function cadEmails(s) { return String(s || '').split(/[;,\s]+/).map(function(x) { return x.trim(); }).filter(Boolean); }
// Só para a CORREÇÃO (dados novos digitados). Confirmar "está atualizado" não tem validação.
function cadValidar(cel, fone, email) {
  var p = [], c = cadDig(cel), f = cadDig(fone), ems = cadEmails(email);
  if (!c && !f && !ems.length) p.push('Preencha pelo menos um telefone ou e-mail');
  if (c && c.length < 10) p.push('Celular incompleto (falta o DDD?)');
  if (f && f.length < 10) p.push('Telefone incompleto (falta o DDD?)');
  ems.forEach(function(e) { if (!/^[^@]+@[^@]+\.[a-z]{2,}$/i.test(e)) p.push('E-mail "' + e + '" incompleto'); });
  return p;
}
async function cadGet(path) {
  try { var x = await fetch(FB_DB + '/' + path + '.json'); if (!x.ok) return { falha: 'HTTP ' + x.status }; return { v: await x.json() }; }
  catch (e) { return { falha: 'sem conexão' }; }
}
async function cadSelo(idContato, doc) {
  var r = await cadGet(CAD_NO + '/' + encodeURIComponent(idContato));
  if (r.falha) return { falha: r.falha };
  if (r.v && r.v.ts) return { selo: r.v };
  doc = cadDoc(doc);
  if (doc) { // outro cadastro com o mesmo CPF/CNPJ já foi confirmado?
    var d = await cadGet(CAD_DOC + '/' + doc);
    if (d.v) { var s = await cadGet(CAD_NO + '/' + encodeURIComponent(d.v)); if (s.v && s.v.ts) return { selo: s.v, porDoc: true }; }
  }
  return { selo: null };
}
var _cadMapa = null, _cadDocs = null, _cadMapaTs = 0;
async function cadMapa() { // quem já confirmou (IDs e CPF/CNPJ), para a conferência em lote do app
  if (_cadMapa && Date.now() - _cadMapaTs < 120000) return _cadMapa;
  try {
    var x = await fetch(FB_DB + '/' + CAD_NO + '.json?shallow=true'), y = await fetch(FB_DB + '/' + CAD_DOC + '.json?shallow=true');
    if (x.ok) { _cadMapa = (await x.json()) || {}; _cadDocs = y.ok ? ((await y.json()) || {}) : {}; _cadMapaTs = Date.now(); }
  } catch (e) {}
  return _cadMapa;
}
function cadOkLote(c) {
  if (!_cadMapa || !c) return true; // sem dados: não acusa
  if (_cadMapa[String(c.id)]) return true;
  var doc = cadDoc(c.cnpj || c.cpf_cnpj || c.numeroDocumento);
  return !!(doc && _cadDocs && _cadDocs[doc]);
}
// req.corrigir = false: só registra "está atualizado" (responsável = quem confirmou).
// req.corrigir = true : grava os dados novos no Bling e registra.
async function cadConfirmar(req) {
  var id = String(req.id || '').replace(/\D/g, '');
  if (!id) return { ok: false, erro: 'Cliente sem ID' };
  var H = { Accept: 'application/json', 'Content-Type': 'application/json' };
  var g = await fetch('/Api/v3/contatos/listagem/' + id, { credentials: 'include', headers: H });
  if (g.status === 401 || g.status === 403) return { ok: false, erro: 'Sessão do Bling expirada. Entre de novo no Bling.' };
  var a = g.ok ? ((await g.json()) || {}).data : null;
  if (!a || !(a.id || a.nome)) return { ok: false, erro: 'Não consegui abrir o cadastro no Bling (' + g.status + ')' };
  var antes = { celular: String(a.celular || '').trim(), fone: String(a.fone || '').trim(), email: String(a.email || '').trim() };
  var novo = antes, mudou = false;
  if (req.corrigir) {
    var prob = cadValidar(req.celular, req.fone, req.email);
    if (prob.length) return { ok: false, erro: prob.join(' • ') };
    novo = { celular: cadDig(req.celular) ? cadFmt(req.celular) : '', fone: cadDig(req.fone) ? cadFmt(req.fone) : '', email: cadEmails(req.email).join('; ') };
    mudou = cadDig(novo.celular) !== cadDig(antes.celular) || cadDig(novo.fone) !== cadDig(antes.fone) || novo.email.toLowerCase() !== cadEmails(antes.email).join('; ').toLowerCase();
  }
  if (mudou) {
    var b = JSON.parse(JSON.stringify(a));
    b.celular = novo.celular; b.fone = novo.fone; b.email = novo.email;
    if (!String(a.email_nfe || '').trim() || String(a.email_nfe).trim().toLowerCase() === antes.email.toLowerCase()) b.email_nfe = novo.email;
    var lim = numBR(a.limiteCredito);
    var tentativas = lim > 0 ? [a.limiteCredito, lim] : [null]; // o Bling recusa "0,00"; vazio = sem limite
    var r = null, j = null;
    for (var i = 0; i < tentativas.length; i++) {
      b.limiteCredito = tentativas[i];
      r = await fetch('/Api/v3/contatos/' + id, { method: 'PUT', credentials: 'include', headers: H, body: JSON.stringify(b) });
      if (r.ok) break;
      j = await r.json().catch(function() { return null; });
      if (!(((j && j.error && j.error.fields) || []).some(function(f) { return f.element === 'limiteCredito'; }))) break;
    }
    if (!r.ok) {
      var f = j && j.error && j.error.fields;
      return { ok: false, erro: 'O Bling não aceitou a alteração: ' + (f && f.length ? f.map(function(x) { return x.msg; }).join('; ') : ((j && j.error && (j.error.description || j.error.message)) || ('HTTP ' + r.status))) + '. Corrija direto no cadastro do Bling.' };
    }
    var d = ((await (await fetch('/Api/v3/contatos/listagem/' + id, { credentials: 'include', headers: H })).json()) || {}).data || {};
    if (cadDig(d.celular) !== cadDig(novo.celular) || cadDig(d.fone) !== cadDig(novo.fone)) return { ok: false, erro: 'O Bling não gravou os novos dados. Corrija direto no cadastro do Bling.' };
    if (numBR(d.limiteCredito) !== lim) { var b2 = JSON.parse(JSON.stringify(d)); b2.limiteCredito = lim > 0 ? a.limiteCredito : null; await fetch('/Api/v3/contatos/' + id, { method: 'PUT', credentials: 'include', headers: H, body: JSON.stringify(b2) }).catch(function() {}); }
  }
  var u = await usuarioBling();
  var st = await new Promise(function(ok) { try { chrome.storage.local.get(['appUsuario'], function(o) { void chrome.runtime.lastError; ok(o || {}); }); } catch (e) { ok({}); } });
  var doc = cadDoc(a.cnpj || a.cpf_cnpj);
  var selo = {
    ts: Date.now(), u: st.appUsuario || (u.nome || u.login || '').trim(), ub: (u.nome || u.login || '').trim(),
    cli: a.nome || req.nome || '', doc: doc, celular: novo.celular, fone: novo.fone, email: novo.email, alterou: mudou,
    prop: String(req.numero || fld('numeroProposta') || '')
  };
  if (mudou) selo.antes = antes;
  var w = await fetch(FB_DB + '/' + CAD_NO + '/' + id + '.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selo) }).catch(function() { return null; });
  if (!w || !w.ok) return { ok: false, erro: (mudou ? 'Dados gravados no Bling, mas ' : '') + 'não consegui registrar a confirmação (abra o app neste computador e entre com seu login, depois tente de novo)' };
  if (doc) await fetch(FB_DB + '/' + CAD_DOC + '/' + doc + '.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(id) }).catch(function() {});
  if (_cadMapa) _cadMapa[id] = true; if (_cadDocs && doc) _cadDocs[doc] = id;
  return { ok: true, alterou: mudou, responsavel: selo.u };
}

// ====================== 🏢 DADOS PARA A BARUC (v3.0.0: botão próprio, antes de montar a cotação) ======================
function montaBaruc(c, nomeContato) {
  c = c || {};
  var docB = String(c.cpf_cnpj || c.cnpj || '').replace(/\D/g, '');
  return {
    razao: c.nome || nomeContato || '', fantasia: c.fantasia || '',
    doc: docB.length === 14 ? docB.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : docB.length === 11 ? docB.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : (c.cpf_cnpj || c.cnpj || ''),
    tipoDoc: docB.length === 11 ? 'CPF' : 'CNPJ',
    celular: String(c.celular || '').trim(), fone: String(c.fone || '').trim(),
    email: String(c.email || '').split(/[;,\s]+/).filter(Boolean).join('; '),
    contato: fld('contato_ac') || ((c.contatosPessoa || [])[0] || {}).nome || String(c.informacoesContato || (typeof c.contatos === 'string' ? c.contatos : '') || '').trim(),
    vendedor: fld('nomeVendedor') || (typeof c.nomeVendedor === 'string' ? c.nomeVendedor : '') || '', numero: fld('numeroProposta')
  };
}
// v3.0.9: também na tela Clientes e Fornecedores (contatos.php) — cadastro aberto (#edit/ID) ou UM marcado (☑) na lista
function contatoDaTela() {
  var m = location.hash.match(/#edit\/(\d+)/);
  if (m) return { id: m[1] };
  var marcados = Array.from(document.querySelectorAll('input[type=checkbox][name^="marcadodatatable"]')).filter(function(e) { return e.checked && /^\d+$/.test(e.value); });
  if (!marcados.length) return { erro: 'Abra um cadastro ou marque (☑) um cliente na lista.' };
  if (marcados.length > 1) return { erro: 'Marque só UM cliente na lista (estão marcados ' + marcados.length + ').' };
  return { id: marcados[0].value };
}
async function dadosBaruc(req) {
  var idContato = fld('idContato'), nomeContato = fld('contato');
  if (req && req.doContato) { var ct = contatoDaTela(); if (ct.erro) return { ok: false, erro: ct.erro }; idContato = ct.id; nomeContato = (document.querySelector('[name="nome"]') || {}).value || ''; }
  if (vazio(idContato) || idContato === '0') return { ok: false, erro: 'Escolha o cliente na proposta primeiro (selecione da lista, não digite só o nome).' };
  var H = { Accept: 'application/json' }, c = null, falha = '';
  // 1º o cadastro completo; se o Bling recusar (ex.: HTTP 400), tenta a ficha da tela de edição
  for (var u of ['/Api/v3/contatos/' + idContato, '/Api/v3/contatos/listagem/' + idContato]) {
    try {
      var x = await fetch(u, { credentials: 'include', headers: H });
      if (!x.ok) { falha = 'HTTP ' + x.status; continue; }
      var d = ((await x.json()) || {}).data;
      if (d && (d.id || d.nome)) { c = d; break; }
      falha = 'resposta sem cadastro';
    } catch (e) { falha = 'sem conexão'; }
  }
  // v3.0.6: se o Bling não achou pelo número (cadastro recém-criado / ainda salvando), procura o cliente pelo NOME
  if (!c && nomeContato) {
    try {
      var sx = await fetch('/Api/v3/contatos/listagem?pagina=1&pesquisa=' + encodeURIComponent(nomeContato), { credentials: 'include', headers: H });
      var lst = sx.ok ? (((await sx.json()) || {}).data || []) : [];
      var alvo = (Array.isArray(lst) ? lst : []).filter(function(x) { return norm(x.nome) === norm(nomeContato); });
      if (alvo.length === 1) {
        var y = await fetch('/Api/v3/contatos/listagem/' + alvo[0].id, { credentials: 'include', headers: H });
        var dy = y.ok ? ((await y.json()) || {}).data : null;
        c = (dy && (dy.id || dy.nome)) ? dy : alvo[0]; // a busca já traz cnpj, fone, celular e e-mail
      } else if (alvo.length > 1) falha = 'há ' + alvo.length + ' cadastros com esse nome';
    } catch (e) {}
  }
  if (!c) return { ok: false, semCadastro: true, erro: 'O Bling ainda não devolveu o cadastro deste cliente (' + falha + '). Se o cliente acabou de ser cadastrado, salve o cadastro/proposta e clique em 🔄 Tentar de novo.' };
  return { ok: true, baruc: montaBaruc(c, nomeContato), falha: '' };
}

// ====================== 📌 CHECK PENDENTE FIXO NO TOPO (v3.0.0) ======================
// Check com erro fica minimizado e destacado no topo da página da proposta até o colaborador corrigir
// e conferir de novo. Só some quando o check der 100%.
var CKP_KEY = 'ckPendentes';
function ckpLer() { return new Promise(function(ok) { try { chrome.storage.local.get([CKP_KEY], function(o) { void chrome.runtime.lastError; ok((o && o[CKP_KEY]) || {}); }); } catch (e) { ok({}); } }); }
function ckpGravar(m) { try { chrome.storage.local.set({ [CKP_KEY]: m }); } catch (e) {} }
async function ckpAtualizar(res) {
  if (!res || !res.numeroProposta) return;
  var m = await ckpLer(), n = String(res.numeroProposta);
  Object.keys(m).forEach(function(k) { if (Date.now() - (m[k].ts || 0) > 15 * 864e5) delete m[k]; }); // limpa antigos
  if (res.erros > 0) {
    m[n] = { numero: n, ts: Date.now(), erros: (res.itens || []).filter(function(i) { return i.status === 'erro'; })
      .map(function(i) { return { campo: i.campo, msg: i.msg, copiar: i.copiar || '', cad: !!i.cad }; }) };
    ckpGravar(m); ckpDesenhar(m[n], false);
  } else {
    var tinha = !!m[n]; delete m[n]; ckpGravar(m);
    if (tinha || document.getElementById('maCkPend')) ckpDesenhar(null, true);
  }
}
var _ckpAberto = false;
function ckpEsc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function(c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function ckpDesenhar(p, okAgora) {
  var el = document.getElementById('maCkPend');
  if (!p && !okAgora) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('div'); el.id = 'maCkPend';
    el.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483646;width:min(560px,94vw);font:13px/1.4 Arial,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.35);border-radius:10px;overflow:hidden';
    document.body.appendChild(el);
  }
  if (okAgora) {
    el.innerHTML = '<div style="background:#15803d;color:#fff;padding:10px 14px;font-weight:700">✅ Proposta completa — check 100%. Pode enviar ao cliente.</div>';
    setTimeout(function() { var e = document.getElementById('maCkPend'); if (e && e.textContent.indexOf('100%') > -1) e.remove(); }, 4000);
    return;
  }
  var n = p.erros.length;
  var lista = p.erros.map(function(e, i) {
    return '<div style="padding:8px 12px;border-top:1px solid #fecaca;background:#fff;color:#1f2937"><b style="color:#b91c1c">❌ ' + ckpEsc(e.campo) + '</b>' +
      (e.msg ? '<div style="font-size:12px;color:#4b5563">' + ckpEsc(e.msg) + '</div>' : '') +
      (e.cad ? '<div style="font-size:11.5px;color:#92400e;margin-top:2px">Responda pela extensão: ✅ Check Proposta.</div>' : '') +
      (e.copiar ? '<button data-ckcopiar="' + i + '" style="margin-top:5px;padding:5px 10px;border:1px solid #2563eb;border-radius:6px;background:#eff6ff;color:#1d4ed8;font-weight:700;font-size:12px;cursor:pointer">📋 Copiar "' + ckpEsc(e.copiar) + '"</button>' : '') +
      '</div>';
  }).join('');
  el.innerHTML =
    '<div id="maCkTopo" style="background:#b91c1c;color:#fff;padding:9px 14px;display:flex;align-items:center;gap:10px;cursor:pointer">' +
      '<span style="font-size:16px">⚠️</span><div style="flex:1"><b>Proposta Nº ' + ckpEsc(p.numero) + ': falta' + (n > 1 ? 'm ' : ' ') + n + ' ' + (n > 1 ? 'itens' : 'item') + ' no check</b>' +
      '<div style="font-size:11.5px;opacity:.9">Corrija, salve e confira de novo. Este aviso só some com o check 100%.</div></div>' +
      '<span style="font-weight:700">' + (_ckpAberto ? '▴ minimizar' : '▾ ver') + '</span></div>' +
    (_ckpAberto ? '<div style="max-height:55vh;overflow:auto">' + lista + '</div>' +
      '<div style="background:#fff;padding:8px 12px;border-top:1px solid #fecaca"><button id="maCkRe" style="width:100%;padding:8px;border:none;border-radius:6px;background:#1d4ed8;color:#fff;font-weight:700;cursor:pointer">🔄 Conferir de novo</button></div>' : '');
  el.querySelector('#maCkTopo').onclick = function() { _ckpAberto = !_ckpAberto; ckpDesenhar(p, false); };
  el.querySelectorAll('[data-ckcopiar]').forEach(function(b) {
    b.onclick = function() { var tx = p.erros[+b.getAttribute('data-ckcopiar')].copiar; navigator.clipboard.writeText(tx).then(function() { b.textContent = '✅ Copiado! Cole no campo'; }).catch(function() { b.textContent = '⚠️ Não consegui copiar'; }); };
  });
  var re = el.querySelector('#maCkRe');
  if (re) re.onclick = function() {
    re.disabled = true; re.textContent = '⏳ Conferindo...';
    checarProposta().then(function(r) { registrarCheck(r); return ckpAtualizar(r); }).catch(function() { re.disabled = false; re.textContent = '⚠️ Falhou — tente de novo'; });
  };
}
// mostra de novo o aviso quando a proposta pendente for aberta (o Bling troca de tela sem recarregar)
setInterval(async function() {
  if (!/orcamentos\.php/.test(location.pathname)) { ckpDesenhar(null, false); return; }
  var n = fld('numeroProposta'), el = document.getElementById('maCkPend');
  if (!n || !/#(edit|add)/.test(location.hash)) { if (el && el.textContent.indexOf('100%') === -1) el.remove(); return; }
  var m = await ckpLer();
  if (m[n]) { if (!el || el.textContent.indexOf('Nº ' + n + ':') === -1) ckpDesenhar(m[n], false); }
  else if (el && el.textContent.indexOf('100%') === -1) el.remove();
}, 2000);

async function checarProposta() {
  await aguardarFormulario();
  var r = [];

  // ---------- Cliente ----------
  var idContato = fld('idContato');
  var nomeContato = fld('contato');
  if (vazio(idContato) || idContato === '0') {
    r.push(item('Cliente', 'Cliente', 'erro', 'Selecione um cliente cadastrado (não digite só o nome)'));
  } else {
    var c = null, falhaApi = '';
    // Chamado #17: se o Bling recusar o cadastro completo (ex.: HTTP 400), tenta a ficha da tela de edição (igual aos dados da Baruc)
    for (var urlCad of ['/Api/v3/contatos/' + idContato, '/Api/v3/contatos/listagem/' + idContato]) {
      try {
        var x = await fetch(urlCad, { credentials: 'include', headers: { Accept: 'application/json' } });
        if (!x.ok) { falhaApi = 'HTTP ' + x.status; continue; }
        var resp = await x.json();
        var d = resp && resp.data;
        // só aceita se for realmente um cadastro (evita ler resposta de erro como cliente sem dados)
        if (d && (d.id || d.nome)) { c = d; break; }
        falhaApi = 'resposta sem cadastro';
      } catch (e) { falhaApi = 'sem conexão'; }
    }
    if (c && vazio(c.cpf_cnpj)) c.cpf_cnpj = c.cnpj || c.numeroDocumento || ''; // a ficha de edição pode trazer o documento com outro nome
    if (!c) {
      // Sem abrir o cadastro não dá para perguntar se está atualizado: só passa se o cliente já foi confirmado antes
      // (senão o Check dava "PROPOSTA COMPLETA" e o app continuava cobrando "Cadastro não confirmado")
      var slF = await cadSelo(idContato, '');
      r.push(slF.selo
        ? item('Cliente', 'Cadastro do cliente', 'aviso', 'Não consegui abrir o cadastro no Bling (' + falhaApi + '), mas ele já foi confirmado por ' + (slF.selo.u || '?') + '. Confira telefone, e-mail e CPF/CNPJ manualmente')
        : item('Cliente', 'Cadastro do cliente', 'erro', 'O Bling não abriu o cadastro (' + falhaApi + ') e o telefone/e-mail ainda não foram confirmados. Recarregue a página (F5) e clique em Conferir de novo'));
    } else {
      var faltas = [];
      if (vazio(c.cpf_cnpj)) faltas.push('CPF/CNPJ');
      if (vazio(c.fone) && vazio(c.celular)) faltas.push('telefone');
      if (vazio(c.email) && vazio(c.email_nfe)) faltas.push('e-mail');
      r.push(faltas.length
        ? item('Cliente', 'Cadastro do cliente', 'erro', 'Falta no cadastro: ' + faltas.join(', '))
        : item('Cliente', 'Cadastro do cliente', 'ok', nomeContato));
      // Campanha: telefone/e-mail confirmados com o cliente (uma vez por cliente)
      var sl = await cadSelo(c.id || idContato, c.cpf_cnpj);
      var dadosCad = { id: String(c.id || idContato), nome: c.nome || nomeContato, celular: String(c.celular || '').trim(), fone: String(c.fone || '').trim(), email: String(c.email || '').trim() };
      if (sl.selo && sl.selo.ts) {
        var dt = new Date(sl.selo.ts);
        r.push(item('Cliente', 'Cadastro confirmado', 'ok', 'Responsável: ' + (sl.selo.u || '?') + ' em ' + String(dt.getDate()).padStart(2, '0') + '/' + String(dt.getMonth() + 1).padStart(2, '0') + '/' + dt.getFullYear() + (sl.porDoc ? ' (mesmo CNPJ, outro cadastro)' : '')));
      } else {
        var it = item('Cliente', 'O cadastro do cliente está atualizado?', 'erro', sl.falha ? 'Não consegui ver se já foi confirmado (' + sl.falha + '). Responda abaixo.' : 'Pergunte ao cliente e responda abaixo (uma vez por cliente).');
        it.cad = dadosCad; r.push(it);
      }
    }
  }
  // v3.0.0: os dados para a Baruc saem pelo botão próprio (antes da cotação), não mais pelo check

  // ---------- Dados gerais ----------
  r.push(vazio(fld('contato_ac'))
    ? item('Geral', 'Aos cuidados de', 'erro', 'Informe o nome do comprador')
    : item('Geral', 'Aos cuidados de', 'ok', fld('contato_ac')));

  var loja = textoSelect('loja');
  r.push(loja.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').indexOf(REGRAS.lojaEsperada) === -1
    ? item('Geral', 'Loja', 'erro', 'Selecione a loja Mais Acessível')
    : item('Geral', 'Loja', 'ok', loja));

  var lista = fld('idListaPreco');
  r.push((vazio(lista) || lista === '0')
    ? item('Geral', 'Lista de preços', 'erro', 'Está em "Selecione uma lista". Escolha a lista correta')
    : item('Geral', 'Lista de preços', 'ok', textoSelect('idListaPreco')));

  var idVend = fld('idVendedor');
  r.push((vazio(fld('nomeVendedor')) || vazio(idVend) || idVend === '0')
    ? item('Geral', 'Vendedor', 'erro', 'Selecione o vendedor cadastrado')
    : item('Geral', 'Vendedor', 'ok', fld('nomeVendedor')));

  // ---------- Condições comerciais: parcelas ----------
  var dias  = document.querySelectorAll('[name="parcelas[nroDias][]"]');
  var forma = document.querySelectorAll('[name="parcelas[idFormaPagamento][]"]');
  var obs   = document.querySelectorAll('[name="parcelas[obs][]"]');
  var condicao = norm(fld('condicao'));
  var condPix = condicao === '0' || condicao.indexOf('pix') !== -1;
  if (!dias.length) {
    r.push(item('Pagamento', 'Parcelas', 'erro', 'Nenhuma parcela gerada. Informe a condição de pagamento'));
  } else {
    var problemas = [];
    dias.forEach(function(el, i) {
      var f = [];
      if (vazio(el.value)) f.push('dias');
      if (!forma[i] || vazio(forma[i].value)) f.push('forma de pagamento');
      if (!obs[i] || vazio(obs[i].value)) f.push('observação');
      if (f.length) problemas.push('Parcela ' + (i + 1) + ': falta ' + f.join(', '));
    });
    // Forma de pagamento PIX: condição 0 ou PIX exige PIX - Venda
    // v2.1.5: boleto vem automático (sem regra); PIX só "PIX - Venda" ("Pix - Bling Conta" não é mais usado)
    var formaErros = [], pixErr = [];
    forma.forEach(function(sel, i) {
      if (!sel || vazio(sel.value)) return; // já apontado acima
      var txtOrig = sel.options && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].text.trim() : '';
      var txt = norm(txtOrig);
      if (/pix/.test(txt) && txt !== REGRAS.formaPix) { pixErr.push('Parcela ' + (i + 1) + ' está "' + txtOrig + '"'); return; }
      if (condPix && txt !== REGRAS.formaPix) formaErros.push('Parcela ' + (i + 1));
    });
    if (pixErr.length) r.push(item('Pagamento', 'Forma de pagamento (PIX)', 'erro', 'PIX: use só "PIX - Venda" (' + pixErr.join(', ') + ')'));
    if (formaErros.length) {
      r.push(item('Pagamento', 'Forma de pagamento', 'erro',
        'Condição ' + (condicao === '0' ? '0 (à vista)' : 'PIX') + ': a forma deve ser "PIX - Venda" (' + formaErros.join(', ') + ')'));
    } else if (condPix && !pixErr.length) {
      r.push(item('Pagamento', 'Forma de pagamento', 'ok', 'PIX - Venda'));
    }
    r.push(problemas.length
      ? item('Pagamento', 'Parcelas', 'erro', problemas.join(' • '))
      : item('Pagamento', 'Parcelas', 'ok', dias.length + ' parcela(s) completas'));
  }

  // ---------- Condições gerais ----------
  // Validade: só confere se foi preenchida (pode ser menor que o padrão, conforme o produto)
  var validade = parseInt(fld('validade'), 10);
  r.push((isNaN(validade) || validade <= 0)
    ? item('Condições', 'Validade', 'erro', 'Informe a validade (padrão: ' + REGRAS.validadeDias + ' dias)')
    : item('Condições', 'Validade', 'ok', validade + ' dias'));

  r.push(vazio(fld('prazo_entrega'))
    ? item('Condições', 'Prazo de entrega', 'erro', 'Informe o prazo de entrega')
    : item('Condições', 'Prazo de entrega', 'ok', fld('prazo_entrega')));

  // ---------- Transportador ----------
  var transp = fld('transportador');
  var mod = fld('frete_modalidade');
  var rf = regraFrete(transp, mod, numBR(fld('frete')));

  r.push(vazio(transp)
    ? item('Transporte', 'Transportador', 'erro', 'Informe o transportador')
    : item('Transporte', 'Transportador', 'ok', transp));
  var itF = item('Transporte', 'Frete (transportador × CIF/FOB × valor)', rf.ok ? 'ok' : 'erro', rf.msg);
  if (rf.copiar) itF.copiar = rf.copiar;
  r.push(itF);

  // ---------- Entrega em endereço diferente do cadastro ----------
  var cbEntrega = document.getElementById('etiqueta_mostrar') || document.querySelector('[name="etiqueta_mostrar"]');
  if (cbEntrega && cbEntrega.checked) {
    // 1) com valor de frete > 0 deve ser CIF; com frete zerado deve ser FOB
    var reE = regraEntrega(mod, numBR(fld('frete')), transp);
    r.push(item('Entrega', 'Entrega em outro endereço: frete', reE.ok ? 'ok' : 'erro', reE.msg));
    // 2) endereço de entrega completo
    var campos = [['etiqueta_nome', 'nome'], ['etiqueta_cep', 'CEP'], ['etiqueta_endereco', 'endereço'],
      ['etiqueta_numero', 'número'], ['etiqueta_bairro', 'bairro'], ['etiqueta_municipio', 'município'], ['etiqueta_uf', 'UF']];
    var faltaEnd = campos.filter(function(c) { return vazio(fld(c[0])); }).map(function(c) { return c[1]; });
    r.push(faltaEnd.length
      ? item('Entrega', 'Endereço de entrega', 'erro', 'Preencha em "Endereço de entrega diferente da cobrança": ' + faltaEnd.join(', '))
      : item('Entrega', 'Endereço de entrega', 'ok', fld('etiqueta_endereco') + ', ' + fld('etiqueta_numero') + ' - ' + fld('etiqueta_municipio') + '/' + fld('etiqueta_uf')));
    // 3) endereço de entrega informado nas Observações (Condições gerais)
    var ceo = checaEndObs(fld('observacao'), fld('etiqueta_cep'), fld('etiqueta_endereco'), fld('observacaoInterna'));
    r.push(item('Entrega', 'Endereço nas Observações', ceo.ok ? 'ok' : 'erro', ceo.msg));
  }

  r.push(numBR(fld('qtdVolumes')) <= 0
    ? item('Transporte', 'Quantidade de volumes', 'erro', 'Informe a quantidade de volumes')
    : item('Transporte', 'Quantidade de volumes', 'ok', fld('qtdVolumes')));

  r.push(vazio(fld('observacaoInterna'))
    ? item('Transporte', 'Dados adicionais (interno)', 'erro', 'Preencha "Observações Internas" na seção Dados adicionais (não confundir com Observações das Condições gerais)')
    : item('Transporte', 'Dados adicionais (interno)', 'ok', 'Preenchido'));

  return {
    numeroProposta: fld('numeroProposta'),
    itens: r,
    erros: r.filter(function(x) { return x.status === 'erro'; }).length,
    avisos: r.filter(function(x) { return x.status === 'aviso'; }).length
  };
}


// ====================== CONFERÊNCIA EM LOTE (aba Cotações do app) ======================
// Mesmas regras do Check, aplicadas aos dados salvos da proposta (API interna do Bling).
var LOTE = {
  lojaId: 204368449,              // Mais Acessivel
  formaPixVenda: 3901857,         // PIX - Venda
  formaPixBlingConta: 11272920    // Pix - Bling Conta
};

async function blingGet(path) {
  for (var t = 0; ; t++) {
    var x = await fetch(path, { credentials: 'include', headers: { Accept: 'application/json' } });
    if (x.status === 401 || x.status === 403) throw new Error('SESSAO');
    if (x.ok) return x.json();
    if (x.status >= 500 && t < 3) { await new Promise(function(r) { setTimeout(r, 2500 * (t + 1)); }); continue; } // Bling instável: tenta de novo
    throw new Error('HTTP ' + x.status);
  }
}

async function listarPropostas(filtro) {
  if (filtro.situacaoPesq !== undefined) return listarPropostasBling(filtro);
  return listarPropostasApi(filtro);
}

// Usa a MESMA busca da tela de Propostas do Bling (mesmas situações, inclusive "Em aberto").
// Cotações "ORÇAMENTO VAGO" são números reservados para reaproveitar: tratadas como inexistentes
function naoVago(i) { return !/or[cç]amento\s*vago/i.test(String(i.cliente || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')); }
async function listarPropostasBling(filtro) {
  function br(iso) { var p = String(iso).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function iso(br) { var p = String(br || '').split('/'); return p.length === 3 ? p[2] + '-' + p[1] + '-' + p[0] : ''; }
  var hoje = new Date();
  var fim = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0') + '-' + String(hoje.getDate()).padStart(2, '0');
  var base = '/Api/v3/propostas-comerciais/list?pesquisa=' + encodeURIComponent(filtro.pesquisa || '') + '&unidadesNegocioSelect=0&idPsqCidade=0&psqCidade=&psqEmailCliente=' +
    '&idPsqProduto=0&psqProduto=&idPsqVendedor=0&psqVendedor=&lojasVinculadas=todas&criterioPeriod=' + encodeURIComponent('Período customizado') +
    '&dataOpc=periodo&idLoja=todas&idConfUnidadeNegocio=0&situacaoPesq=' + encodeURIComponent(filtro.situacaoPesq || 'sit-') +
    '&dataIni=' + encodeURIComponent(br(filtro.desde || fim)) + '&dataFim=' + encodeURIComponent(br(fim));
  var itens = [], vistos = {}, total = null;
  for (var pag = 1; pag <= 100; pag++) {
    var j = await blingGet(base + '&pagina=' + pag);
    var lista = (j && j.data) || [];
    if (total === null) total = parseInt(j && j.paginacao && j.paginacao.totalRegistros, 10) || 0;
    var novos = 0;
    lista.forEach(function(p) {
      if (vistos[p.id]) return;
      vistos[p.id] = 1; novos++;
      itens.push({ id: p.id, numero: String(p.numeroProposta || '').trim(), data: iso(p.data), situacao: p.situacao,
        total: p.totalOrcamento, cliente: p.nome || '' });
    });
    if (!lista.length || !novos || itens.length >= total) break;
  }
  return { itens: itens.filter(naoVago) };
}

async function listarPropostasApi(filtro) {
  var desde = filtro.desde || '0000-00-00';
  var sits = filtro.situacoes || null; // null = todas
  var itens = [], vistos = {};
  // A API interna do Bling pagina com page/limit (ignora pagina/limite).
  for (var pag = 1; pag <= 60; pag++) {
    var j = await blingGet('/Api/v3/propostas-comerciais?page=' + pag + '&limit=100');
    var lista = (j && j.data) || [];
    var novos = 0, antigas = 0;
    lista.forEach(function(p) {
      if (vistos[p.id]) return;
      vistos[p.id] = 1; novos++;
      if ((p.data || '') < desde) { antigas++; return; }
      if (sits && sits.indexOf(p.situacao) === -1) return;
      itens.push({ id: p.id, numero: p.numero, data: p.data, situacao: p.situacao, total: p.total,
        cliente: (p.contato && p.contato.nome) || '', cid: (p.contato && p.contato.id) || '' });
    });
    // lista vem da mais nova para a mais antiga: para quando acabar, repetir ou passar do período
    if (lista.length < 100 || !novos || antigas === novos) break;
  }
  return { itens: itens.filter(naoVago) };
}

function regrasApi(d) {
  var r = [];
  function erro(campo, msg) { r.push({ status: 'erro', campo: campo, msg: msg }); }
  function aviso(campo, msg) { r.push({ status: 'aviso', campo: campo, msg: msg }); }
  var c = d.contato || {};
  if (!c.id) erro('Cliente', 'Cliente não selecionado do cadastro');
  else {
    var f = [];
    if (vazio(c.cnpj) && vazio(c.cpf_cnpj)) f.push('CPF/CNPJ');
    if (vazio(c.fone) && vazio(c.celular)) f.push('telefone');
    if (vazio(c.email) && vazio(c.email_nfe)) f.push('e-mail');
    if (f.length) erro('Cadastro do cliente', 'Falta no cadastro: ' + f.join(', '));
    if (!cadOkLote(c)) erro('Cadastro não confirmado', 'Pergunte ao cliente se o telefone e o e-mail estão atualizados (✅ Check Proposta da extensão)');
  }
  if (vazio(d.contatoAc)) erro('Aos cuidados de', 'Informe o nome do comprador');
  if (!d.loja || String(d.loja.id) !== String(LOTE.lojaId)) erro('Loja', 'Selecione a loja Mais Acessível');
  if (vazio(d.idListaPreco) || String(d.idListaPreco) === '0') erro('Lista de preços', 'Está em "Selecione uma lista"');
  if (!d.vendedor || !d.vendedor.id || String(d.vendedor.id) === '0') erro('Vendedor', 'Selecione o vendedor cadastrado');

  var parc = d.parcelas || [];
  var condicao = norm(d.condicao);
  var condPix = condicao === '0' || condicao.indexOf('pix') !== -1;
  if (!parc.length) erro('Parcelas', 'Nenhuma parcela gerada');
  else {
    var probs = [], formaErr = [], pixErr = [];
    parc.forEach(function(p, i) {
      var falta = [];
      if (p.nroDias === null || p.nroDias === undefined || p.nroDias === '') falta.push('dias');
      var fid = p.formaPagamento && p.formaPagamento.id;
      if (!fid) falta.push('forma de pagamento');
      if (vazio(p.obs)) falta.push('observação');
      if (falta.length) probs.push('Parcela ' + (i + 1) + ': falta ' + falta.join(', '));
      var fnome = (p.formaPagamento && (p.formaPagamento.descricao || p.formaPagamento.nome)) || (FORMAS_NOME && FORMAS_NOME[fid]) || '';
      if (fid && fid != LOTE.formaPixVenda && (fid == LOTE.formaPixBlingConta || /pix/i.test(fnome))) pixErr.push('Parcela ' + (i + 1) + ' está "' + (fnome || 'Pix - Bling Conta') + '"');
      else if (fid && condPix && fid != LOTE.formaPixVenda) formaErr.push('Parcela ' + (i + 1));
    });
    if (probs.length) erro('Parcelas', probs.join(' • '));
    if (pixErr.length) erro('Forma de pagamento (PIX)', 'PIX: use só "PIX - Venda" (' + pixErr.join(', ') + ')');
    if (formaErr.length) erro('Forma de pagamento', 'Condição 0/PIX: a forma deve ser "PIX - Venda" (' + formaErr.join(', ') + ')');
  }

  if (!(parseInt(d.validade, 10) > 0)) erro('Validade', 'Informe a validade (padrão: ' + REGRAS.validadeDias + ' dias)');
  if (vazio(d.prazoEntrega)) erro('Prazo de entrega', 'Informe o prazo de entrega');

  var tx = d.transporte || {};
  var transp = (tx.contato && tx.contato.nome) || '';
  var mod = tx.frete_modalidade;
  var rf = regraFrete(transp, mod, numBR(tx.frete));
  if (!rf.ok) erro('Frete', rf.msg);
  if (!(numBR(tx.qtdVolumes) > 0)) erro('Quantidade de volumes', 'Informe a quantidade de volumes');
  if (vazio(d.observacaoInterna)) erro('Dados adicionais (interno)', 'Preencha "Observações Internas"');

  var e = tx.etiqueta;
  if (e) { // "Endereço de entrega diferente da cobrança" marcado
    var reE = regraEntrega(mod, numBR(tx.frete), transp);
    if (!reE.ok) erro('Entrega em outro endereço', reE.msg);
    var nomes = { nome: 'nome', cep: 'CEP', endereco: 'endereço', numero: 'número', bairro: 'bairro', municipio: 'município', uf: 'UF' };
    var fe = Object.keys(nomes).filter(function(k) { return vazio(e[k]); }).map(function(k) { return nomes[k]; });
    if (fe.length) erro('Endereço de entrega', 'Falta: ' + fe.join(', '));
    var ceo = checaEndObs(d.observacoes, e.cep, e.endereco, d.observacaoInterna);
    if (!ceo.ok) erro('Endereço nas Observações', ceo.msg);
  }
  return r;
}

async function auditarProposta(id) {
  var d = (await blingGet('/Api/v3/propostas-comerciais/' + id)).data;
  await carregarFormas();
  await cadMapa();
  var regras = regrasApi(d);
  return {
    id: id, numero: d.numero, data: d.data, situacao: d.situacao, total: d.total,
    cliente: (d.contato && d.contato.nome) || '', vendedor: d.nomeVendedor || '', ac: d.contatoAc || '',
    cid: (d.contato && d.contato.id) || '', cadOk: !!(d.contato && _cadMapa && cadOkLote(d.contato)),
    cidade: (d.contato && d.contato.cidade) || '', uf: (d.contato && d.contato.uf) || '',
    fone: d.contato ? [d.contato.celular, d.contato.fone].filter(function(x) { return x && String(x).replace(/\D/g, '').length >= 8; }).join(' / ') : '',
    itens: (d.itens || []).map(function(it) { return { codigo: it.codigo || '', descricao: it.descricao || (it.produto && it.produto.descricao) || '', qtd: it.quantidade, v: numX(it.valor) }; }),
    erros: regras.filter(function(x) { return x.status === 'erro'; }),
    avisos: regras.filter(function(x) { return x.status === 'aviso'; })
  };
}

// ====================== MENSAGENS DO POPUP ======================
// ====================== RELATÓRIO (registro de cada Check) ======================
// Cada Check feito pelo popup é salvo no Firebase do app (aba Cotações > Relatório).
var FB_DB = 'https://maisacessivel-1d0ad-default-rtdb.firebaseio.com';
var _usuarioBling = null;
async function usuarioBling() {
  if (_usuarioBling) return _usuarioBling;
  try {
    var j = await (await fetch('/Api/v3/usuario', { credentials: 'include' })).json();
    _usuarioBling = { nome: (j.data && j.data.nome) || '', login: (j.data && j.data.login) || '' };
  } catch (e) { _usuarioBling = { nome: '', login: '' }; }
  return _usuarioBling;
}
async function registrarCheck(res) {
  try {
    var u = await usuarioBling();
    var d = new Date();
    var reg = {
      ts: d.getTime(), data: d.toISOString(), ano: d.getFullYear(), mes: d.getMonth() + 1,
      numero: res.numeroProposta || fld('numeroProposta'), cliente: fld('contato'),
      vendedor: fld('nomeVendedor'), usuario: (u.nome || u.login || 'desconhecido').trim(), login: u.login,
      total: fld('totalOrcamento'), nErros: res.erros, nAvisos: res.avisos,
      erros: res.itens.filter(function(i) { return i.status === 'erro'; })
        .map(function(i) { return { grupo: i.grupo, campo: i.campo, msg: i.msg }; }),
      versao: chrome.runtime.getManifest().version
    };
    await fetch(FB_DB + '/checkLogs.json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reg) });
  } catch (e) {}
}

// ====================== PRODUTOS RELACIONADOS ======================
// Lê as vendas dos últimos 12 meses e descobre quais produtos costumam ser vendidos juntos.
async function calcRelacionados() {
  function br(d) { return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear(); }
  var fim = new Date(), ini = new Date(); ini.setFullYear(ini.getFullYear() - 1);
  var base = '/Api/v3/vendasinternal/list?pesquisa=&idContatoConsulta=0&unidadesNegocioSelect=0&toggleDefinirSituacaoPadrao=false&fatura=T&idPsqVendedor=0&psqVendedor=&idProduto=0&nomePsqProduto=' +
    '&lojasVinculadas=todas&criterio=periodo&criterioPeriod=' + encodeURIComponent('Período customizado') + '&idVendedor=0&idTransportador=0&idLoja=todas&idConfUnidadeNegocio=0&situacaoEnvioFatura=T&idContato=0&view=default' +
    '&dataIni=' + encodeURIComponent(br(ini)) + '&dataFim=' + encodeURIComponent(br(fim));
  var ids = [];
  for (var p = 1; p <= 60; p++) {
    var j = await blingGet(base + '&pagina=' + p);
    var l = (j && j.data) || [];
    l.forEach(function(v) { if (String(v.idSituacao) !== '12') ids.push(v.id); }); // 12 = cancelado
    if (l.length < 100) break;
  }
  var cesta = [], fila = ids.slice();
  async function w() {
    while (fila.length) {
      var id = fila.shift();
      try {
        var d = (await blingGet('/Api/v3/vendas/' + id)).data;
        cesta.push((d.itens || []).map(function(i) { return [(i.produto && i.produto.codigo) || i.codigo || '', (i.produto && i.produto.descricao) || i.descricao || '']; }));
      } catch (e) { if (e.message === 'SESSAO') throw e; }
    }
  }
  await Promise.all([w(), w(), w(), w(), w(), w()]);
  var cnt = {}, desc = {}, par = {};
  cesta.forEach(function(it) {
    var cods = [];
    it.forEach(function(x) { if (x[0]) { desc[x[0]] = x[1]; if (cods.indexOf(x[0]) === -1) cods.push(x[0]); } });
    cods.forEach(function(a) {
      cnt[a] = (cnt[a] || 0) + 1;
      cods.forEach(function(c) { if (c !== a) { var k = a + '\u0001' + c; par[k] = (par[k] || 0) + 1; } });
    });
  });
  var rel = {};
  Object.keys(par).forEach(function(k) {
    var ab = k.split('\u0001'), a = ab[0], c = ab[1], n = par[k];
    if (cnt[a] >= 5 && n >= 3 && n / cnt[a] >= 0.25) (rel[a] = rel[a] || []).push({ c: c, d: desc[c], n: n, p: Math.round(n / cnt[a] * 100) });
  });
  var regras = {};
  Object.keys(rel).forEach(function(a) {
    regras[String(a).replace(/[.#$\/\[\]]/g, '_')] = { c: a, d: desc[a], n: cnt[a], rel: rel[a].sort(function(x, y) { return y.p - x.p; }).slice(0, 6) };
  });
  var doc = { meta: { ts: Date.now(), vendas: cesta.length, periodo: '12 meses', minVendas: 5, minPct: 25 }, regras: regras };
  var r = await fetch(FB_DB + '/produtosRelacionados.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc) });
  if (!r.ok) throw new Error('Não consegui salvar no app (Firebase ' + r.status + ')');
  return { vendas: cesta.length, produtos: Object.keys(cnt).length, comSugestao: Object.keys(regras).length };
}

chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
  if (request.action === 'getDados') {
    var dados = coletarDados();
    // Página ainda carregando: tenta de novo em 1,5s
    if (!dados.emProposta && telaDeProposta()) {
      setTimeout(function() { sendResponse(coletarDados()); }, 1500);
      return true;
    }
    sendResponse(dados);
    return true;
  }
  if (request.action === 'checkProposta') {
    checarProposta()
      .then(function(res) { registrarCheck(res); ckpAtualizar(res); sendResponse(res); })
      .catch(function(e) { sendResponse({ falha: String(e) }); });
    return true; // resposta assíncrona
  }
  if (request.action === 'dadosBaruc') {
    dadosBaruc(request).then(sendResponse).catch(function(e) { sendResponse({ ok: false, erro: String(e.message || e) }); });
    return true;
  }
  if (request.action === 'ping') { sendResponse({ ok: true }); return true; }
  // v2.9.2: o popup decide se o DIFAL é nosso (abre o app) ou do cliente (mostra só um aviso)
  if (request.action === 'difalResp') {
    difalProposta({ id: request.id, leve: true }).then(sendResponse, function(e) { sendResponse({ ok: false, erro: e.message === 'SESSAO' ? 'Você não está logado no Bling. Abra https://www.bling.com.br numa aba, faça login e tente de novo.' : String(e.message || e) }); });
    return true;
  }
  if (request.action === 'docTitulos') {
    (async function() {
      var out = [];
      for (var i = 0; i < (request.ids || []).length; i++) {
        var h = request.ids[i];
        try {
          var x = await fetch('/doc.view.php?id=' + encodeURIComponent(h), { credentials: 'include' });
          var t = await x.text(), tit = (t.match(/<title>([^<]*)<\/title>/i) || [])[1] || '';
          var m = tit.match(/Proposta Comercial N\S*\s*(\d+)\s*(?:\(([^)]*)\))?/i);
          if (m) out.push({ h: h, n: m[1], cli: (m[2] || '').trim() });
          else if (/valida/i.test(tit)) { out.push({ h: h, sessao: false }); break; } // Bling deslogado: tenta depois
          else out.push({ h: h, outro: tit.slice(0, 80) }); // link de outro documento (pedido, NF...)
        } catch (e) {}
      }
      sendResponse({ ok: true, itens: out });
    })();
    return true;
  }
  if (request.action === 'listarPropostas') {
    listarPropostas(request.filtro || {}).then(sendResponse)
      .catch(function(e) { sendResponse({ erro: e.message === 'SESSAO' ? 'SESSAO' : String(e.message || e) }); });
    return true;
  }
  if (request.action === 'calcRelacionados') {
    calcRelacionados().then(sendResponse)
      .catch(function(e) { sendResponse({ erro: e.message === 'SESSAO' ? 'SESSAO' : String(e.message || e) }); });
    return true;
  }
  if (request.action === 'cacheGet') {
    Promise.all((request.meses || []).map(function(m) {
      return fetch(FB_DB + '/cotacoesCache/' + m + '.json').then(function(r) { return r.ok ? r.json() : null; }).catch(function() { return null; });
    })).then(function(arr) { var o = {}; arr.forEach(function(x) { if (x) Object.keys(x).forEach(function(k) { o[k] = x[k]; }); }); sendResponse(o); });
    return true;
  }
  if (request.action === 'cacheSet') {
    fetch(FB_DB + '/cotacoesCache.json', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.dados || {}) })
      .then(function(r) { sendResponse({ ok: r.ok }); }).catch(function() { sendResponse({ ok: false }); });
    return true;
  }
  if (request.action === 'mudarSituacao') {
    // muda a situação da proposta no Bling (Rascunho, Pendente, Aguardando, Aprovado, Não aprovado, Concluído)
    fetch('/Api/v3/propostas-comerciais/' + request.id + '/situacoes', { method: 'PATCH', credentials: 'include',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ situacao: request.situacao }) })
      .then(function(x) { if (x.status === 401 || x.status === 403) return sendResponse({ erro: 'SESSAO' }); sendResponse(x.ok ? { ok: true } : { erro: 'O Bling recusou (HTTP ' + x.status + ')' }); })
      .catch(function(e) { sendResponse({ erro: String(e.message || e) }); });
    return true;
  }
  if (request.action === 'listarVendas') {
    listarVendas(request.desde, request.ate).then(sendResponse)
      .catch(function(e) { sendResponse({ erro: e.message === 'SESSAO' ? 'SESSAO' : String(e.message || e) }); });
    return true;
  }
  if (request.action === 'itensVenda') {
    blingGet('/Api/v3/vendas/' + request.id).then(function(j) {
      var d = j.data || {};
      sendResponse({ itens: (d.itens || []).map(function(i) { return { c: (i.produto && i.produto.codigo) || i.codigo || '', d: (i.produto && i.produto.descricao) || i.descricao || '', q: numX(i.quantidade), v: numX(i.valor) }; }) });
    }).catch(function(e) { sendResponse({ erro: String(e.message || e) }); });
    return true;
  }
  if (request.action === 'finBling') {
    finBling(request.op, request.dados || {}).then(sendResponse)
      .catch(function(e) { sendResponse({ ok: false, erro: e.message === 'SESSAO' ? 'SESSAO' : String(e.message || e) }); });
    return true;
  }
  if (request.action === 'reativacaoBling') {
    reativacaoBling(request.meses || 24).then(sendResponse)
      .catch(function(e) { sendResponse({ erro: e.message === 'SESSAO' ? 'SESSAO' : String(e.message || e) }); });
    return true;
  }
  if (request.action === 'cadastroConfirmar') {
    cadConfirmar(request).then(sendResponse)
      .catch(function(e) { sendResponse({ ok: false, erro: e.message === 'SESSAO' ? 'Sessão do Bling expirada' : String(e.message || e) }); });
    return true;
  }
  if (request.action === 'auditarProposta') {
    auditarProposta(request.id).then(sendResponse)
      .catch(function(e) { sendResponse({ id: request.id, falha: e.message === 'SESSAO' ? 'Sessão do Bling expirada' : String(e.message || e) }); });
    return true;
  }
  return false;
});

// Limpeza: remove balões das versões antigas, caso ainda estejam na tela
['mais-acessivel-btn', 'mais-acessivel-btn-avulsa'].forEach(function(id) {
  var el = document.getElementById(id);
  if (el) el.remove();
});

}

// Endereço de entrega nas Observações (campo "Observações" das Condições gerais — NÃO "Observações Internas").
// Confere pelo CEP (aceita 75000-000, 75.000-000, 75.000.000, 75000000) ou pelo nome da rua.
function cepsDoTexto(s) { return (String(s || '').match(/\b\d{2}\.?\d{3}[-.\s]?\d{3}\b/g) || []).map(function(c) { return c.replace(/\D/g, ''); }).filter(function(c) { return c.length === 8; }); }
function checaEndObs(obsRaw, cepEnd, ruaEnd, obsInt) {
  var obs = String(obsRaw || ''), cep = String(cepEnd || '').replace(/\D/g, '');
  var ceps = cepsDoTexto(obs);
  var fmt = function(c) { return c.slice(0, 5) + '-' + c.slice(5); };
  var rua = norm(ruaEnd);
  if (cep.length === 8 && ceps.indexOf(cep) !== -1) return { ok: true, msg: 'Informado em Observações (CEP ' + fmt(cep) + ')' };
  if (cep.length === 8 && ceps.length) return { ok: false, msg: 'O CEP escrito em Observações (' + ceps.map(fmt).join(', ') + ') é diferente do CEP do "Endereço de entrega" (' + fmt(cep) + '). Corrija o que estiver errado.' };
  if (rua.length >= 6 && norm(obs).indexOf(rua) !== -1) return { ok: true, msg: 'Informado em Observações' };
  var noInt = obsInt && ((cep.length === 8 && cepsDoTexto(obsInt).indexOf(cep) !== -1) || (rua.length >= 6 && norm(obsInt).indexOf(rua) !== -1));
  if (noInt) return { ok: false, msg: 'O endereço de entrega está em "Observações Internas". Ele precisa estar no campo "Observações" (Condições gerais), que é o que vai para o cliente e para a nota.' };
  if (/mesmo\s+(do|da|de)\s+(cnpj|cadastro|cliente)/i.test(norm(obs))) return { ok: false, msg: 'Em Observações diz que a entrega é no mesmo endereço do cadastro, mas "Endereço de entrega diferente da cobrança" está marcado. Se for o mesmo endereço, desmarque; se for outro, escreva o endereço de entrega em Observações.' };
  return { ok: false, msg: 'Entrega em endereço diferente: escreva o endereço de entrega (com CEP' + (cep.length === 8 ? ' ' + fmt(cep) : '') + ') no campo "Observações" das Condições gerais — não em "Observações Internas".' };
}

// Pedidos de venda do período, com a cotação que gerou cada um (idOrigem = id da proposta comercial)
async function listarVendas(desde, ate) {
  function br(iso) { var p = String(iso).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  var base = '/Api/v3/vendasinternal/list?pesquisa=&idContatoConsulta=0&unidadesNegocioSelect=0&toggleDefinirSituacaoPadrao=false&fatura=T&idPsqVendedor=0&psqVendedor=&idProduto=0&nomePsqProduto=' +
    '&lojasVinculadas=todas&criterio=periodo&criterioPeriod=' + encodeURIComponent('Período customizado') + '&idVendedor=0&idTransportador=0&idLoja=todas&idConfUnidadeNegocio=0&situacaoEnvioFatura=T&idContato=0&view=default' +
    '&dataIni=' + encodeURIComponent(br(desde)) + '&dataFim=' + encodeURIComponent(br(ate));
  var out = [], vistos = {};
  for (var p = 1; p <= 60; p++) {
    var j = await blingGet(base + '&pagina=' + p);
    var l = (j && j.data) || [], novos = 0;
    l.forEach(function(v) {
      if (vistos[v.id]) return; vistos[v.id] = 1; novos++;
      if (String(v.idSituacao) === '12') return; // cancelado
      out.push({ id: v.id, numero: v.numeroPedido, data: v.data, idOrigem: v.idOrigem && v.idOrigem !== '0' ? String(v.idOrigem) : '', total: numX(v.totalVenda), cliente: v.nome || '' });
    });
    if (l.length < 100 || !novos) break;
  }
  return { itens: out };
}

// ====================== FINANCEIRO (aba Financeiro do app) ======================
// Usa a mesma API interna que a tela de Contas a Pagar do Bling usa (cabeçalho x-api-revision 3.1.0).
var FIN_H = { Accept: 'application/json', 'Content-Type': 'application/json', 'x-api-revision': '3.1.0' };
function finBr(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : ''; }
function finValorBr(n) { return Number(n || 0).toFixed(2).replace('.', ','); }
async function finJson(path, opt) {
  var x = await fetch(path, Object.assign({ credentials: 'include', headers: FIN_H }, opt || {}));
  if (x.status === 401 || x.status === 403) throw new Error('SESSAO');
  var t = await x.text(), j = null;
  try { j = JSON.parse(t); } catch (e) {}
  return { status: x.status, ok: x.ok, json: j, texto: t };
}
async function finBuscarContato(d) {
  var doc = String(d.doc || '').replace(/\D/g, ''), nome = String(d.nome || '').trim();
  function mapa(j) { return ((j && j.data) || []).map(function(c) { return { id: c.id, nome: c.nome, doc: String(c.cpf_cnpj || c.numeroDocumento || '').replace(/\D/g, '') }; }); }
  if (doc) {
    var r = await finJson('/Api/v3/contatos?limite=5&pesquisa=' + encodeURIComponent(doc));
    var L = mapa(r.json);
    if (L.length) return { ok: true, itens: L, porDoc: L.length === 1 };
  }
  if (nome) {
    var r2 = await finJson('/Api/v3/contatos?limite=8&pesquisa=' + encodeURIComponent(nome.slice(0, 40)));
    return { ok: true, itens: mapa(r2.json), porDoc: false };
  }
  return { ok: true, itens: [], porDoc: false };
}
async function finLancar(d) {
  if (!d.idContato || !(d.valor > 0) || !d.vencimento) return { ok: false, erro: 'Faltam fornecedor, valor ou vencimento' };
  var parc = parseInt(d.parcelas, 10) || 1;
  var body = {
    idContato: String(d.idContato), contato: d.contato || '', valor: finValorBr(d.valor),
    vencimento: finBr(d.vencimento), vencimentoOriginal: finBr(d.vencimento), data: finBr(d.emissao || d.vencimento), competencia: finBr(d.competencia || d.emissao || d.vencimento),
    observacoes: String(d.historico || '').slice(0, 2000), nroDocumento: String(d.numeroDocumento || '').slice(0, 50),
    idCategoria: d.categoria ? String(d.categoria) : '', idPortador: d.portador ? String(d.portador) : '0', idFormaPagamento: d.forma ? String(d.forma) : '0',
    receberpagar: 'P', situacao: 'aberto', tipoCRec: parc > 1 ? 'P' : 'U', parcelasCRec: parc > 1 ? parc : null,
    diaVencimentoCRec: parc > 1 ? Number(String(d.vencimento).slice(8, 10)) : null,
    juros: '0,00', multa: '0,00', considerar_dias_uteis: false, attachments: [], saveAttachments: [], deleteAttachments: [], importador: 'N'
  };
  var r = await finJson('/Api/v3/contas/pagar', { method: 'POST', body: JSON.stringify(body) });
  var id = r.json && r.json.data && r.json.data.id;
  if (r.ok && id) return { ok: true, id: id };
  var er = r.json && r.json.error, cps = er && er.fields && er.fields.length ? er.fields.map(function(x) { return (x.element ? x.element + ': ' : '') + (x.msg || x.message || ''); }).join('; ') : '';
  var msg = (er && ((er.description || er.message || '') + (cps ? ' (' + cps + ')' : ''))) || ('O Bling respondeu ' + r.status + ' sem confirmar o lançamento. Confira no Contas a Pagar antes de tentar de novo.');
  return { ok: false, erro: msg };
}
// Baixa (marca como paga) uma conta a pagar já lançada. Confere depois se o Bling mudou a situação para paga.
async function finBaixar(d) {
  var id = String(d.id || '').replace(/\D/g, ''); if (!id) return { ok: false, erro: 'Conta sem ID do Bling' };
  var antes = await finJson('/Api/v3/contas/pagar/' + id);
  var c = antes.json && antes.json.data;
  if (!c) return { ok: false, erro: 'Não achei a conta ' + id + ' no Bling.' };
  if (Number(c.situacao) === 2) return { ok: true, jaPaga: true };
  var valor = Number(d.valor || c.saldo || c.valor || 0);
  var body = { data: d.data || c.vencimento, usarDataVencimento: false, portador: { id: Number(d.portador || (c.portador && c.portador.id) || 0) },
    categoria: { id: Number(d.categoria || (c.categoria && c.categoria.id) || 0) }, historico: String(d.historico || c.historico || '').slice(0, 200),
    taxa: 0, juro: 0, desconto: 0, acrescimo: 0, valorPago: Math.round(valor * 100) / 100 };
  if (!body.portador.id) return { ok: false, erro: 'Informe a conta financeira para dar baixa.' };
  if (!body.categoria.id) delete body.categoria;
  var r = await finJson('/Api/v3/contas/pagar/' + id + '/baixar', { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) return { ok: false, erro: (r.json && r.json.error && ((r.json.error.fields && r.json.error.fields.map(function(f) { return f.msg || f.message; }).join('; ')) || r.json.error.description || r.json.error.message)) || ('O Bling respondeu ' + r.status) };
  var dep = await finJson('/Api/v3/contas/pagar/' + id);
  var s = dep.json && dep.json.data && Number(dep.json.data.situacao);
  if (s === 2) return { ok: true };
  return { ok: false, erro: 'O Bling aceitou o pedido mas a conta não ficou paga (situação ' + s + '). Confira no Contas a Pagar.' };
}
async function finListas() {
  // API do Bling (formas de pagamento e contas financeiras), com ativa/pagamento; a tela antiga fica de reserva
  try {
    var fp = await finJson('/Api/v3/formas-pagamentos?limite=100'), cc = await finJson('/Api/v3/contas-contabeis?limite=100');
    var F = ((fp.json && fp.json.data) || []).map(function(f) { return { id: String(f.id), nome: f.descricao, ativa: Number(f.situacao) === 1, pagar: [1, 3].indexOf(Number(f.finalidade)) >= 0 }; });
    var C = ((cc.json && cc.json.data) || []).map(function(x) { return { id: String(x.id), nome: x.descricao }; });
    if (F.length && C.length) return { ok: true, formas: F, contas: C };
  } catch (e) { if (e.message === 'SESSAO') throw e; }
  var x = await fetch('/contas.pagar.php', { credentials: 'include' });
  if (/login/i.test(x.url)) throw new Error('SESSAO');
  var doc = new DOMParser().parseFromString(await x.text(), 'text/html');
  function op(id) { var s = doc.getElementById(id); if (!s) return []; return Array.prototype.map.call(s.options, function(o) { return { id: o.value, nome: o.textContent.trim() }; }).filter(function(o) { return o.id && o.id !== '0'; }); }
  return { ok: true, formas: op('idFormaPagamento'), contas: op('idPortador') };
}

// Cadastro de fornecedor: mesmo formato e cabeçalhos da tela de contatos do Bling (sem x-api-revision).
var FIN_CONTATO_TPL = {"id":"0","gerenciarComissoesContasPagar":"N","usuarioSuporte":"0","facturaUsoCfdi":"","idSefaz":"","tiposDeContatos":"","nome":"","fantasia":"","tipo":"J","cnpj":"","crt":"0","clienteDesde":"","indIEDest":"9","ie":"","rg":"","orgaoEmissor":"","idPais":"","nomePais":"","im":"","cep":"","uf":" ","ufExteriorGeral":"","idMunicipio":"","cidade":"","bairro":"","endereco":"","enderecoNro":"","complemento":"","cepCobranca":"","ufExteriorCobranca":"","idMunicipioCobranca":"","cidadeCobranca":"","bairroCobranca":"","enderecoCobranca":"","enderecoNroCobranca":"","complementoCobranca":"","contatos":"","contatoPessoa":"","fone":"","fax":"","celular":"","operadora":"","email":"","email_nfe":"","site":"","skype":"","proxVisita":"","aliqCargaMedia":"","estadoCivil":" ","profissao":"","sexo":"","dataNascimento":"","naturalidade":"","nomePai":"","cpfPai":"","nomeMae":"","cpfMae":"","situacao":"A","idVendedor":"","idUsuarioVendedor":"","nomeVendedor":"","idOperacaoFiscal":"","operacaoFiscal":"","indFinalNfse":"0","inscricaoSuframa":"","idSegmentoCliente":"","limiteCreditoIlimitado":true,"limiteCredito":"0,00","condicao":"","idCategoria":"0","obs":"","customFields":"","ieIsento":"N","orgaoPublico":"N","linhasProduto":[],"imagens":[],"attachments":[],"camposCustomizados":[],"cpf_cnpj":"","numero":"","idContatoPessoa":[null]};
function finCnpjFmt(d) { d = String(d || '').replace(/\D/g, ''); if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'); if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4'); return ''; }
function finCepFmt(d) { d = String(d || '').replace(/\D/g, ''); return d.length === 8 ? d.slice(0, 5) + '-' + d.slice(5) : ''; }
async function finCriarContato(d) {
  var nome = String(d.nome || '').trim().slice(0, 120);
  if (!nome) return { ok: false, erro: 'Fornecedor sem nome' };
  var doc = String(d.doc || '').replace(/\D/g, '');
  var hoje = new Date(); var p2 = function(n) { return String(n).padStart(2, '0'); };
  var b = JSON.parse(JSON.stringify(FIN_CONTATO_TPL));
  b.nome = nome; b.tipo = doc.length === 11 ? 'F' : 'J'; b.clienteDesde = p2(hoje.getDate()) + '/' + p2(hoje.getMonth() + 1) + '/' + hoje.getFullYear();
  if (doc.length === 14 || doc.length === 11) b.cnpj = finCnpjFmt(doc);
  if (d.fantasia) b.fantasia = String(d.fantasia).slice(0, 60);
  if (d.cep) b.cep = finCepFmt(d.cep);
  if (d.uf) b.uf = String(d.uf).toUpperCase().slice(0, 2);
  ['cidade', 'bairro', 'endereco', 'complemento', 'email'].forEach(function(k) { if (d[k]) b[k] = String(d[k]).slice(0, 120); });
  if (d.numero) b.enderecoNro = String(d.numero).slice(0, 20);
  if (b.cidade) { delete b.idMunicipio; delete b.idMunicipioCobranca; } // com idMunicipio vazio o Bling não acha a cidade
  if (d.fone) b.fone = String(d.fone).replace(/\D/g, '').slice(0, 15);
  var send = async function(body) {
    var x = await fetch('/Api/v3/contatos', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (x.status === 401 || x.status === 403) throw new Error('SESSAO');
    var t = await x.text(), j = null; try { j = JSON.parse(t); } catch (e) {}
    return { ok: x.ok, status: x.status, j: j };
  };
  var r = await send(b);
  // se o endereço/CNPJ der problema de validação, tenta só com nome e documento, depois só com nome
  if (!r.ok && r.status === 400) { var b2 = JSON.parse(JSON.stringify(FIN_CONTATO_TPL)); b2.nome = b.nome; b2.tipo = b.tipo; b2.clienteDesde = b.clienteDesde; b2.cnpj = b.cnpj; r = await send(b2);
  }  // nunca cadastra sem o CPF/CNPJ (antes tentava "só o nome" e ficava cadastro raso no Bling)
  var id = r.j && r.j.data && (r.j.data.idContato || r.j.data.id);
  if (r.ok && id) return { ok: true, id: id };
  var f = r.j && r.j.error && r.j.error.fields; var msg = f && f.length ? f.map(function(x) { return x.msg; }).join('; ') : ((r.j && r.j.error && (r.j.error.description || r.j.error.message)) || ('Bling respondeu ' + r.status));
  return { ok: false, erro: 'Não consegui cadastrar o fornecedor: ' + msg };
}

// Atualiza uma conta a pagar já lançada (completar pendências). Mesmo caminho da tela do Bling: lê a duplicata e grava com PUT.
async function finAtualizar(d) {
  var id = String(d.blingId || '').replace(/\D/g, '');
  if (!id) return { ok: false, erro: 'Lançamento sem ID do Bling' };
  var g = await finJson('/Api/v3/contas/pagar/duplicata/' + id);
  var b = g.json && g.json.data;
  if (!g.ok || !b) return { ok: false, erro: 'Não achei a conta ' + id + ' no Bling (' + g.status + ')' };
  if (d.idContato) { b.idContato = String(d.idContato); if (d.contato) b.contato = d.contato; }
  if (d.valor > 0 && String(b.situacao) === 'aberto') { b.valor = finValorBr(d.valor); b.saldo = Number(d.valor).toFixed(2); }
  if (d.vencimento && String(b.situacao) === 'aberto') { b.vencimento = finBr(d.vencimento); }
  if (d.emissao) b.data = finBr(d.emissao);
  if (d.competencia) b.competencia = finBr(d.competencia);
  if (d.historico != null && d.historico !== '') b.observacoes = String(d.historico).slice(0, 2000);
  if (d.numeroDocumento) b.nroDocumento = String(d.numeroDocumento).slice(0, 50);
  if (d.categoria) b.idCategoria = String(d.categoria);
  if (d.portador) b.idPortador = String(d.portador);
  if (d.forma) b.idFormaPagamento = String(d.forma);
  var r = await finJson('/Api/v3/contas/pagar/' + id, { method: 'PUT', body: JSON.stringify(b) });
  if (r.ok) return { ok: true, id: id };
  var msg = (r.json && r.json.error && (r.json.error.fields && r.json.error.fields.length ? r.json.error.fields.map(function(x) { return x.msg; }).join('; ') : (r.json.error.description || r.json.error.message))) || ('Bling respondeu ' + r.status);
  return { ok: false, erro: msg };
}

// Duplicidade: contas a pagar EM ABERTO no Bling com o mesmo valor e a mesma data (emissão ou vencimento).
async function finVerificarDuplicado(d) {
  // Procura no Contas a Pagar conta com o mesmo valor (em aberto, paga ou parcial; ignora canceladas) com data próxima (±2 dias)
  var v = Number(d.valor || 0); if (!(v > 0)) return { ok: true, itens: [] };
  var achados = {};
  function faixa(iso, dias) { var t = new Date(iso + 'T12:00:00'); var a = new Date(t); a.setDate(a.getDate() - dias); var b = new Date(t); b.setDate(b.getDate() + dias);
    var f = function(x) { return x.toISOString().slice(0, 10); }; return [f(a), f(b)]; }
  async function busca(q) {
    for (var pg = 1; pg <= 3; pg++) {
      var r = await finJson('/Api/v3/contas/pagar?limite=100&pagina=' + pg + '&situacoes%5B%5D=1&situacoes%5B%5D=2&situacoes%5B%5D=3&' + q);
      var L = (r.json && r.json.data) || [];
      L.forEach(function(x) { var s = Number(x.situacao); if ([1, 2, 3].indexOf(s) >= 0 && Math.abs(Number(x.valor) - v) < 0.005) achados[x.id] = { id: x.id, valor: Number(x.valor), vencimento: x.vencimento, situacao: s, contatoId: x.contato && x.contato.id }; });
      if (L.length < 100) break;
    }
  }
  var datas = {};
  [d.emissao, d.vencimento].forEach(function(x) { if (/^\d{4}-\d{2}-\d{2}$/.test(x || '')) datas[x] = 1; });
  for (var k in datas) {
    var fx = faixa(k, 2);
    await busca('dataEmissaoInicial=' + fx[0] + '&dataEmissaoFinal=' + fx[1]);
    await busca('dataVencimentoInicial=' + fx[0] + '&dataVencimentoFinal=' + fx[1]);
  }
  var itens = Object.keys(achados).map(function(k) { return achados[k]; });
  for (var i = 0; i < itens.length && i < 6; i++) {
    try { var c = await finJson('/Api/v3/contatos/' + itens[i].contatoId); itens[i].contatoNome = (c.json && c.json.data && c.json.data.nome) || ''; } catch (e) {}
    try { var dd = await finJson('/Api/v3/contas/pagar/' + itens[i].id); var o = dd.json && dd.json.data; if (o) { itens[i].historico = o.historico || ''; itens[i].numeroDocumento = o.numeroDocumento || ''; itens[i].dataEmissao = o.dataEmissao || ''; } } catch (e) {}
  }
  return { ok: true, itens: itens };
}
async function finBling(op, d) {
  if (op === 'verificarDuplicado') return finVerificarDuplicado(d);
  if (op === 'atualizar') return finAtualizar(d);
  if (op === 'criarContato') return finCriarContato(d);
  if (op === 'buscarContato') return finBuscarContato(d);
  if (op === 'lancar') return finLancar(d);
  if (op === 'baixar') return finBaixar(d);
  if (op === 'listas') return finListas();
  if (op === 'difalProposta') return difalProposta(d);
  if (op === 'difalTela') return difalTela(d);
  return { ok: false, erro: 'Operação desconhecida' };
}

// ====================== IMPOSTOS VENDAS / DIFAL (Financeiro › Impostos do app) — v2.9.0 ======================
// Lê a proposta SALVA no Bling: cliente (UF, contribuinte ou não, CPF/CNPJ), UF de entrega, itens e a origem
// de cada produto (0 nacional = 12%; 1/2/3/8 importado = 4%). O cálculo do DIFAL é feito no app.
async function difalGet(path) { var r = await finJson(path); return r.ok ? r.json : null; }
// primeiro valor simples cuja chave bate com a regra (o formato da API interna muda de vez em quando)
function difalAcha(o, re, prof) {
  if (!o || typeof o !== 'object' || (prof || 0) > 3) return undefined;
  var ks = Object.keys(o);
  for (var i = 0; i < ks.length; i++) { var v = o[ks[i]]; if (re.test(ks[i]) && (v === null || typeof v !== 'object') && v !== '' && v != null) return v; }
  for (var j = 0; j < ks.length; j++) { var w = o[ks[j]]; if (w && typeof w === 'object') { var x = difalAcha(w, re, (prof || 0) + 1); if (x !== undefined) return x; } }
  return undefined;
}
function difalNum(s) {
  if (typeof s === 'number') return s;
  var t = String(s == null ? '' : s).replace(/[^\d,.\-]/g, '');
  if (!t) return 0;
  var c = t.lastIndexOf(','), p = t.lastIndexOf('.');
  if (c >= 0 && p >= 0) t = c > p ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, ''); // "101.169,46" (BR) ou "101,169.46" (US)
  else if (c >= 0) t = /^-?\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.'); // "101,169" milhar US / "12,5" decimal BR
  return parseFloat(t) || 0;
}
async function difalIdPorNumero(num) {
  num = String(num || '').replace(/\D/g, ''); if (!num) return '';
  function br(d) { return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear(); }
  var fim = new Date(), ini = new Date(); ini.setFullYear(ini.getFullYear() - 2);
  var url = '/Api/v3/propostas-comerciais/list?pesquisa=' + num + '&unidadesNegocioSelect=0&idPsqCidade=0&psqCidade=&psqEmailCliente=' +
    '&idPsqProduto=0&psqProduto=&idPsqVendedor=0&psqVendedor=&lojasVinculadas=todas&criterioPeriod=' + encodeURIComponent('Período customizado') +
    '&dataOpc=periodo&idLoja=todas&idConfUnidadeNegocio=0&situacaoPesq=sit-&dataIni=' + encodeURIComponent(br(ini)) + '&dataFim=' + encodeURIComponent(br(fim)) + '&pagina=1';
  var j = await difalGet(url);
  var achou = ((j && j.data) || []).filter(function(p) { return String(p.numeroProposta || p.numero || '').trim() === num; })[0];
  return achou ? String(achou.id) : '';
}
async function difalProduto(it) {
  var pid = it.produto && it.produto.id && String(it.produto.id) !== '0' ? String(it.produto.id) : '';
  var cod = String(it.codigo || (it.produto && it.produto.codigo) || '').trim();
  if (!pid && cod) {
    var l = await difalGet('/Api/v3/produtos?limite=10&pesquisa=' + encodeURIComponent(cod));
    var m = ((l && l.data) || []).filter(function(p) { return String(p.codigo || '').trim() === cod; })[0];
    if (!m) { l = await difalGet('/Api/v3/produtos?codigos[]=' + encodeURIComponent(cod)); m = ((l && l.data) || []).filter(function(p) { return String(p.codigo || '').trim() === cod; })[0]; }
    if (m) pid = String(m.id);
  }
  if (!pid) return { achou: false };
  var pj = await difalGet('/Api/v3/produtos/' + pid); var p = pj && pj.data;
  if (!p) return { achou: false };
  var o = difalAcha(p.tributacao || p, /^origem$/i);
  return { achou: true, origem: o === undefined ? null : parseInt(o, 10), ncm: String(difalAcha(p.tributacao || p, /^ncm$|^classFiscal$/i) || '') };
}
// Preenche os preços com DIFAL nos campos da proposta aberta (sem salvar). Confere nº, código e preço atual de cada item.
function difalFmt(v, casas) { return Number(v).toFixed(casas).replace('.', ','); }
function difalSetar(el, txt) {
  var set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  el.focus(); set.call(el, txt);
  ['input', 'keyup', 'change', 'blur'].forEach(function(t) { el.dispatchEvent(new Event(t, { bubbles: true })); });
}
async function difalTela(d) {
  var num = fld('numeroProposta');
  if (!num) return { ok: false, erro: 'Esta aba não está na tela de edição da proposta. Abra a proposta no Bling (editando) e clique de novo.' };
  if (d.numero && num.replace(/\D/g, '') !== String(d.numero).replace(/\D/g, '')) return { ok: false, erro: 'A proposta aberta na tela é a Nº ' + num + ', não a Nº ' + d.numero + '.' };
  var pus = document.querySelectorAll('[name="itens[precounitario][]"]'), cods = document.querySelectorAll('[name="itens[codigo][]"]');
  var L = d.itens || [], dif = [];
  L.forEach(function(x) {
    var el = pus[x.i], cod = cods[x.i] ? String(cods[x.i].value || '').trim() : '';
    if (!el) { dif.push('item ' + (x.i + 1) + ' não está na tela'); return; }
    if (x.codigo && cod && cod !== String(x.codigo).trim()) { dif.push('item ' + (x.i + 1) + ': código ' + cod + ' na tela, ' + x.codigo + ' no salvo'); return; }
    var atual = difalNum(el.value);
    if (Math.abs(atual - Number(x.antes)) > 0.01) dif.push('item ' + (x.i + 1) + (cod ? ' (' + cod + ')' : '') + ': R$ ' + difalFmt(atual, 2) + ' na tela, R$ ' + difalFmt(x.antes, 2) + ' no salvo');
  });
  if (dif.length) return { ok: false, erro: 'A tela tem alterações que ainda não foram salvas (' + dif.slice(0, 3).join('; ') + (dif.length > 3 ? '…' : '') + '). Salve a proposta no Bling, calcule de novo e aplique.' };
  var n = 0;
  L.forEach(function(x) {
    var el = pus[x.i], casas = ((String(el.value).split(',')[1] || '').length) || 2;
    difalSetar(el, difalFmt(x.valor, Math.max(2, casas))); n++;
  });
  await new Promise(function(r) { setTimeout(r, 600); });
  return { ok: true, alterados: n, totalTela: fld('totalOrcamento') };
}
async function difalProposta(d) {
  var id = String(d.id || '').replace(/\D/g, '');
  if (!id && d.numero) { id = await difalIdPorNumero(d.numero); if (!id) return { ok: false, erro: 'Não achei a proposta Nº ' + d.numero + ' no Bling (últimos 2 anos).' }; }
  if (!id) return { ok: false, erro: 'Informe o número da proposta.' };
  var pj = await difalGet('/Api/v3/propostas-comerciais/' + id); var p = pj && pj.data;
  if (!p) return { ok: false, erro: 'Não consegui abrir a proposta no Bling. Ela já foi salva?' };
  var c = p.contato || {}, cid = c.id ? String(c.id) : '';
  var cad = {}, cad2 = {};
  if (cid) {
    var r1 = await difalGet('/Api/v3/contatos/' + cid); cad = (r1 && r1.data) || {};
    var r2 = await difalGet('/Api/v3/contatos/listagem/' + cid); cad2 = (r2 && r2.data) || {};
  }
  var g = (cad.endereco && cad.endereco.geral) || {};
  var doc = String(cad.numeroDocumento || cad.cpf_cnpj || cad2.cnpj || cad2.cpf_cnpj || c.cnpj || c.cpf_cnpj || '').replace(/\D/g, '');
  var ind = cad.indicadorIe; if (ind == null || ind === '') ind = difalAcha(cad2, /^(indicadorIe|indicador_ie|indIEDest|contribuinte)$/i); if (ind == null || ind === '') ind = difalAcha(cad, /^(indicadorIe|indicador_ie|indIEDest|contribuinte)$/i);
  var tx = p.transporte || {}, et = tx.etiqueta || null;
  var itens = (p.itens || []).map(function(it) {
    return { codigo: String(it.codigo || (it.produto && it.produto.codigo) || ''), descricao: it.descricao || (it.produto && it.produto.descricao) || '',
      qtd: difalNum(it.quantidade), valor: difalNum(it.valor), descPct: difalNum(it.desconto), produto: it.produto || null };
  });
  // origem/NCM de cada produto (4 por vez). Modo leve (popup da extensão): só cliente e entrega, sem consultar produtos.
  var fila = d.leve ? [] : itens.slice(), cache = {};
  async function w() { while (fila.length) { var it = fila.shift(); var k = it.codigo || ('#' + Math.random()); if (!cache[k]) { try { cache[k] = await difalProduto(it); } catch (e) { if (e.message === 'SESSAO') throw e; cache[k] = { achou: false }; } } Object.assign(it, cache[k]); delete it.produto; } }
  await Promise.all([w(), w(), w(), w()]);
  var vend = p.vendedor || {};
  return { ok: true, dados: {
    id: id, numero: String(p.numero || p.numeroProposta || ''), data: p.data || '', situacao: p.situacao || '',
    vendedor: p.nomeVendedor || vend.nome || '',
    cliente: { id: cid, nome: c.nome || cad.nome || cad2.nome || '', doc: doc, tipo: String(cad.tipo || cad2.tipo || cad2.tipoPessoa || (doc.length === 11 ? 'F' : doc.length === 14 ? 'J' : '')).toUpperCase(),
      indIe: ind == null ? '' : String(ind), ie: String(cad.ie || cad2.ie || cad2.ie_rg || cad2.inscricaoEstadual || ''),
      uf: String(g.uf || cad2.uf || c.uf || '').toUpperCase(), municipio: g.municipio || cad2.cidade || c.cidade || '' },
    entrega: et ? { uf: String(et.uf || '').toUpperCase(), municipio: et.municipio || '' } : null,
    total: difalNum(p.total), totalProdutos: difalNum(p.totalProdutos), frete: difalNum(tx.frete), outras: difalNum(p.outrasDespesas), desconto: difalNum(p.desconto),
    itens: itens, lidoEm: Date.now()
  } };
}


// ====================== REATIVAÇÃO (aba Lead › Reativação WhatsApp do app) — v2.2.0 ======================
// Lê os contatos (telefones/CNPJ) e as vendas dos últimos N meses com a sessão do Bling já logada e devolve,
// por cliente: última compra (data e valor), nº de compras, total e vendedor. O app guarda no Firebase.
// blingGet fica dentro do bloco "if (!window.__maContentLoaded)" e, por ser async, não é visível aqui fora: cópia própria
async function rvBlingGet(path) {
  for (var t = 0; ; t++) {
    var x = await fetch(path, { credentials: 'include', headers: { Accept: 'application/json' } });
    if (x.status === 401 || x.status === 403) throw new Error('SESSAO');
    if (x.ok) return x.json();
    if (x.status >= 500 && t < 3) { await new Promise(function(r) { setTimeout(r, 2500 * (t + 1)); }); continue; }
    throw new Error('HTTP ' + x.status);
  }
}
async function reativacaoBling(meses) {
  function dig(t) { return String(t == null ? '' : t).replace(/\D/g, ''); }
  function nrm(t) { return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(ltda|me|epp|eireli|sa|s a)\b/g, ' ').replace(/\s+/g, ' ').trim(); }
  function br(d) { return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear(); }
  function isoData(t) { var s = String(t || ''); var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0]; m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; }
  // qualquer campo com cara de telefone (o formato da API interna muda de tempos em tempos)
  function fones(c) {
    var out = [];
    (function vai(o, prof) {
      if (!o || typeof o !== 'object' || prof > 2) return;
      Object.keys(o).forEach(function(k) {
        var v = o[k];
        if (v && typeof v === 'object') { vai(v, prof + 1); return; }
        if (!/fone|celular|telefone|whats|mobile/i.test(k)) return;
        String(v == null ? '' : v).split(/[\/,;|]| e /).forEach(function(x) { var d = dig(x); if (d.length >= 10 && d.length <= 13 && out.indexOf(d) === -1) out.push(d); });
      });
    })(c, 0);
    return out.slice(0, 4);
  }
  var con = {}, porNome = {}, nCon = 0;
  for (var pg = 1; pg <= 400; pg++) {
    var r = await finJson('/Api/v3/contatos?limite=100&pagina=' + pg);
    if (!r.ok) { if (pg === 1) throw new Error('O Bling recusou a lista de contatos (HTTP ' + r.status + ')'); break; }
    var l = (r.json && r.json.data) || [];
    l.forEach(function(c) {
      if (!c || !c.id) return;
      con[c.id] = { n: c.nome || c.fantasia || '', d: dig(c.cpf_cnpj || c.numeroDocumento || c.cnpj || c.documento || ''), f: fones(c) };
      var k = nrm(c.nome); if (k && !porNome[k]) porNome[k] = c.id;
      nCon++;
    });
    if (l.length < 100) break;
  }
  // contatos da lista às vezes vêm sem telefone: completa só os que compraram (abaixo)
  var fim = new Date(), ini = new Date(); ini.setMonth(ini.getMonth() - Math.max(1, Math.min(60, +meses || 24)));
  var base = '/Api/v3/vendasinternal/list?pesquisa=&idContatoConsulta=0&unidadesNegocioSelect=0&toggleDefinirSituacaoPadrao=false&fatura=T&idPsqVendedor=0&psqVendedor=&idProduto=0&nomePsqProduto=' +
    '&lojasVinculadas=todas&criterio=periodo&criterioPeriod=' + encodeURIComponent('Período customizado') + '&idVendedor=0&idTransportador=0&idLoja=todas&idConfUnidadeNegocio=0&situacaoEnvioFatura=T&idContato=0&view=default' +
    '&dataIni=' + encodeURIComponent(br(ini)) + '&dataFim=' + encodeURIComponent(br(fim));
  var cli = {}, vistos = {}, nV = 0, semVinc = 0, campos = null;
  for (var p = 1; p <= 300; p++) {
    var j = await rvBlingGet(base + '&pagina=' + p);
    var vs = (j && j.data) || [], novos = 0;
    vs.forEach(function(v) {
      if (vistos[v.id]) return; vistos[v.id] = 1; novos++;
      if (!campos) campos = Object.keys(v).slice(0, 40);
      if (String(v.idSituacao) === '12') return; // cancelado
      var cid = v.idContato || (v.contato && v.contato.id) || v.idCliente || '';
      if (!cid || !con[cid]) { var pn = porNome[nrm(v.nome || (v.contato && v.contato.nome))]; if (pn) cid = pn; }
      var k = cid ? 'c' + cid : 'n' + nrm(v.nome).slice(0, 60).replace(/ /g, '_');
      if (!cid) semVinc++;
      if (k === 'n') return;
      var dt = isoData(v.data || v.dataEmissao), tot = numX(v.totalVenda != null ? v.totalVenda : v.total);
      var o = cli[k] || (cli[k] = { n: (cid && con[cid] && con[cid].n) || v.nome || '', d: (cid && con[cid] && con[cid].d) || '', f: (cid && con[cid] && con[cid].f) || [], cid: cid || '', uc: '', uv: 0, q: 0, tot: 0, vd: '' });
      o.q++; o.tot = Math.round((o.tot + (tot || 0)) * 100) / 100; nV++;
      if (dt && dt >= o.uc) { o.uc = dt; o.uv = tot || 0; var vd = v.vendedor && typeof v.vendedor === 'object' ? v.vendedor.nome : (v.nomeVendedor || v.vendedor || ''); o.vd = String(vd || '').slice(0, 40); }
    });
    if (vs.length < 100 || !novos) break;
  }
  // v2.7.4: cotações (propostas comerciais) do mesmo período — a data da última cotação é o "último contato"
  var baseQ = '/Api/v3/propostas-comerciais/list?pesquisa=&unidadesNegocioSelect=0&idPsqCidade=0&psqCidade=&psqEmailCliente=&idPsqProduto=0&psqProduto=&idPsqVendedor=0&psqVendedor=' +
    '&lojasVinculadas=todas&criterioPeriod=' + encodeURIComponent('Período customizado') + '&dataOpc=periodo&idLoja=todas&idConfUnidadeNegocio=0&situacaoPesq=' + encodeURIComponent('sit-') +
    '&dataIni=' + encodeURIComponent(br(ini)) + '&dataFim=' + encodeURIComponent(br(fim));
  var vistosQ = {}, nQ = 0, erroQ = '';
  try {
    for (var pq = 1; pq <= 300; pq++) {
      var jq = await rvBlingGet(baseQ + '&pagina=' + pq);
      var lq = (jq && jq.data) || [], novosQ = 0;
      lq.forEach(function(q) {
        if (!q || vistosQ[q.id]) return; vistosQ[q.id] = 1; novosQ++;
        if (/or[cç]amento\s*vago/i.test(String(q.nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) return;
        var cid = q.idContato || (q.contato && q.contato.id) || q.idCliente || '';
        if (!cid || !con[cid]) { var pn = porNome[nrm(q.nome || (q.contato && q.contato.nome))]; if (pn) cid = pn; }
        var k = cid ? 'c' + cid : 'n' + nrm(q.nome).slice(0, 60).replace(/ /g, '_');
        if (k === 'n') return;
        var o = cli[k] || (cli[k] = { n: (cid && con[cid] && con[cid].n) || q.nome || '', d: (cid && con[cid] && con[cid].d) || '', f: (cid && con[cid] && con[cid].f) || [], cid: cid || '', uc: '', uv: 0, q: 0, tot: 0, vd: '' });
        var dt = isoData(q.data || q.dataEmissao), tot = numX(q.totalOrcamento != null ? q.totalOrcamento : q.total);
        o.nq = (o.nq || 0) + 1; nQ++;
        if (dt && dt >= (o.uq || '')) { o.uq = dt; o.qv = tot || 0; var vq = q.vendedor && typeof q.vendedor === 'object' ? q.vendedor.nome : (q.nomeVendedor || q.vendedor || ''); if (vq) o.vq = String(vq).slice(0, 40); }
      });
      if (lq.length < 100 || !novosQ) break;
    }
  } catch (e) { if (e.message === 'SESSAO') throw e; erroQ = String(e.message || e); }
  // quem comprou/cotou mas veio sem telefone na lista: abre o cadastro (no máximo 800, 4 por vez)
  var falta = Object.keys(cli).filter(function(k) { return cli[k].cid && !cli[k].f.length; }).slice(0, 800);
  async function w() {
    while (falta.length) {
      var k = falta.shift();
      try { var c = (await rvBlingGet('/Api/v3/contatos/' + cli[k].cid)).data || {}; cli[k].f = fones(c); if (!cli[k].d) cli[k].d = dig(c.numeroDocumento || c.cpf_cnpj || ''); }
      catch (e) { if (e.message === 'SESSAO') throw e; }
    }
  }
  await Promise.all([w(), w(), w(), w()]);
  Object.keys(cli).forEach(function(k) { delete cli[k].cid; });
  return { ok: true, cli: cli, contatos: nCon, vendas: nV, cotacoes: nQ, erroCotacoes: erroQ, clientes: Object.keys(cli).length, semVinculo: semVinc, campos: campos || [], meses: +meses || 24 };
}
