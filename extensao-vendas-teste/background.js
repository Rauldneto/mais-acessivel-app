importScripts('fb-auth.js'); // todo acesso ao banco leva o token do usuário logado no app

// ── v3.0.2: "✅ Marcar como lido" em TODAS as notificações (Raul, 15/12/2026) ──
// Toda notificação da extensão fica na tela até confirmar, leva a frase de responsabilidade e o botão.
// Quem confirmou e quando: Firebase notifLidas/{usuario}/{push} = {t, u, tit, txt, origem: 'extensao'}.
var NOTIF_FRASE = 'Ao marcar como lido, você confirma que viu este aviso e fica responsável por ele.';
if (chrome.notifications) (function() {
  var criar = chrome.notifications.create.bind(chrome.notifications);
  chrome.notifications.create = function(id, op, cb) {
    if (id && typeof id === 'object') { cb = op; op = id; id = 'ma' + Date.now(); }
    op = Object.assign({}, op || {});
    var corpo = String(op.message || '');
    op.message = (corpo ? corpo + '\n' : '') + '✅ ' + NOTIF_FRASE;
    op.requireInteraction = true;
    op.buttons = [{ title: '✅ Marcar como lido' }];
    chrome.storage.local.get(['notifInfo'], function(s) {
      var info = s.notifInfo || {}; info[id] = { tit: String(op.title || ''), txt: corpo, em: Date.now() };
      var ks = Object.keys(info); if (ks.length > 80) ks.sort(function(x, y) { return info[x].em - info[y].em; }).slice(0, ks.length - 80).forEach(function(k) { delete info[k]; });
      chrome.storage.local.set({ notifInfo: info });
    });
    return cb ? criar(id, op, cb) : criar(id, op);
  };
  chrome.notifications.onButtonClicked.addListener(function(id, idx) {
    if (idx !== 0) return;
    chrome.notifications.clear(id);
    chrome.storage.local.get(['appUsuario', 'notifInfo'], function(s) {
      var info = s.notifInfo || {}, n = info[id] || {}; delete info[id]; chrome.storage.local.set({ notifInfo: info });
      if (!s.appUsuario) return;
      fetch(FB + '/notifLidas/' + encodeURIComponent(chatK(s.appUsuario)) + '.json', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ t: Date.now(), u: s.appUsuario, tit: String(n.tit || '').slice(0, 160), txt: String(n.txt || '').replace(/\s+/g, ' ').slice(0, 300), origem: 'extensao' }) }).catch(function() {});
    });
  });
})();

// ── Loja do Chrome x modo desenvolvedor (v2.1.9) ──
// A versão da loja (instalada automaticamente pela política do Windows) responde "estou aqui".
// A do modo desenvolvedor pergunta ao abrir e a cada minuto; se a da loja responder, ela se desinstala
// sozinha (a pasta C:\MaisAcessivel fica, só sai da lista do Chrome). Loja antiga (sem resposta) = nada muda.
var LOJA_ID = 'ojhkakepmgbmhnfoabkmmjbpilmhhmpj';
if (chrome.runtime.id === LOJA_ID) {
  chrome.runtime.onMessageExternal.addListener(function(msg, sender, responder) {
    if (msg && msg.tipo === 'maLojaPresente') responder({ loja: true, versao: chrome.runtime.getManifest().version });
  });
} else {
  var sairSeLojaPresente = function() {
    try {
      chrome.runtime.sendMessage(LOJA_ID, { tipo: 'maLojaPresente' }, function(r) {
        if (chrome.runtime.lastError || !r || !r.loja) return;
        try { chrome.management.uninstallSelf({ showConfirmDialog: false }); } catch (e) {}
      });
    } catch (e) {}
  };
  sairSeLojaPresente();
  chrome.alarms.onAlarm.addListener(function(a) { if (a.name === 'waAlerta') sairSeLojaPresente(); });
  chrome.runtime.onMessage.addListener(function(msg) { if (msg && msg.action === 'sairDevPorLoja') sairSeLojaPresente(); return false; });
}

// Service worker: faz a ponte entre o app (aba Cotações) e o Bling para a
// conferência em lote. O app fala com app-bridge.js, que abre uma porta
// "auditoria" aqui; daqui as consultas são feitas DENTRO de uma aba do Bling
// (usando a sessão já logada do usuário).

var BLING_URL = 'https://www.bling.com.br/orcamentos.php';
var APP_URL = 'https://rauldneto.github.io/mais-acessivel-app/';

function enviar(tabId, msg) {
  return new Promise(function(res, rej) {
    chrome.tabs.sendMessage(tabId, msg, function(r) {
      if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message));
      else res(r);
    });
  });
}
function esperar(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

async function pronta(tabId) {
  for (var i = 0; i < 3; i++) {
    try { var r = await enviar(tabId, { action: 'ping' }); if (r && r.ok) return true; } catch (e) {}
    try { await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['content.js'] }); } catch (e) {}
    await esperar(800);
  }
  return false;
}

async function aguardarCarregar(tabId) {
  for (var i = 0; i < 40; i++) {
    var t = await chrome.tabs.get(tabId);
    if (t.status === 'complete') return t;
    await esperar(500);
  }
  return chrome.tabs.get(tabId);
}

async function obterAbaBling() {
  var abas = await chrome.tabs.query({ url: 'https://www.bling.com.br/*' });
  var aba = abas.find(function(t) { return !/login/i.test(t.url || ''); });
  var criada = false;
  // Não abre aba do Bling sozinha: se não houver uma aba logada, pede para a pessoa abrir e fazer login.
  if (!aba) throw new Error('SESSAO');
  aba = await aguardarCarregar(aba.id);
  if (/login/i.test(aba.url || '')) throw new Error('SESSAO');
  if (!(await pronta(aba.id))) throw new Error('Não consegui conectar à aba do Bling. Recarregue o Bling (F5) e tente de novo.');
  return { id: aba.id, criada: criada };
}

chrome.runtime.onConnect.addListener(function(port) {
  if (port.name !== 'auditoria') return;
  var ativo = true;
  port.onDisconnect.addListener(function() { ativo = false; });
  function post(m) { if (ativo) try { port.postMessage(m); } catch (e) {} }

  port.onMessage.addListener(async function(msg) {
    if (msg.type === 'relacionados') {
      var ab = null;
      try {
        post({ type: 'status', texto: 'Conectando ao Bling...' });
        ab = await obterAbaBling();
        post({ type: 'status', texto: 'Lendo as vendas dos últimos 12 meses (pode levar alguns minutos)...' });
        var r = await enviar(ab.id, { action: 'calcRelacionados' });
        if (!r || r.erro) throw new Error((r && r.erro) || 'Falha ao calcular');
        post({ type: 'fim', resumo: r });
      } catch (e) {
        var m2 = String(e.message || e);
        post({ type: 'erro', msg: m2 === 'SESSAO' ? 'Você não está logado no Bling. Abra https://www.bling.com.br numa aba, faça login e tente de novo.' : m2 });
      } finally { if (ab && ab.criada) { try { chrome.tabs.remove(ab.id); } catch (e) {} } }
      return;
    }
    if (msg.type === 'perdas') { levantarPerdas(msg.filtro || {}, post, function() { return ativo; }); return; }
    if (msg.type === 'situacao') {
      var ab2 = null;
      try {
        ab2 = await obterAbaBling();
        var rr = await enviar(ab2.id, { action: 'mudarSituacao', id: msg.filtro.id, situacao: msg.filtro.situacao });
        if (!rr || rr.erro) throw new Error((rr && rr.erro) || 'Sem resposta do Bling');
        post({ type: 'fim', ok: true });
      } catch (e) { var m3 = String(e.message || e); post({ type: 'erro', msg: m3 === 'SESSAO' ? 'Você não está logado no Bling. Abra https://www.bling.com.br numa aba, faça login e tente de novo.' : m3 }); }
      finally { if (ab2 && ab2.criada) { try { chrome.tabs.remove(ab2.id); } catch (e) {} } }
      return;
    }
    if (msg.type === 'reativacao') {
      var ab3 = null;
      try {
        post({ type: 'status', texto: 'Conectando ao Bling...' });
        ab3 = await obterAbaBling();
        post({ type: 'status', texto: 'Lendo contatos e vendas do Bling (pode levar alguns minutos)...' });
        var r3 = await enviar(ab3.id, { action: 'reativacaoBling', meses: (msg.filtro || {}).meses || 24 });
        if (!r3 || r3.erro) throw new Error((r3 && r3.erro) || 'Falha ao ler o Bling');
        post({ type: 'fim', dados: r3 });
      } catch (e) { var m4 = String(e.message || e); post({ type: 'erro', msg: m4 === 'SESSAO' ? 'Você não está logado no Bling. Abra https://www.bling.com.br numa aba, faça login e tente de novo.' : m4 }); }
      finally { if (ab3 && ab3.criada) { try { chrome.tabs.remove(ab3.id); } catch (e) {} } }
      return;
    }
    if (msg.type !== 'auditar') return;
    var aba = null;
    try {
      post({ type: 'status', texto: 'Conectando ao Bling...' });
      aba = await obterAbaBling();
      post({ type: 'status', texto: 'Buscando a lista de propostas...' });
      var lista = await enviar(aba.id, { action: 'listarPropostas', filtro: msg.filtro || {} });
      if (!lista || lista.erro) throw new Error((lista && lista.erro) || 'Falha ao listar propostas');
      post({ type: 'lista', total: lista.itens.length });
      // Cache: cotações fechadas (Concluído/Não aprovado/Aprovado) não mudam — reaproveita a conferência salva.
      var FECHADAS = ['Concluído', 'Não aprovado', 'Aprovado'];
      var meses = {};
      lista.itens.forEach(function(p) { if (p.data) meses[p.data.slice(0, 7)] = 1; });
      var cache = {};
      try { cache = (await enviar(aba.id, { action: 'cacheGet', meses: Object.keys(meses) })) || {}; } catch (e) {}
      var fila = [], feitos = 0, novosCache = {};
      lista.itens.forEach(function(p) {
        var c = cache[p.id];
        if (c && FECHADAS.indexOf(p.situacao) !== -1 && c.situacao === p.situacao) {
          feitos++;
          post({ type: 'item', feitos: feitos, item: Object.assign({}, p, c, { cache: true }) });
        } else fila.push(p);
      });
      async function trabalhador() {
        while (fila.length && ativo) {
          var p = fila.shift(), r;
          try { r = await enviar(aba.id, { action: 'auditarProposta', id: p.id }); }
          catch (e) { r = { id: p.id, falha: String(e.message || e) }; }
          feitos++;
          var item = Object.assign({}, p, r || {});
          if (r && !r.falha && FECHADAS.indexOf(item.situacao) !== -1 && p.data) {
            novosCache[p.data.slice(0, 7) + '/' + p.id] = { situacao: item.situacao, numero: item.numero, cliente: item.cliente, vendedor: item.vendedor,
              total: item.total, fone: item.fone || '', itens: item.itens || [], erros: item.erros || [], avisos: item.avisos || [] };
          }
          post({ type: 'item', feitos: feitos, item: item });
        }
      }
      await Promise.all([trabalhador(), trabalhador(), trabalhador(), trabalhador()]);
      if (Object.keys(novosCache).length) { try { await enviar(aba.id, { action: 'cacheSet', dados: novosCache }); } catch (e) {} }
      post({ type: 'fim' });
    } catch (e) {
      var m = String(e.message || e);
      post({ type: 'erro', msg: m === 'SESSAO' ? 'Você não está logado no Bling. Abra https://www.bling.com.br numa aba, faça login e tente de novo.' : m });
    } finally {
      if (aba && aba.criada) { try { chrome.tabs.remove(aba.id); } catch (e) {} }
    }
  });
});


// ====================== WHATSAPP (etiquetas e tempo de resposta) ======================
// Só roda nos computadores onde "Este computador sincroniza o WhatsApp" estiver ligado no popup.
// Lê APENAS a lista de conversas (etiquetas, hora da última mensagem do cliente e nossa). Não lê texto, não envia nada.
var FB = 'https://maisacessivel-1d0ad-default-rtdb.firebaseio.com';

