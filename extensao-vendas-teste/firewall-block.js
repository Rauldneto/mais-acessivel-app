// firewall-block.js
// Content script injetado em TODAS as paginas em document_start.
// Pergunta ao background se o dominio atual esta bloqueado pela politica
// aplicada a esta maquina. Se sim, substitui a pagina por uma tela igual
// a de erro de conexao do proprio Chrome (ERR_CONNECTION_TIMED_OUT),
// sem citar bloqueio nem extensao. (v2.9.3)

(function(){
  try{
    var hostname=location.hostname||'';
    if(!hostname) return;
    // Nunca bloqueia paginas internas da extensao, chrome:// ou about:
    if(location.protocol==='chrome-extension:'||location.protocol==='chrome:'||location.protocol==='about:') return;

    chrome.runtime.sendMessage({tipo:'fw_check',hostname:hostname,url:location.href},function(resp){
      try{
        if(!resp||!resp.bloquear) return;
        try{window.stop();}catch(_){}
        var h=hostname.replace(/[<>&"]/g,'');
        document.open();
        document.write(
          '<!doctype html><html lang="pt-BR" dir="ltr"><head><meta charset="utf-8">'
          +'<meta name="viewport" content="width=device-width, initial-scale=1.0">'
          +'<title>'+h+'</title>'
          +'<link rel="icon" href="data:,">'
          +'<style>'
          +'html{-webkit-text-size-adjust:100%;font-size:125%}'
          +'body{background-color:#fff;color:#5f6368;font-size:.75em;font-family:system-ui,"Segoe UI",Roboto,Arial,sans-serif;margin:0;word-wrap:break-word}'
          +'@media (prefers-color-scheme:dark){body{background-color:#202124;color:#9aa0a6}h1{color:#e8eaed!important}button{background:#8ab4f8!important;color:#202124!important}a{color:#8ab4f8!important}.icon{filter:invert(1) opacity(.6)}}'
          +'.wrap{box-sizing:border-box;line-height:1.6em;margin:14vh auto 0;max-width:600px;width:100%;padding:0 24px}'
          +'.icon{height:72px;width:72px;margin:0 0 40px}'
          +'h1{color:#202124;font-size:1.6em;font-weight:normal;line-height:1.25em;margin:0 0 15px}'
          +'p{font-size:15px;margin:0 0 15px;line-height:20px}'
          +'ul{margin:0 0 15px;padding-left:28px;font-size:15px;line-height:24px}'
          +'a{color:#1a73e8;text-decoration:none}'
          +'.code{color:#5f6368;font-size:.86em;text-transform:uppercase;margin-top:8px}'
          +'.nav{display:flex;justify-content:space-between;margin-top:51px}'
          +'button{border:0;border-radius:20px;box-sizing:border-box;font-size:.875em;padding:8px 16px;cursor:pointer;font-weight:500}'
          +'.rec{background:#1a73e8;color:#fff}.det{background:transparent;color:#1a73e8}'
          +'#det{display:none;margin-top:28px;font-size:15px}'
          +'</style></head><body>'
          +'<div class="wrap">'
          +'<svg class="icon" viewBox="0 0 72 72" xmlns="http://www.w3.org/2000/svg">'
          +'<path fill="#5f6368" d="M12 4h32l16 16v48H12z" opacity=".12"/>'
          +'<path fill="none" stroke="#5f6368" stroke-width="3" d="M14 6h29l15 15v45H14z"/>'
          +'<path fill="none" stroke="#5f6368" stroke-width="3" d="M43 6v15h15"/>'
          +'<circle cx="27" cy="38" r="2.6" fill="#5f6368"/><circle cx="45" cy="38" r="2.6" fill="#5f6368"/>'
          +'<path fill="none" stroke="#5f6368" stroke-width="3" stroke-linecap="round" d="M26 53c6-6 14-6 20 0"/>'
          +'</svg>'
          +'<h1>Não é possível acessar esse site</h1>'
          +'<p><strong>'+h+'</strong> demorou muito para responder.</p>'
          +'<p>Tente:</p>'
          +'<ul><li>Verificar a conexão</li><li><a href="#" onclick="return false">Verificar o proxy e o firewall</a></li>'
          +'<li><a href="#" onclick="return false">Executar o Diagnóstico de Rede do Windows</a></li></ul>'
          +'<div class="code">ERR_CONNECTION_TIMED_OUT</div>'
          +'<div class="nav"><button class="rec" id="btRec">Recarregar</button><button class="det" id="btDet">Detalhes</button></div>'
          +'<div id="det"><p>Verifique sua conexão com a Internet</p><p>Verifique todos os cabos e reinicie roteadores, modems ou outros dispositivos de rede que você possa estar usando.</p></div>'
          +'</div></body></html>'
        );
        document.close();
        try{
          document.getElementById('btRec').onclick=function(){ location.reload(); };
          document.getElementById('btDet').onclick=function(){
            var d=document.getElementById('det'), v=d.style.display==='block';
            d.style.display=v?'none':'block'; this.textContent=v?'Detalhes':'Ocultar detalhes';
          };
        }catch(_){}
        try{window.stop();}catch(_){}
      }catch(_){}
    });
  }catch(_){}
})();
