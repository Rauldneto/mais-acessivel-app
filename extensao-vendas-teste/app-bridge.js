// Ponte entre o app Mais Acessível (github.io) e a extensão.
// O app manda window.postMessage({source:'ma-app', ...}) e recebe {source:'ma-ext', ...}.
(function() {
  var versao = chrome.runtime.getManifest().version;
  // v2.1.9: a mesma extensão pode estar instalada pela loja do Chrome (instalação automática) ou pelo
  // modo desenvolvedor (pasta C:\MaisAcessivel). Se a da loja estiver presente, a do modo desenvolvedor
  // para de atender o app e se desinstala sozinha (background.js), para não haver duas fazendo a mesma coisa.
  var LOJA_ID = 'ojhkakepmgbmhnfoabkmmjbpilmhhmpj';
  var souLoja = chrome.runtime.id === LOJA_ID;
  var html = document.documentElement;
  function lojaPresente() { return !souLoja && html.hasAttribute('data-ma-ext-loja'); }
  function marcar() {
    if (souLoja) { html.setAttribute('data-ma-ext-loja', versao); html.setAttribute('data-ma-ext', versao); }
    else if (!lojaPresente()) html.setAttribute('data-ma-ext', versao);
    else { try { chrome.runtime.sendMessage({ action: 'sairDevPorLoja' }, function() { void chrome.runtime.lastError; }); } catch (e) {} }
  }
  marcar();
  setTimeout(marcar, 3000);
  setInterval(marcar, 20000);

  // CENPROT: recebe resultado do background e repassa pra página do app
  try {
    chrome.runtime.onMessage.addListener(function(msg, sender, responder) {
      if (msg && msg.tipo === 'cenprot_resultado_raw') {
        window.postMessage({ source: 'ma-ext', type: 'cenprotResultadoRaw', cnpj: msg.cnpj, resultado: msg.resultado, texto: msg.texto, htmlBruto: msg.htmlBruto || '' }, '*');
        responder && responder({ ok: true });
      }
      // v2.5.9: helper avisou que precisa login (aba foi tornada visivel)
      if (msg && msg.tipo === 'cenprot_precisa_login') {
        window.postMessage({ source: 'ma-ext', type: 'cenprotPrecisaLogin', cnpj: msg.cnpj, motivo: msg.motivo || '' }, '*');
        responder && responder({ ok: true });
      }
      // v2.5.9: background avisou que a aba oculta estourou timeout (90s)
      if (msg && msg.tipo === 'cenprot_timeout_oculto') {
        window.postMessage({ source: 'ma-ext', type: 'cenprotTimeoutOculto', cnpj: msg.cnpj }, '*');
        responder && responder({ ok: true });
      }
      // v2.6.2: login manual concluido - janela foi re-ocultada, app mostra "realizando conferencia"
      if (msg && msg.tipo === 'cenprot_login_ok') {
        window.postMessage({ source: 'ma-ext', type: 'cenprotLoginOk', cnpj: msg.cnpj }, '*');
        responder && responder({ ok: true });
      }
      return false;
    });
  } catch (e) {}

  // CENPROT: app pede pra ler/gravar credenciais no chrome.storage da extensão
  window.addEventListener('message', function(e) {
    if (e.source !== window || !e.data || e.data.source !== 'ma-app') return;
    var req = e.data;
    if (req.type === 'chatAbrir') { try { chrome.runtime.sendMessage({ action: 'chatAbrir', conv: req.conv || '', com: req.com || '' }, function() { void chrome.runtime.lastError; }); } catch (err) {} return; }
    if (req.type === 'ibExtratoLer') {
      try {
        chrome.runtime.sendMessage({ tipo: 'ib_extrato_ler', cnpj: req.cnpj || '' }, function(r) {
          var er = chrome.runtime.lastError;
          window.postMessage({ source: 'ma-ext', type: 'ibExtratoResp', reqId: req.reqId, ok: !er && !!(r && r.ok), texto: (r && r.texto) || '', erro: er ? 'extensao' : ((r && r.erro) || ''),
            dda: (r && r.dda) || null, ddaDe: (r && r.ddaDe) || '', ddaAte: (r && r.ddaAte) || '' }, '*');
        });
      } catch (err) { window.postMessage({ source: 'ma-ext', type: 'ibExtratoResp', reqId: req.reqId, ok: false, erro: 'extensao' }, '*'); }
    }
    if (req.type === 'cenprotCredGet') {
      try {
        chrome.storage.local.get(['cenprotUsuario', 'cenprotSenha'], function(st) {
          window.postMessage({ source: 'ma-ext', type: 'cenprotCredGetResp', reqId: req.reqId, usuario: (st && st.cenprotUsuario) || '', temSenha: !!(st && st.cenprotSenha) }, '*');
        });
      } catch (err) {
        window.postMessage({ source: 'ma-ext', type: 'cenprotCredGetResp', reqId: req.reqId, usuario: '', temSenha: false }, '*');
      }
    }
    if (req.type === 'cenprotCredSet') {
      try {
        chrome.storage.local.set({ cenprotUsuario: req.usuario || '', cenprotSenha: req.senha || '', cenprotAutoEntrar: !!req.autoEntrar }, function() {
          window.postMessage({ source: 'ma-ext', type: 'cenprotCredSetResp', reqId: req.reqId, ok: true }, '*');
        });
      } catch (err) {
        window.postMessage({ source: 'ma-ext', type: 'cenprotCredSetResp', reqId: req.reqId, ok: false, erro: String(err) }, '*');
      }
    }
    // v2.5.9: app pede pra abrir CENPROT em background (aba invisivel)
    if (req.type === 'cenprotAbrirOculto') {
      try {
        chrome.runtime.sendMessage({ tipo: 'cenprot_abrir_oculto', cnpj: req.cnpj || '' }, function(r) {
          var erro = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
          window.postMessage({ source: 'ma-ext', type: 'cenprotAbrirOcultoResp', reqId: req.reqId, ok: !!(r && r.ok), erro: erro || (r && r.erro) || '' }, '*');
        });
      } catch (err) {
        window.postMessage({ source: 'ma-ext', type: 'cenprotAbrirOcultoResp', reqId: req.reqId, ok: false, erro: String(err) }, '*');
      }
    }
  });

  // guarda quem está logado no app neste computador (usado para mostrar/esconder botões do popup)
  function salvarUsuarioApp() {
    try {
      var ss = JSON.parse(localStorage.getItem('maisacessivel_session') || 'null');
      chrome.storage.local.set({ appUsuario: (ss && ss.usuario) || '', appRole: (ss && ss.role) || '' });
      // crachá do login seguro: a extensão usa para acessar o banco (fb-auth.js)
      var fa = JSON.parse(localStorage.getItem('maisacessivel_fbauth') || 'null');
      if (fa && fa.refreshToken && fa.k) {
        chrome.storage.local.set({ fbAuth: { uid: fa.uid, k: fa.k, refreshToken: fa.refreshToken, idToken: fa.idToken, exp: fa.exp } });
      } else if (!ss) {
        chrome.storage.local.remove('fbAuth'); // saiu do app: a extensão também perde o acesso
      }
    } catch (e) {}
  }
  salvarUsuarioApp();
  setInterval(salvarUsuarioApp, 20000);
  window.addEventListener('storage', salvarUsuarioApp);
  if (!lojaPresente()) window.postMessage({ source: 'ma-ext', type: 'pronta', versao: versao }, '*');

  window.addEventListener('message', function(e) {
    if (e.source !== window || !e.data || e.data.source !== 'ma-app') return;
    if (lojaPresente()) return; // a da loja responde; esta (modo desenvolvedor) está saindo
    var req = e.data;
    if (req.type === 'ping') {
      window.postMessage({ source: 'ma-ext', type: 'pronta', versao: versao, reqId: req.reqId }, '*');
      return;
    }
    if (req.type === 'recarregarExt') {
      try { chrome.runtime.sendMessage({ action: 'recarregarExt' }, function() { void chrome.runtime.lastError; }); } catch (err) {}
      window.postMessage({ source: 'ma-ext', type: 'recarregando', versao: versao }, '*');
      return;
    }
    if (req.type === 'waEnviar') { // envio em massa automático (v2.8.0)
      try {
        chrome.runtime.sendMessage({ action: 'waEnviar', num: req.num, partes: req.partes || [], opts: req.opts || {} }, function(resp) {
          var erro = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
          window.postMessage(Object.assign({ source: 'ma-ext', type: 'waEnviarResp', reqId: req.reqId }, resp || { ok: false, erro: 'falha', msg: erro || 'Sem resposta da extensão' }), '*');
        });
      } catch (err) {
        window.postMessage({ source: 'ma-ext', type: 'waEnviarResp', reqId: req.reqId, ok: false, erro: 'falha', msg: 'Extensão foi atualizada: recarregue o app (🔄 Atualizar).' }, '*');
      }
      return;
    }
    if (req.type === 'waSilencioso') {
      try { chrome.runtime.sendMessage({ action: 'waSilencioso', num: req.num, texto: req.texto, digitando: req.digitando || 0, etiqueta: req.etiqueta || '', naoLida: !!req.naoLida }, function(resp) { var er = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
        window.postMessage(Object.assign({ source: 'ma-ext', type: 'waSilenciosoResp', reqId: req.reqId }, resp || { ok: false, msg: er || 'Sem resposta' }), '*'); }); }
      catch (err) { window.postMessage({ source: 'ma-ext', type: 'waSilenciosoResp', reqId: req.reqId, ok: false, msg: 'recarregue o app' }, '*'); }
      return;
    }
    if (req.type === 'waDiag') {
      try { chrome.runtime.sendMessage({ action: 'waDiag', padrao: req.padrao || '' }, function(resp) { void chrome.runtime.lastError; window.postMessage(Object.assign({ source: 'ma-ext', type: 'waDiagResp', reqId: req.reqId }, resp || { ok: false }), '*'); }); } catch (err) {}
      return;
    }
    if (req.type === 'waRespostas') {
      try {
        chrome.runtime.sendMessage({ action: 'waRespostas', lista: req.lista || [] }, function(resp) {
          var erro = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
          window.postMessage(Object.assign({ source: 'ma-ext', type: 'waRespostasResp', reqId: req.reqId }, resp || { ok: false, msg: erro || 'Sem resposta da extensão' }), '*');
        });
      } catch (err) { window.postMessage({ source: 'ma-ext', type: 'waRespostasResp', reqId: req.reqId, ok: false, msg: 'Extensão foi atualizada: recarregue o app.' }, '*'); }
      return;
    }
    if (req.type === 'nfEntradaPagar') { // Entrada de NF, despesa: abre a conta a pagar preenchida no Bling, sem salvar (v3.1.6)
      try {
        chrome.runtime.sendMessage({ action: 'nfEntradaPagar', conta: req.conta || {} }, function(resp) {
          var erro = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
          window.postMessage(Object.assign({ source: 'ma-ext', type: 'nfEntradaResp', reqId: req.reqId }, resp || { ok: false, erro: erro || 'Sem resposta da extensão' }), '*');
        });
      } catch (err) {
        window.postMessage({ source: 'ma-ext', type: 'nfEntradaResp', reqId: req.reqId, ok: false, erro: 'Extensão foi atualizada: recarregue o app (🔄 Atualizar).' }, '*');
      }
      return;
    }
    if (req.type === 'nfEntradaXml') { // Entrada de NF: importa o XML na tela do Bling (v3.1.3)
      try {
        chrome.runtime.sendMessage({ action: 'nfEntradaXml', nome: req.nome || '', xml: req.xml || '' }, function(resp) {
          var erro = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
          window.postMessage(Object.assign({ source: 'ma-ext', type: 'nfEntradaResp', reqId: req.reqId }, resp || { ok: false, erro: erro || 'Sem resposta da extensão' }), '*');
        });
      } catch (err) {
        window.postMessage({ source: 'ma-ext', type: 'nfEntradaResp', reqId: req.reqId, ok: false, erro: 'Extensão foi atualizada: recarregue o app (🔄 Atualizar).' }, '*');
      }
      return;
    }
    if (req.type === 'finBling') {
      try {
        chrome.runtime.sendMessage({ action: 'finBling', op: req.op, dados: req.dados || {} }, function(resp) {
          var erro = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
          window.postMessage(Object.assign({ source: 'ma-ext', type: 'finResp', reqId: req.reqId }, resp || { ok: false, erro: erro || 'Sem resposta da extensão' }), '*');
        });
      } catch (err) {
        window.postMessage({ source: 'ma-ext', type: 'finResp', reqId: req.reqId, ok: false, erro: 'Extensão foi atualizada: recarregue o app (🔄 Atualizar).' }, '*');
      }
      return;
    }
    if (req.type === 'auditar' || req.type === 'relacionados' || req.type === 'perdas' || req.type === 'situacao' || req.type === 'reativacao') {
      var port;
      try { port = chrome.runtime.connect({ name: 'auditoria' }); }
      catch (err) {
        window.postMessage({ source: 'ma-ext', reqId: req.reqId, type: 'erro', msg: 'Extensão foi atualizada: recarregue o app (🔄 Atualizar).' }, '*');
        return;
      }
      port.onMessage.addListener(function(m) {
        var out = Object.assign({ source: 'ma-ext', reqId: req.reqId }, m);
        window.postMessage(out, '*');
        if (m.type === 'fim' || m.type === 'erro') try { port.disconnect(); } catch (x) {}
      });
      port.postMessage({ type: req.type, filtro: req.filtro || {} });
    }
  });
})();