function coletarWA() {
  try {
    var C = window.require('WAWebCollections');
    var labels = {};
    C.Label.getModelsArray().forEach(function(l) { labels[l.id] = l.name; });
    var SIS = { notification_template: 1, e2e_notification: 1, gp2: 1, revoked: 1, ciphertext: 1, protocol: 1, notification: 1, call_log: 1 };
    var out = [], docs = [], pdfs = [], vistoDoc = {}, vistos = {};
    // v2.3.3: diagnóstico (quantas conversas o WhatsApp Web tem e quantas ficaram de fora) + etiquetas lidas também da lista de etiquetas
    var diag = { chats: 0, grupos: 0, semFone: 0, contatos: 0, contatosSalvos: 0, porEtiqueta: {}, extras: 0, fontes: [] };
    function foneDe(id) {
      try {
        if (!id) return '';
        var srv = id.server || String(id._serialized || id).split('@')[1];
        if (srv === 'g.us' || srv === 'broadcast' || srv === 'newsletter') return '';
        var ct = C.Contact.get(id);
        var pn = ct && ct.phoneNumber;
        if (pn) return String(pn.user || String(pn._serialized || pn).split('@')[0]).replace(/\D/g, '');
        if (srv === 'c.us') return String(id.user || String(id._serialized || id).split('@')[0]).replace(/\D/g, '');
      } catch (e) {}
      return '';
    }
    C.Chat.getModelsArray().forEach(function(c) {
      diag.chats++;
      if (c.isGroup || !c.id || c.id.server === 'broadcast' || c.id.server === 'newsletter' || c.id.server === 'g.us') { diag.grupos++; return; }
      var ct = c.contact || C.Contact.get(c.id);
      var pn = ct && ct.phoneNumber;
      pn = pn ? (pn.user || String(pn._serialized || pn).split('@')[0]) : (c.id.server === 'c.us' ? c.id.user : '');
      if (!pn) { diag.semFone++; return; }
      vistos[String(pn).replace(/\D/g, '')] = 1;
      var uc = 0, un = 0;
      (c.msgs ? c.msgs.getModelsArray() : []).forEach(function(mm) {
        if (SIS[mm.type]) return;
        if (mm.id && mm.id.fromMe) { if (mm.t > un) un = mm.t; } else { if (mm.t > uc) uc = mm.t; }
      });
      // v2.1.4: propostas do Bling enviadas na conversa (link doc.view ou PDF "Proposta 1234")
      (c.msgs ? c.msgs.getModelsArray() : []).forEach(function(mm) {
        var txt = String(mm.body && mm.type !== 'image' && mm.type !== 'document' ? mm.body : '') + ' ' + String(mm.caption || '') + ' ' + String(mm.matchedText || '');
        var re = /bling\.com\.br\/doc\.view\.php\?id=([a-f0-9]{20,})/gi, x;
        while ((x = re.exec(txt))) { var hh = x[1].toLowerCase(), kk = pn + hh; if (!vistoDoc[kk]) { vistoDoc[kk] = 1; docs.push({ p: String(pn).replace(/\D/g, ''), h: hh, t: mm.t || 0 }); } }
        var fn = String(mm.filename || '');
        var y = fn.match(/proposta[^0-9]{0,12}(\d{3,6})/i);
        if (y) pdfs.push({ p: String(pn).replace(/\D/g, ''), n: y[1], t: mm.t || 0 });
      });
      out.push({ p: String(pn).replace(/\D/g, ''), n: (ct && (ct.name || ct.verifiedName || ct.pushname)) || c.formattedTitle || '',
        e: (c.labels || []).map(function(id) { return labels[id] || String(id); }), uc: uc, un: un, t: c.t || 0, nl: c.unreadCount || 0 });
    });
    // Etiquetas de contatos cuja conversa NÃO está carregada no WhatsApp Web (o Web só traz ~3 meses de conversas,
    // mas as etiquetas são sincronizadas inteiras). Tenta 3 fontes; cada uma protegida, nada quebra a sincronização.
    var extra = {};
    function addExtra(id, nomeEtq, nome) {
      var p = foneDe(id); if (!p || p.length < 10 || vistos[p]) return;
      var o = extra[p] || (extra[p] = { p: p, n: '', e: [], uc: 0, un: 0, t: 0, nl: 0, x: 1 });
      if (nomeEtq && o.e.indexOf(nomeEtq) === -1) o.e.push(nomeEtq);
      if (!o.n) { try { var ct = C.Contact.get(id); o.n = (ct && (ct.name || ct.verifiedName || ct.pushname)) || nome || ''; } catch (e) {} }
    }
    try {
      C.Label.getModelsArray().forEach(function(l) {
        var nm = l.name, info = { count: l.count != null ? l.count : null, itens: null };
        try {
          var col = l.labelItemCollection || l.labelItems;
          var arr = col ? (col.getModelsArray ? col.getModelsArray() : (Array.isArray(col) ? col : [])) : [];
          info.itens = arr.length;
          if (arr.length && diag.fontes.indexOf('labelItem') === -1) diag.fontes.push('labelItem');
          arr.forEach(function(it) { var pid = it.parentId || it.parentJid || (it.id && it.id.parentId) || it.id; addExtra(pid, nm); });
        } catch (e) { info.erro = String(e && e.message || e).slice(0, 80); }
        info.nome = nm; diag.porEtiqueta[String(nm || '_').replace(/[.#$\/\[\]]/g, '_').slice(0, 80) || '_'] = info; // Firebase não aceita . # $ / [ ] em chave
      });
    } catch (e) { diag.erroLabel = String(e && e.message || e).slice(0, 120); }
    try {
      C.Contact.getModelsArray().forEach(function(ct) {
        diag.contatos++;
        if (ct.isMyContact) diag.contatosSalvos++;
        var ls = ct.labels || [];
        if (ls.length && diag.fontes.indexOf('contato') === -1) diag.fontes.push('contato');
        ls.forEach(function(id) { addExtra(ct.id, labels[id] || String(id)); });
      });
    } catch (e) { diag.erroContato = String(e && e.message || e).slice(0, 120); }
    Object.keys(extra).forEach(function(p) { if (extra[p].e.length) { out.push(extra[p]); diag.extras++; } });
    try { diag.modulosLabel = Object.keys(C).filter(function(k) { return /label/i.test(k); }); } catch (e) {}
    return { ok: true, chats: out, docs: docs, pdfs: pdfs, diag: diag, labels: Object.keys(labels).map(function(k) { return labels[k]; }) };
  } catch (e) { return { ok: false, erro: String(e && e.message || e) }; }
}

async function sincronizarWA(manual) {
  var cfg = await chrome.storage.local.get(['waSync', 'waNome']);
  // v2.0.6: sempre ligado — todo computador com o WhatsApp Web aberto sincroniza sozinho (não precisa marcar nada)
  var abas = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (!abas.length) return { ok: false, erro: 'WhatsApp Web não está aberto neste computador' };
  if (!cfg.waSync) chrome.storage.local.set({ waSync: true });
  // v2.8.4: o número usado no Envio em Massa não entra na sincronização (não mistura com as conversas da loja)
  try { var AL = await waAbaLogada();
    if (AL.tab) { if ((await waEnvioNums()).indexOf(AL.me) !== -1) return { ok: false, erro: 'Este WhatsApp Web é o número de envio em massa — não sincroniza' }; abas = [AL.tab]; } } catch (e) {}
  var res = await chrome.scripting.executeScript({ target: { tabId: abas[0].id }, world: 'MAIN', func: coletarWA });
  var r = res && res[0] && res[0].result;
  if (!r || !r.ok) return { ok: false, erro: (r && r.erro) || 'Não consegui ler o WhatsApp Web (ele terminou de carregar?)' };
  if (!r.chats.length) return { ok: false, erro: 'WhatsApp Web aberto mas sem conversas (não está logado ou ainda carregando)' }; // v2.1.7: não apaga a sincronização boa
  var dados = {};
  // conversa carregada: grava tudo; contato só pela etiqueta (conversa antiga): grava só nome/etiquetas, sem apagar as datas que já existiam
  r.chats.forEach(function(c) { if (!c.p) return; if (c.x) { dados[c.p + '/e'] = c.e; dados[c.p + '/x'] = 1; if (c.n) dados[c.p + '/n'] = c.n; } else dados[c.p] = { n: c.n, e: c.e, uc: c.uc, un: c.un, t: c.t, nl: c.nl }; });
  var x = await fetch(FB + '/waChats.json', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) });
  if (!x.ok) return { ok: false, erro: 'Firebase ' + x.status };
  var meta = { ts: Date.now(), conversas: r.chats.length - ((r.diag && r.diag.extras) || 0), etiquetas: r.labels, maquina: cfg.waNome || '', diag: r.diag || null };
  var xm = await fetch(FB + '/waMeta.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) });
  if (!xm.ok) { meta.diag = null; await fetch(FB + '/waMeta.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) }); } // nunca deixa a data parada por causa do diagnóstico
  await chrome.storage.local.set({ waUltima: meta.ts, waUltimaQtd: meta.conversas });
  vincularPropostas(r.docs || [], r.pdfs || []).catch(function() {});
  recalcularCobrancas().catch(function() {});
  return { ok: true, conversas: meta.conversas };
}

// ====================== v2.1.4: CONVERSA ↔ COTAÇÃO PELA PROPOSTA ENVIADA ======================
// O vendedor manda no WhatsApp o link bling.com.br/doc.view.php?id=... da proposta. Com o Bling logado, a página desse link
// diz "Proposta Comercial N° 6913 (CLIENTE)". Lemos uma vez cada link e gravamos:
//   waDocs/{id do link} = {n, cli, p, ts}       (cache: cada link é lido só uma vez)
//   waDocLink/{telefone}/{nº proposta} = ts      (o app usa isto ANTES do telefone e do nome)
var vincRodando = false;
async function vincularPropostas(docs, pdfs) {
  if (vincRodando) return; vincRodando = true; var ab = null;
  try {
    var link = {};
    pdfs.forEach(function(d) { (link[d.p] = link[d.p] || {})[d.n] = Math.max((link[d.p][d.n] || 0), d.t * 1000); });
    if (docs.length) {
      var cache = (await fbJ('waDocs')) || {}, falta = [];
      docs.forEach(function(d) { var c = cache[d.h]; if (c && c.n) (link[d.p] = link[d.p] || {})[c.n] = Math.max((link[d.p][c.n] || 0), d.t * 1000); else if (!c && falta.indexOf(d.h) === -1) falta.push(d.h); });
      if (falta.length) {
        ab = await obterAbaBling();
        var r = await enviar(ab.id, { action: 'docTitulos', ids: falta.slice(0, 25) });
        var novos = {};
        ((r && r.itens) || []).forEach(function(x) {
          if (x.sessao === false) return;
          var d = docs.filter(function(z) { return z.h === x.h; })[0];
          novos[x.h] = x.n ? { n: x.n, cli: x.cli || '', p: d ? d.p : '', ts: Date.now() } : { outro: x.outro || '?', ts: Date.now() };
          if (x.n && d) docs.forEach(function(z) { if (z.h === x.h) (link[z.p] = link[z.p] || {})[x.n] = Math.max((link[z.p][x.n] || 0), z.t * 1000); });
        });
        if (Object.keys(novos).length) await fbW('waDocs', 'PATCH', novos);
      }
    }
    var patch = {};
    Object.keys(link).forEach(function(p) { Object.keys(link[p]).forEach(function(n) { patch[p + '/' + n] = link[p][n] || Date.now(); }); });
    if (Object.keys(patch).length) await fbW('waDocLink', 'PATCH', patch);
  } finally {
    vincRodando = false;
    if (ab && ab.criada) { try { chrome.tabs.remove(ab.id); } catch (e) {} }
  }
}

// Cria o alarme só se ele ainda não existir. Recriar toda vez que a extensão "acorda" (a cada minuto) zerava o relógio
// e a sincronização de 10 em 10 min nunca chegava a disparar.
function alarme(nome, min) { chrome.alarms.get(nome, function(a) { if (!a || a.periodInMinutes !== min) chrome.alarms.create(nome, { periodInMinutes: min }); }); }
alarme('waSync', 10);
// v2.0.8: sincroniza sozinho também quando o WhatsApp Web termina de abrir (ex.: ligou o computador), sem botão nenhum
var waAbriuEm = 0;
chrome.tabs.onUpdated.addListener(function(id, info, tab) {
  if (info.status !== 'complete' || !/^https:\/\/web\.whatsapp\.com/.test(tab.url || '') || Date.now() - waAbriuEm < 5 * 60000) return;
  waAbriuEm = Date.now();
  setTimeout(function() { sincronizarWA(false).catch(function() {}); }, 45000); // espera o WhatsApp carregar as conversas
});
chrome.alarms.onAlarm.addListener(function(a) { if (a.name === 'waSync') sincronizarWA(false).catch(function() {}); });
chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  if (msg && msg.action === 'waSyncAgora') {
    sincronizarWA(true).then(sendResponse).catch(function(e) { sendResponse({ ok: false, erro: String(e.message || e) }); });
    return true;
  }
  return false;
});

// ====================== RESUMO DA CONVERSA (sob pedido do app) ======================
// O app pede em waResumoPedidos/{telefone}. Só os computadores com "sincroniza o WhatsApp" ligado atendem.
// As mensagens são lidas na hora, enviadas para a IA da empresa e SÓ o resumo é salvo (o texto das mensagens não fica guardado).
var IA_URL = 'https://soft-limit-b3a1.rauldias.workers.dev';

async function lerConversaWA(chave, dataCot) {
  try {
    var C = window.require('WAWebCollections');
    function k(t) { var d = String(t || '').replace(/\D/g, ''); if (d.length >= 12 && d.indexOf('55') === 0) d = d.slice(2); if (d.length < 8) return ''; return (d.length >= 10 ? d.slice(0, 2) : '62') + d.slice(-8); }
    var alvo = null;
    C.Chat.getModelsArray().some(function(c) {
      if (c.isGroup || !c.id) return false;
      var ct = c.contact || C.Contact.get(c.id);
      var pn = ct && ct.phoneNumber;
      pn = pn ? (pn.user || String(pn._serialized || pn).split('@')[0]) : (c.id.server === 'c.us' ? c.id.user : '');
      if (k(pn) === chave) { alvo = c; return true; }
      return false;
    });
    if (!alvo) return { ok: false, erro: 'Conversa não encontrada no WhatsApp' };
    var TIPOS = ['chat', 'document', 'image', 'ptt', 'audio', 'video', 'location', 'vcard'];
    // tenta carregar mensagens mais antigas até cobrir alguns dias antes da data da cotação (para achar o início da demanda)
    var limite = dataCot ? (new Date(dataCot + 'T00:00:00').getTime() / 1000) - 10 * 86400 : 0;
    try {
      var LM = window.require('WAWebChatLoadMessages');
      for (var v = 0; v < 6 && LM && LM.loadEarlierMsgs; v++) {
        var arr = alvo.msgs.getModelsArray();
        if (!arr.length || (limite && arr[0].t <= limite)) break;
        var antes = arr.length;
        await LM.loadEarlierMsgs(alvo);
        if (alvo.msgs.getModelsArray().length <= antes) break;
      }
    } catch (e) {}
    var ms = (alvo.msgs ? alvo.msgs.getModelsArray() : []).filter(function(m) { return TIPOS.indexOf(m.type) !== -1; });
    if (limite) { var desde = ms.filter(function(m) { return m.t >= limite; }); if (desde.length >= 5) ms = desde; }
    ms = ms.slice(-150);
    var linhas = ms.map(function(m) {
      var d = new Date(m.t * 1000);
      var quem = m.id && m.id.fromMe ? 'Mais Acessível' : 'Cliente';
      var txt = m.type === 'chat' ? (m.body || '') : m.type === 'document' ? '[documento: ' + (m.filename || m.caption || '') + ']' :
        (m.type === 'ptt' || m.type === 'audio') ? '[áudio]' : '[' + m.type + (m.caption ? ': ' + m.caption : '') + ']';
      return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ' ' + quem + ': ' + String(txt).slice(0, 500);
    });
    return { ok: true, linhas: linhas };
  } catch (e) { return { ok: false, erro: String(e && e.message || e) }; }
}

var resumoRodando = false;
async function processarResumos() {
  if (resumoRodando) return;
  resumoRodando = true;
  try {
    var pend = await fetch(FB + '/waResumoPedidos.json').then(function(r) { return r.ok ? r.json() : null; }).catch(function() { return null; });
    if (!pend) return;
    var abas = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
    if (!abas.length) return;
    var chaves = Object.keys(pend);
    for (var i = 0; i < chaves.length; i++) {
      var chave = chaves[i], p = pend[chave] || {};
      await fetch(FB + '/waResumoPedidos/' + chave + '.json', { method: 'DELETE' }); // tira da fila (evita dois computadores fazendo o mesmo)
      var out;
      try {
        var res = await chrome.scripting.executeScript({ target: { tabId: abas[0].id }, world: 'MAIN', func: lerConversaWA, args: [chave, p.data || ''] });
        var r = res && res[0] && res[0].result;
        if (!r || !r.ok) out = { ts: Date.now(), erro: (r && r.erro) || 'Não consegui ler a conversa' };
        else if (!r.linhas.length) out = { ts: Date.now(), erro: 'Nenhuma mensagem carregada dessa conversa no WhatsApp Web' };
        else {
          var sug = Array.isArray(p.sug) ? p.sug.slice(0, 4) : [];
          var prompt = 'Você é gerente comercial da Mais Acessível (revenda de produtos de acessibilidade e materiais de construção em Goiânia). ' +
            'Abaixo estão mensagens de WhatsApp entre a empresa e um cliente' + (p.numero ? '. Elas se referem à cotação nº ' + p.numero : '') +
            (p.data ? ', criada no Bling em ' + p.data.split('-').reverse().join('/') : '') + (p.cliente ? ' (cliente: ' + p.cliente + ')' : '') + (p.total ? ', valor R$ ' + p.total : '') + '.\n' +
            'A conversa pode ter várias negociações antigas. Considere SÓ A DEMANDA MAIS RECENTE (a que levou a esta cotação).\n' +
            'Responda EXATAMENTE neste formato:\n' +
            'INICIO: dd/mm/aaaa  (data da mensagem em que o cliente pediu o orçamento desta demanda; se não der para saber, escreva INICIO: ?)\n' +
            '• Situação: em que pé está a negociação (1 frase)\n• Pedido/objeções: o que o cliente pediu ou questionou (preço, prazo, frete, produto)\n' +
            '• Pendência: quem está devendo resposta e desde quando\n• Próximo passo: o que o vendedor deve fazer\n' +
            (sug.length ? '• Produtos que costumam acompanhar (' + sug.join('; ') + '): para cada um, diga o que a conversa mostra — se o cliente RECUSOU, disse que JÁ TEM, que NÃO PRECISA, PEDIU PARA RETIRAR da cotação, ACEITOU, ou se NÃO FOI FALADO (com a data, se houver)\n' +
              'Na ÚLTIMA linha escreva exatamente: MOTIVOS: produto=motivo; produto=motivo  (um para cada produto sugerido; motivo é um destes: recusou, ja tem, nao precisa, retirou, aceitou, nao falado)\n' : '') +
            'Antes da linha MOTIVOS (ou no fim, se não houver), escreva exatamente: PROBABILIDADE: alta|media|baixa NN% — motivo curto (chance de o cliente fechar esta cotação, pelo tom e andamento da conversa)\n' +
            'Não invente nada que não esteja nas mensagens.\n\nMENSAGENS:\n' + r.linhas.join('\n');
          var j = await fetch(IA_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 800, messages: [{ role: 'user', content: prompt }] }) }).then(function(x) { return x.json(); });
          var txt = (j && j.content && j.content.map(function(c) { return c.text || ''; }).join('').trim()) || '';
          var mi = txt.match(/INICIO:\s*([0-9]{2}\/[0-9]{2}\/[0-9]{4}|\?)/i);
          // MOTIVOS: produto=motivo; ...  → o app usa para justificar por que o produto sugerido não está na cotação
          var mm = txt.match(/MOTIVOS:\s*(.*)$/im), motivos = [];
          if (mm) mm[1].split(';').forEach(function(x) { var q = x.split('='); if (q.length >= 2 && q[0].trim()) motivos.push({ p: q[0].trim(), m: q.slice(1).join('=').trim().toLowerCase() }); });
          var JUST = /recus|ja tem|já tem|nao precisa|não precisa|retir/;
          var recusados = motivos.filter(function(x) { return JUST.test(x.m); }).map(function(x) { return x.p; });
          // PROBABILIDADE: alta|media|baixa NN% — motivo
          var mp = txt.match(/PROBABILIDADE:\s*(alta|m[eé]dia|baixa)\s*(\d{1,3})?\s*%?\s*[—–-]?\s*(.*)$/im);
          var prob = mp ? { n: mp[1].toLowerCase().replace('é', 'e'), pct: mp[2] ? Math.min(100, parseInt(mp[2], 10)) : 0, m: (mp[3] || '').trim().slice(0, 160) } : null;
          var corpo = txt.replace(/^.*INICIO:.*\n?/im, '').replace(/^.*MOTIVOS:.*$/im, '').replace(/^.*PROBABILIDADE:.*$/im, '').trim();
          out = txt ? { ts: Date.now(), v: 4, prob: prob, resumo: corpo || txt, inicio: mi && mi[1] !== '?' ? mi[1] : '', recusados: recusados, motivos: motivos, sug: sug, n: r.linhas.length, desde: r.linhas[0].slice(0, 10), ate: r.linhas[r.linhas.length - 1].slice(0, 16) }
                    : { ts: Date.now(), erro: 'A IA não respondeu' };
        }
      } catch (e) { out = { ts: Date.now(), erro: String(e && e.message || e) }; }
      await fetch(FB + '/waResumos/' + chave + '.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) });
    }
  } finally { resumoRodando = false; }
}
alarme('waResumo', 1);
// processa a fila também logo depois de cada sincronização
chrome.alarms.onAlarm.addListener(function(a) { if (a.name === 'waResumo') processarResumos().catch(function() {}); });


// ====================== ALERTAS DE ATENDIMENTO ======================
// v2.1.0 — 100% pelo WhatsApp (nada do app):
// 1) 🚨 VERMELHO (todos os computadores):
//    a) IMEDIATO: o cliente escreveu HOJE e nenhum colaborador respondeu hoje (conversa nova só do cliente ou conversa do dia sem resposta);
//    b) conversa com movimento nas últimas 24h e SEM ETIQUETA há mais de 2 min (a mais importante).
// 2) ⏳ AMARELO: em qualquer conversa, a última mensagem é do cliente e passou de 8 min sem resposta.
//    Vai para o vendedor da etiqueta; se a conversa não tem etiqueta de vendedor, vai para todos.
// Os computadores que sincronizam o WhatsApp leem a cada 1 min e publicam em waSemEtiqueta / waAguardando.
// O vendedor é reconhecido pelo login dele no app (usuário "ricardocarrijo" ↔ etiqueta "Ricardo").
function coletarAlertasWA() {
  try {
    var C = window.require('WAWebCollections');
    if (!C.Chat.getModelsArray().length) return { ok: false, erro: 'sem conversas' }; // v2.1.7: WhatsApp não logado não apaga os avisos do computador certo
    var agora = Date.now() / 1000, sem = [], agu = [];
    var labels = {}; C.Label.getModelsArray().forEach(function(l) { labels[l.id] = l.name; });
    var SIS = { notification_template: 1, e2e_notification: 1, gp2: 1, revoked: 1, ciphertext: 1, protocol: 1, notification: 1, call_log: 1 };
    C.Chat.getModelsArray().forEach(function(c) {
      if (c.isGroup || !c.id || c.id.server === 'broadcast' || c.id.server === 'newsletter' || c.id.server === 'g.us') return;
      if (!c.t || agora - c.t > 86400) return;
      var ct = c.contact || C.Contact.get(c.id);
      var pn = ct && ct.phoneNumber;
      pn = pn ? (pn.user || String(pn._serialized || pn).split('@')[0]) : (c.id.server === 'c.us' ? c.id.user : '');
      if (!pn) return;
      var p = String(pn).replace(/\D/g, ''), n = (ct && (ct.name || ct.verifiedName || ct.pushname)) || c.formattedTitle || '';
      var et = (c.labels || []).map(function(id) { return labels[id] || String(id); });
      // v2.1.3: conversas que não são de cliente não geram aviso (fornecedor, currículo, arquivado, standby)
      if (et.some(function(e) { return /fornecedor|curr[ií]cul|arquivad|stand ?by/i.test(e); })) return;
      var uc = 0, un = 0, ini = 0, meia0 = new Date(); meia0.setHours(0, 0, 0, 0); meia0 = meia0.getTime() / 1000;
      (c.msgs ? c.msgs.getModelsArray() : []).forEach(function(m) {
        if (SIS[m.type]) return;
        if (m.id && m.id.fromMe) { if (m.t > un) un = m.t; } else { if (m.t > uc) uc = m.t; if (m.t >= meia0 && (!ini || m.t < ini)) ini = m.t; }
      });
      // "sem etiqueta" só conta se houve mensagem de verdade nas últimas 24h (avisos automáticos do WhatsApp/Meta não contam)
      var semResp = uc >= meia0 && un < meia0, semEtq = !et.length && agora - Math.max(uc, un) <= 86400;
      if (semResp || semEtq) sem.push({ p: p, n: n, t: c.t, e: et, ini: ini || uc, sr: semResp, se: semEtq });
      if (semResp) return; // ninguém respondeu hoje
      if (uc && uc > un && agora - uc >= 8 * 60 && agora - uc <= 86400) agu.push({ p: p, n: n, e: et, uc: uc });
    });
    // histórico de hoje: cada vez que o cliente escreveu e quanto tempo levou até nossa resposta + com quem falamos em cada hora
    var meia = new Date(); meia.setHours(0, 0, 0, 0); meia = meia.getTime() / 1000;
    var hist = {};
    C.Chat.getModelsArray().forEach(function(c) {
      if (c.isGroup || !c.id || c.id.server === 'broadcast' || c.id.server === 'newsletter' || c.id.server === 'g.us') return;
      if (!c.t || c.t < meia) return;
      var ct = c.contact || C.Contact.get(c.id);
      var pn = ct && ct.phoneNumber;
      pn = pn ? (pn.user || String(pn._serialized || pn).split('@')[0]) : (c.id.server === 'c.us' ? c.id.user : '');
      if (!pn) return;
      var p = String(pn).replace(/\D/g, ''), n = (ct && (ct.name || ct.verifiedName || ct.pushname)) || c.formattedTitle || '';
      var et = (c.labels || []).map(function(id) { return labels[id] || String(id); });
      var ms = (c.msgs ? c.msgs.getModelsArray() : []).filter(function(m) { return !SIS[m.type] && m.t >= meia; }).sort(function(x, y) { return x.t - y.t; });
      var ini = 0;
      ms.forEach(function(m) {
        var nosso = m.id && m.id.fromMe;
        if (!nosso) { if (!ini) ini = m.t; return; }
        if (ini) { hist['esperas/' + p + '_' + Math.floor(ini)] = { p: p, n: n, e: et, ini: ini, resp: m.t, min: Math.round((m.t - ini) / 6) / 10 }; ini = 0; }
        var hh = String(new Date(m.t * 1000).getHours()).padStart(2, '0');
        var k = 'atend/' + p + '/' + hh;
        if (!hist[k]) hist[k] = { n: n, e: et, q: 0 };
        hist[k].q++;
      });
      if (ini) hist['esperas/' + p + '_' + Math.floor(ini)] = { p: p, n: n, e: et, ini: ini, resp: 0, min: Math.round((agora - ini) / 6) / 10 };
    });
    var dt = new Date(); var dia = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    return { ok: true, sem: sem, agu: agu, hist: hist, dia: dia };
  } catch (e) { return { ok: false, erro: String(e && e.message || e) }; }
}

async function publicarAlertasWA() {
  var cfg = await chrome.storage.local.get(['waSync', 'waNome', 'waSemVisto']);
  var abas = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (!abas.length) return;
  var res = await chrome.scripting.executeScript({ target: { tabId: abas[0].id }, world: 'MAIN', func: coletarAlertasWA });
  var r = res && res[0] && res[0].result;
  if (!r || !r.ok) return;
  var visto = cfg.waSemVisto || {}, novo = {}, sem = {}, agu = {}, agora = Date.now();
  r.sem.forEach(function(c) { var vis = visto[c.p] || agora; novo[c.p] = vis; var desde = c.sr ? (c.ini || c.t) * 1000 : vis; sem[c.p] = { n: c.n, desde: desde, t: c.t, e: c.e || [], sr: !!c.sr, se: !!c.se }; });
  r.agu.forEach(function(c) { agu[c.p] = { n: c.n, e: c.e, uc: c.uc }; });
  await chrome.storage.local.set({ waSemVisto: novo });
  var h = { 'Content-Type': 'application/json' };
  await fetch(FB + '/waSemEtiqueta.json', { method: 'PUT', headers: h, body: JSON.stringify({ ts: agora, maquina: cfg.waNome || '', chats: sem }) });
  await fetch(FB + '/waAguardando.json', { method: 'PUT', headers: h, body: JSON.stringify({ ts: agora, maquina: cfg.waNome || '', chats: agu }) });
  // histórico do atendimento (fica guardado por dia em waHist/AAAA-MM-DD) — PATCH com caminhos só soma/atualiza, nunca apaga
  if (r.hist && r.dia && Object.keys(r.hist).length) {
    await fetch(FB + '/waHist/' + r.dia + '.json', { method: 'PATCH', headers: h, body: JSON.stringify(r.hist) });
  }
}

function normTxt(t) { return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim(); }
// a etiqueta é deste vendedor? (primeiro nome da etiqueta = começo do login do app, ex.: "Ricardo" ↔ "ricardocarrijo")
function etiquetaDoUsuario(etiquetas, usuario) {
  var u = normTxt(usuario).replace(/ /g, '');
  if (!u) return '';
  var achou = '';
  (etiquetas || []).some(function(e) { var w = normTxt(e).split(' ')[0]; if (w.length >= 3 && u.indexOf(w) === 0) { achou = e; return true; } return false; });
  return achou;
}

async function verificarAlertasWA() {
  var fb = function(n) { return fetch(FB + '/' + n + '.json').then(function(r) { return r.ok ? r.json() : null; }).catch(function() { return null; }); };
  var dados = await Promise.all([fb('waSemEtiqueta'), fb('waAguardando')]);
  var d = dados[0], dg = dados[1], lm = {}, ca = {}; // v2.1.0: avisos só pelo WhatsApp (sem lembretes/cobranças do app)
  var st = await chrome.storage.local.get(['waNotif', 'appUsuario', 'appRole', 'usuLogins', 'usuLoginsTs']);
  if (!st.usuLogins || Date.now() - (st.usuLoginsTs || 0) > 3600000) {
    var us = await fb('usuarios'); if (us) { st.usuLogins = Object.keys(us).map(function(k) { return (us[k] && us[k].usuario) || ''; }).filter(Boolean); await chrome.storage.local.set({ usuLogins: st.usuLogins, usuLoginsTs: Date.now() }); }
  }
  var temDono = function(et) { return (st.usuLogins || []).some(function(u) { return !!etiquetaDoUsuario(et, u); }); };
  var agora = Date.now(), lista = [], minhas = [];
  if (d && d.ts && agora - d.ts < 5 * 60000) {
    Object.keys(d.chats || {}).forEach(function(p) {
      var c = d.chats[p];
      if (c.sr || (c.se && agora - (c.desde || agora) >= 2 * 60000)) lista.push({ p: p, n: c.n || '', desde: c.desde || agora, sr: !!c.sr, se: !!c.se }); // sem resposta = imediato; sem etiqueta = 2 min
    });
  }
  if (dg && dg.ts && agora - dg.ts < 5 * 60000) {
    Object.keys(dg.chats || {}).forEach(function(p) {
      var c = dg.chats[p], et = etiquetaDoUsuario(c.e, st.appUsuario);
      if (et) minhas.push({ p: p, n: c.n || '', desde: c.uc * 1000, etq: et });
      else if (!temDono(c.e)) minhas.push({ p: p, n: c.n || '', desde: c.uc * 1000, etq: 'sem vendedor na etiqueta' });
    });
  }
  // ⏰ lembretes de retorno agendados no app (aparecem para TODOS os computadores na hora marcada)
  var lembs = [];
  Object.keys(lm).forEach(function(id) { var l = lm[id]; if (l && !l.feito && l.quando && l.quando <= agora && agora - l.quando < 3 * 86400000) lembs.push({ id: id, p: l.fone || '', n: l.cli || '', num: l.n || '', vend: l.vend || '', obs: l.obs || '', u: l.u || '', desde: l.quando }); });
  lista.sort(function(a, b) { return a.desde - b.desde; });
  minhas.sort(function(a, b) { return a.desde - b.desde; });
  lembs.sort(function(a, b) { return a.desde - b.desde; });
  // 📞 cobranças atrasadas: para o vendedor da cotação; administrador e gestor veem todas
  var chefe = st.appRole === 'admin' || st.appRole === 'gestor', atras = [];
  if (st.appUsuario && ca.ts && agora - ca.ts < 2 * 3600000) Object.keys(ca.itens || {}).forEach(function(id) {
    var c = ca.itens[id]; if (chefe || vendedorDoUsuario(c.vend, st.appUsuario)) atras.push({ id: id, p: c.fone || '', n: c.cli || '', num: c.n || '', vend: c.vend || '', tot: c.tot || 0, tipo: c.tipo, obs: c.obs || '', desde: c.prazo });
  });
  atras.sort(function(a, b) { return a.desde - b.desde; });
  await chrome.storage.local.set({ waAlertas: lista, waAguardo: minhas, waLembretes: lembs, waCobAtr: atras, waAlertasTs: agora });
  var tot = lista.length + minhas.length + lembs.length + atras.length;
  chrome.action.setBadgeBackgroundColor({ color: lista.length ? '#dc2626' : '#eab308' });
  chrome.action.setBadgeText({ text: tot ? String(tot) : '' });
  if (!tot) return;
  // notificação do Windows: repete a cada 15 min por cliente enquanto continuar
  var notif = st.waNotif || {}, avSem = [], avAgu = [], novo = {};
  lista.forEach(function(c) { var k = 's' + c.p, ult = notif[k] || 0; novo[k] = ult; if (agora - ult >= 15 * 60000) { avSem.push(c); novo[k] = agora; } });
  minhas.forEach(function(c) { var k = 'a' + c.p + c.desde, ult = notif[k] || 0; novo[k] = ult; if (agora - ult >= 15 * 60000) { avAgu.push(c); novo[k] = agora; } });
  var avCob = []; atras.forEach(function(c) { var k = 'c' + c.id + c.desde, ult = notif[k] || 0; novo[k] = ult; if (agora - ult >= 60 * 60000) { avCob.push(c); novo[k] = agora; } }); // repete de hora em hora
  var avLem = []; lembs.forEach(function(c) { var k = 'l' + c.id + c.desde, ult = notif[k] || 0; novo[k] = ult; if (agora - ult >= 15 * 60000) { avLem.push(c); novo[k] = agora; } });
  await chrome.storage.local.set({ waNotif: novo });
  await mostrarFaixaAbaAtiva();
  if (!chrome.notifications) return;
  var lin = function(c, txt) { return (c.n ? c.n + ' · ' : '') + foneFmt(c.p) + ' ' + txt.replace('{t}', tempoFmt(agora - c.desde)); };
  if (avSem.length) chrome.notifications.create('waSemEtq' + agora, {
    type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: true,
    title: '🚨 ATENÇÃO! Atenda o cliente',
    message: avSem.slice(0, 4).map(function(c) { return lin(c, c.sr ? 'está há {t} sem atendimento!' + (c.se ? ' (e sem etiqueta)' : '') : 'está SEM ETIQUETA há {t}!'); }).join('\n') + (avSem.length > 4 ? '\n+ ' + (avSem.length - 4) + ' outro(s)' : '')
  });
  if (avCob.length) chrome.notifications.create('waCobAtr' + agora, {
    type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: true,
    title: '📞 Cobrança atrasada',
    message: avCob.slice(0, 4).map(function(c) { return 'Nº ' + c.num + ' ' + c.n + ' — ' + (c.tipo === 'retorno' ? 'cliente pediu retorno em ' : 'cotação nova, cobrar desde ') + new Date(c.desde).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); }).join('\n') + (avCob.length > 4 ? '\n+ ' + (avCob.length - 4) + ' outra(s)' : '')
  });
  if (avLem.length) chrome.notifications.create('waLembrete' + agora, {
    type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: true,
    title: '⏰ Hora de retornar ao cliente',
    message: avLem.slice(0, 4).map(function(c) { return 'Nº ' + c.num + ' ' + c.n + (c.p ? ' · ' + foneFmt(c.p) : '') + (c.obs ? ' — ' + c.obs : ''); }).join('\n') + (avLem.length > 4 ? '\n+ ' + (avLem.length - 4) + ' outro(s)' : '')
  });
  if (avAgu.length) chrome.notifications.create('waAguardo' + agora, {
    type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: true,
    title: '⏳ Cliente aguardando sua resposta',
    message: avAgu.slice(0, 4).map(function(c) { return lin(c, 'aguarda resposta há {t}'); }).join('\n') + (avAgu.length > 4 ? '\n+ ' + (avAgu.length - 4) + ' outro(s)' : '')
  });
}
function foneFmt(p) { var x = String(p).replace(/^55/, ''); return x.length >= 10 ? '(' + x.slice(0, 2) + ') ' + x.slice(2, -4) + '-' + x.slice(-4) : p; }
function tempoFmt(ms) { var m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + 'h' + (m % 60 ? String(m % 60).padStart(2, '0') : ''); }

// Painel na tela (aba aberta): aparece aberto, depois de 15 s encolhe para um botãozinho no canto; clicando abre de novo.
// Se chegar um cliente novo na lista, abre sozinho outra vez. Cada pessoa fecha um aviso no X (volta em 15 min se continuar).
function faixaAtendimento() {
  if (window.__maFaixa) { window.__maFaixa(); return; }
  var st = document.createElement('style');
  st.textContent =
    '@keyframes maPul{0%{box-shadow:0 0 0 0 rgba(220,38,38,.6)}70%{box-shadow:0 0 0 7px rgba(220,38,38,0)}100%{box-shadow:0 0 0 0 rgba(220,38,38,0)}}' +
    '@keyframes maPulA{0%{box-shadow:0 0 0 0 rgba(202,138,4,.6)}70%{box-shadow:0 0 0 7px rgba(202,138,4,0)}100%{box-shadow:0 0 0 0 rgba(202,138,4,0)}}' +
    '#maAlerta,#maAlerta *{box-sizing:border-box;font-family:"Segoe UI",Arial,sans-serif}' +
    '#maAlerta{position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647}' +
    '#maAlerta .pill{border-radius:0 0 10px 10px!important;padding:1px 10px 2px!important;font-size:11px!important;border-top:none!important;opacity:.6;transition:opacity .15s}#maAlerta .pill:hover,#maAlerta .pill.novo{opacity:1}' +
    '#maAlerta .painel{border-radius:0 0 14px 14px!important;border-top:none!important}' +
    '#maAlerta .pill{display:flex;align-items:center;gap:6px;padding:5px 10px 5px 8px;border-radius:999px;font-size:11.5px;font-weight:700;cursor:pointer;background:rgba(254,226,226,.78);border:1px solid rgba(220,38,38,.45);color:#991b1b;box-shadow:0 4px 14px rgba(0,0,0,.10);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}' +
    '#maAlerta .pill.soA{background:rgba(254,249,195,.85);border-color:rgba(202,138,4,.55);color:#854d0e}' +
    '#maAlerta .dot{width:8px;height:8px;border-radius:50%;background:#dc2626;animation:maPul 1.6s infinite;flex-shrink:0}' +
    '#maAlerta .dot.a{background:#ca8a04;animation-name:maPulA}' +
    '#maAlerta .cnt{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;border-radius:9px;font-size:11px;padding:0 5px;color:#fff}' +
    '#maAlerta .painel{width:310px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);overflow:auto;background:rgba(255,255,255,.86);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid rgba(0,0,0,.08);border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.15)}' +
    '#maAlerta .ph{display:flex;align-items:center;justify-content:space-between;padding:6px 6px 6px 12px;border-bottom:1px solid rgba(0,0,0,.06);font-size:12px;font-weight:700;color:#1c1917}' +
    '#maAlerta .wb{width:30px;height:24px;border:none;background:transparent;color:#44403c;border-radius:5px;cursor:pointer;font-size:15px;line-height:24px;padding:0}' +
    '#maAlerta .wb:hover{background:rgba(0,0,0,.08)}#maAlerta .wb.fx:hover{background:#dc2626;color:#fff}' +
    '#maAlerta .av{position:relative;margin:8px;border-radius:10px;padding:10px 30px 10px 12px;font-size:12px;line-height:1.45}' +
    '#maAlerta .av.r{background:rgba(254,226,226,.8);border:1px solid rgba(220,38,38,.35);border-left:4px solid #dc2626;color:#7f1d1d}' +
    '#maAlerta .av.a{background:rgba(254,249,195,.9);border:1px solid rgba(202,138,4,.35);border-left:4px solid #eab308;color:#713f12}' +
    '#maAlerta .av.c{background:rgba(255,237,213,.92);border:1px solid rgba(234,88,12,.35);border-left:4px solid #ea580c;color:#7c2d12}' +
    '#maAlerta .av.l{background:rgba(219,234,254,.9);border:1px solid rgba(37,99,235,.35);border-left:4px solid #2563eb;color:#1e3a8a}' +
    '#maAlerta .ok{margin-top:6px;background:#16a34a;color:#fff;border:none;border-radius:6px;padding:4px 10px;font-size:11.5px;font-weight:800;cursor:pointer}' +
    '#maAlerta .tt{font-size:10.5px;font-weight:800;letter-spacing:.5px;display:flex;align-items:center;gap:6px}' +
    '#maAlerta .nm{font-size:13px;font-weight:700;margin-top:4px;color:#1c1917}' +
    '#maAlerta .fn{display:inline-flex;align-items:center;gap:5px;margin-top:5px;padding:2px 8px;border-radius:6px;background:rgba(255,255,255,.8);border:1px solid rgba(0,0,0,.1);font-weight:700;cursor:pointer;font-size:12px;color:#1c1917}' +
    '#maAlerta .fn:hover{border-color:rgba(0,0,0,.3)}' +
    '#maAlerta .tm{margin-top:5px;font-size:11.5px}' +
    '#maAlerta .x{position:absolute;top:7px;right:7px;width:20px;height:20px;border:none;border-radius:50%;background:rgba(0,0,0,.06);color:inherit;cursor:pointer;font-size:13px;line-height:20px;padding:0}' +
    '#maAlerta .x:hover{background:rgba(0,0,0,.15)}' +
    '#maAlerta .rod{padding:2px 12px 10px;font-size:10.5px;color:#78716c}' +
    '@media print{#maAlerta{display:none!important}}';
  document.documentElement.appendChild(st);
  var box = document.createElement('div'); box.id = 'maAlerta'; document.documentElement.appendChild(box);
  // minimizado vale para TODAS as abas: guarda em waMinKeys os avisos já minimizados; só reabre sozinho se chegar cliente novo
  var abertoLocal = false, timer = null;
  function esc(t) { return String(t).replace(/[&<>"]/g, function(x) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]; }); }
  function tempo(ms) { var m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + 'h' + (m % 60 ? String(m % 60).padStart(2, '0') : ''); }
  function fone(p) { var x = String(p).replace(/^55/, ''); return x.length >= 10 ? '(' + x.slice(0, 2) + ') ' + x.slice(2, -4) + '-' + x.slice(-4) : p; }
  var atuais = [];
  function minimizarTodas() { clearTimeout(timer); timer = null; abertoLocal = false; chrome.storage.local.get(['waMinKeys'], function(c) { var mk = c.waMinKeys || {}, t = Date.now(); Object.keys(mk).forEach(function(k) { if (t - mk[k] > 2 * 86400000) delete mk[k]; }); atuais.forEach(function(k) { mk[k] = t; }); chrome.storage.local.set({ waMinKeys: mk }); }); }
  function encolherDepois() { clearTimeout(timer); timer = setTimeout(minimizarTodas, 15000); }
  function fechar(chaves) {
    chrome.storage.local.get(['waFechado'], function(c2) { var f = c2.waFechado || {}, t = Date.now(); chaves.forEach(function(k) { f[k] = t; }); chrome.storage.local.set({ waFechado: f }, function() { desenhar(); }); });
  }
  function desenhar() {
    if (!chrome.runtime || !chrome.runtime.id) { box.remove(); return; }
    chrome.storage.local.get(['waAlertas', 'waAguardo', 'waLembretes', 'waCobAtr', 'waFechado', 'waMinKeys'], function(c) {
      var fech = c.waFechado || {}, agora = Date.now();
      var ok = function(k) { return !(fech[k] && agora - fech[k] < 15 * 60000); };
      var R = (c.waAlertas || []).filter(function(a) { a._k = 's' + a.p; return ok(a._k); });
      var A = (c.waAguardo || []).filter(function(a) { a._k = 'a' + a.p + a.desde; return ok(a._k); });
      var Lm = (c.waLembretes || []).filter(function(a) { a._k = 'l' + a.id + a.desde; return ok(a._k); });
      var Ca = (c.waCobAtr || []).filter(function(a) { a._k = 'c' + a.id + a.desde; return ok(a._k); });
      if (!R.length && !A.length && !Lm.length && !Ca.length) { box.innerHTML = ''; return; }
      var mk = c.waMinKeys || {};
      atuais = R.concat(A).map(function(a) { return a.p + '|' + a.desde; }).concat(Lm.map(function(a) { return 'l' + a.id + '|' + a.desde; })).concat(Ca.map(function(a) { return 'c' + a.id + '|' + a.desde; }));
      var novo = atuais.some(function(k) { return !mk[k]; });
      if (novo && !timer) encolherDepois();
      var aberto = abertoLocal; // abre só quando a pessoa clica na faixinha do topo (não cobre a tela sozinho)
      if (!aberto) {
        box.innerHTML = '<div class="pill' + (R.length ? '' : ' soA') + (novo ? ' novo' : '') + '" title="Clique para ver os avisos">' +
          '<span class="dot' + (R.length ? '' : ' a') + '"></span>' +
          (R.length ? '<span class="cnt" style="background:#dc2626">' + R.length + '</span>sem atendimento' : '') +
          (R.length && A.length ? '<span style="opacity:.4">|</span>' : '') +
          (A.length ? '<span class="cnt" style="background:#ca8a04">' + A.length + '</span><span style="color:#854d0e">aguardando</span>' : '') +
          ((R.length || A.length) && Lm.length ? '<span style="opacity:.4">|</span>' : '') +
          (Lm.length ? '<span class="cnt" style="background:#2563eb">' + Lm.length + '</span><span style="color:#1e3a8a">retorno</span>' : '') +
          ((R.length || A.length || Lm.length) && Ca.length ? '<span style="opacity:.4">|</span>' : '') +
          (Ca.length ? '<span class="cnt" style="background:#ea580c">' + Ca.length + '</span><span style="color:#7c2d12">cobrança atrasada</span>' : '') + '</div>';
        box.querySelector('.pill').onclick = function() { abertoLocal = true; desenhar(); };
        return;
      }
      var item = function(a, tipo) {
        return '<div class="av ' + tipo + '"><button class="x" data-k="' + esc(a._k) + '" title="Fechar este aviso">×</button>' +
          (tipo === 'r' ? '<div class="tt"><span class="dot" style="width:7px;height:7px"></span>' + (a.sr === false ? 'ATENÇÃO! CONVERSA SEM ETIQUETA' : 'ATENÇÃO! ATENDA O CLIENTE') + '</div>' : '<div class="tt">⏳ CLIENTE AGUARDANDO SUA RESPOSTA</div>') +
          '<div class="nm">' + esc(a.n || '(sem nome)') + (a.etq ? ' <span style="font-weight:400;font-size:11px;color:#854d0e">· ' + esc(a.etq) + '</span>' : '') + '</div>' +
          '<div class="fn cp" data-n="' + esc(String(a.p).replace(/^55/, '')) + '" title="Clique para copiar o número">📋 ' + esc(fone(a.p)) + '</div>' +
          '<div class="tm">' + (tipo === 'r' ? (a.sr === false ? '🏷️ Sem etiqueta há <b>' + tempo(agora - a.desde) + '</b> — coloque a etiqueta' : 'Sem atendimento há <b>' + tempo(agora - a.desde) + '</b>' + (a.se ? ' · 🏷️ e sem etiqueta' : '')) : 'Cliente aguarda resposta há <b>' + tempo(agora - a.desde) + '</b>') + '</div></div>';
      };
      box.innerHTML = '<div class="painel"><div class="ph"><span>🔔 Avisos de atendimento</span><span><button class="wb mn" title="Minimizar">&#8211;</button><button class="wb fx" title="Fechar todos os avisos">×</button></span></div>' +
        R.slice(0, 5).map(function(a) { return item(a, 'r'); }).join('') +
        (R.length > 5 ? '<div class="rod">+ ' + (R.length - 5) + ' cliente(s) sem atendimento</div>' : '') +
        A.slice(0, 5).map(function(a) { return item(a, 'a'); }).join('') +
        (A.length > 5 ? '<div class="rod">+ ' + (A.length - 5) + ' cliente(s) aguardando</div>' : '') +
        Ca.slice(0, 5).map(function(a) {
          return '<div class="av c"><button class="x" data-k="' + esc(a._k) + '" title="Fechar este aviso">×</button><div class="tt">📞 COBRANÇA ATRASADA</div>' +
            '<div class="nm">' + esc(a.n || '(sem nome)') + ' <span style="font-weight:400;font-size:11px">· cotação nº ' + esc(a.num) + (a.vend ? ' · ' + esc(a.vend) : '') + '</span></div>' +
            (a.p ? '<div class="fn cp" data-n="' + esc(String(a.p).replace(/^55/, '').replace(/\D/g, '')) + '" title="Clique para copiar o número">📋 ' + esc(fone(String(a.p).replace(/\D/g, ''))) + '</div>' : '') +
            '<div class="tm">' + (a.tipo === 'retorno' ? 'O cliente pediu retorno em <b>' : 'Cotação nova — devia ter sido cobrada em <b>') + new Date(a.desde).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '</b> e ninguém falou com o cliente depois disso' + (a.obs ? ' · ' + esc(a.obs) : '') + '</div>' +
            '<div class="tm">Mande mensagem para o cliente no WhatsApp (ou registre a cobrança no app): o aviso some em até 10 min.</div></div>';
        }).join('') +
        Lm.slice(0, 5).map(function(a) {
          return '<div class="av l"><button class="x" data-k="' + esc(a._k) + '" title="Fechar este aviso">×</button><div class="tt">⏰ HORA DE RETORNAR AO CLIENTE</div>' +
            '<div class="nm">' + esc(a.n || '(sem nome)') + ' <span style="font-weight:400;font-size:11px">· cotação nº ' + esc(a.num) + (a.vend ? ' · ' + esc(a.vend) : '') + '</span></div>' +
            (a.p ? '<div class="fn cp" data-n="' + esc(String(a.p).replace(/^55/, '')) + '" title="Clique para copiar o número">📋 ' + esc(fone(a.p)) + '</div>' : '') +
            (a.obs ? '<div class="tm">' + esc(a.obs) + '</div>' : '') +
            '<div class="tm">Agendado para ' + new Date(a.desde).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + (a.u ? ' por ' + esc(a.u) : '') + '</div>' +
            '<button class="ok" data-id="' + esc(a.id) + '">✔ Retorno feito (some para todos)</button></div>';
        }).join('') +
        '<div class="rod">Clique no número para copiar e buscar no WhatsApp</div></div>';
      box.querySelector('.mn').onclick = function() { minimizarTodas(); };
      box.querySelector('.fx').onclick = function() { clearTimeout(timer); fechar(R.concat(A).concat(Lm).concat(Ca).map(function(a) { return a._k; })); };
      box.querySelectorAll('.cp').forEach(function(sp) {
        sp.onclick = function() {
          var n = sp.getAttribute('data-n'), t = sp.innerHTML;
          encolherDepois();
          function feito() { sp.innerHTML = '✅ Copiado! Cole na busca do WhatsApp'; setTimeout(function() { sp.innerHTML = t; }, 2500); }
          function velho() { var ta = document.createElement('textarea'); ta.value = n; ta.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); feito(); }
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(n).then(feito, velho); else velho();
        };
      });
      box.querySelectorAll('.x').forEach(function(b) { b.onclick = function() { fechar([b.getAttribute('data-k')]); }; });
      box.querySelectorAll('.ok').forEach(function(b) { b.onclick = function() { b.textContent = '⏳ ...'; chrome.runtime.sendMessage({ action: 'lembreteFeito', id: b.getAttribute('data-id') }, function() { desenhar(); }); }; });
    });
  }
  document.addEventListener('mousedown', function(ev) { if (abertoLocal && !box.contains(ev.target)) minimizarTodas(); }, true);
  window.__maFaixa = function() { desenhar(); };
  desenhar();
  setInterval(desenhar, 10000);
  chrome.storage.onChanged.addListener(function(ch) { if (ch.waAlertas || ch.waAguardo || ch.waLembretes || ch.waCobAtr || ch.waFechado || ch.waMinKeys) desenhar(); });
}
async function mostrarFaixaAbaAtiva() {
  var st = await chrome.storage.local.get(['waAlertas', 'waAguardo', 'waLembretes', 'waCobAtr']);
  if (!(st.waAlertas || []).length && !(st.waAguardo || []).length && !(st.waLembretes || []).length && !(st.waCobAtr || []).length) return;
  var abas = await chrome.tabs.query({ active: true });
  for (var k = 0; k < abas.length; k++) {
    try { await chrome.scripting.executeScript({ target: { tabId: abas[k].id }, func: faixaAtendimento }); } catch (e) {} // páginas do Chrome não aceitam
  }
}
chrome.tabs.onActivated.addListener(function() { mostrarFaixaAbaAtiva().catch(function() {}); try{fwReportarAbaAtual();}catch(_){} });
chrome.tabs.onUpdated.addListener(function(id, info, tab) { if (info.status === 'complete' && tab.active) { mostrarFaixaAbaAtiva().catch(function() {}); try{fwReportarAbaAtual();}catch(_){} } });

alarme('waAlerta', 1);
chrome.alarms.onAlarm.addListener(function(a) {
  if (a.name !== 'waAlerta') return;
  publicarAlertasWA().catch(function() {}).then(function() { return verificarAlertasWA(); }).catch(function() {});
  // garantia: se a sincronização das etiquetas está parada há mais de 10 min, roda agora
  chrome.storage.local.get(['waUltima'], function(c) { if (Date.now() - (c.waUltima || 0) > 10 * 60000) sincronizarWA(false).catch(function() {}); });
  manterAbasAcordadas().catch(function() {});
});
if (chrome.notifications) chrome.notifications.onClicked.addListener(function(id) {
  if (id.indexOf('waLembrete') === 0 || id.indexOf('waCobAtr') === 0) { chrome.tabs.create({ url: 'https://rauldneto.github.io/mais-acessivel-app/' }); chrome.notifications.clear(id); return; }
  if (id.indexOf('waSemEtq') !== 0 && id.indexOf('waAguardo') !== 0) return;
  chrome.tabs.query({ url: 'https://web.whatsapp.com/*' }, function(t) { if (t && t.length) { chrome.tabs.update(t[0].id, { active: true }); chrome.windows.update(t[0].windowId, { focused: true }); } });
  chrome.notifications.clear(id);
});


// v2.0.6: o Chrome "adormece" abas paradas para economizar memória e aí a sincronização parava.
// O WhatsApp Web e o Bling ficam marcados para nunca adormecer.
async function manterAbasAcordadas() {
  var abas = await chrome.tabs.query({ url: ['https://web.whatsapp.com/*', 'https://www.bling.com.br/*'] });
  abas.forEach(function(t) { if (t.autoDiscardable !== false) chrome.tabs.update(t.id, { autoDiscardable: false }).catch(function() {}); });
}
manterAbasAcordadas().catch(function() {});

// v2.0.6: atualização com um clique — o app grava os arquivos novos na pasta da extensão e pede para recarregar
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'recarregarExt') return;
  if (!sender || !sender.url || sender.url.indexOf(APP_URL) !== 0) { responder({ ok: false }); return; }
  responder({ ok: true, versao: chrome.runtime.getManifest().version });
  setTimeout(function() { chrome.runtime.reload(); }, 300);
});

// ====================== FOTO DAS COTAÇÕES + PRODUTOS NÃO VENDIDOS ======================
// O vendedor costuma editar a própria cotação antes de concluir (tira o que o cliente não comprou) e o Bling não guarda
// a versão anterior. Por isso, a cada 30 min, um computador que sincroniza o WhatsApp "fotografa" as cotações em aberto
// (itens, quantidades e valores — guardando sempre a MAIOR quantidade já vista). Quando a cotação vira pedido, comparamos
// a foto com o pedido: o que ficou de fora é o que não vendemos.
function fbJ(caminho) { return fetch(FB + '/' + caminho + '.json').then(function(r) { return r.ok ? r.json() : null; }).catch(function() { return null; }); }
function fbW(caminho, metodo, dados) { return fetch(FB + '/' + caminho + '.json', { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) }).catch(function() {}); }
function numB(s) { if (typeof s === 'number') return s; var t = String(s || '').trim(); if (/^-?\d+(\.\d+)?$/.test(t)) return parseFloat(t); return parseFloat(t.replace(/\./g, '').replace(',', '.')) || 0; } // aceita 2636.00 e 2.636,00
function chaveP(c) { return String(c || '').replace(/[.#$\/\[\]]/g, '_') || 'sem'; }
function isoDia(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

function juntarFoto(old, r, p) {
  var its = (old && old.itens) || {};
  (r.itens || []).forEach(function(it, i) {
    var k = chaveP(it.codigo || ('item' + i)), o = its[k], q = numB(it.qtd);
    its[k] = { c: it.codigo || '', d: it.descricao || '', q: Math.max(q, o ? o.q : 0), v: numB(it.v) || (o && o.v) || 0 };
  });
  return { n: String(r.numero || p.numero || ''), cli: r.cliente || p.cliente || '', vend: r.vendedor || (old && old.vend) || '', data: p.data || (old && old.data) || '', fone: r.fone || (old && old.fone) || '',
    tot: Math.max(numB(p.total), (old && old.tot) || 0), ts: Date.now(), itens: its };
}

var fotoRodando = false;
async function fotografarCotacoes(forcar) {
  if (fotoRodando) return; fotoRodando = true;
  var ab = null;
  try {
    var cfg = await chrome.storage.local.get(['waSync', 'waNome']);
    if (!forcar && !(await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' })).length) return; // só o computador do WhatsApp
    var meta = await fbJ('cotSnapMeta');
    if (!forcar && meta && meta.ts && Date.now() - meta.ts < 25 * 60000) return; // outro computador já fez há pouco
    await fbW('cotSnapMeta', 'PUT', { ts: Date.now(), maquina: cfg.waNome || '', status: 'rodando' });
    ab = await obterAbaBling();
    var d = new Date(); d.setDate(d.getDate() - 90);
    var lista = await enviar(ab.id, { action: 'listarPropostas', filtro: { situacaoPesq: 'sit-EmAberto', desde: isoDia(d) } });
    if (!lista || lista.erro) throw new Error((lista && lista.erro) || 'lista');
    var idx = (await fbJ('cotSnapIdx')) || {};
    var fila = lista.itens.filter(function(p) { return String(idx[p.id]) !== String(p.total) + '|v2'; }), feitas = 0;
    async function w() {
      while (fila.length) {
        var p = fila.shift(), r;
        try { r = await enviar(ab.id, { action: 'auditarProposta', id: p.id }); } catch (e) { continue; }
        if (!r || r.falha) continue;
        var old = await fbJ('cotSnap/' + p.id);
        await fbW('cotSnap/' + p.id, 'PUT', juntarFoto(old, r, p));
        var o = {}; o[p.id] = String(p.total) + '|v2'; await fbW('cotSnapIdx', 'PATCH', o);
        feitas++;
      }
    }
    await Promise.all([w(), w()]);
    await calcularCobrancasAtrasadas(lista.itens);
    await fbW('cotSnapMeta', 'PUT', { ts: Date.now(), maquina: cfg.waNome || '', status: 'ok', abertas: lista.itens.length, atualizadas: feitas });
  } catch (e) {
    await fbW('cotSnapMeta', 'PUT', { ts: Date.now(), status: 'erro', erro: String(e && e.message || e) });
  } finally {
    fotoRodando = false;
    if (ab && ab.criada) { try { chrome.tabs.remove(ab.id); } catch (e) {} }
  }
}
alarme('cotSnap', 30);
chrome.alarms.onAlarm.addListener(function(a) { if (a.name === 'cotSnap') fotografarCotacoes(false).catch(function() {}); });

// Levantamento (pedido pelo app): pedidos do período x foto da cotação + cotações não aprovadas
async function levantarPerdas(filtro, post, vivo) {
  var ab = null;
  try {
    var hoje = new Date(), desde = filtro.desde, ate = filtro.ate || isoDia(hoje);
    post({ type: 'status', texto: 'Conectando ao Bling...' });
    ab = await obterAbaBling();
    post({ type: 'status', texto: 'Lendo os pedidos de venda do período...' });
    var vendas = await enviar(ab.id, { action: 'listarVendas', desde: desde, ate: ate });
    if (!vendas || vendas.erro) throw new Error((vendas && vendas.erro) || 'Falha ao listar pedidos');
    post({ type: 'status', texto: 'Lendo as fotos das cotações...' });
    var fotos = (await fbJ('cotSnap')) || {};
    post({ type: 'status', texto: 'Lendo as cotações não aprovadas...' });
    var nao = await enviar(ab.id, { action: 'listarPropostas', filtro: { situacaoPesq: 'sit-Não aprovado', desde: desde } });
    var naoAp = ((nao && nao.itens) || []).filter(function(p) { return !p.data || p.data <= ate; });
    var comFoto = vendas.itens.filter(function(v) { return v.idOrigem && fotos[v.idOrigem]; });
    var semFoto = vendas.itens.filter(function(v) { return v.idOrigem && !fotos[v.idOrigem]; }).length;
    var total = comFoto.length + naoAp.length, feitos = 0, salvar = {};
    post({ type: 'lista', total: total, pedidos: vendas.itens.length, semFoto: semFoto, naoAprovadas: naoAp.length });
    var fila = comFoto.map(function(v) { return { t: 'p', v: v }; }).concat(naoAp.map(function(p) { return { t: 'n', p: p }; }));
    async function w() {
      while (fila.length && vivo()) {
        var x = fila.shift(), res = null;
        try {
          if (x.t === 'p') {
            var f = fotos[x.v.idOrigem], iv = await enviar(ab.id, { action: 'itensVenda', id: x.v.id });
            if (iv && iv.itens) {
              var vend = {}; iv.itens.forEach(function(i) { var k = chaveP(i.c); vend[k] = (vend[k] || 0) + numB(i.q); });
              var perd = [];
              Object.keys(f.itens || {}).forEach(function(k) { var it = f.itens[k], falta = it.q - (vend[k] || 0); if (falta > 0.0001) perd.push({ c: it.c, d: it.d, q: +falta.toFixed(3), v: it.v, tot: +(falta * it.v).toFixed(2) }); });
              if (perd.length) res = { id: x.v.idOrigem, tipo: 'parcial', n: f.n, cli: f.cli, vend: f.vend, data: f.data, pedido: x.v.numero, dataPed: x.v.data, totCot: f.tot, totPed: x.v.total, perdidos: perd, total: +perd.reduce(function(a, b) { return a + b.tot; }, 0).toFixed(2) };
            }
          } else {
            var p = x.p, ff = fotos[p.id], itens;
            if (ff) itens = Object.keys(ff.itens || {}).map(function(k) { return ff.itens[k]; });
            else { var r = await enviar(ab.id, { action: 'auditarProposta', id: p.id }); itens = ((r && r.itens) || []).map(function(i) { return { c: i.codigo, d: i.descricao, q: numB(i.qtd), v: numB(i.v) }; }); ff = { n: r && r.numero, cli: r && r.cliente, vend: r && r.vendedor }; }
            var pd = itens.map(function(i) { return { c: i.c, d: i.d, q: i.q, v: i.v, tot: +(i.q * i.v).toFixed(2) }; });
            res = { id: p.id, tipo: 'naoAprovada', n: String(ff.n || p.numero || ''), cli: ff.cli || p.cliente || '', vend: ff.vend || '', data: p.data || '', perdidos: pd, total: +pd.reduce(function(a, b) { return a + b.tot; }, 0).toFixed(2) || numB(p.total) };
          }
        } catch (e) {}
        feitos++;
        if (res) { salvar[res.id] = res; }
        post({ type: 'item', feitos: feitos, item: res });
      }
    }
    await Promise.all([w(), w(), w()]);
    if (Object.keys(salvar).length) await fbW('perdasHist', 'PATCH', salvar); // fica guardado como histórico
    post({ type: 'fim', pedidos: vendas.itens.length, semFoto: semFoto });
  } catch (e) {
    var m = String(e.message || e);
    post({ type: 'erro', msg: m === 'SESSAO' ? 'Você não está logado no Bling. Abra https://www.bling.com.br numa aba, faça login e tente de novo.' : m });
  } finally { if (ab && ab.criada) { try { chrome.tabs.remove(ab.id); } catch (e) {} } }
}
chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  if (msg && msg.action === 'fotografarAgora') { fotografarCotacoes(true).then(function() { sendResponse({ ok: true }); }); return true; }
  return false;
});

// "Retorno feito" no painel: marca o lembrete como feito para todos
chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  if (!msg || msg.action !== 'lembreteFeito') return false;
  chrome.storage.local.get(['appUsuario', 'waLembretes'], function(c) {
    var lista = (c.waLembretes || []).filter(function(x) { return String(x.id) !== String(msg.id); });
    chrome.storage.local.set({ waLembretes: lista });
    fbW('lembretes/' + msg.id + '/feito', 'PUT', { ts: Date.now(), u: c.appUsuario || '' }).then(function() { sendResponse({ ok: true }); });
  });
  return true;
});


// ====================== 📞 COBRANÇA ATRASADA ======================
// Prazo para cobrar: a data que o cliente pediu (lembrete de retorno) ou, se não houver, o próximo dia útil às 9h depois da cotação.
// Atrasada = passou 1 h do prazo e ninguém registrou cobrança. O computador que sincroniza calcula a cada 30 min (cobAtrasadas)
// e cada computador mostra para o vendedor da cotação (administrador e gestor veem todas).
function proximoDiaUtil9h(iso) {
  var d = new Date(String(iso) + 'T09:00:00'); if (isNaN(d)) return 0;
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return d.getTime();
}
// v2.0.7: conta como cobrança a mensagem que NÓS mandamos para o cliente no WhatsApp depois do prazo (ou a cobrança registrada no app)
function chaveFone(t) { var d = String(t || '').replace(/\D/g, ''); if (d.length >= 12 && d.indexOf('55') === 0) d = d.slice(2); if (d.length < 8) return ''; return (d.length >= 10 ? d.slice(0, 2) : '62') + d.slice(-8); }
function chavesFone(t) { return String(t || '').split(/[\/,;|]| e /).map(chaveFone).filter(Boolean); }
async function calcularCobrancasAtrasadas(abertas, fotosIn) {
  var dd = await Promise.all([fbJ('vendaInfo'), fbJ('lembretes'), fotosIn ? Promise.resolve(fotosIn) : fbJ('cotSnap'), fbJ('waChats')]);
  var vi = dd[0] || {}, lm = dd[1] || {}, fotos = dd[2] || {}, wa = dd[3] || {}, agora = Date.now(), out = {}, unIdx = {};
  Object.keys(wa).forEach(function(p) { var k = chaveFone(p), u = (wa[p] && wa[p].un) || 0; if (k && u > (unIdx[k] || 0)) unIdx[k] = u; });
  var cache = [];
  abertas.forEach(function(p) {
    var f = fotos[p.id] || {}, fone = f.fone || p.fone || '', vend = f.vend || p.vend || '';
    cache.push({ id: p.id, numero: p.numero, cliente: p.cliente, total: p.total, data: p.data, fone: fone, vend: vend });
    var v = vi[p.id] || {};
    if (v.fech && v.fech.st) return; // já tem resultado
    var cobs = Object.keys(v.cob || {}).map(function(k) { return v.cob[k].ts || 0; });
    var l = lm[p.id], prazo, tipo;
    if (l && l.quando && !l.feito) { prazo = l.quando; tipo = 'retorno'; }
    else if (!cobs.length && !(l && l.feito)) { prazo = proximoDiaUtil9h(p.data); tipo = 'nova'; }
    else return;
    if (!prazo || agora < prazo + 3600000) return;
    var depois = cobs.some(function(t) { return t >= prazo - 12 * 3600000; });
    if (tipo === 'retorno' && depois) return;
    if (tipo === 'nova' && cobs.length) return;
    var waUlt = chavesFone(fone).reduce(function(m, k) { return Math.max(m, unIdx[k] || 0); }, 0) * 1000;
    if (waUlt >= prazo - 12 * 3600000) return; // já falamos com o cliente pelo WhatsApp depois do prazo
    out[p.id] = { n: String(p.numero || f.n || '').trim(), cli: p.cliente || f.cli || '', vend: vend || (v && v.vend) || '', tot: numB(p.total), fone: String(fone).split(/[\/,;|]/)[0].trim(), prazo: prazo, tipo: tipo, obs: (l && l.obs) || '' };
  });
  await fbW('cobAtrasadas', 'PUT', { ts: agora, itens: out });
  if (!fotosIn) await chrome.storage.local.set({ cobCache: { ts: agora, abertas: cache } });
}
// recalcula a cada sincronização do WhatsApp (10 min), sem ir ao Bling: usa a lista guardada na última foto das cotações
async function recalcularCobrancas() {
  var c = (await chrome.storage.local.get(['cobCache'])).cobCache;
  if (!c || !c.abertas || Date.now() - c.ts > 3 * 3600000) return;
  await calcularCobrancasAtrasadas(c.abertas, {});
}
function vendedorDoUsuario(vend, usuario) {
  var u = normTxt(usuario).replace(/ /g, ''), w = normTxt(vend).split(' ')[0];
  return !!(u && w && w.length >= 3 && (u.indexOf(w) === 0 || w.indexOf(u) === 0));
}

// ====================== FINANCEIRO: lançamento de despesas (v1.18.0) ======================
// O app (aba Financeiro) pede: buscar fornecedor, lançar conta a pagar ou ler as listas do Bling.
// Tudo roda DENTRO de uma aba do Bling, com a sessão já logada. Só aceita pedidos da página do app.
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'finBling') return;
  if (!sender || !sender.url || sender.url.indexOf(APP_URL) !== 0) { responder({ ok: false, erro: 'Origem não autorizada' }); return; }
  (async function() {
    var aba = null;
    try {
      if (msg.op === 'difalTela') {
        // Impostos Vendas: preenche os preços na proposta ABERTA na tela (não salva). Procura a aba do Bling com essa proposta.
        var pid = String((msg.dados || {}).id || '').replace(/\D/g, '');
        var abas = await chrome.tabs.query({ url: 'https://www.bling.com.br/*' });
        var alvo = abas.find(function(t) { return pid && (t.url || '').indexOf(pid) >= 0 && /proposta/i.test(t.url || ''); });
        if (!alvo) { responder({ ok: false, semAba: true, erro: 'A proposta não está aberta no Bling. Abra a proposta Nº ' + ((msg.dados || {}).numero || '') + ' no Bling (editando) e clique de novo.' }); return; }
        if (!(await pronta(alvo.id))) { responder({ ok: false, erro: 'Não consegui falar com a aba da proposta. Recarregue a proposta no Bling (F5) e tente de novo.' }); return; }
        var rt = await enviar(alvo.id, { action: 'finBling', op: 'difalTela', dados: msg.dados || {} });
        if (rt && rt.ok) { try { await chrome.tabs.update(alvo.id, { active: true }); await chrome.windows.update(alvo.windowId, { focused: true }); } catch (x) {} }
        responder(rt || { ok: false, erro: 'A aba do Bling está com a versão antiga da extensão. Recarregue o Bling (F5) e tente de novo.' });
        return;
      }
      aba = await obterAbaBling();
      var r = await enviar(aba.id, { action: 'finBling', op: msg.op, dados: msg.dados || {} });
      responder(r || { ok: false, erro: 'A aba do Bling está com a versão antiga da extensão. Recarregue o Bling (F5) e tente de novo.' });
    } catch (e) {
      responder({ ok: false, erro: String(e.message || e) });
    } finally {
      if (aba && aba.criada) { try { chrome.tabs.remove(aba.id); } catch (x) {} }
    }
  })();
  return true;
});


// ====================== CHAT (mesmos dados do Chat do app: aba T.I. › Chat) ======================
// A cada 30 s confere a caixa de mensagens de quem está logado no app neste computador:
//  • número de mensagens não lidas no ícone da extensão;
//  • mensagem nova → notificação do Windows (clicando, abre a janela do Chat);
//  • AVISO NA TELA (só o administrador manda) → notificação que não some + janela do Chat aberta NA FRENTE,
//    com o aviso em destaque e o botão "Ciente". Se a pessoa fechar sem dar ciente, a janela volta a cada 5 min.
// Também marca chatExt/{login} = agora: o app sabe que esta pessoa tem a extensão (e não manda aviso repetido pelo Chrome).
function chatK(u) { return String(u || '').trim().toLowerCase().replace(/[.#$\[\]\/\s]+/g, '_') || '_'; }
async function chatNomes() {
  var c = await chrome.storage.local.get(['chatNomes', 'chatNomesTs']);
  if (c.chatNomes && Date.now() - (c.chatNomesTs || 0) < 3600e3) return c.chatNomes;
  var n = {};
  try { var r = await fetch(FB + '/usuarios.json'); var u = r.ok ? (await r.json()) || {} : {}; Object.keys(u).forEach(function(id) { if (u[id] && u[id].usuario) n[u[id].usuario] = u[id].nome || u[id].usuario; }); } catch (e) {}
  await chrome.storage.local.set({ chatNomes: n, chatNomesTs: Date.now() });
  return n;
}
async function chatJanela(conv, com, aviso) {
  var url = chrome.runtime.getURL('chat.html') + (conv ? '?conv=' + encodeURIComponent(conv) + '&com=' + encodeURIComponent(com || '') : '');
  var s = await chrome.storage.local.get(['chatWin']);
  if (s.chatWin) {
    try {
      var w = await chrome.windows.get(s.chatWin);
      if (w) {
        await chrome.windows.update(w.id, { focused: true, drawAttention: !!aviso, state: 'normal', width: Math.min(w.width || 400, 520), height: Math.min(w.height || 540, 700) });
        if (conv) chrome.runtime.sendMessage({ action: 'chatAbrirConv', conv: conv, com: com }, function() { void chrome.runtime.lastError; });
        return;
      }
    } catch (e) {}
  }
  // Janela PEQUENA no canto SUPERIOR DIREITO da tela (nunca tela cheia). Tamanho fixo; só lembra a posição se a pessoa arrastar.
  var larg = 400, alt = 540, left, top;
  try {
    var ult = await chrome.windows.getLastFocused();
    if (ult && ult.width) { left = Math.max(0, (ult.left || 0) + ult.width - larg - 10); top = Math.max(0, (ult.top || 0) + 80); }
  } catch (e) {}
  var pos = (await chrome.storage.local.get(['chatPos'])).chatPos;
  if (pos && typeof pos.left === 'number' && !pos.width) { left = pos.left; top = pos.top; }
  var nova = await chrome.windows.create({ url: url, type: 'popup', width: larg, height: alt, left: left, top: top, focused: true, state: 'normal' });
  await chrome.storage.local.set({ chatWin: nova.id });
}
chrome.windows.onRemoved.addListener(function(id) { chrome.storage.local.get(['chatWin'], function(s) { if (s.chatWin === id) chrome.storage.local.remove('chatWin'); }); });
if (chrome.windows.onBoundsChanged) chrome.windows.onBoundsChanged.addListener(function(w) {
  chrome.storage.local.get(['chatWin'], function(s) {
    if (s.chatWin !== w.id) return;
    if (w.state && w.state !== 'normal') { chrome.windows.update(w.id, { state: 'normal', width: 400, height: 540 }).catch(function() {}); return; }
    if (w.width > 520 || w.height > 700) { chrome.windows.update(w.id, { width: Math.min(w.width, 520), height: Math.min(w.height, 700) }).catch(function() {}); }
    chrome.storage.local.set({ chatPos: { left: w.left, top: w.top } });
  });
});

async function chatVerificar() {
  var st = await chrome.storage.local.get(['appUsuario', 'fbAuth', 'chatVistos', 'chatAvisoMostrado']);
  if (!st.appUsuario || !st.fbAuth) { try { chrome.action.setBadgeText({ text: '' }); } catch (e) {} return; }
  var eu = st.appUsuario, k = chatK(eu);
  fetch(FB + '/chatExt/' + encodeURIComponent(k) + '.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Date.now()) }).catch(function() {});
  var r = await fetch(FB + '/chatCaixa/' + encodeURIComponent(k) + '.json');
  if (!r.ok) return;
  var cx = (await r.json()) || {};
  var vistos = st.chatVistos || {}, mostrado = st.chatAvisoMostrado || {}, total = 0, novos = [], avisos = [], agora = Date.now();
  Object.keys(cx).forEach(function(conv) {
    var c = cx[conv]; if (!c) return;
    total += Number(c.n) || 0;
    if (c.ultDe === eu) return;
    if (c.av) { if (vistos[conv] !== c.ultT || agora - (mostrado[conv] || 0) > 5 * 60000) avisos.push(Object.assign({ conv: conv }, c)); }
    else if (c.n > 0 && vistos[conv] !== c.ultT) novos.push(Object.assign({ conv: conv }, c));
    if (c.n > 0) vistos[conv] = c.ultT;
  });
  try { chrome.action.setBadgeText({ text: total ? (total > 99 ? '99+' : String(total)) : '' }); chrome.action.setBadgeBackgroundColor({ color: avisos.length ? '#f59e0b' : '#ef4444' }); } catch (e) {}
  avisos.forEach(function(a) { mostrado[a.conv] = agora; });
  await chrome.storage.local.set({ chatVistos: vistos, chatAvisoMostrado: mostrado });
  if (!novos.length && !avisos.length) return;
  var nomes = await chatNomes();
  var nm = function(u) { return u === 'todos' ? 'Todos' : (nomes[u] || u || '?'); };
  novos.slice(0, 3).forEach(function(c) {
    chrome.notifications.create('chat|' + c.conv + '|' + (c.com || '') + '|' + c.ultT, {
      type: 'basic', iconUrl: 'icons/icon128.png', priority: 2,
      title: '💬 ' + (c.conv === 'todos' ? '📢 Todos · ' + nm(c.ultDe) : nm(c.ultDe)),
      message: String(c.ult || 'Nova mensagem').slice(0, 180)
    });
  });
  if (avisos.length) {
    var a = avisos[0];
    chrome.notifications.create('chat|' + a.conv + '|' + (a.com || '') + '|av' + a.ultT, {
      type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: true,
      title: '🔔 AVISO de ' + nm(a.ultDe), message: String(a.ult || '').slice(0, 180)
    });
    chatJanela(a.conv, a.com, true).catch(function() {});
  }
}
// ====================== REGISTRO DE ERROS (aba T.I. › Registro de Erros do app) ======================
// O gestor registra um erro do colaborador e ele precisa justificar. A cada 30 s confere ocorAviso/{login}:
// ocorrência nova → notificação que não some (clicando, abre o app na aba Ocorrências). Enquanto não justificar,
// lembra de novo a cada 30 min. Marca ocorExt/{login} = agora: o app não manda aviso repetido pelo Chrome.
async function ocorVerificar() {
  var st = await chrome.storage.local.get(['appUsuario', 'fbAuth', 'ocorVistos']);
  if (!st.appUsuario || !st.fbAuth) return;
  var k = chatK(st.appUsuario);
  fetch(FB + '/ocorExt/' + encodeURIComponent(k) + '.json', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Date.now()) }).catch(function() {});
  var r = await fetch(FB + '/ocorAviso/' + encodeURIComponent(k) + '.json');
  if (!r.ok) return;
  var av = (await r.json()) || {}, vistos = st.ocorVistos || {}, agora = Date.now(), mostrar = [];
  Object.keys(av).forEach(function(id) {
    var a = av[id]; if (!a) return;
    var v = vistos[id];
    if (!v || v.t !== a.t || (a.tipo === 'nova' && agora - v.em > 30 * 60000)) { mostrar.push(Object.assign({ id: id }, a)); vistos[id] = { t: a.t, em: agora }; }
  });
  Object.keys(vistos).forEach(function(id) { if (!av[id]) delete vistos[id]; });
  await chrome.storage.local.set({ ocorVistos: vistos });
  if (!mostrar.length) return;
  var nomes = await chatNomes();
  mostrar.slice(0, 3).forEach(function(a) {
    var quem = nomes[a.de] || a.de || '';
    chrome.notifications.create('ocor|' + a.id + '|' + a.t, {
      type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: a.tipo === 'nova',
      title: a.tipo === 'nova' ? '📋 Erro registrado — ' + quem : a.tipo === 'just' ? '💬 ' + quem + ' justificou o erro' : '✅ Erro encerrado — ' + quem,
      message: '#' + (a.n || '') + ' ' + String(a.tit || '').slice(0, 150) + (a.tipo === 'nova' ? '\nClique para ver e justificar.' : '')
    });
  });
}
if (chrome.notifications) chrome.notifications.onClicked.addListener(function(id) {
  if (id.indexOf('ocor|') !== 0) return;
  chrome.tabs.create({ url: 'https://rauldneto.github.io/mais-acessivel-app/#ocorrencias' });
  chrome.notifications.clear(id);
});

alarme('chat', 0.5);
chrome.alarms.onAlarm.addListener(function(a) { if (a.name === 'chat') { chatVerificar().catch(function() {}); ocorVerificar().catch(function() {}); } });
ocorVerificar().catch(function() {});
chatVerificar().catch(function() {});
if (chrome.notifications) chrome.notifications.onClicked.addListener(function(id) {
  if (id.indexOf('chat|') !== 0) return;
  var p = id.split('|');
  chatJanela(p[1], p[2], false).catch(function() {});
  chrome.notifications.clear(id);
});
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (msg && msg.action === 'chatAbrir') { chatJanela(msg.conv || '', msg.com || '', false).then(function() { responder({ ok: true }); }).catch(function(e) { responder({ ok: false, erro: String(e) }); }); return true; }
  if (msg && msg.action === 'chatAtualizar') { chatVerificar().catch(function() {}); return false; }
  return false;
});

// ============================================================
// FIREWALL DE DOMINIOS (v2.4.0)
// ============================================================
// - Registra esta maquina no Firebase quando a extensao inicia
// - Baixa a politica (perfil + lista de dominios bloqueados) a cada 60s
// - Responde ao content script firewall-block.js com sim/nao
// - Loga navegacao em dominios monitorados
// ============================================================

var FW_FB = 'https://maisacessivel-1d0ad-default-rtdb.firebaseio.com';
var FW = {
  hostname: 'desconhecida',
  usuario: 'desconhecido',
  perfilId: null,
  bloqueados: [],
  liberados: [],
  perfis: {},
  todosDominiosMonitorados: [],
  ultimaAtualizacao: 0
};

function fwHostname() {
  // ID DETERMINISTICO por instalacao: derivado so do chrome.runtime.id (estavel
  // enquanto a extensao nao for removida). NAO depende mais de storage nem de
  // Date.now(), entao recarregar/limpar dados NAO cria mais uma maquina nova.
  return new Promise(function(res){
    try{
      var base=(chrome.runtime.id||'x').replace(/[^a-zA-Z0-9]/g,'').slice(0,12);
      FW.hostname='PC-'+base;
      res(FW.hostname);
    }catch(_){ FW.hostname='desconhecida'; res(FW.hostname); }
  });
}

async function fwRegistrarMaquina(){
  try{
    await fwHostname();
    // Tenta descobrir usuario logado do app Mais Acessivel - AGUARDA antes de usar
    try{
      var st = await chrome.storage.local.get(['appUsuario','appRole']);
      if(st && st.appUsuario) FW.usuario=st.appUsuario;
      if(st && st.appRole) FW.role=st.appRole;
    }catch(_){}
    await fetch(FW_FB+'/firewall/maquinas/'+encodeURIComponent(FW.hostname)+'.json',{
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        usuario:FW.usuario||'desconhecido',
        role:FW.role||'',
        lastSeen:new Date().toISOString(),
        extVersion:chrome.runtime.getManifest().version,
        // navigator.userAgent nao da hostname real, mas da pistas uteis
        platform:(navigator && navigator.platform)||''
      })
    });
  }catch(e){ console.warn('[FW] registrar',e); }
}

async function fwBaixarPolitica(){
  try{
    var r=await fetch(FW_FB+'/firewall.json');
    if(!r.ok) return;
    var dados=await r.json()||{};
    FW.perfis=dados.perfis||{};
    var m=(dados.maquinas||{})[FW.hostname];
    // Resolve o perfil PELA LOGIN primeiro (vale pra qualquer maquina que a pessoa usar);
    // cai pro perfil da maquina so como fallback (compat/transicao).
    var login=(FW.usuario||'').toLowerCase();
    var porLogin=dados.perfisPorLogin||{};
    FW.perfilId = (login && porLogin[login]) ? porLogin[login] : (m && m.perfil ? m.perfil : null);
    if(FW.perfilId && FW.perfis[FW.perfilId]){
      FW.bloqueados=FW.perfis[FW.perfilId].bloqueados||[];
      FW.liberados=FW.perfis[FW.perfilId].liberados||[];
    } else {
      FW.bloqueados=[]; FW.liberados=[];
    }
    // Lista de dominios monitorados (bloqueados ou liberados) - usado pra decidir se loga
    FW.todosDominiosMonitorados=FW.bloqueados.concat(FW.liberados);
    FW.ultimaAtualizacao=Date.now();
  }catch(e){ console.warn('[FW] politica',e); }
}

function fwDominioBate(hostname, lista){
  if(!hostname || !lista || !lista.length) return false;
  for(var i=0;i<lista.length;i++){
    var alvo=(lista[i]||'').toLowerCase();
    if(!alvo) continue;
    // Match exato ou subdominio
    if(hostname===alvo || hostname.endsWith('.'+alvo)) return true;
  }
  return false;
}

function fwDecidirBloqueio(hostname){
  hostname=(hostname||'').toLowerCase();
  // Se o dominio esta explicitamente liberado, nao bloqueia (whitelist prioritaria)
  if(fwDominioBate(hostname, FW.liberados)) return false;
  // Se esta na lista de bloqueio, bloqueia
  if(fwDominioBate(hostname, FW.bloqueados)) return true;
  return false;
}

async function fwLogar(hostname, url, bloqueado){
  try{
    // Registra TODA a navegacao. acao: bloqueado | permitido (site da lista liberada) | visitado (normal)
    var monitorado = fwDominioBate(hostname, FW.todosDominiosMonitorados);
    var acao = bloqueado ? 'bloqueado' : (monitorado ? 'permitido' : 'visitado');
    // Dedupe: nao repete a MESMA url em menos de 10s (evita reload/SPA re-checar e encher o Firebase)
    var agora=Date.now();
    FW._ultLog = FW._ultLog || {};
    var chave = (url||hostname)+'|'+acao;
    if(FW._ultLog[chave] && (agora-FW._ultLog[chave])<10000) return;
    FW._ultLog[chave]=agora;
    // limpa o cache de dedupe se crescer demais
    var ks=Object.keys(FW._ultLog); if(ks.length>400){ ks.forEach(function(k){ if(agora-FW._ultLog[k]>60000) delete FW._ultLog[k]; }); }
    var id='log_'+agora+'_'+Math.random().toString(36).slice(2,8);
    await fetch(FW_FB+'/firewall/logs/'+id+'.json',{
      method:'PUT',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        hora:new Date().toISOString(),
        hostname:FW.hostname,
        usuario:FW.usuario,
        dominio:hostname,
        url:url,
        acao:acao
      })
    });
  }catch(_){}
}

// Reporta TODAS as abas abertas (resumidas por site) + qual está ativa.
// So dominio/titulo, nunca o conteudo da pagina.
async function fwReportarAbaAtual(){
  try{
    if(!FW.hostname) return;
    chrome.tabs.query({},function(tabs){
      try{
        var itens=[], vistos={}, ativa=null;
        (tabs||[]).forEach(function(t){
          if(!t.url) return;
          var u; try{u=new URL(t.url);}catch(_){ return; }
          if(u.protocol!=='http:'&&u.protocol!=='https:') return;
          var dom=u.hostname;
          if(t.active) ativa={ url:t.url, dominio:dom, titulo:(t.title||'').slice(0,120) };
          if(vistos[dom]){ if(t.active) vistos[dom].ativa=true; return; } // dedupe por site
          var it={ dominio:dom, titulo:(t.title||'').slice(0,80), ativa:!!t.active };
          vistos[dom]=it; itens.push(it);
        });
        if(itens.length>25) itens=itens.slice(0,25);
        var ts=new Date().toISOString();
        fetch(FW_FB+'/firewall/maquinas/'+encodeURIComponent(FW.hostname)+'/abas.json',{
          method:'PUT',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({ ts:ts, itens:itens })
        }).catch(function(){});
        if(ativa){ ativa.ts=ts; fetch(FW_FB+'/firewall/maquinas/'+encodeURIComponent(FW.hostname)+'/abaAtual.json',{
          method:'PUT',headers:{'Content-Type':'application/json'}, body:JSON.stringify(ativa) }).catch(function(){}); }
      }catch(_){}
    });
  }catch(_){}
}

// Mensageria com content scripts
chrome.runtime.onMessage.addListener(function(msg, sender, responder){
  if(msg && msg.tipo==='fw_check'){
    (async function(){
      // Se a politica esta velha, atualiza antes
      if(Date.now()-FW.ultimaAtualizacao>60000) await fwBaixarPolitica();
      var bloquear=fwDecidirBloqueio(msg.hostname);
      responder({bloquear:bloquear});
      // Loga TODA a navegacao + atualiza a aba ativa
      fwLogar(msg.hostname, msg.url, bloquear);
      fwReportarAbaAtual();
    })();
    return true; // async
  }
  if(msg && msg.tipo==='fw_set_usuario'){
    FW.usuario=msg.usuario||'desconhecido';
    try{ chrome.storage.local.set({appUsuario:FW.usuario,fwUsuario:FW.usuario}); }catch(_){}
    fwRegistrarMaquina();
    responder({ok:true});
    return true;
  }
  // Repassa resultado CENPROT pra aba(s) do app Mais Acessível
  if(msg && msg.tipo==='cenprot_resultado_raw'){
    try{
      chrome.tabs.query({url:'https://rauldneto.github.io/mais-acessivel-app/*'},function(abas){
        abas.forEach(function(t){
          try{ chrome.tabs.sendMessage(t.id,msg); }catch(_){}
        });
      });
    }catch(_){}
    // v2.6.3: FECHA JANELA DO CENPROT apos consulta - 3 estrategias redundantes:
    // 1) Mapa cenprotAbasOcultas (pode estar vazio se service worker resetou)
    // 2) sender.tab.id (SEMPRE confiavel - o content script que mandou a msg)
    // 3) chrome.tabs.query por URL do CENPROT (caso extremo)
    var cnpjKey=(msg.cnpj||'').replace(/\D/g,'');
    var tabIdRemetente=(sender && sender.tab && sender.tab.id) ? sender.tab.id : null;
    var windowIdRemetente=(sender && sender.tab && sender.tab.windowId) ? sender.tab.windowId : null;

    // Limpa mapa (se existir)
    try{
      if(cenprotAbasOcultas[cnpjKey]){
        if(!windowIdRemetente) windowIdRemetente=cenprotAbasOcultas[cnpjKey].windowId;
        if(!tabIdRemetente) tabIdRemetente=cenprotAbasOcultas[cnpjKey].tabId;
        delete cenprotAbasOcultas[cnpjKey];
      }
    }catch(_){}

    setTimeout(function(){
      // Estrategia A: fecha a janela inteira (se for popup/janela so com essa aba)
      if(windowIdRemetente){
        try{
          chrome.windows.get(windowIdRemetente,{populate:true},function(win){
            if(chrome.runtime.lastError || !win){
              // Fallback pra tab se janela nao existe mais
              if(tabIdRemetente){ try{ chrome.tabs.remove(tabIdRemetente); }catch(_){} }
              return;
            }
            // Se eh popup ou so tem a aba do CENPROT, fecha a janela toda
            var soTemCenprot=!win.tabs || win.tabs.length<=1 || (win.tabs.every(function(t){ return /pesquisaprotesto\.com\.br/i.test(t.url||''); }));
            if(win.type==='popup' || soTemCenprot){
              try{ chrome.windows.remove(windowIdRemetente); console.log('[CENPROT] janela fechada:',windowIdRemetente); }catch(_){}
            } else if(tabIdRemetente){
              // Caso extremo: janela do usuario com mais abas - fecha so a aba
              try{ chrome.tabs.remove(tabIdRemetente); }catch(_){}
            }
          });
        }catch(e){
          if(tabIdRemetente){ try{ chrome.tabs.remove(tabIdRemetente); }catch(_){} }
        }
      } else if(tabIdRemetente){
        try{ chrome.tabs.remove(tabIdRemetente); }catch(_){}
      }

      // Estrategia C (sweep): procura QUALQUER aba do pesquisaprotesto.com.br e fecha
      // (resolve caso as duas acima falharem)
      setTimeout(function(){
        try{
          chrome.tabs.query({url:['https://*.pesquisaprotesto.com.br/*','https://pesquisaprotesto.com.br/*']},function(sobrou){
            if(!sobrou || !sobrou.length) return;
            sobrou.forEach(function(t){
              try{
                // So fecha se foi aberta pela extensao (URL com ma_cnpj ou ma_oculto, ou janela popup)
                if(/[?&](ma_cnpj|ma_oculto)=/.test(t.url||'')){
                  chrome.tabs.remove(t.id);
                }
              }catch(_){}
            });
          });
        }catch(_){}
      },2500);
    },1500);
    responder({ok:true});
    return true;
  }
  // v2.6.0: app pede pra abrir CENPROT em JANELA SEPARADA MINIMIZADA (nao aparece como aba)
  if(msg && msg.tipo==='cenprot_abrir_oculto'){
    var cnpjX=(msg.cnpj||'').replace(/\D/g,'');
    if(cnpjX.length!==14){ responder({ok:false,erro:'CNPJ invalido'}); return true; }
    var urlX='https://www.pesquisaprotesto.com.br/servico/consulta-documento?ma_cnpj='+cnpjX+'&ma_oculto=1';
    try{
      // Cria JANELA separada, minimizada e sem foco - nao aparece na barra de abas do Chrome
      chrome.windows.create({
        url: urlX,
        state: 'minimized',
        focused: false,
        type: 'popup'
      }, function(win){
        if(chrome.runtime.lastError || !win){
          // Fallback: tenta aba em background
          try{
            chrome.tabs.create({url:urlX,active:false},function(tab){
              if(chrome.runtime.lastError || !tab){ responder({ok:false,erro:String(chrome.runtime.lastError && chrome.runtime.lastError.message || 'falha')}); return; }
              cenprotAbasOcultas[cnpjX]={tabId:tab.id,windowId:null};
              agendarTimeout(cnpjX);
              responder({ok:true});
            });
          }catch(e2){ responder({ok:false,erro:String(e2)}); }
          return;
        }
        var tabId = (win.tabs && win.tabs[0] && win.tabs[0].id) ? win.tabs[0].id : null;
        cenprotAbasOcultas[cnpjX]={tabId:tabId,windowId:win.id};
        // Re-afirma minimizada apos 200ms (algumas vezes o Chrome reseta)
        setTimeout(function(){
          try{ chrome.windows.update(win.id,{state:'minimized',focused:false}); }catch(_){}
        },200);
        agendarTimeout(cnpjX);
        responder({ok:true,tabId:tabId,windowId:win.id});
      });
    }catch(e){
      responder({ok:false,erro:String(e)});
    }
    return true;
  }
  // v2.6.2: helper avisa que precisa de login manual - traz JANELA PRA FRENTE
  // (mantem no mapa cenprotAbasOcultas para re-ocultar apos login)
  if(msg && msg.tipo==='cenprot_precisa_login'){
    var cnpjY=(msg.cnpj||'').replace(/\D/g,'');
    if(cenprotAbasOcultas[cnpjY]){
      var info=cenprotAbasOcultas[cnpjY];
      // Marca que esta no modo "visivel aguardando login" (nao deleta - precisa re-ocultar depois)
      info.aguardandoLogin=true;
      try{
        if(info.windowId){
          chrome.windows.update(info.windowId,{state:'normal',focused:true,drawAttention:true},function(){
            if(info.tabId){
              try{ chrome.tabs.update(info.tabId,{active:true,highlighted:true}); }catch(_){}
            }
            setTimeout(function(){
              try{ chrome.windows.update(info.windowId,{focused:true,drawAttention:true}); }catch(_){}
            },250);
          });
        } else if(info.tabId){
          chrome.tabs.update(info.tabId,{active:true,highlighted:true});
        }
      }catch(_){}
      try{
        chrome.tabs.query({url:'https://rauldneto.github.io/mais-acessivel-app/*'},function(abas){
          abas.forEach(function(t){
            try{ chrome.tabs.sendMessage(t.id,{tipo:'cenprot_precisa_login',cnpj:cnpjY,motivo:msg.motivo||'login'}); }catch(_){}
          });
        });
      }catch(_){}
    }
    responder({ok:true});
    return true;
  }
  // v2.6.2: helper detectou que login manual foi concluido - re-oculta janela + devolve foco pro app
  if(msg && msg.tipo==='cenprot_login_ok'){
    var cnpjL=(msg.cnpj||'').replace(/\D/g,'');
    if(cenprotAbasOcultas[cnpjL] && cenprotAbasOcultas[cnpjL].aguardandoLogin){
      var infoL=cenprotAbasOcultas[cnpjL];
      infoL.aguardandoLogin=false;
      // Re-oculta a janela do CENPROT (minimiza)
      try{
        if(infoL.windowId){
          chrome.windows.update(infoL.windowId,{state:'minimized',focused:false});
        }
      }catch(_){}
      // Devolve o foco pra janela do APP (pra o colaborador ver o status "realizando conferencia")
      try{
        chrome.tabs.query({url:'https://rauldneto.github.io/mais-acessivel-app/*'},function(abas){
          if(abas && abas.length){
            var appTab=abas[0];
            try{ chrome.windows.update(appTab.windowId,{focused:true,drawAttention:true}); }catch(_){}
            try{ chrome.tabs.update(appTab.id,{active:true,highlighted:true}); }catch(_){}
            // Avisa o app pra mostrar "realizando conferencia"
            abas.forEach(function(t){
              try{ chrome.tabs.sendMessage(t.id,{tipo:'cenprot_login_ok',cnpj:cnpjL}); }catch(_){}
            });
          }
        });
      }catch(_){}
    }
    responder({ok:true});
    return true;
  }
  return false;
});

// v2.6.0: Mapa cnpj -> {tabId, windowId} das janelas/abas ocultas CENPROT
var cenprotAbasOcultas={};

function agendarTimeout(cnpjX){
  setTimeout(function(){
    if(cenprotAbasOcultas[cnpjX]){
      var info=cenprotAbasOcultas[cnpjX];
      delete cenprotAbasOcultas[cnpjX];
      try{
        if(info.windowId){
          chrome.windows.update(info.windowId,{state:'normal',focused:true,drawAttention:true},function(){
            if(info.tabId){ try{ chrome.tabs.update(info.tabId,{active:true,highlighted:true}); }catch(_){} }
            setTimeout(function(){ try{ chrome.windows.update(info.windowId,{focused:true}); }catch(_){} },250);
          });
        } else if(info.tabId){ chrome.tabs.update(info.tabId,{active:true,highlighted:true}); }
      }catch(_){}
      try{
        chrome.tabs.query({url:'https://rauldneto.github.io/mais-acessivel-app/*'},function(abas){
          abas.forEach(function(t){
            try{ chrome.tabs.sendMessage(t.id,{tipo:'cenprot_timeout_oculto',cnpj:cnpjX}); }catch(_){}
          });
        });
      }catch(_){}
    }
  },90000);
}

// Boot: registra a maquina e baixa a politica
(async function fwBoot(){
  await fwHostname();
  await fwRegistrarMaquina();
  await fwBaixarPolitica();
})();

// Heartbeat: a cada 60s re-registra e re-baixa politica
chrome.alarms.create('fwHeartbeat',{periodInMinutes:1});
chrome.alarms.onAlarm.addListener(function(a){
  if(a.name!=='fwHeartbeat') return;
  fwRegistrarMaquina();
  fwBaixarPolitica();
  fwReportarAbaAtual();
});


// ====================== ENVIO EM MASSA AUTOMÁTICO (v2.8.0) ======================
// O app (Lead › Envio em Massa WhatsApp) manda um contato por vez: {num, partes:[{t:'txt'|'img'|'arq', v|d, nome, mime, esp}], opts}.
// Roda no WhatsApp Web DESTE computador: confere o número logado (nunca o da loja), abre a conversa sem recarregar,
// mostra "digitando…" pelo tempo de cada balão, cola o texto/arquivo e clica em Enviar.
async function waEnviarMAIN(num, partes, opts) {
  opts = opts || {};
  var sleep = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  async function esperar(fn, ms) { var t0 = Date.now(); while (Date.now() - t0 < ms) { try { var v = fn(); if (v) return v; } catch (e) {} await sleep(250); } return null; }
  function digitos(t) { return String(t || '').replace(/\D/g, ''); }
  try {
    var req = window.require;
    if (!req) return { ok: false, erro: 'nao_logado' };
    var me = '';
    try { me = digitos(String(req('WAWebUserPrefsMeUser').getMaybeMePnUser() || '').split('@')[0]); } catch (e) {}
    if (!me) return { ok: false, erro: 'nao_logado' };
    var fim10 = function(t) { return digitos(t).slice(-8); };
    if ((opts.proibidos || []).some(function(p) { return fim10(p) && fim10(p) === fim10(me); })) return { ok: false, erro: 'numero_proibido', me: me };
    if (opts.esperado && fim10(opts.esperado) !== fim10(me)) return { ok: false, erro: 'numero_diferente', me: me };
    var QE = req('WAWebQueryExistsJob'), FC = req('WAWebFindChatAction'), Cmd = req('WAWebCmd').Cmd;
    var PCA = null; try { PCA = req('WAWebPresenceChatAction'); } catch (e) {}
    var n = digitos(num); if (n.length <= 11) n = '55' + n;
    var tent = [n];
    if (n.length === 13 && n.charAt(4) === '9') tent.push(n.slice(0, 4) + n.slice(5)); // com/sem o 9º dígito
    if (n.length === 12) tent.push(n.slice(0, 4) + '9' + n.slice(4));
    var ex = null;
    for (var i = 0; i < tent.length && !(ex && ex.wid); i++) { try { ex = await QE.queryPhoneExists(tent[i]); } catch (e) { ex = null; } }
    if (!ex || !ex.wid) return { ok: false, erro: 'sem_whatsapp', me: me };
    var r = await FC.findOrCreateLatestChat(ex.wid);
    var chat = r && r.chat ? r.chat : r;
    if (!chat) return { ok: false, erro: 'falha', msg: 'Não consegui abrir a conversa' };
    await Cmd.openChatBottom({ chat: chat });
    var comp = await esperar(function() { return document.querySelector('footer div[contenteditable="true"]'); }, 15000);
    if (!comp) return { ok: false, erro: 'falha', msg: 'A conversa não abriu (campo de mensagem não apareceu)' };
    await sleep(600);
    async function digitando(seg) {
      var ms = Math.max(0, seg * 1000), t0 = Date.now();
      while (Date.now() - t0 < ms) {
        try { if (PCA && PCA.markComposing) PCA.markComposing(chat); } catch (e) {}
        await sleep(Math.min(5000, ms - (Date.now() - t0)));
      }
      try { if (PCA && PCA.markPaused) PCA.markPaused(chat); } catch (e) {}
    }
    function colar(alvo, dt) { alvo.focus(); alvo.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }
    function botaoEnviarMidia() {
      var bs = Array.prototype.slice.call(document.querySelectorAll('[role="button"][aria-label], button[aria-label]'));
      return bs.filter(function(b) { var a = b.getAttribute('aria-label') || ''; return /^Enviar|^Send/i.test(a) && !b.closest('footer'); })[0] || null;
    }
    function dataUrlParaFile(d, nome, mime) {
      var m = String(d).match(/^data:([^;,]+)?(;base64)?,(.*)$/);
      if (!m) throw new Error('arquivo inválido');
      var bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]), u = new Uint8Array(bin.length);
      for (var k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k);
      return new File([u], nome || 'arquivo', { type: mime || m[1] || 'application/octet-stream' });
    }
    var enviados = 0;
    for (var j = 0; j < partes.length; j++) {
      var p = partes[j];
      var esp = p.esp != null && p.esp !== '' ? Math.max(0, +p.esp || 0) : (j ? 4 : 2);
      comp = document.querySelector('footer div[contenteditable="true"]') || comp;
      if (p.t === 'txt') {
        if (!String(p.v || '').trim()) continue;
        await digitando(Math.max(1.5, esp));
        var dt = new DataTransfer(); dt.setData('text/plain', String(p.v));
        colar(comp, dt);
        var escrito = await esperar(function() { var c = document.querySelector('footer div[contenteditable="true"]'); return c && c.innerText.trim().length > 0; }, 4000);
        if (!escrito) return { ok: false, erro: 'falha', msg: 'Não consegui escrever o ' + (j + 1) + 'º balão', enviados: enviados, me: me };
        await sleep(350);
        var bt = await esperar(function() { return document.querySelector('footer button[aria-label="Enviar"], footer [role="button"][aria-label="Enviar"], footer button[aria-label="Send"]'); }, 3000);
        if (bt) bt.click();
        else { var c2 = document.querySelector('footer div[contenteditable="true"]'); c2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); }
        var limpo = await esperar(function() { var c = document.querySelector('footer div[contenteditable="true"]'); return c && !c.innerText.trim(); }, 6000);
        if (!limpo) return { ok: false, erro: 'falha', msg: 'O ' + (j + 1) + 'º balão não saiu (ficou no campo)', enviados: enviados, me: me };
      } else {
        await digitando(esp);
        var file = dataUrlParaFile(p.d, p.nome || (p.t === 'img' ? 'imagem.png' : 'arquivo'), p.mime || '');
        var dt2 = new DataTransfer(); dt2.items.add(file);
        colar(comp, dt2);
        var bm = await esperar(botaoEnviarMidia, 20000);
        if (!bm) return { ok: false, erro: 'falha', msg: 'A prévia do ' + (p.t === 'img' ? 'foto' : 'arquivo') + ' não abriu', enviados: enviados, me: me };
        await sleep(700);
        bm.click();
        var saiu = await esperar(function() { return !botaoEnviarMidia(); }, 20000);
        if (!saiu) return { ok: false, erro: 'falha', msg: 'O ' + (p.t === 'img' ? 'foto' : 'arquivo') + ' não foi enviado', enviados: enviados, me: me };
      }
      enviados++;
      await sleep(700 + Math.random() * 900);
    }
    return { ok: true, enviados: enviados, me: me };
  } catch (e) {
    return { ok: false, erro: 'falha', msg: String(e && e.message || e).slice(0, 200) };
  }
}
// acha a aba do WhatsApp Web que está LOGADA (pode haver mais de uma aberta, ou uma pedindo "Usar aqui")
function waQuemSou() {
  try {
    if (!window.require) return { st: 'carregando' };
    if (document.body && /usar aqui|use here/i.test(document.body.innerText.slice(0, 600))) return { st: 'outra_janela' };
    var me = String(window.require('WAWebUserPrefsMeUser').getMaybeMePnUser() || '').split('@')[0];
    if (!me) return { st: 'nao_logado' };
    if (!document.querySelector('#pane-side, [aria-label="Lista de conversas"], [aria-label="Chat list"]')) return { st: 'carregando', me: me };
    return { st: 'ok', me: me };
  } catch (e) { return { st: 'carregando' }; }
}
// O Chrome desliga o service worker após ~30 s sem chamar nenhuma API; o envio de vários balões demora mais que isso.
// Enquanto espera o WhatsApp Web, chama uma API boba a cada 20 s para ele não ser encerrado no meio.
function waManterAcordado() { var t = setInterval(function() { try { chrome.runtime.getPlatformInfo(function() { void chrome.runtime.lastError; }); } catch (e) {} }, 20000); return function() { clearInterval(t); }; }
async function waAbaLogada() {
  var abas = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (!abas.length) return { erro: 'sem_aba' };
  var pior = 'nao_logado';
  for (var i = 0; i < abas.length; i++) {
    try {
      var r = await chrome.scripting.executeScript({ target: { tabId: abas[i].id }, world: 'MAIN', func: waQuemSou });
      var q = r && r[0] && r[0].result;
      if (q && q.st === 'ok') return { tab: abas[i], me: q.me };
      if (q && q.st === 'outra_janela') pior = 'outra_janela'; else if (q && q.st === 'carregando' && pior !== 'outra_janela') pior = 'carregando';
    } catch (e) {}
  }
  return { erro: pior };
}
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'waEnviar') return;
  (async function() {
    try {
      var A = await waAbaLogada();
      if (!A.tab) { responder({ ok: false, erro: A.erro }); return; }
      for (var w = 0; w < 120 && waOcupado; w++) await new Promise(function(r) { setTimeout(r, 1000); });
      waOcupado = true;
      var acordar = waManterAcordado(), res;
      try { res = await chrome.scripting.executeScript({ target: { tabId: A.tab.id }, world: 'MAIN', func: waEnviarMAIN, args: [msg.num, msg.partes || [], msg.opts || {}] }); }
      finally { acordar(); waOcupado = false; }
      var me = res && res[0] && res[0].result && res[0].result.me;
      if (me && fim8(me) !== fim8('556235173971')) { var c0 = await chrome.storage.local.get('waEnvioNums'); var l0 = c0.waEnvioNums || []; if (l0.indexOf(me) === -1) { l0.push(me); chrome.storage.local.set({ waEnvioNums: l0 }); var pz = {}; pz[me] = true; fbW('reativacao/config/envioNums', 'PATCH', pz); } }
      responder((res && res[0] && res[0].result) || { ok: false, erro: 'falha', msg: 'Sem resposta do WhatsApp Web' });
    } catch (e) { responder({ ok: false, erro: 'falha', msg: String(e && e.message || e).slice(0, 200) }); }
  })();
  return true;
});
// Respostas no número de envio: para cada {num, ts} devolve a última mensagem RECEBIDA depois de ts (texto) — o app
// marca sozinho quem respondeu OK (quer atendimento), 2 (saiu da empresa) ou pediu para parar.
function waRespostasMAIN(lista) {
  try {
    var C = window.require('WAWebCollections');
    function k8(t) { return String(t || '').replace(/\D/g, '').slice(-8); }
    var mapa = {};
    (lista || []).forEach(function(x) { var k = k8(x.num); if (k) mapa[k] = x; });
    var out = {};
    C.Chat.getModelsArray().forEach(function(c) {
      if (c.isGroup || !c.id || c.id.server === 'g.us' || c.id.server === 'broadcast' || c.id.server === 'newsletter') return;
      var ct = c.contact || C.Contact.get(c.id);
      var pn = ct && ct.phoneNumber;
      pn = pn ? (pn.user || String(pn._serialized || pn).split('@')[0]) : (c.id.server === 'c.us' ? c.id.user : '');
      var x = pn && mapa[k8(pn)];
      if (!x) return;
      var ms = c.msgs ? c.msgs.getModelsArray() : [];
      var rec = ms.filter(function(m) { return m.id && !m.id.fromMe && m.t * 1000 > (x.ts || 0) && !m.isNotification && m.type !== 'e2e_notification' && m.type !== 'notification_template'; });
      if (rec.length) { var u = rec[rec.length - 1]; out[x.num] = { ts: u.t * 1000, txt: String(u.body && u.type === 'chat' ? u.body : (u.caption || '[' + u.type + ']')).slice(0, 300), n: rec.length }; }
    });
    var me = ''; try { me = String(window.require('WAWebUserPrefsMeUser').getMaybeMePnUser() || '').split('@')[0]; } catch (e) {}
    return { ok: true, r: out, me: me };
  } catch (e) { return { ok: false, msg: String(e && e.message || e).slice(0, 200) }; }
}
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'waSilencioso') return;
  (async function() {
    try { var A = await waAbaLogada(); if (!A.tab) { responder({ ok: false, erro: A.erro }); return; }
      for (var w = 0; w < 60 && waOcupado; w++) await new Promise(function(r) { setTimeout(r, 1000); });
      waOcupado = true; try { responder((await waRodar(A.tab, waSilenciosoMAIN, [msg.num, msg.texto, { digitando: msg.digitando || 0, etiqueta: msg.etiqueta || '', naoLida: !!msg.naoLida }])) || { ok: false }); } finally { waOcupado = false; }
    } catch (e) { responder({ ok: false, msg: String(e && e.message || e) }); }
  })();
  return true;
});
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'waRespostas') return;
  (async function() {
    try {
      var A = await waAbaLogada();
      if (!A.tab) { responder({ ok: false, erro: A.erro }); return; }
      var acordar = waManterAcordado(), res;
      try { res = await chrome.scripting.executeScript({ target: { tabId: A.tab.id }, world: 'MAIN', func: waRespostasMAIN, args: [msg.lista || []] }); }
      finally { acordar(); }
      responder((res && res[0] && res[0].result) || { ok: false, msg: 'Sem resposta do WhatsApp Web' });
    } catch (e) { responder({ ok: false, msg: String(e && e.message || e).slice(0, 200) }); }
  })();
  return true;
});

// ====================== v2.8.4: RESPOSTAS DO ENVIO EM MASSA, AUTOMÁTICO ======================
// A cada minuto, em QUALQUER computador com o WhatsApp Web aberto:
//  • se for o número de ENVIO: lê as respostas dos clientes que receberam campanha; "OK" → confirma ao cliente e cria o pedido;
//    "2" / "parar" → tira da lista e confirma. (grava em reativacao/retornos, respostas e optout)
//  • se for o WhatsApp da LOJA (62) 3517-3971: chama sozinho cada cliente que pediu atendimento e marca como atendido.
var WA_LOJA = '556235173971';
var waOcupado = false; // um envio por vez na mesma aba (campanha do app x respostas automáticas)
function fim8(t) { return String(t || '').replace(/\D/g, '').slice(-8); }
function waNorm(t) { return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
function waClassificar(txt) {
  var t = waNorm(txt);
  if (/^ok\b|^okay|^okk+|^quero atendimento|^sim quero|^quero sim/.test(t)) return 'atender';
  if (/^2$|^2 |^dois$/.test(t)) return 'saiu';
  if (/\b(sair|pare|parar|nao quero|nao me mande|nao mande|remover|remova|descadastr|bloquear|nao tenho interesse|chega)\b/.test(t)) return 'naoquer';
  return '';
}
// v2.8.5: envio SILENCIOSO — manda o texto por dentro do WhatsApp Web, sem abrir/trocar a conversa na tela.
// É o único jeito usado no WhatsApp da LOJA, para não atrapalhar quem está atendendo nele.
async function waSilenciosoMAIN(num, texto, opts) {
  opts = opts || {};
  var sleep = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  try {
    var req = window.require;
    var me = String(req('WAWebUserPrefsMeUser').getMaybeMePnUser() || '').split('@')[0];
    if (!me) return { ok: false, erro: 'nao_logado' };
    var QE = req('WAWebQueryExistsJob'), FC = req('WAWebFindChatAction'), ST = req('WAWebSendTextMsgChatAction');
    var PCA = null; try { PCA = req('WAWebPresenceChatAction'); } catch (e) {}
    var n = String(num || '').replace(/\D/g, ''); if (n.length <= 11) n = '55' + n;
    var tent = [n]; if (n.length === 13 && n.charAt(4) === '9') tent.push(n.slice(0, 4) + n.slice(5)); if (n.length === 12) tent.push(n.slice(0, 4) + '9' + n.slice(4));
    var ex = null; for (var i = 0; i < tent.length && !(ex && ex.wid); i++) { try { ex = await QE.queryPhoneExists(tent[i]); } catch (e) { ex = null; } }
    if (!ex || !ex.wid) return { ok: false, erro: 'sem_whatsapp', me: me };
    var r = await FC.findOrCreateLatestChat(ex.wid); var chat = r && r.chat ? r.chat : r;
    if (!chat) return { ok: false, erro: 'falha', msg: 'conversa não encontrada', me: me };
    var seg = Math.max(0, +opts.digitando || 0);
    if (seg && PCA && PCA.markComposing) { try { PCA.markComposing(chat); } catch (e) {} await sleep(seg * 1000); try { PCA.markPaused(chat); } catch (e) {} }
    await ST.sendTextMsgToChat(chat, String(texto));
    var extra = {};
    // v2.8.7: na loja, a conversa fica com a etiqueta "Novo" e como NÃO LIDA, para o colaborador ver e assumir
    if (opts.etiqueta) {
      try {
        var C = req('WAWebCollections'), re = new RegExp(opts.etiqueta, 'i');
        var lab = C.Label.getModelsArray().filter(function(l) { return re.test(l.name || ''); })[0];
        extra.labelFn = typeof C.Label.addOrRemoveLabels;
        if (!lab) extra.label = 'sem_etiqueta';
        else if (typeof C.Label.addOrRemoveLabels === 'function') { await C.Label.addOrRemoveLabels([{ id: lab.id, type: 'add' }], [chat]); extra.label = 'ok:' + lab.name; }
        else extra.label = 'sem_funcao';
      } catch (e) { extra.label = 'erro: ' + String(e && e.message || e).slice(0, 80); }
    }
    if (opts.naoLida) {
      await sleep(1500);
      try { var UU = req('WAWebUpdateUnreadChatAction'); await UU.markUnread(chat, true); extra.naoLida = 'ok'; }
      catch (e) { extra.naoLida = 'erro: ' + String(e && e.message || e).slice(0, 80); }
    }
    return Object.assign({ ok: true, me: me }, extra);
  } catch (e) { return { ok: false, erro: 'falha', msg: String(e && e.message || e).slice(0, 200) }; }
}
async function waRodar(tab, func, args) {
  var acordar = waManterAcordado(), res;
  try { res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: func, args: args }); } finally { acordar(); }
  return res && res[0] && res[0].result;
}
async function waRespostasAuto(tab, me) {
  var envios = (await fbJ('reativacao/envios')) || {}, ret = (await fbJ('reativacao/retornos')) || {}, res = (await fbJ('reativacao/respostas')) || {};
  var lim = Date.now() - 30 * 86400000, dono = {};
  Object.keys(envios).forEach(function(cid) { var E = envios[cid] || {}; Object.keys(E).forEach(function(k) { var e = E[k]; if (!e || e.st !== 'env' || e.ts < lim) return; if (dono[k] && dono[k].ts >= e.ts) return; dono[k] = { ts: e.ts, cid: cid }; }); });
  var lista = Object.keys(dono).map(function(k) { return { num: k, ts: dono[k].ts }; });
  if (!lista.length) return;
  var r = await waRodar(tab, waRespostasMAIN, [lista]);
  if (!r || !r.ok) return;
  for (var k in (r.r || {})) {
    var x = r.r[k], old = ret[k];
    if (old && old.ts >= x.ts) continue;
    await fbW('reativacao/retornos/' + k, 'PUT', x);
    var cl = waClassificar(x.txt), atual = res[k];
    if (!cl || (atual && atual.ts >= x.ts)) continue;
    var f = (await fbJ('reativacao/campanhas/' + dono[k].cid + '/fila/' + k)) || {};
    var num = String(f.p || k).replace(/\D/g, ''); if (num.length <= 11) num = '55' + num;
    var o = { r: cl, ts: Date.now(), u: 'automático', c: dono[k].cid, n: f.n || '', auto: 1, txt: String(x.txt || '').slice(0, 120), p: num, ct: f.c || '', emp: f.emp || '' };
    var conf = cl === 'atender' ? 'Perfeito! 👍 Já passei para o nosso time. Em instantes te chamamos pelo WhatsApp da loja (62) 3517-3971.' :
      cl === 'saiu' ? 'Obrigado pelo aviso! Já atualizamos nosso cadastro e não enviaremos mais mensagens para este número.' :
      'Tudo certo, não enviaremos mais mensagens. Obrigado!';
    var e2 = await waRodar(tab, waSilenciosoMAIN, [num, conf, { digitando: 3 }]);
    o.conf = e2 && e2.ok ? 1 : 0;
    await fbW('reativacao/respostas/' + k, 'PUT', o);
    if (cl !== 'atender') await fbW('reativacao/optout/' + k, 'PUT', { ts: o.ts, u: 'automático', n: o.n, motivo: cl });
  }
}
async function waLojaAtender(tab) {
  var res = (await fbJ('reativacao/respostas')) || {};
  var pend = Object.keys(res).filter(function(k) { var r = res[k]; return r && r.r === 'atender' && !r.feito && !(r.lojaTent >= 3) && Date.now() - r.ts < 7 * 86400000; }).slice(0, 3);
  for (var i = 0; i < pend.length; i++) {
    var k = pend[i], r = res[k], num = String(r.p || k).replace(/\D/g, ''); if (num.length <= 11) num = '55' + num;
    var nome = String(r.ct || '').trim();
    var msg = 'Olá' + (nome ? ', ' + nome : '') + '! Aqui é da Mais Acessível 👋 Você pediu atendimento' + (r.emp ? ' para a ' + r.emp : '') + ' — como posso te ajudar?';
    if (fim8(num) === fim8(WA_LOJA)) { await fbW('reativacao/respostas/' + k, 'PATCH', { feito: Date.now(), uf: 'ignorado (é o número da loja)' }); continue; }
    var e = await waRodar(tab, waSilenciosoMAIN, [num, msg, { digitando: 4, etiqueta: '^novo', naoLida: true }]);
    if (e && e.ok) await fbW('reativacao/respostas/' + k, 'PATCH', { feito: Date.now(), uf: 'automático (WhatsApp da loja)', loja: 1, lojaEtq: e.label || '', lojaNaoLida: e.naoLida || '' });
    else await fbW('reativacao/respostas/' + k, 'PATCH', { lojaTent: (r.lojaTent || 0) + 1, lojaErro: String((e && (e.msg || e.erro)) || 'falha').slice(0, 120) });
  }
}
async function waEnvioNums() {
  var c = await chrome.storage.local.get('waEnvioNums'), l = (c.waEnvioNums || []).slice();
  var fb = (await fbJ('reativacao/config/envioNums')) || {};
  Object.keys(fb).forEach(function(n) { if (fb[n] && l.indexOf(n) === -1) l.push(n); });
  return l;
}
async function waMassaCiclo() {
  if (waOcupado) return;
  waOcupado = true;
  try {
    var A = await waAbaLogada();
    if (!A.tab) return;
    if (fim8(A.me) === fim8(WA_LOJA)) await waLojaAtender(A.tab);
    else {
      if ((await waEnvioNums()).indexOf(A.me) !== -1) await waRespostasAuto(A.tab, A.me);
    }
  } catch (e) {} finally { waOcupado = false; }
}
alarme('waMassa', 1);
chrome.alarms.onAlarm.addListener(function(a) { if (a.name === 'waMassa') waMassaCiclo().catch(function() {}); });
// diagnóstico (só leitura): nomes das funções internas do WhatsApp Web ligadas a etiqueta / não lido
function waDiagMAIN(padrao) {
  try {
    var mm = window.require('__debug').modulesMap, re = new RegExp(padrao || 'Label|Unread|MarkChat|ChatSeen', 'i'), out = {};
    Object.keys(mm).filter(function(k) { return re.test(k); }).slice(0, 80).forEach(function(k) { try { var m = window.require(k); out[k] = m ? Object.keys(m).slice(0, 25).join(',') : ''; } catch (e) { out[k] = 'ERR'; } });
    var C = window.require('WAWebCollections'), labs = [];
    try { C.Label.getModelsArray().forEach(function(l) { labs.push(l.id + ':' + l.name); }); } catch (e) {}
    return { ok: true, mods: out, labels: labs };
  } catch (e) { return { ok: false, msg: String(e && e.message || e) }; }
}
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'waDiag') return;
  (async function() { try { var A = await waAbaLogada(); if (!A.tab) { responder({ ok: false, erro: A.erro }); return; } responder((await waRodar(A.tab, waDiagMAIN, [msg.padrao || ''])) || { ok: false }); } catch (e) { responder({ ok: false, msg: String(e) }); } })();
  return true;
});

// ====================== AVISO DE VERSÃO NOVA (v2.9.1) ======================
// Compara a versão instalada com a do GitHub (extensao-vendas/manifest.json da branch main).
// Se a instalada estiver atrasada: guarda em storage (o popup mostra a faixa vermelha), avisa por notificação
// uma vez por versão e, se for a instalação da loja, já pede a atualização ao Chrome e recarrega quando chegar.
var VER_URLS = [
  'https://raw.githubusercontent.com/rauldneto/mais-acessivel-app/main/extensao-vendas/manifest.json',
  'https://rauldneto.github.io/mais-acessivel-app/extensao-vendas/manifest.json'
];
function verCmp(a, b) {
  var x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
  for (var i = 0; i < Math.max(x.length, y.length); i++) { var d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
async function verVersaoNova() {
  var instalada = chrome.runtime.getManifest().version, nova = '';
  for (var i = 0; i < VER_URLS.length && !nova; i++) {
    try { var r = await fetch(VER_URLS[i] + '?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) nova = (await r.json()).version || ''; } catch (e) {}
  }
  if (!nova) return null;
  var atrasada = verCmp(nova, instalada) > 0, loja = chrome.runtime.id === LOJA_ID;
  var info = { instalada: instalada, nova: nova, atrasada: atrasada, loja: loja, em: Date.now() };
  var st = await chrome.storage.local.get('verAvisada');
  await chrome.storage.local.set({ verInfo: info });
  if (atrasada) {
    if (loja) { try { chrome.runtime.requestUpdateCheck(function() {}); } catch (e) {} }
    if (st.verAvisada !== nova) {
      try {
        chrome.notifications.create('verNova', { type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: true,
          title: '⚠️ Extensão Mais Acessível desatualizada',
          message: 'Instalada: ' + instalada + ' · Nova: ' + nova + '. ' + (loja ? 'O Chrome vai atualizar sozinho; se demorar, clique no ícone da extensão.' : 'Clique no ícone da extensão para ver como atualizar.') });
      } catch (e) {}
      await chrome.storage.local.set({ verAvisada: nova });
    }
  }
  return info;
}
// Loja: quando o Chrome baixar a versão nova, recarrega na hora (sem esperar fechar o navegador).
chrome.runtime.onUpdateAvailable.addListener(function() { try { chrome.runtime.reload(); } catch (e) {} });
alarme('verVersao', 60);
chrome.alarms.onAlarm.addListener(function(a) { if (a.name === 'verVersao') verVersaoNova().catch(function() {}); });
chrome.runtime.onStartup.addListener(function() { verVersaoNova().catch(function() {}); });
chrome.runtime.onInstalled.addListener(function() { chrome.storage.local.set({ verAvisada: '' }); verVersaoNova().catch(function() {}); });
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (msg && msg.action === 'verVersao') { verVersaoNova().then(function(i) { responder(i); }, function() { responder(null); }); return true; }
  if (msg && msg.action === 'verAtualizarLoja') {
    try { chrome.runtime.requestUpdateCheck(function(status) { responder({ status: status }); if (status === 'update_available') setTimeout(function() { chrome.runtime.reload(); }, 1500); }); } catch (e) { responder({ status: 'erro' }); }
    return true;
  }
  return false;
});
chrome.notifications.onClicked.addListener(function(id) { if (id === 'verNova') { chrome.notifications.clear(id); } });


// ── v2.9.6: Extrato do Internet Banking Sicoob (só LEITURA) ──
// O app pede; a extensão acha a aba ib.sicoob.com.br aberta (com o login do usuário) e devolve o TEXTO da tela.
// Não clica, não digita, não navega e não baixa nada no banco.
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.tipo !== 'ib_extrato_ler') return false;
  chrome.tabs.query({ url: ['https://ib.sicoob.com.br/*', 'https://*.sicoob.com.br/*'] }, function(abas) {
    abas = (abas || []).filter(function(t) { return /^https:\/\/ib\.sicoob\.com\.br\//.test(t.url || ''); });   // só o Internet Banking (não o portal Developers etc.)
    if (!abas.length) { responder({ ok: false, erro: 'sem_aba' }); return; }
    abas.sort(function(a, b) { return (/extrato/i.test(b.url) ? 1 : 0) - (/extrato/i.test(a.url) ? 1 : 0) || (b.lastAccessed || 0) - (a.lastAccessed || 0); });
    var i = 0, melhor = null, dda = null;
    // DDA: a mesma consulta (GET, só leitura) que a tela "Consulta de boletos a pagar" faz — últimos 10 dias + próximos 10 dias
    var fmt = function(d) { return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + d.getFullYear(); };
    var de = fmt(new Date(Date.now() - 10 * 864e5)), ate = fmt(new Date(Date.now() + 10 * 864e5)), cnpj = String(msg.cnpj || '').replace(/\D/g, '');
    var fim = function(r) { r.dda = dda; r.ddaDe = de; r.ddaAte = ate; responder(r); };
    var lerDda = function(cb) {
      if (!cnpj) { cb(); return; }
      chrome.scripting.executeScript({ target: { tabId: abas[0].id }, world: 'MAIN', args: [de, ate, cnpj], func: function(de, ate, cnpj) {
        var u = '/sicoobnet/api/dda/listar-boleto?cpfCnpjPagador=&codSituacao=1&codSituacao=99&dataInicio=' + de + '&dataFim=' + ate + '&cpfCnpj=' + cnpj + '&bolAceite=1&bolAceite=0';
        return fetch(u, { credentials: 'include', headers: { accept: 'application/json' } }).then(function(r) {
          if (!r.ok) return { erro: r.status === 401 || r.status === 403 ? 'login' : 'HTTP ' + r.status };
          return r.text().then(function(t) { try { return JSON.parse(t); } catch (e) { return { erro: 'login' }; } });   // página HTML = sessão do banco expirou
        }).catch(function(e) { return { erro: String(e) }; });
      } }, function(res) {
        void chrome.runtime.lastError;
        var v = res && res[0] && res[0].result;
        dda = Array.isArray(v) ? v : { erro: (v && v.erro) || 'sem resposta' };
        cb();
      });
    };
    lerDda(function() { prox(); });
    function prox() {
      if (i >= abas.length) { fim(melhor ? { ok: true, texto: melhor.texto, url: melhor.url } : { ok: false, erro: 'sem_extrato' }); return; }
      var t = abas[i++];
      chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, func: function() { return document.body ? document.body.innerText : ''; } }, function(res) {
        void chrome.runtime.lastError;
        (res || []).forEach(function(r) {
          var tx = String((r && r.result) || ''), n = (tx.match(/\d{2}\/\d{2}\/\d{4}/g) || []).length;
          if (/SALDO|D[ÉE]B|CR[ÉE]D|PIX/i.test(tx) && n > 1 && (!melhor || n > melhor.n)) melhor = { texto: tx.slice(0, 400000), url: t.url, n: n };
        });
        if (melhor && /extrato/i.test(melhor.url)) { fim({ ok: true, texto: melhor.texto, url: melhor.url }); return; }
        prox();
      });
    }
  });
  return true;
});

// ====================== ENTRADA DE NF: XML do app → importação do Bling (v3.1.5) ======================
// Abre Estoque › Notas fiscais de entrada › Importar XML NF-e numa aba nova, anexa o XML, escolhe a loja "Mais Acessivel" e a unidade "Matriz" (padrão do Raul) e clica em Importar
// (Raul, 23/12/2026). "Lançar contas" e "Lançar estoque" ficam SEMPRE desmarcados: o Bling não deixa conciliar depois de lançar.
// Espera o Bling terminar as buscas dele: agir antes deixa a janela quebrada (mostra "importada com sucesso" sem ter importado).
async function nfImportarMAIN(nome, xml) {
  var esp = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  var ate = async function(f, n) { for (var i = 0; i < n; i++) { var v = null; try { v = f(); } catch (e) {} if (v) return v; await esp(250); } return null; };
  var visivel = function(e) { return !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'); };
  var falha = function(m) { return { ok: false, repetir: true, erro: m }; };
  if (!(await ate(function() { return document.readyState === 'complete' && typeof window.buscarXMLNFe === 'function' && window.jQuery; }, 120))) return falha('A tela de notas de entrada do Bling não abriu.');
  // pronto = botão "XML NF-e" na tela e nenhuma busca do Bling em andamento por 2 segundos seguidos
  var calmo = 0;
  for (var i = 0; i < 160 && calmo < 8; i++) {
    var li = [].slice.call(document.querySelectorAll('li.action-item')).some(function(e) { return e.textContent.trim() === 'XML NF-e' && visivel(e); });
    calmo = li && window.jQuery.active === 0 ? calmo + 1 : 0; await esp(250);
  }
  if (calmo < 8) return falha('O Bling demorou demais para carregar.');
  if (document.querySelector('[id=formPedidoXML]')) return falha('A janela de importação já estava aberta.');
  window.buscarXMLNFe();
  if (!(await ate(function() { return document.querySelector('#formPedidoXML .qq-file-input') && document.querySelector('#container_opcoes_loja_xml *') && window.jQuery.active === 0; }, 80))) return falha('A janela de importação do Bling não abriu.');
  await esp(700);
  var um = function(id) { var l = document.querySelectorAll('[id="' + id + '"]'); return l.length === 1 ? l[0] : null; };
  if (!um('formPedidoXML') || !um('btnImportXML') || visivel(document.getElementById('formPedidoXMLVinculacao'))) return falha('A janela de importação do Bling abriu com defeito.');
  // Padrão: loja "Mais Acessivel" + unidade "Matriz". Com loja e sem unidade o Bling recusa ("CNPJ não é o mesmo da unidade").
  // Se não achar o padrão, deixa o XML anexado para a pessoa escolher e clicar em Importar.
  var nm = function(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase(); };
  var achar = function(op, n) { return Object.keys(op || {}).filter(function(k) { return k !== '0' && nm(op[k]) === n; })[0] || ''; };
  var loja = achar(window.selectLojaXML.options, 'mais acessivel'), unid = '';
  if (loja) {
    window.selectLojaXML.setValue(loja);
    unid = (await ate(function() { return achar(window.selectUnidNegocioXML.options, 'matriz'); }, 60)) || '';
    if (unid) { await esp(400); window.selectUnidNegocioXML.setValue(unid); await esp(400); }
  }
  var padraoOk = function() { return loja && unid && String(window.selectLojaXML.value) === loja && String(window.selectUnidNegocioXML.value) === unid; };
  var dt = new DataTransfer(); dt.items.add(new File([xml], nome, { type: 'text/xml' }));
  var inp = document.querySelector('#formPedidoXML .qq-file-input'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
  var b = await ate(function() { var x = um('btnImportXML'); return visivel(x) && !x.disabled && x; }, 100);
  if (!b) return falha('O Bling não aceitou o arquivo.');
  if (!padraoOk()) return { ok: true, escolherLoja: true };
  ['lancar_contas_xml', 'lancar_estoque_xml'].forEach(function(id) { var c = document.getElementById(id); if (c && c.checked) c.click(); });
  if (['lancar_contas_xml', 'lancar_estoque_xml'].some(function(id) { var c = document.getElementById(id); return !c || c.checked; })) return { ok: true, escolherLoja: true };
  b.click();   // daqui em diante NUNCA repetir sozinho: a nota pode já ter entrado
  var fim = await ate(function() {
    if (visivel(document.getElementById('formPedidoXMLVinculacao'))) return { ok: true, importou: true };
    var e = document.getElementById('errosXMLNFe'), t = visivel(e) ? e.textContent.trim() : '';
    if (t) return { ok: false, erro: 'O Bling respondeu: ' + t.slice(0, 200) };
    var al = [].slice.call(document.querySelectorAll('.ui-dialog-content .Alert')).filter(function(x) { return visivel(x) && !x.closest('#slideIn-formPedidoXML') && x.textContent.trim(); })[0];
    if (!al) return null;
    return /Alert--success/.test(al.className) ? { ok: true, importou: true } : { ok: false, erro: 'O Bling respondeu: ' + al.textContent.replace(/\s+/g, ' ').trim().slice(0, 250) };
  }, 160);
  if (!fim || !fim.importou) return fim || { ok: true, semResposta: true };
  // Importou: marca "Visualizar nota" e clica em Avançar (abre a nota na edição). Se não der, a tela fica como está para a pessoa clicar.
  var av = await ate(function() {
    var d = document.getElementById('slideIn-formPedidoXML'), dl = d && d.closest('.ui-dialog');
    return visivel(document.getElementById('cardVerNota')) && dl && [].slice.call(dl.querySelectorAll('button')).filter(function(x) { return visivel(x) && !x.disabled && x.textContent.trim() === 'Avançar'; })[0];
  }, 40);
  if (!av) return fim;
  await esp(500);
  var card = document.getElementById('cardVerNota');
  if (!card.classList.contains('is-checked')) { card.click(); await esp(400); }
  if (!card.classList.contains('is-checked')) return fim;
  av.click();
  if (await ate(function() { return /^#edit\/\d+/.test(location.hash); }, 60)) fim.aberta = true;
  return fim;
}
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'nfEntradaXml') return;
  if (!sender || !sender.url || sender.url.indexOf(APP_URL) !== 0) { responder({ ok: false, erro: 'Origem não autorizada' }); return; }
  (async function() {
    try {
      if (!/<(\w+:)?nfeProc[\s>]/.test(String(msg.xml))) throw new Error('XML inválido.');
      var t = await chrome.tabs.create({ url: 'https://www.bling.com.br/notas.entrada.php#list', active: true }), r = null;
      for (var tent = 0; tent < 2; tent++) {
        if (tent) { await chrome.tabs.reload(t.id); await esperar(1500); }
        t = await aguardarCarregar(t.id);
        if (!/notas\.entrada\.php/.test(t.url || '')) throw new Error('Entre no Bling nessa aba que abriu e clique em Lançar de novo.');
        var res = await chrome.scripting.executeScript({ target: { tabId: t.id }, world: 'MAIN', func: nfImportarMAIN, args: [String(msg.nome || 'nota.xml'), String(msg.xml)] });
        r = (res && res[0] && res[0].result) || { ok: false, erro: 'O Bling não respondeu.' };
        if (r.ok || !r.repetir) break;
      }
      responder(r);
    } catch (e) { responder({ ok: false, erro: String(e.message || e) }); }
  })();
  return true;
});

// ====================== ENTRADA DE NF, DESPESA: abre "Conta a pagar" nova no Bling já preenchida (v3.1.6) ======================
// NUNCA salva: a pessoa confere e clica em Salvar no Bling (Raul, 23/12/2026).
async function contaPagarMAIN(d) {
  var esp = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  var ate = async function(f, n) { for (var i = 0; i < n; i++) { var v = null; try { v = f(); } catch (e) {} if (v) return v; await esp(250); } return null; };
  var visivel = function(e) { return !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'); };
  var falha = function(m) { return { ok: false, repetir: true, erro: m }; };
  if (!(await ate(function() { return document.readyState === 'complete' && window.useBillSlideIn && window.createBillSlideIn && typeof window.abrirPopupEdicaoContaPagar === 'function' && window.jQuery; }, 120))) return falha('A tela de contas a pagar do Bling não abriu.');
  var calmo = 0;
  for (var i = 0; i < 160 && calmo < 6; i++) { calmo = window.jQuery.active === 0 ? calmo + 1 : 0; await esp(250); }
  await window.abrirPopupEdicaoContaPagar();
  var campo = function() { return document.querySelector('#bills-slide-in #contactSlideIn') || document.getElementById('contactSlideIn'); };
  if (!(await ate(function() { return visivel(campo()); }, 60))) return falha('O formulário de conta a pagar do Bling não abriu.');
  await esp(700);
  var loja = window.useBillSlideIn, cat = String(d.idCategoria || '');
  // sem categoria no histórico do app: pergunta ao Bling a última usada com este fornecedor (é o que a tela dele faz)
  if (!cat && d.idContato && typeof window.xajax_setCategoria === 'function') {
    cat = await Promise.race([new Promise(function(r) { try { window.xajax_setCategoria(d.idContato, function(x) { r(String((x && Number(x.idCategoria)) || '')); }); } catch (e) { r(''); } }), esp(6000).then(function() { return ''; })]);
  }
  var pag = { idFormaPagamento: String(d.idFormaPagamento || ''), idPortador: String(d.idPortador || ''), idCategoria: cat };
  var conta = Object.assign({ permissaoIE: loja.getBill().permissaoIE, contato: d.contato || '', valor: d.valor || '', data: d.data || '', competencia: d.competencia || '', vencimento: d.vencimento || '', observacoes: d.historico || '', nroDocumento: d.nroDocumento || '' }, pag);
  if (d.idContato) conta.idContato = String(d.idContato);
  loja.setIsClone(false); loja.setTemplate(pag); loja.setBill(conta); window.createBillSlideIn();
  if (!(await ate(function() { return visivel(campo()) && loja.getBill().id !== undefined; }, 60))) return falha('O formulário de conta a pagar do Bling não abriu.');
  // compara com "d" e não com "conta"/"pag": o Bling altera esses objetos por dentro
  // ao abrir, o Bling troca emissão e competência pela data de hoje e limpa o nome sem cadastro: repõe até ficar parado
  var b = loja.getBill(), quero = { data: d.data || '', competencia: d.competencia || '', vencimento: d.vencimento || '', valor: d.valor || '', nroDocumento: d.nroDocumento || '', idFormaPagamento: String(d.idFormaPagamento || ''), idPortador: String(d.idPortador || ''), idCategoria: cat }, falta = [], firme = 0;
  for (var k = 0; k < 24 && firme < 8; k++) {
    await esp(300);
    falta = Object.keys(quero).filter(function(c) { return String(b[c] || '') !== String(quero[c] || ''); });
    falta.forEach(function(c) { b[c] = quero[c]; }); firme = falta.length ? 0 : firme + 1;
  }
  var nome = campo();
  if (!d.idContato && d.contato && nome && !nome.value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(nome, d.contato); nome.dispatchEvent(new Event('input', { bubbles: true })); b.contato = d.contato;
  }
  return { ok: true, categoria: !!cat, falta: falta };
}
chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
  if (!msg || msg.action !== 'nfEntradaPagar') return;
  if (!sender || !sender.url || sender.url.indexOf(APP_URL) !== 0) { responder({ ok: false, erro: 'Origem não autorizada' }); return; }
  (async function() {
    try {
      var d = {}, m = msg.conta || {};
      ['idContato', 'contato', 'valor', 'data', 'competencia', 'vencimento', 'historico', 'nroDocumento', 'idFormaPagamento', 'idPortador', 'idCategoria'].forEach(function(k) { d[k] = String(m[k] == null ? '' : m[k]).slice(0, 2000); });
      var t = await chrome.tabs.create({ url: 'https://www.bling.com.br/contas.pagar.php#list', active: true }), r = null;
      for (var tent = 0; tent < 2; tent++) {
        if (tent) { await chrome.tabs.reload(t.id); await esperar(1500); }
        t = await aguardarCarregar(t.id);
        if (!/contas\.pagar\.php/.test(t.url || '')) throw new Error('Entre no Bling nessa aba que abriu e clique em Lançar de novo.');
        var res = await chrome.scripting.executeScript({ target: { tabId: t.id }, world: 'MAIN', func: contaPagarMAIN, args: [d] });
        r = (res && res[0] && res[0].result) || { ok: false, erro: 'O Bling não respondeu.' };
        if (r.ok || !r.repetir) break;
      }
      responder(r);
    } catch (e) { responder({ ok: false, erro: String(e.message || e) }); }
  })();
  return true;
});
