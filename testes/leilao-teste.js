// ===================== MÓDULO LEILÃO DE IMÓVEIS (mod12) =====================
// Busca imóveis em vários sites de leilão ao mesmo tempo, pela extensão "Mais Acessível — Leilões".
// A extensão só baixa as páginas/APIs (sem CORS); os "leitores" de cada site ficam
// aqui no app, então um site novo só precisa de atualização do app, não da extensão.
// Fluxo: 1) lista TODOS os imóveis de cada site ativo (cache de 30 min);
//        2) abre o detalhe de cada imóvel (cache de 7 dias) e tira dele bairro, áreas,
//           quartos, ocupação etc.; 3) filtros aplicados aqui, na hora.
// Sites sem leitor próprio usam o "leitor automático" (aproximado).
var LV_SITES_PADRAO=[
  {url:'https://leilo.com.br/leilao/imoveis',ativo:true},
  {url:'https://www.leiloesbrasil.com.br/imoveis',ativo:true},
  {url:'https://www.buenoleiloes.com.br/buscador?subcategoria=19&uf=&cidade=&busca=',ativo:true}
];
var LV_UFS=['AC','AL','AM','AP','BA','CE','DF','ES','GO','MA','MG','MS','MT','PA','PB','PE','PI','PR','RJ','RN','RO','RR','RS','SC','SE','SP','TO'];
var LV_GRUPOS_TIPO=[
  ['Urbano',['Lote/Terreno','Lote em condomínio','Casa','Sobrado','Apartamento']],
  ['Comercial',['Sala/Loja','Galpão/Prédio']],
  ['Rural',['Chácara/Sítio','Fazenda/Gleba']],
  ['',['Outros']]
];
var LV_TIPOS=[].concat.apply([],LV_GRUPOS_TIPO.map(function(g){return g[1];}));
var LV_CACHE_MS=30*60*1000, LV_DET_MS=7*24*3600*1000, LV_PARALELO=3, LV_MAX_PAGINAS=30, LV_DET_PARALELO=2;
function lvFiltrosVazios(){return {q:'',uf:'',cidade:'',bairro:'',quadra:'',lote:'',condominio:'',tipos:[],
  atMin:'',atMax:'',acMin:'',acMax:'',haMin:'',haMax:'',quartos:'',suites:'',vagas:'',piscina:false,
  modalidade:'',praca:'',vmin:'',vmax:'',de:'',ate:'',desc:'',fin:false,fgts:false,parc:false,ocupacao:'',debitos:'',
  m2max:'',semInfo:true,encerrados:false,ordem:'data'};}
var LV={ext:null,sites:null,carregandoSites:false,coleta:{},rodando:false,limite:48,novosSites:'',addMsg:'',addRodando:false,
  mostrarSites:true,f:lvFiltrosVazios()};
try{var _lvf=JSON.parse(localStorage.getItem('ma_leilao_filtros')||'null');if(_lvf){Object.keys(_lvf).forEach(function(k){if(!(k in LV.f))delete _lvf[k];});LV.f=Object.assign(LV.f,_lvf);LV.f.tipos=(LV.f.tipos||[]).filter(function(t){return LV_TIPOS.indexOf(t)>=0;});}}catch(_e){}
LV.vista='lista';LV.mostrarFiltros=true;try{var _lvmf=localStorage.getItem('ma_leilao_filtros_aberto');if(_lvmf!==null)LV.mostrarFiltros=_lvmf==='1';}catch(_e){}
try{var _lvv=localStorage.getItem('ma_leilao_vista');if(_lvv)LV.vista=_lvv;}catch(_e){}
try{var _lvs=localStorage.getItem('ma_leilao_sites_aberto');if(_lvs!==null)LV.mostrarSites=_lvs==='1';}catch(_e){}

// ---------- ponte com a extensão ----------
var LV_PEND={};
window.addEventListener('message',function(e){
  if(e.source!==window||!e.data||e.data.source!=='ma-ext')return;
  var m=e.data;
  if(m.type==='prontaLeilao'){LV.ext=m.versao;if(STATE.modulo==='mod12')lvDraw();return;}
  if(m.type==='leilaoResp'&&LV_PEND[m.reqId]){var p=LV_PEND[m.reqId];delete LV_PEND[m.reqId];clearTimeout(p.tm);p.res(m);}
});
function lvExtOk(){
  if(!LV.ext){var a=document.documentElement.getAttribute('data-ma-leilao');if(a)LV.ext=a;}
  return !!LV.ext&&LV.ext.split('.').map(Number).reduce(function(a,n,i){return a+n*Math.pow(1000,2-i);},0)>=1000000;
}
function lvFetch(url,opt){
  opt=opt||{};
  return new Promise(function(res,rej){
    if(!lvExtOk()){rej(new Error('Extensão Mais Acessível — Leilões não encontrada'));return;}
    var id='lv'+Date.now()+Math.random().toString(36).slice(2,7);
    LV_PEND[id]={res:function(m){if(m.ok)res(m);else rej(new Error(m.erro||('O site respondeu com erro '+m.status)));},
      tm:setTimeout(function(){if(LV_PEND[id]){delete LV_PEND[id];rej(new Error('Sem resposta da extensão'));}},35000)};
    window.postMessage({source:'ma-app',type:'leilaoFetch',reqId:id,req:{url:url,method:opt.method||'GET',headers:opt.headers||{},body:opt.body}},'*');
  });
}
function lvEspera(ms){return new Promise(function(r){setTimeout(r,ms);});}
function lvJson(t){try{return JSON.parse(t);}catch(e){throw new Error('Resposta inesperada do site (não é JSON)');}}
function lvDom(html){return new DOMParser().parseFromString(html,'text/html');}

// ---------- utilidades ----------
function lvEsc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function lvSemAcento(s){return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();}
function lvNum(s){if(s==null||s==='')return null;if(typeof s==='number')return isFinite(s)?s:null;var t=String(s).replace(/[^\d,.-]/g,'');if(!t)return null;t=t.replace(/\./g,'').replace(',','.');var n=parseFloat(t);return isFinite(n)?n:null;}
function lvMoeda(n){return n==null?'—':n.toLocaleString('pt-BR',{style:'currency',currency:'BRL',maximumFractionDigits:0});}
function lvFmtN(n,dec){return n==null?'—':n.toLocaleString('pt-BR',{maximumFractionDigits:dec==null?0:dec});}
function lvDataBR(s){var m=String(s||'').match(/(\d{2})\/(\d{2})\/(\d{4})(?:\D+(\d{1,2})\s*[h:]\s*(\d{2}))?/);if(!m)return null;return new Date(+m[3],+m[2]-1,+m[1],+(m[4]||0),+(m[5]||0)).getTime();}
function lvFmtData(ts){if(!ts)return '—';var d=new Date(ts);return d.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric'})+(d.getHours()||d.getMinutes()?' '+d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}):'');}
function lvHost(u){try{return new URL(u).hostname.replace(/^www\./,'');}catch(e){return '';}}
function lvOrigem(u){try{return new URL(u).origin;}catch(e){return '';}}
function lvAbs(base,href){try{return new URL(href,base).href;}catch(e){return href||'';}}
function lvCidadeUF(txt){
  var m=String(txt||'').match(/([A-Za-zÀ-ÿ'´`.\s]{2,}?)\s*[\/-]\s*([A-Z]{2})\b/);
  if(m&&LV_UFS.indexOf(m[2])>=0)return {cidade:lvTitulo(m[1].trim().replace(/^[-\s]+/,'')),uf:m[2]};
  return {cidade:'',uf:''};
}
var LV_ESTADOS={'mato grosso do sul':'MS','rio grande do norte':'RN','rio grande do sul':'RS','distrito federal':'DF','espirito santo':'ES','rio de janeiro':'RJ','santa catarina':'SC','minas gerais':'MG','mato grosso':'MT','pernambuco':'PE','tocantins':'TO','sao paulo':'SP','maranhao':'MA','rondonia':'RO','amazonas':'AM','paraiba':'PB','alagoas':'AL','sergipe':'SE','roraima':'RR','parana':'PR','piaui':'PI','goias':'GO','ceara':'CE','bahia':'BA','amapa':'AP','acre':'AC','para':'PA'};
// Procura cidade/UF dentro de um texto livre (descrição do lote), quando o título não traz
function lvAcharLocal(txt){
  txt=String(txt||'').replace(/\s+/g,' ');
  var m=txt.match(/(?:munic[ií]pio|cidade|comarca)\s+de\s+([A-Za-zÀ-ÿ' ]{2,40}?)\s*[\/-]\s*([A-Z]{2})\b/i);
  if(m&&LV_UFS.indexOf(m[2].toUpperCase())>=0)return {cidade:lvTitulo(m[1].trim()),uf:m[2].toUpperCase()};
  m=txt.match(/(?:munic[ií]pio|cidade|comarca)\s+de\s+([A-Za-zÀ-ÿ' ]{2,40}?)\s*,\s*(?:no\s+|neste\s+)?(?:estado\s+d[eoa]\s+)?([A-Za-zÀ-ÿ ]{4,30})/i);
  if(m){var resto=lvSemAcento(m[2]).trim(),ks=Object.keys(LV_ESTADOS);
    for(var i=0;i<ks.length;i++)if(resto.indexOf(ks[i])===0)return {cidade:lvTitulo(m[1].trim()),uf:LV_ESTADOS[ks[i]]};}
  m=txt.match(/([A-ZÀ-Ý][A-Za-zÀ-ÿ']+(?:\s+(?:de|do|da|dos|das)\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ']+|\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ']+){0,3})\s*[\/-]\s*([A-Z]{2})\b/);
  if(m&&LV_UFS.indexOf(m[2])>=0)return {cidade:lvTitulo(m[1]),uf:m[2]};
  return {cidade:'',uf:''};
}
function lvTitulo(s){s=String(s||'').trim();if(s===s.toUpperCase()&&/[A-Z]/.test(s))s=s.toLowerCase().replace(/(^|[\s\/(-])([a-zà-ÿ])/g,function(a,b,c){return b+c.toUpperCase();});return s;}
function lvCapitalizar(s){return String(s||'').toLowerCase().replace(/(^|[\s\/(-])([a-zà-ÿ])/g,function(a,b,c){return b+c.toUpperCase();}).replace(/\b(De|Do|Da|Dos|Das|E)\b/g,function(x){return x.toLowerCase();}).replace(/^(de|do|da)\b/,function(x){return x[0].toUpperCase()+x.slice(1);});}
// Tira CPF/CNPJ e nomes de partes do texto antes de guardar (não precisamos deles)
function lvLimparTexto(t){
  return String(t||'').replace(/\s+/g,' ')
    .replace(/Detalhes N[ãa]o Informados/gi,' ')
    .replace(/[A-ZÀ-Ý][A-Za-zÀ-ÿ]+(?:\s[A-ZÀ-Ýa-zà-ÿ]+){0,2}\s*:\s*N[ãa]o informad[oa]s?/g,' ')
    .replace(/\s{2,}/g,' ')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g,'')
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g,'')
    .replace(/(Executad[oa]s?|Exequente|Requerid[oa]|Devedor(?:es)?|Propriet[aá]ri[oa]|Fiel Deposit[aá]rio)\s*:\s*.{0,90}?(?=\s(?:CPF|CNPJ|[A-ZÀ-Ý][a-zà-ÿ]+(?:\s[A-ZÀ-Ý]?[a-zà-ÿ]+)?\s?:)|$)/g,'$1: — ')
    .trim();
}

// ---------- CLASSIFICAÇÃO E EXTRAÇÃO DE CARACTERÍSTICAS ----------
// Tipo: vale a palavra-chave que aparece PRIMEIRO no título ("Terreno residencial" = terreno;
// "Apartamento ... situado no lote 01" = apartamento). Sem pista no título, usa a descrição.
var LV_TIPO_REGRAS=[
  ['Chácara/Sítio',/\b(chacaras?|sitios?|estancia)\b/],
  ['Fazenda/Gleba',/\b(fazendas?|glebas?|hectares?|alqueires?|imovel rural|area rural|zona rural|propriedade rural|agricola|pastagem)\b/],
  ['Apartamento',/\b(apartamentos?|apto|flat|cobertura|kitnet|kitinete|studio|loft)\b/],
  ['Sobrado',/\bsobrados?\b/],
  ['Casa',/\b(casas?|residencia|geminad[ao]s?|edicula|imovel residencial|unidade residencial)\b/],
  ['Sala/Loja',/\b(salas?|escritorio|consultorio|ponto comercial)\b|\bbox|\blojas?/],
  ['Galpão/Prédio',/\b(galpao|galpoes|predio|edificio comercial|pavilhao|industrial|armazem|barracao|hotel|posto de combustivel)\b/],
  ['Lote/Terreno',/\b(terrenos?|lotes?|area urbana|area de terras|imovel com area|area de \d)/]
];
function lvTipoDe(txt){
  var t=lvSemAcento(txt),melhor=null,pos=1e9;
  LV_TIPO_REGRAS.forEach(function(r){var m=t.match(r[1]);if(m&&m.index<pos){pos=m.index;melhor=r[0];}});
  return melhor;
}
function lvClassificar(it){
  var tit=(it.titulo||''),desc=it.desc||'';
  // título primeiro; a categoria do site (ex.: "Casas") só se o título não disser
  var tipo=lvTipoDe(tit)||lvTipoDe(it.tipoTxt||'')||lvTipoDe(desc)||'Outros';
  // "Residencial" sozinho no título de terreno não é casa
  if(tipo==='Casa'&&/^\s*(terreno|lote)/i.test(lvSemAcento(tit)))tipo='Lote/Terreno';
  if(tipo==='Lote/Terreno'&&it.condominio)tipo='Lote em condomínio';
  return tipo;
}
var LV_NUMS={um:1,uma:1,dois:2,duas:2,tres:3,quatro:4,cinco:5,seis:6,sete:7,oito:8,nove:9,dez:10};
function lvQtd(t,re){
  var m=t.match(re);if(!m)return null;
  var v=m[1];var n=LV_NUMS[v]!=null?LV_NUMS[v]:parseInt(v,10);
  return isFinite(n)&&n>0&&n<50?n:null;
}
// Lê "1.000,00 m²", "92M2", "300 metros quadrados" e devolve o número
function lvM2(s){if(s==null)return null;var t=String(s).trim().replace(/[^\d.,]/g,'');
  var n=/^\d{1,4}\.\d{1,2}$/.test(t)?parseFloat(t):lvNum(t);// "587.35" = decimal com ponto
  return n!=null&&n>0&&n<1e9?n:null;}
// Lê fichas no formato "Rótulo: valor" (ex.: Leilões Brasil: "Quartos: 2 Suítes: 1 Situação Ocupação: Ocupado")
function lvRotulo(txt,rot){
  var m=String(txt||'').match(new RegExp('(?:^|[\\s.;])(?:'+rot+')\\s*:\\s*([^:]{1,160}?)(?=\\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ]+(?:\\s+[A-Za-zÀ-ÿ]+){0,2}\\s*:|$)'));
  if(!m)return null;var v=m[1].trim();
  return !v||/^n[ãa]o informad/i.test(v)?null:v;
}
function lvExtrair(it){
  if(it.desc)it.desc=lvLimparTexto(it.desc);
  var fic={};
  if(it.desc){
    var rv=function(r){return lvRotulo(it.desc,r);};
    var n1=function(v){var n=v&&parseInt(v,10);return n>0&&n<50?n:null;};
    fic.quartos=n1(rv('Quartos|Dormit[óo]rios'));fic.suites=n1(rv('Su[íi]tes'));fic.vagas=n1(rv('Vagas Garagem|Vagas'));
    var pi=rv('Piscinas?');if(pi)fic.piscina=/^(sim|\d)/i.test(pi)&&!/^0/.test(pi)?true:null;
    var oc=rv('Situa[çc][ãa]o Ocupa[çc][ãa]o|Ocupa[çc][ãa]o');if(oc)fic.ocupacao=/desocup|livre|vago/i.test(oc)?'Desocupado':(/ocupad/i.test(oc)?'Ocupado':null);
    fic.areaTerreno=lvM2(rv('[ÁA]rea (?:do )?Terreno'));
    fic.areaConstruida=lvM2(rv('[ÁA]rea Constru[íi]da|[ÁA]rea Privativa|[ÁA]rea [ÚU]til'));
    var en=rv('Endere[çc]o');if(en&&!it.endereco)it.endereco=lvTitulo(en.replace(/\s+Matr[íi]cula.*$/i,''));
    var bb=rv('Bairro');if(bb)fic.bairro=lvCapitalizar(bb);
    if(it.endereco&&!it.uf){var cu0=lvCidadeUF(it.endereco);if(cu0.uf){it.cidade=cu0.cidade;it.uf=cu0.uf;}}
  }
  var bruto=[it.titulo,it.tipoTxt,it.endereco,it.desc].filter(Boolean).join(' . ');
  var t=lvSemAcento(bruto);
  var c={};
  // --- condomínio ---
  c.condominio=/condominio (fechado|horizontal|residencial)|em condominio|loteamento fechado|residencial fechado|condominio [a-z]/.test(t)&&!/^\s*(fazenda|gleba)/.test(t)?true:null;
  // --- quadra / lote ---
  var mq=bruto.match(/\b(?:[Qq]uadra|QUADRA|[Qq][Dd]\.?)(?![a-zA-Z])\s*(?:[Nn][º°o.]*\s*)?([0-9]{1,4}[A-Z]?|[A-Z]{1,2}-?[0-9]{1,3}|[A-Z])\b/);
  if(mq){c.quadra=mq[1].toUpperCase();
    var perto=bruto.slice(Math.max(0,mq.index-90),mq.index+90);
    var ml=perto.match(/\b(?:lote|lt\.?|lts\.?)\s*(?:de terras\s*)?(?:de\s+)?(?:n[º°o.]*\s*)?([0-9]{1,4}[A-Z]?(?:\s*\/\s*[0-9]{1,4})?)\b/i);
    if(ml)c.lote=ml[1].replace(/\s+/g,'').toUpperCase();}
  // --- bairro ---
  c.bairro=lvBairro(bruto,it);
  // --- áreas ---
  var at=null,ac=null,re=/([\d][\d.]*(?:,\d+)?)\s*(?:m²|m2|mts2|metros quadrados)/gi,m;
  while((m=re.exec(bruto))){
    var v=lvM2(m[1]);if(v==null)continue;
    var antes=lvSemAcento(bruto.slice(Math.max(0,m.index-70),m.index));
    if(/fracao ideal|area comum|equivalente/.test(antes.slice(-35)))continue;
    if(/constru|privativ|edificad|benfeitori|area util|sobrado|casa|apartamento|residencia|galpao|predio/.test(antes.slice(-45))){if(ac==null||/privativ/.test(antes.slice(-25)))ac=v;}
    else if(at==null)at=v;
  }
  // apartamento: a área que aparece é a do apartamento, não de terreno
  var tipo0=lvClassificar(Object.assign({},it,c));
  if(tipo0==='Apartamento'&&ac==null&&at!=null){ac=at;at=null;}
  if(tipo0==='Apartamento')at=null;
  c.areaTerreno=at;c.areaConstruida=ac;
  // --- hectares (rural) ---
  var mh=bruto.match(/([\d][\d.]*(?:,\d+)?)\s*(?:ha\b|hectares?)/i),ha=null;
  if(mh)ha=lvNum(mh[1]);
  if(ha==null){var ma=bruto.match(/([\d][\d.]*(?:,\d+)?)\s*alqueires?/i);if(ma&&lvNum(ma[1]))ha=Math.round(lvNum(ma[1])*4.84*100)/100;}
  if(ha==null&&at!=null&&(tipo0==='Fazenda/Gleba'||tipo0==='Chácara/Sítio')&&at>=5000)ha=Math.round(at/100)/100;
  if(ha!=null&&at==null)c.areaTerreno=Math.round(ha*10000);
  c.hectares=ha!=null&&ha>0&&ha<1e6?ha:null;
  // --- quartos, suítes, vagas, piscina ---
  var nq='(\\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis)';
  c.quartos=lvQtd(t,new RegExp(nq+'\\s*(?:\\(\\w+\\)\\s*)?(?:quartos?|dormitorios?|dorms?\\b)'));
  c.suites=lvQtd(t,new RegExp(nq+'\\s*(?:\\(\\w+\\)\\s*)?suites?'));
  if(c.suites&&(!c.quartos||c.quartos<c.suites))c.quartos=c.suites;
  c.vagas=lvQtd(t,new RegExp(nq+'\\s*(?:\\(\\w+\\)\\s*)?vagas?'))||lvQtd(t,/garagem (?:p\/|para) (?:ate )?(\d{1,2}) (?:carros|veiculos)/)||(/vaga de garagem|com garagem|e garagem/.test(t)?1:null);
  c.piscina=/piscina/.test(t.replace(/piscinas?\s*:\s*(nao|0)\b[^.]*/g,''))?true:null;
  // --- modalidade ---
  var com=lvSemAcento(it.comitente||'');
  if(it.modalidade)c.modalidade=it.modalidade;
  else if(/judicial|vara|tribunal|justica|trt|tjgo|comarca|juizo|poder judiciario/.test(com)||/processo n|n[º°o]?\s*processo|tipo judicial|leilao judicial|hasta publica|penhora/.test(t))c.modalidade='Judicial';
  else if(/extrajudicial|alienacao fiduciaria|9\.514|banco|caixa economica|bradesco|itau|santander|retomad/.test(com+' '+t))c.modalidade='Extrajudicial';
  else c.modalidade=null;
  // --- pagamento ---
  c.fin=it.fin||(/financiament/.test(t)&&!/(nao|sem|vedad[oa]|nao sera)\s.{0,25}financiament/.test(t))?true:(it.fin===false&&/financiament/.test(t)?false:null);
  c.fgts=/fgts/.test(t)&&!/(nao|sem|vedad[oa])\s.{0,25}fgts/.test(t)?true:null;
  c.parc=/parcelad|parcelament|em ate \d+ (?:vezes|parcelas|meses)|entrada de \d+%/.test(t)&&!/(nao|sem|vedad[oa])\s.{0,20}parcel/.test(t)?true:null;
  // --- ocupação ---
  if(/desocupad|livre de (?:pessoas|ocupa)|imovel vago|sem ocupantes/.test(t)&&!/responsav\w* pela desocupa/.test(t))c.ocupacao='Desocupado';
  else if(/\bocupad|responsav\w* pela desocupa|desocupacao (?:por conta|a cargo)|inquilin|locad[oa] a|posse do executado|reside no imovel/.test(t))c.ocupacao='Ocupado';
  else c.ocupacao=null;
  // --- débitos (IPTU/condomínio) ---
  if(/sub-?rog|art\.?\s*130|livres? e desembaracad|sem debitos|debitos (?:serao )?quitados com o (?:produto|valor) da arrematacao/.test(t))c.debitos='Quitados com o lance';
  else if(/(debitos?|dividas?|iptu|taxas condominiais|condominio).{0,90}(por conta|de responsabilidade|a cargo|suportad|pagos|arcar)\w*.{0,25}arrematante|arrematante .{0,40}(arcara|responsavel|pagara).{0,40}(debitos?|iptu|condominio)/.test(t))c.debitos='Arrematante paga';
  else c.debitos=null;
  // --- avaliação no texto ---
  if(!it.avaliacao){var mv=bruto.match(/avaliad[oa]\s*(?:em|por)?\s*:?\s*R\$\s*([\d.,]+)|(?:valor\s+de\s+)?avalia[çc][ãa]o\s*:?\s*R\$\s*([\d.,]+)/i);if(mv)c.avaliacao=lvNum(mv[1]||mv[2]);}
  // --- cidade se ainda faltar ---
  if(!it.uf){var cu=lvAcharLocal(bruto);if(cu.uf){c.cidade=cu.cidade;c.uf=cu.uf;}}
  Object.keys(fic).forEach(function(k){if(fic[k]!=null)c[k]=fic[k];});
  if(c.suites&&(!c.quartos||c.quartos<c.suites))c.quartos=c.suites;
  Object.keys(c).forEach(function(k){if(c[k]==null&&it[k]!=null&&k!=='fin')delete c[k];});
  Object.assign(it,c);
  it.tipo=lvClassificar(it);
  if(it.tipo==='Apartamento')it.areaTerreno=null;
  // lote/rural: "área privativa" é a do terreno
  if(/Lote|Chácara|Fazenda/.test(it.tipo)&&it.areaConstruida!=null){if(it.areaTerreno==null)it.areaTerreno=it.areaConstruida;if(it.areaConstruida===it.areaTerreno)it.areaConstruida=null;}
  // preço por m²: apto/casa/sobrado/sala pela área construída; resto pelo terreno
  var area=/Apartamento|Casa|Sobrado|Sala/.test(it.tipo)?(it.areaConstruida||it.areaTerreno):(it.areaTerreno||it.areaConstruida);
  var rural=/Fazenda|Chácara/.test(it.tipo);
  it.m2=it.valor&&area&&!rural?Math.round(it.valor/area):null;
  it.porHa=it.valor&&it.hectares&&rural?Math.round(it.valor/it.hectares):null;
  it.praca=it.valor2&&it.data1&&it.data1<Date.now()?2:(it.valor1&&it.valor2?1:null);
  return it;
}
var LV_PREF_BAIRRO='(?:setor|st\\.|jardim|jd\\.?|residencial|res\\.|parque|pq\\.|vila|vl\\.|conjunto|cj\\.|loteamento|chacaras|recanto|bairro|nucleo|alphaville)';
function lvBairro(bruto,it){
  var txt=String(bruto||'').replace(/\s+/g,' '),m;
  m=txt.match(/\bbairro\s*:?\s+([A-Za-zÀ-ÿ0-9' ]{3,40}?)(?=\s*[,.;\-–(]|\s+(?:nesta|neste|em|cidade|munic|cep|cuja|com|situad)\b)/i);
  if(m)return lvCapitalizar(m[1]);
  // endereço "RUA X, nº 1, BAIRRO, CIDADE - UF, CEP"
  if(it.endereco&&it.cidade){
    var partes=it.endereco.split(',').map(function(s){return s.trim();});
    var ic=-1;partes.forEach(function(p,i){if(ic<0&&lvSemAcento(p).indexOf(lvSemAcento(it.cidade))===0)ic=i;});
    if(ic>0){var b=partes[ic-1];if(b&&!/^(n[º°o]|rua|av|avenida|qd|quadra|lt|lote|apto|edif|bloco|casa|sala|cep|s\/n)\b/i.test(b)&&!/\d{2,}/.test(b))return lvCapitalizar(b);}
  }
  var re=new RegExp('\\b('+LV_PREF_BAIRRO+')\\s+(?!(?:no|na|nos|nas|em|de|do|da|denominad[oa])\\b)([A-ZÀ-Ýa-zà-ÿ0-9\'][A-Za-zÀ-ÿ0-9\' ]{1,40}?)(?=\\s*[,.;\\-–(]|\\s+(?:nesta|neste|em|na|no|cidade|munic|cep|com|situad|quadra|qd|lote|lt|matricula|inscri|desta|sendo|medindo|cuja|de propriedade)\\b|$)','i');
  m=lvSemAcento(txt).match(re);
  if(m){var orig=txt.substr(m.index,m[0].length);var pref=m[1].toLowerCase();
    if(/^(loteamento|bairro)$/.test(pref))orig=orig.replace(/^\S+\s+/,'').replace(/^denominad[oa]\s+/i,'');
    orig=orig.replace(/^jd\.?\s/i,'Jardim ').replace(/^st\.\s/i,'Setor ').replace(/^pq\.\s/i,'Parque ').replace(/^vl\.\s/i,'Vila ').replace(/^res\.\s/i,'Residencial ').replace(/^cj\.\s/i,'Conjunto ');
    if(orig.length>=4&&!/^(setor|parque|vila|jardim)\s+(de|do|da)$/i.test(orig))return lvCapitalizar(orig);}
  return null;
}

// ---------- LEITORES (um por site/plataforma) ----------
// coletar(site,prog) -> lista de itens {id,titulo,tipoTxt,cidade,uf,endereco,valor,valor1,valor2,data,data1,data2,avaliacao,img,link,status,fin,comitente,desc}
// detalhe(item) -> {desc, ...campos extras}  (opcional; sem ele, baixa a página do link)
var LV_LEITORES={
  leilo:{nome:'Leilo',host:/(^|\.)leilo\.com\.br$/,coletar:async function(site,prog){
    var API='https://api.leilo.com.br/v1/lote/busca-elastic',tam=100,itens=[],total=null;
    for(var pag=0;pag<LV_MAX_PAGINAS;pag++){
      var body={from:pag*tam,size:tam,requisicoesBusca:[{campo:'tipo',tipo:'exata',label:'Tipo',valor:'Imoveis',range:{min:0,max:0},itensSelecionadosMultiplaEscolha:[],itensSelecionadosMarca:[]}],listaOrdenacao:[{campo:'dataFim',tipoCampo:'long',tipoOrdenacao:'asc'}]};
      var r=await lvFetch(API,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body)});
      var arr=lvJson(r.texto);if(!Array.isArray(arr))arr=(arr&&arr.data)||[];
      if(total==null)total=parseInt(r.count||'0',10)||0;
      arr.forEach(function(x){
        var v=x.valor||{},lance=v.lance&&v.lance.valor,cu=lvCidadeUF(x.nome),lei=x.leilao||{};
        itens.push({id:'leilo-'+x.id,_ref:x.id,titulo:lvTitulo(x.nome||''),cidade:cu.cidade,uf:cu.uf,endereco:'',
          valor:lvNum(lance)||lvNum(v.minimo),valor1:lvNum(v.minimo),lanceAtual:lvNum(lance),avaliacao:lvNum(v.avaliacao)||null,
          data:Date.parse(lei.data||x.dataFim)||null,data1:Date.parse(lei.data||x.dataFim)||null,img:(x.fotosUrls&&x.fotosUrls[0])||(x.arquivos&&x.arquivos[0]&&x.arquivos[0].url)||'',
          link:'https://leilo.com.br/lote/'+x.id+'/',status:lei.modalidade||'',fin:!!x.permiteFinanciamento,comitente:(x.comitente&&x.comitente.nome)||''});
      });
      if(prog)prog(itens.length,total);
      if(!arr.length||itens.length>=total)break;
      await lvEspera(300);
    }
    return itens;
  },detalhe:async function(it){
    var x=lvJson((await lvFetch('https://api.leilo.com.br/v1/lote/by-id/'+it._ref,{headers:{Accept:'application/json'}})).texto);
    var lei=x.leilao||{},v=x.valor||{},o={desc:String(x.descricao||'').replace(/<[^>]+>/g,' ')};
    if(lei.tipoUrl)o.modalidade=/judicial/i.test(lei.tipoUrl)&&!/extra/i.test(lei.tipoUrl)?'Judicial':'Extrajudicial';
    if(v.segundaPraca){o.valor2=lvNum(v.segundaPraca);o.data2=Date.parse(lei.dataSegundaPraca)||null;
      if(o.data2&&it.data1&&it.data1<Date.now()&&!it.lanceAtual){o.valor=o.valor2;o.data=o.data2;}}
    if(lei.editalUrl)o.edital=lei.editalUrl;
    return o;
  }},
  leiloesbrasil:{nome:'Leilões Brasil',host:/(^|\.)leiloesbrasil\.com\.br$/,coletar:async function(site,prog){
    var origem=lvOrigem(site.url),itens=[],total=null;
    for(var pag=1;pag<=LV_MAX_PAGINAS;pag++){
      var r=await lvFetch(origem+'/lotes/listar-imoveis-dados',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8','X-Requested-With':'XMLHttpRequest'},body:'pagina='+pag+'&LET_ID=2&onlyFilters=0'});
      var j=lvJson(r.texto);total=parseInt(j.total,10)||0;
      var d=lvDom('<table>'+(j.dados||'')+'</table>'),rows=d.querySelectorAll('tr.js_lote');
      if(!rows.length)break;
      rows.forEach(function(tr){
        var h5=tr.querySelector('h5'),tit=h5?h5.textContent.replace(/\s+/g,' ').trim():'';
        var txt=tr.textContent.replace(/\s+/g,' ');
        var partes=tit.split(/\s+-\s+/);// "116.435 - BAURU/SP - APARTAMENTO - CONFORME MATRICULA"
        var cu=lvCidadeUF(partes[1]||tit),tipoTxt=cu.uf?(partes[2]||''):(partes[1]||'');
        var end=tr.querySelector('.endereco'),img=tr.querySelector('img'),dt=tr.querySelector('.js_dataLocalLeilao');
        var desc=partes.slice(cu.uf?3:2).join(' - ');
        var descLonga=(tr.querySelector('.desc,.conteudo-html')||{}).textContent||'';
        if(!cu.uf)cu=lvAcharLocal(txt);
        itens.push({id:'lb-'+tr.getAttribute('data-rowid'),_ref:tr.getAttribute('data-rowid'),titulo:[cu.cidade?cu.cidade+'/'+cu.uf:'',lvTitulo(tipoTxt),lvTitulo(desc)].filter(Boolean).join(' - '),
          tipoTxt:lvTitulo(tipoTxt),cidade:cu.cidade,uf:cu.uf,endereco:end?lvTitulo(end.textContent.trim()):'',
          valor:lvNum((txt.match(/VALOR M[ÍI]NIMO:\s*R\$\s*([\d.,]+)/i)||[])[1]),vista:lvNum((txt.match(/[ÀA]\s*VISTA:\s*R\$\s*([\d.,]+)/i)||[])[1]),avaliacao:lvNum((txt.match(/AVALIA[ÇC][ÃA]O:\s*R\$\s*([\d.,]+)/i)||[])[1]),
          data:dt?lvDataBR(dt.textContent):null,img:img?lvAbs(origem,img.getAttribute('src')):'',
          link:origem+'/imoveis/lote/'+tr.getAttribute('data-rowid'),status:'',comitente:'',desc:lvLimparTexto(descLonga)});
      });
      if(prog)prog(itens.length,total);
      if(itens.length>=total)break;
      await lvEspera(400);
    }
    return itens;
  },detalhe:async function(it){
    var d=lvDom((await lvFetch(lvOrigem(it.link)+'/lote-descricao/'+it._ref,{headers:{'X-Requested-With':'XMLHttpRequest'}})).texto);
    d.querySelectorAll('script,style').forEach(function(e){e.remove();});
    var t=d.body.textContent.replace(/\s+/g,' ');
    var o={desc:t};
    var fp=t.match(/Forma Pagamento:\s*([^:]{3,60}?)\s+Condi/i);if(fp)o.formaPag=fp[1];
    return o;
  }},
  // Plataforma SuporteLeilões: usada por muitos leiloeiros (ex.: Bueno Leilões).
  // Qualquer site novo que use essa plataforma é reconhecido sozinho.
  suporte:{nome:'Plataforma SuporteLeilões',host:/(^|\.)buenoleiloes\.com\.br$/,
    detectar:async function(origem){var r=await lvFetch(origem+'/api/buscadorMount');var j=lvJson(r.texto);return !!(j&&Array.isArray(j.categorias));},
    coletar:async function(site,prog){
      var origem=lvOrigem(site.url);
      var mount=lvJson((await lvFetch(origem+'/api/buscadorMount')).texto);
      var cat=(mount.categorias||[]).filter(function(c){return /imove/i.test(lvSemAcento(c.nome));})[0];
      if(!cat)return [];
      var itens=[],vistos={},paginas=1;
      for(var pag=1;pag<=Math.min(paginas,LV_MAX_PAGINAS);pag++){
        var d=lvDom((await lvFetch(origem+'/buscador?categoria='+cat.id+'&page='+pag)).texto);
        var info=(d.body.textContent.match(/de\s+(\d+)\s+itens\.\s*P[áa]gina\s+\d+\s+de\s+(\d+)/i)||[]);
        if(info[2])paginas=parseInt(info[2],10)||1;
        var arts=d.querySelectorAll('article.lote-main');
        arts.forEach(function(a){
          var lk=a.querySelector('a[href*="/lote/"]'),h3=a.querySelector('h3'),p=a.querySelector('p'),r2=a.querySelector('.r2'),img=a.querySelector('img'),st=a.querySelector('.strong-status');
          var idl=lk?lk.getAttribute('href').split('/lote/')[1].split('/')[0]:null;if(!idl||vistos[idl])return;vistos[idl]=1;
          var vals=Array.prototype.map.call(a.querySelectorAll('strong'),function(s){return s.textContent.trim();}).filter(function(s){return /^R\$/.test(s);}).map(lvNum);
          var datas=(a.textContent.replace(/\s+/g,' ').match(/\d{2}\/\d{2}\/\d{4}\s*(?:[aà]s|ás|-)?\s*\d{1,2}[:h]\d{2}|\d{2}\/\d{2}\/\d{4}/g)||[]).map(lvDataBR);
          var cu=lvCidadeUF(r2?r2.textContent:''),tit=(p&&p.textContent.trim())||(h3&&h3.textContent.trim())||'';
          var v1=vals[0]||null,v2=vals[1]||null,agora=Date.now();
          // valor vigente: 2º leilão se o 1º já passou (ou se não houver data), senão o 1º
          var vig=v2&&(!datas[0]||datas[0]<agora)?v2:(v1||v2);
          itens.push({id:'sl-'+lvHost(origem)+'-'+idl,titulo:tit.replace(/^\d+\)\s*/,''),tipoTxt:h3?h3.textContent.trim():'',cidade:cu.cidade,uf:cu.uf,endereco:'',
            valor:vig,valor1:v1,valor2:v2,data:datas[1]&&vig===v2?datas[1]:datas[0]||null,data1:datas[0]||null,data2:datas[1]||null,
            img:img?lvAbs(origem,img.getAttribute('src')):'',link:lk?lvAbs(origem,lk.getAttribute('href')):site.url,status:st?st.textContent.trim():'',comitente:''});
        });
        if(prog)prog(itens.length,null);
        if(!arts.length)break;
        if(pag<paginas)await lvEspera(400);
      }
      return itens;
    }},
  // LEITOR AUTOMÁTICO: para qualquer site colado que não tem leitor próprio.
  // Procura na página "cartões" que tenham um preço (R$) e um link para o imóvel.
  // Funciona em sites que já mandam a lista pronta no HTML; sites montados só por
  // JavaScript voltam vazios (aí precisa de leitor próprio).
  generico:{nome:'Leitor automático',coletar:async function(site,prog){
    var itens=[],vistos={},url=site.url,host=lvHost(site.url);
    for(var pag=1;pag<=8&&url;pag++){
      var r=await lvFetch(url),d=lvDom(r.texto),base=r.url||url;
      d.querySelectorAll('script,style,noscript,header,footer,nav').forEach(function(e){e.remove();});
      var achados=lvGenericoCartoes(d,base,host);
      var novos=0;
      achados.forEach(function(c){if(vistos[c.link])return;vistos[c.link]=1;novos++;itens.push(c);});
      if(prog)prog(itens.length,null);
      if(!novos)break;
      // próxima página
      var prox=null;
      d.querySelectorAll('a[href]').forEach(function(a){
        if(prox)return;var tx=lvSemAcento(a.textContent).trim(),rel=(a.getAttribute('rel')||'').toLowerCase();
        if(rel==='next'||/^(proxima|proximo|seguinte|next|»|›|>)$/.test(tx)||/proxima pagina/.test(tx)){var h=lvAbs(base,a.getAttribute('href'));if(lvHost(h)===host&&h!==base)prox=h;}
      });
      url=prox;
      if(url)await lvEspera(500);
    }
    return itens;
  }}
};
function lvGenericoCartoes(d,base,host){
  var out=[],usados=[];
  var precos=[];
  var walker=d.createTreeWalker(d.body||d,NodeFilter.SHOW_TEXT,null);
  var n;while((n=walker.nextNode())){if(/R\$\s*\d/.test(n.nodeValue))precos.push(n.parentElement);}
  precos.forEach(function(el){
    // sobe até um bloco que tenha exatamente um link de imóvel e texto curto
    var c=el,achou=null;
    for(var i=0;i<8&&c&&c.parentElement;i++){
      c=c.parentElement;
      var links=Array.prototype.filter.call(c.querySelectorAll('a[href]'),function(a){
        var h=lvAbs(base,a.getAttribute('href'));if(lvHost(h)!==host)return false;
        var p;try{p=new URL(h).pathname;}catch(e){return false;}
        return p.split('/').filter(Boolean).length>=1&&h.split('#')[0]!==base.split('#')[0]&&!/login|cadastr|contato|whatsapp|facebook|instagram|edital|\.pdf$/i.test(p);
      });
      var uniq={};links.forEach(function(a){uniq[lvAbs(base,a.getAttribute('href')).split('#')[0]]=1;});
      var nu=Object.keys(uniq).length,len=c.textContent.length;
      if(nu===1&&len<2500){achou={el:c,link:Object.keys(uniq)[0]};}
      if(nu>1||len>2500)break;
    }
    if(!achou||usados.indexOf(achou.el)>=0)return;
    usados.push(achou.el);
    var el2=achou.el,txt=el2.textContent.replace(/\s+/g,' ').trim();
    var ruim=/R\$|^(lance|maior lance|lance inicial|lotes? em destaque|ver (mais|detalhes)|detalhes|encerra|aberto|\d+[ºª]? (pra[çc]a|leil))/i;
    var hs=Array.prototype.map.call(el2.querySelectorAll('h1,h2,h3,h4,h5,.titulo,.title,[class*=titulo],[class*=title]'),function(x){return x.textContent.replace(/\s+/g,' ').trim();}).filter(function(s){return s.length>=8&&!ruim.test(s);});
    var titulo=hs[0]||'';
    if(titulo.length<20){var ps=Array.prototype.map.call(el2.querySelectorAll('p,a,span,div,li,strong'),function(x){return x.children.length?'':x.textContent.replace(/\s+/g,' ').trim();}).filter(function(s){return s.length>=15&&!ruim.test(s);});
      ps.sort(function(a,b){return b.length-a.length;});if(ps[0])titulo=titulo&&ps[0].indexOf(titulo)<0?titulo+' - '+ps[0]:ps[0];}
    if(!titulo)return;
    // descarta menus, planos, categorias e veículos
    var lk=lvSemAcento(achou.link),tt=lvSemAcento(titulo+' '+txt.slice(0,400));
    if(/checkout|assinatura|planos?\b|cadastro|login|precoinicio|categoria|leiloes-(judiciais|extrajudiciais)$/.test(lk))return;
    if(/^(imoveis (de|ate|acima)|judicial \d|extrajudicial \d|mensal|anual)/.test(lvSemAcento(titulo)))return;
    if(/\b(veiculo|automovel|carro|moto(cicleta)?|caminhao|onibus|trator|ano \d{4} modelo|placa [a-z]{3})\b/.test(tt)&&!lvTipoDe(titulo))return;
    var vals=(txt.match(/R\$\s*[\d.]+(?:,\d{2})?/g)||[]).map(lvNum).filter(function(v){return v&&v>=1000;});
    var datas=(txt.match(/\d{2}\/\d{2}\/\d{4}(?:\D{1,6}\d{1,2}[:h]\d{2})?/g)||[]).map(lvDataBR).filter(Boolean);
    var img=el2.querySelector('img');var src=img?(img.getAttribute('data-src')||img.getAttribute('data-lazy-src')||img.getAttribute('src')||''):'';
    if(!src){var bg=el2.querySelector('[style*="background"]');var mb=bg&&(bg.getAttribute('style')||'').match(/url\(['"]?([^'")]+)/);if(mb)src=mb[1];}
    var cu=lvCidadeUF(txt);if(!cu.uf)cu=lvAcharLocal(txt);
    var agora=Date.now(),v1=vals[0]||null,v2=vals.length>1&&vals[1]<vals[0]?vals[1]:null;
    var vig=v2&&datas[0]&&datas[0]<agora?v2:v1;
    out.push({id:'g-'+host+'-'+achou.link.replace(/^https?:\/\/[^/]+/,''),titulo:titulo.slice(0,200),cidade:cu.cidade,uf:cu.uf,endereco:'',
      valor:vig,valor1:v1,valor2:v2,data:(vig===v2&&datas[1])?datas[1]:(datas[0]||null),data1:datas[0]||null,data2:datas[1]||null,
      img:src&&!/^data:/.test(src)?lvAbs(base,src):'',link:achou.link,status:'',comitente:'',desc:lvLimparTexto(txt).slice(0,1500)});
  });
  return out;
}
// Plataformas testadas, em ordem, quando o site colado não é conhecido pelo endereço
var LV_DETECTAVEIS=['suporte'];

function lvLeitorDoSite(s){
  if(s.leitor&&LV_LEITORES[s.leitor])return s.leitor;
  var h=lvHost(s.url);
  for(var k in LV_LEITORES){if(LV_LEITORES[k].host&&LV_LEITORES[k].host.test(h))return k;}
  return 'generico';
}
async function lvDetectar(s){
  var k=lvLeitorDoSite(s);if(k!=='generico')return k;
  var origem=lvOrigem(s.url);
  for(var i=0;i<LV_DETECTAVEIS.length;i++){
    var L=LV_LEITORES[LV_DETECTAVEIS[i]];
    try{if(L.detectar&&await L.detectar(origem))return LV_DETECTAVEIS[i];}catch(e){}
  }
  return 'generico';
}

// ---------- cache de detalhes (7 dias, neste navegador) ----------
var LV_DET=null;
function lvDetCache(){if(!LV_DET){try{LV_DET=JSON.parse(localStorage.getItem('ma_leilao_det')||'{}')||{};}catch(e){LV_DET={};}}return LV_DET;}
function lvDetSalvar(){
  var c=lvDetCache(),ks=Object.keys(c),agora=Date.now();
  ks.forEach(function(k){if(agora-c[k].em>LV_DET_MS)delete c[k];});
  ks=Object.keys(c);if(ks.length>800){ks.sort(function(a,b){return c[a].em-c[b].em;});ks.slice(0,ks.length-800).forEach(function(k){delete c[k];});}
  try{localStorage.setItem('ma_leilao_det',JSON.stringify(c));}catch(e){try{LV_DET={};localStorage.removeItem('ma_leilao_det');}catch(_e){}}
}
async function lvBaixarDetalhe(k,it){
  var L=LV_LEITORES[k];
  if(L.detalhe)return await L.detalhe(it);
  var d=lvDom((await lvFetch(it.link)).texto);
  d.querySelectorAll('script,style,noscript,header,footer,nav,form,iframe').forEach(function(e){e.remove();});
  // pega o maior bloco de conteúdo (main/article costumam ser só um pedaço em alguns sites)
  var cands=Array.prototype.slice.call(d.querySelectorAll('main,article,#content,.content'));cands.push(d.body);
  var alvo=cands.reduce(function(a,b){return (b&&b.textContent.length>(a?a.textContent.length:0)*1.5)?b:a;},cands[0]);
  return {desc:alvo.textContent.replace(/\s+/g,' ').slice(0,6000)};
}

// ---------- lista de sites (Firebase, compartilhada) ----------
function lvCarregarSites(){
  if(LV.carregandoSites)return;LV.carregandoSites=true;
  try{var loc=JSON.parse(localStorage.getItem('ma_leilao_sites')||'null');if(Array.isArray(loc)&&loc.length)LV.sites=loc;}catch(e){}
  fetch(FIREBASE_DB+'/leilao_sites.json').then(function(r){return r.ok?r.json():null;}).then(function(d){
    var arr=Array.isArray(d)?d.filter(Boolean):(d?Object.values(d):null);
    if(arr&&arr.length)LV.sites=arr;
    else if(!LV.sites){LV.sites=LV_SITES_PADRAO.map(function(s){return Object.assign({},s);});lvSalvarSites();}
  }).catch(function(){if(!LV.sites)LV.sites=LV_SITES_PADRAO.map(function(s){return Object.assign({},s);});})
  .then(function(){LV.carregandoSites=false;if(STATE.modulo==='mod12')lvDraw();});
}
function lvSalvarSites(){
  try{localStorage.setItem('ma_leilao_sites',JSON.stringify(LV.sites));}catch(e){}
  fbPut('leilao_sites',LV.sites);
}
function lvNomeSite(s){return s.nome||lvHost(s.url)||s.url;}
// Aceita vários links de uma vez (um por linha, ou separados por espaço/vírgula)
async function lvAdicionarSites(){
  var brutos=(LV.novosSites||'').split(/[\s,;]+/).map(function(s){return s.trim();}).filter(function(s){return /\./.test(s);});
  if(!brutos.length){LV.addMsg='Cole pelo menos um link.';lvDraw();return;}
  LV.addRodando=true;var msgs=[];LV.addMsg='Verificando '+brutos.length+' link(s)...';lvDraw();
  for(var i=0;i<brutos.length;i++){
    var u=brutos[i];if(!/^https?:\/\//i.test(u))u='https://'+u;u=u.replace(/^http:\/\//i,'https://');
    var host=lvHost(u);
    if(!host){msgs.push('❌ '+brutos[i]+': link inválido');continue;}
    if((LV.sites||[]).some(function(s){return lvHost(s.url)===host;})){msgs.push('↩️ '+host+': já estava na lista');continue;}
    var site={url:u,ativo:true};
    LV.addMsg='Verificando '+host+' ('+(i+1)+' de '+brutos.length+')...';lvDraw();
    var k='generico',teste='';
    if(lvExtOk()){
      try{k=await lvDetectar(site);}catch(e){}
      if(k==='generico'){
        try{var achados=await LV_LEITORES.generico.coletar(site);
          teste=achados.length?'leitor automático achou '+achados.length+' imóvel(is) — confira os resultados':'⚠️ o leitor automático não achou imóveis nessa página (o site monta a lista por JavaScript). Me mande o link para eu criar um leitor próprio';
          site.testado=achados.length;}
        catch(e){teste='⚠️ não consegui abrir o site ('+(e&&e.message||e)+')';site.testado=0;}
      }
    } else teste='será testado na primeira busca (extensão não encontrada agora)';
    if(k!=='generico'&&!(LV_LEITORES[k].host&&LV_LEITORES[k].host.test(host)))site.leitor=k;
    LV.sites=(LV.sites||[]).concat([site]);
    msgs.push((k==='generico'?(site.testado?'✅ ':'⚠️ '):'✅ ')+host+': '+(k==='generico'?teste:'leitor '+LV_LEITORES[k].nome));
  }
  lvSalvarSites();
  LV.novosSites='';LV.addRodando=false;LV.addMsg=msgs.join('\n');
  lvDraw();
}

// ---------- coleta ----------
function lvCacheGet(host){
  var c=LV.coleta[host];
  if(c&&c.ok&&Date.now()-c.em<LV_CACHE_MS)return c;
  try{var s=JSON.parse(sessionStorage.getItem('ma_leilao_c_'+host)||'null');if(s&&Date.now()-s.em<LV_CACHE_MS){LV.coleta[host]=s;return s;}}catch(e){}
  return null;
}
var _lvTmDraw=null;
function lvDrawLogo(){if(_lvTmDraw)return;_lvTmDraw=setTimeout(function(){_lvTmDraw=null;lvDraw();},900);}
async function lvDetalhar(k,host,itens){
  var cache=lvDetCache(),fila=[],feitos=0,agora=Date.now();
  itens.forEach(function(it){
    var c=cache[it.id];
    if(c&&agora-c.em<LV_DET_MS){Object.assign(it,c.d);lvExtrair(it);}
    else fila.push(it);
  });
  var total=fila.length;if(!total)return;
  async function w(){
    while(fila.length){
      var it=fila.shift();
      try{var o=await lvBaixarDetalhe(k,it);
        if(o.desc)o.desc=lvLimparTexto(o.desc).slice(0,6000);
        Object.assign(it,o);lvExtrair(it);
        cache[it.id]={em:Date.now(),d:o};}
      catch(e){}
      feitos++;
      if(LV.coleta[host]){LV.coleta[host].msg=itens.length+' imóveis · lendo detalhes '+feitos+'/'+total;lvDrawStatus();}
      if(feitos%10===0)lvDetSalvar();
      lvDrawLogo();
      await lvEspera(250);
    }
  }
  var ws=[];for(var i=0;i<LV_DET_PARALELO;i++)ws.push(w());
  await Promise.all(ws);
  lvDetSalvar();
}
async function lvBuscar(forcar){
  if(LV.rodando)return;
  if(!lvExtOk()){lvDraw();return;}
  var ativos=(LV.sites||[]).filter(function(s){return s.ativo!==false;});
  LV.rodando=true;lvDraw();
  var fila=ativos.slice();
  async function trabalhador(){
    while(fila.length){
      var s=fila.shift(),host=lvHost(s.url),k=lvLeitorDoSite(s);
      if(!forcar&&lvCacheGet(host)){lvDraw();continue;}
      LV.coleta[host]={rodando:true,itens:[],msg:'Lendo...'};lvDraw();
      try{
        var itens=await LV_LEITORES[k].coletar(s,function(n,t){LV.coleta[host].msg='Lendo... '+n+(t?' de '+t:'');lvDrawStatus();});
        itens.forEach(function(it){it.site=lvNomeSite(s);it.host=host;it.leitor=k;lvExtrair(it);});
        LV.coleta[host]={ok:true,rodando:true,itens:itens,em:Date.now(),generico:k==='generico',msg:itens.length+' imóveis'};
        lvDraw();
        if(itens.length)await lvDetalhar(k,host,itens);
        LV.coleta[host]={ok:true,itens:itens,em:Date.now(),generico:k==='generico',
          msg:itens.length?(itens.length+' imóveis'+(k==='generico'?' (leitor automático)':'')):(k==='generico'?'leitor automático não achou imóveis — peça um leitor próprio':'nenhum imóvel no momento')};
        try{sessionStorage.setItem('ma_leilao_c_'+host,JSON.stringify(LV.coleta[host]));}catch(e){}
      }catch(e){LV.coleta[host]={ok:false,itens:[],msg:String(e&&e.message||e)};}
      lvDraw();
    }
  }
  var ws=[];for(var i=0;i<LV_PARALELO;i++)ws.push(trabalhador());
  await Promise.all(ws);
  LV.rodando=false;LV.limite=48;lvDraw();
}
function lvTodos(){
  var out=[],vistos={};
  (LV.sites||[]).forEach(function(s){
    if(s.ativo===false)return;var c=LV.coleta[lvHost(s.url)];
    if(c&&c.itens)c.itens.forEach(function(it){if(!vistos[it.id]){vistos[it.id]=1;out.push(it);}});
  });
  return out;
}
function lvDesconto(it){
  if(it.avaliacao&&it.valor&&it.avaliacao>it.valor)return Math.round((1-it.valor/it.avaliacao)*100);
  return null;
}
function lvFiltrar(){
  var f=LV.f,si=f.semInfo!==false;
  // busca livre: vírgula ou "ou" separa alternativas (basta uma bater); dentro de cada uma, todas as palavras
  var q=lvSemAcento(f.q).split(/\s*(?:,|;|\bou\b)\s*/).map(function(t){return t.split(/\s+/).filter(function(w){return w&&!/^(de|da|do|das|dos|e)$/.test(w);});}).filter(function(a){return a.length;});
  var cid=lvSemAcento(f.cidade).trim(),bai=lvSemAcento(f.bairro).trim(),qd=lvSemAcento(f.quadra).trim(),lt=lvSemAcento(f.lote).trim();
  var N=function(k){return lvNum(f[k]);};
  var vmin=N('vmin'),vmax=N('vmax'),dmin=N('desc'),atMin=N('atMin'),atMax=N('atMax'),acMin=N('acMin'),acMax=N('acMax'),haMin=N('haMin'),haMax=N('haMax'),
      qMin=N('quartos'),sMin=N('suites'),vgMin=N('vagas'),m2max=N('m2max');
  var de=f.de?new Date(f.de+'T00:00:00').getTime():null,ate=f.ate?new Date(f.ate+'T23:59:59').getTime():null;
  var hoje=new Date();hoje.setHours(0,0,0,0);
  // faixa numérica: sem a informação, passa se "incluir sem informação" estiver ligado
  function faixa(v,min,max){if(min==null&&max==null)return true;if(v==null)return si;if(min!=null&&v<min)return false;if(max!=null&&v>max)return false;return true;}
  function igual(v,alvo){if(!alvo)return true;if(v==null)return si;return v===alvo;}
  var r=lvTodos().filter(function(it){
    var semLocal=!it.uf&&!it.cidade;
    if(f.uf&&it.uf!==f.uf&&!(semLocal&&si))return false;
    if(cid&&lvSemAcento(it.cidade+' '+it.titulo+' '+it.endereco).indexOf(cid)<0&&!(semLocal&&si))return false;
    if(bai){var tb=lvSemAcento((it.bairro||'')+' '+it.titulo+' '+(it.endereco||'')+' '+(it.desc||'').slice(0,800));
      var ok=bai.split(/\s*[,;]\s*/).filter(Boolean).some(function(b){return tb.indexOf(b.trim())>=0;});
      if(!ok&&!(!it.bairro&&si))return false;}
    if(qd&&lvSemAcento(it.quadra||'')!==qd&&!(it.quadra==null&&si))return false;
    if(lt&&lvSemAcento(it.lote||'').split('/').indexOf(lt)<0&&lvSemAcento(it.lote||'')!==lt&&!(it.lote==null&&si))return false;
    if(f.condominio==='sim'&&it.condominio!==true)return false;
    if(f.condominio==='nao'&&it.condominio===true)return false;
    if(f.tipos.length&&f.tipos.indexOf(it.tipo)<0)return false;
    if(!faixa(it.areaTerreno,atMin,atMax))return false;
    if(!faixa(it.areaConstruida,acMin,acMax))return false;
    if(!faixa(it.hectares,haMin,haMax))return false;
    if(!faixa(it.quartos,qMin,null))return false;
    if(!faixa(it.suites,sMin,null))return false;
    if(!faixa(it.vagas,vgMin,null))return false;
    if(f.piscina&&it.piscina!==true)return false;
    if(!igual(it.modalidade,f.modalidade))return false;
    if(f.praca&&!igual(it.praca,+f.praca))return false;
    if(!faixa(it.valor,vmin,vmax))return false;
    if((vmin!=null||vmax!=null)&&it.valor==null)return false;
    if(de&&(!it.data||it.data<de))return false;
    if(ate&&(!it.data||it.data>ate))return false;
    if(!f.encerrados&&it.data&&it.data<hoje.getTime()&&!(it.data2&&it.data2>=hoje.getTime()))return false;
    if(dmin!=null){var d=lvDesconto(it);if(d==null?!si:d<dmin)return false;}
    if(f.fin&&it.fin!==true)return false;
    if(f.fgts&&it.fgts!==true)return false;
    if(f.parc&&it.parc!==true)return false;
    if(!igual(it.ocupacao,f.ocupacao))return false;
    if(!igual(it.debitos,f.debitos))return false;
    if(!faixa(it.m2,null,m2max))return false;
    if(q.length){var t=lvSemAcento([it.titulo,it.cidade,it.uf,it.bairro,it.endereco,it.tipo,it.site,it.comitente,it.desc].join(' '));
      if(!q.some(function(ws){return ws.every(function(w){return t.indexOf(w)>=0;});}))return false;}
    return true;
  });
  var o=f.ordem;
  r.sort(function(a,b){
    if(o==='menor')return (a.valor==null?1e15:a.valor)-(b.valor==null?1e15:b.valor);
    if(o==='maior')return (b.valor||0)-(a.valor||0);
    if(o==='desconto')return (lvDesconto(b)||-1)-(lvDesconto(a)||-1);
    if(o==='m2')return (a.m2==null?1e15:a.m2)-(b.m2==null?1e15:b.m2);
    if(o==='area')return ((b.areaTerreno||b.areaConstruida||0)-(a.areaTerreno||a.areaConstruida||0));
    return (a.data||9e15)-(b.data||9e15);
  });
  return r;
}
function lvFiltrosAtivos(){var f=LV.f,v=lvFiltrosVazios(),n=0;Object.keys(v).forEach(function(k){if(k==='ordem'||k==='semInfo')return;var a=f[k];if(Array.isArray(a)?a.length:(a&&a!==v[k]))n++;});return n;}

// ---------- tela ----------
var LV_CARD='background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:16px 18px;margin-bottom:14px;box-shadow:0 1px 2px rgba(0,0,0,.04)';
var LV_INP='padding:8px 10px;border:1.5px solid #e7e5e4;border-radius:8px;font-family:inherit;font-size:13.5px;background:#fff;width:100%;box-sizing:border-box';
var LV_LBL='display:block;font-size:11px;font-weight:700;color:#57534e;margin-bottom:4px;text-transform:uppercase;letter-spacing:.3px';
var LV_SEC='font-size:12.5px;font-weight:800;color:#b45309;margin:14px 0 8px;padding-top:12px;border-top:1px solid #f0efed';
function lvBtn(bg,fg,bd){return 'background:'+bg+';color:'+fg+';border:'+(bd||'none')+';padding:9px 16px;border-radius:8px;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit;white-space:nowrap';}

function renderLeilaoImoveis(){
  var wrap=document.createElement('div');
  wrap.id='lvRoot';
  wrap.style.cssText='max-width:1180px;margin:24px auto;padding:0 16px 40px';
  if(!LV.sites&&!LV.carregandoSites)lvCarregarSites();
  window.postMessage({source:'ma-app',type:'ping'},'*');
  setTimeout(lvDraw,0);
  return wrap;
}
function lvSalvarFiltros(){try{localStorage.setItem('ma_leilao_filtros',JSON.stringify(LV.f));}catch(e){}}

function lvHtmlStatus(){
  var h='';
  (LV.sites||[]).forEach(function(s,i){
    var host=lvHost(s.url),c=LV.coleta[host],cor,txt;
    if(s.ativo===false){cor='#e7e5e4;color:#a8a29e';txt='desligado';}
    else if(!c){cor='#f5f5f4;color:#78716c';txt='aguardando busca';}
    else if(c.rodando){cor='#dbeafe;color:#1d4ed8';txt=c.msg;}
    else if(c.ok&&c.itens.length){cor=c.generico?'#ecfccb;color:#3f6212':'#dcfce7;color:#15803d';txt=c.msg;}
    else if(c.ok){cor='#fef3c7;color:#b45309';txt=c.msg;}
    else{cor='#fee2e2;color:#b91c1c';txt='erro: '+c.msg;}
    h+='<span title="'+lvEsc(s.url)+'" style="display:inline-flex;gap:6px;align-items:center;font-size:12px;padding:5px 10px;border-radius:20px;background:'+cor+';font-weight:600;max-width:100%">'+
       '<b>'+lvEsc(lvNomeSite(s))+'</b> · '+lvEsc(txt)+
       (c&&c.ok&&!c.itens.length?' <a href="'+lvEsc(s.url)+'" target="_blank" rel="noopener" style="color:inherit">abrir ↗</a>':'')+'</span>';
  });
  return h;
}
function lvDrawStatus(){var el=document.getElementById('lvStatus');if(el)el.innerHTML=lvHtmlStatus();}

function lvHtmlSites(){
  var n=(LV.sites||[]).length;
  var h='<div style="'+LV_CARD+'">'+
    '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;cursor:pointer" data-lv="sites">'+
    '<div style="font-weight:800;font-size:15px">🌐 Sites de leilão <span style="font-weight:600;color:#78716c;font-size:13px">('+n+')</span></div>'+
    '<span style="font-size:13px;color:#78716c;font-weight:700">'+(LV.mostrarSites?'▲ Esconder':'▼ Mostrar e adicionar sites')+'</span></div>';
  if(!LV.mostrarSites)return h+'</div>';
  h+='<div style="margin-top:12px"><label style="'+LV_LBL+'">Cole aqui os links dos sites (um por linha, pode colar vários de uma vez)</label>'+
    '<textarea id="lvNovosSites" rows="4" placeholder="https://www.site-de-leilao-1.com.br/imoveis&#10;https://www.site-de-leilao-2.com.br/busca?categoria=imoveis" style="'+LV_INP+';resize:vertical;font-family:ui-monospace,monospace;font-size:12.5px">'+lvEsc(LV.novosSites)+'</textarea>'+
    '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px">'+
    '<button data-lv="addSite" '+(LV.addRodando?'disabled':'')+' style="'+lvBtn('#d97706','#fff')+'">'+(LV.addRodando?'⏳ Verificando...':'➕ Adicionar sites')+'</button>'+
    '<span style="font-size:12px;color:#78716c">Dica: cole o link da página de <b>imóveis</b> do site (a listagem), não da página inicial.</span></div></div>'+
    (LV.addMsg?'<div style="font-size:12.5px;color:#44403c;margin:10px 0;white-space:pre-line;background:#fafaf9;border:1px solid #f0efed;border-radius:8px;padding:8px 10px">'+lvEsc(LV.addMsg)+'</div>':'')+
    '<div style="border:1px solid #f0efed;border-radius:10px;overflow:hidden;margin-top:12px">';
  (LV.sites||[]).forEach(function(s,i){
    var k=lvLeitorDoSite(s),gen=k==='generico';
    h+='<div style="display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid #f5f5f4;flex-wrap:wrap">'+
      '<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" data-lv-ativo="'+i+'" '+(s.ativo!==false?'checked':'')+'> <b style="font-size:13.5px">'+lvEsc(lvNomeSite(s))+'</b></label>'+
      '<span title="'+(gen?'Leitor automático: tenta achar os imóveis sozinho. Pode trazer menos informação que um leitor próprio.':'Leitor feito para este site')+'" style="font-size:11.5px;padding:2px 8px;border-radius:12px;'+(gen?'background:#ecfccb;color:#3f6212':'background:#dcfce7;color:#15803d')+';font-weight:700">'+(gen?'🤖 leitor automático':'✅ '+lvEsc(LV_LEITORES[k].nome))+'</span>'+
      '<a href="'+lvEsc(s.url)+'" target="_blank" rel="noopener" style="font-size:12px;color:#78716c;flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+lvEsc(s.url)+'</a>'+
      '<button data-lv-rem="'+i+'" style="'+lvBtn('#fff','#b91c1c','1.5px solid #fecaca')+';padding:4px 10px;font-size:12px">Remover</button></div>';
  });
  h+='</div><div style="font-size:12px;color:#78716c;margin-top:8px">A lista é a mesma para todos os usuários do app. 🤖 = leitor automático (aproximado). Se um site vier vazio ou com dados errados, me mande o link que eu crio o leitor próprio dele.</div></div>';
  return h;
}

function lvOpt(k,ops){var f=LV.f;return '<select data-lv-f="'+k+'" style="'+LV_INP+'">'+ops.map(function(o){return '<option value="'+lvEsc(o[0])+'"'+(String(f[k])===String(o[0])?' selected':'')+'>'+lvEsc(o[1])+'</option>';}).join('')+'</select>';}
function lvCampo(rot,html){return '<div><label style="'+LV_LBL+'">'+rot+'</label>'+html+'</div>';}
function lvInp(k,ph,num,list){return '<input data-lv-f="'+k+'" '+(num?'inputmode="decimal" ':'')+(list?'list="'+list+'" ':'')+'value="'+lvEsc(LV.f[k])+'" placeholder="'+lvEsc(ph||'')+'" style="'+LV_INP+'">';}
function lvDupla(k1,k2,p1,p2){return '<div style="display:flex;gap:6px">'+lvInp(k1,p1||'mín',true)+lvInp(k2,p2||'máx',true)+'</div>';}
function lvChk(k,rot,tit){return '<label style="display:flex;gap:6px;align-items:center;cursor:pointer"'+(tit?' title="'+lvEsc(tit)+'"':'')+'><input type="checkbox" data-lv-f="'+k+'" '+(LV.f[k]?'checked':'')+'> '+rot+'</label>';}

function lvHtmlFiltros(todos){
  var f=LV.f,g='display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px';
  // listas para autocompletar
  var cont=function(campo){var m={};todos.forEach(function(it){var v=it[campo];if(v&&(!f.uf||it.uf===f.uf))m[v]=(m[v]||0)+1;});return Object.keys(m).sort(function(a,b){return m[b]-m[a];}).slice(0,200);};
  var dl='<datalist id="lvDlCid">'+cont('cidade').map(function(v){return '<option value="'+lvEsc(v)+'">';}).join('')+'</datalist>'+
         '<datalist id="lvDlBai">'+cont('bairro').map(function(v){return '<option value="'+lvEsc(v)+'">';}).join('')+'</datalist>';
  var chipsTipo=LV_GRUPOS_TIPO.map(function(gr){
    var todosOn=gr[1].every(function(t){return f.tipos.indexOf(t)>=0;});
    return '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">'+
      (gr[0]?'<button data-lv-grupo="'+lvEsc(gr[0])+'" title="Marcar/desmarcar todo o grupo" style="border:none;background:none;font-size:11.5px;font-weight:800;color:'+(todosOn?'#b45309':'#a8a29e')+';cursor:pointer;text-transform:uppercase;padding:0 4px;font-family:inherit">'+gr[0]+':</button>':'')+
      gr[1].map(function(t){var on=f.tipos.indexOf(t)>=0;var n=todos.filter(function(it){return it.tipo===t;}).length;
        return '<button data-lv-tipo="'+lvEsc(t)+'" style="border:1.5px solid '+(on?'#d97706':'#e7e5e4')+';background:'+(on?'#fff7ed':'#fff')+';color:'+(on?'#b45309':'#57534e')+';padding:6px 11px;border-radius:20px;font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit">'+(on?'✓ ':'')+lvEsc(t)+(todos.length?' <span style="opacity:.6;font-weight:600">'+n+'</span>':'')+'</button>';}).join('')+'</div>';
  }).join('');
  var ufs=[['','Todos']].concat(LV_UFS.map(function(u){return [u,u];}));
  var nAt=lvFiltrosAtivos();
  var topo='<div data-lv="filtros" style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;margin-bottom:'+(LV.mostrarFiltros?'12px':'0')+'">'+
    '<div style="font-weight:800;font-size:15px">🔎 Filtros'+(nAt?' <span style="font-size:12px;background:#fff7ed;color:#b45309;padding:2px 8px;border-radius:10px">'+nAt+' ativo'+(nAt>1?'s':'')+'</span>':'')+'</div>'+
    '<span style="font-size:13px;color:#78716c;font-weight:700">'+(LV.mostrarFiltros?'▲ Esconder filtros':'▼ Mostrar filtros')+'</span></div>';
  if(!LV.mostrarFiltros)return '<div style="'+LV_CARD+'">'+topo+'</div>';
  return '<div style="'+LV_CARD+'">'+topo+dl+
    '<div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">'+
      '<div style="flex:1;min-width:220px"><label style="'+LV_LBL+'">Busca livre (procura também na descrição)</label>'+lvInp('q','ex.: parque das flores, urias magalhães (vírgula = um OU outro)')+'</div>'+
      '<div style="min-width:190px"><label style="'+LV_LBL+'">Ordenar por</label>'+lvOpt('ordem',[['data','Data do leilão'],['menor','Menor valor'],['maior','Maior valor'],['desconto','Maior desconto'],['m2','Menor preço por m²'],['area','Maior área']])+'</div>'+
      '<button data-lv="limpar" style="'+lvBtn('#fff','#57534e','1.5px solid #e7e5e4')+'">Limpar filtros'+(nAt?' ('+nAt+')':'')+'</button>'+
    '</div>'+
    '<div style="'+LV_SEC+'">🏷️ Tipo de imóvel <span style="font-weight:600;color:#a8a29e">(nenhum marcado = todos)</span></div>'+
    '<div style="display:flex;flex-direction:column;gap:8px">'+chipsTipo+'</div>'+
    '<div style="'+LV_SEC+'">📍 Localização</div>'+
    '<div style="'+g+'">'+
      lvCampo('Estado',lvOpt('uf',ufs))+
      lvCampo('Cidade',lvInp('cidade','ex.: Goiânia',false,'lvDlCid'))+
      lvCampo('Bairro / setor',lvInp('bairro','ex.: Setor Bueno, Jardim América',false,'lvDlBai'))+
      lvCampo('Quadra',lvInp('quadra','ex.: 39'))+
      lvCampo('Lote',lvInp('lote','ex.: 14'))+
      lvCampo('Condomínio',lvOpt('condominio',[['','Tanto faz'],['sim','Só em condomínio'],['nao','Fora de condomínio']]))+
    '</div>'+
    '<div style="'+LV_SEC+'">📐 Tamanho e características</div>'+
    '<div style="'+g+'">'+
      lvCampo('Área do terreno (m²)',lvDupla('atMin','atMax'))+
      lvCampo('Área construída (m²)',lvDupla('acMin','acMax'))+
      lvCampo('Área rural (hectares)',lvDupla('haMin','haMax'))+
      lvCampo('Quartos (mín.)',lvOpt('quartos',[['','Tanto faz'],['1','1+'],['2','2+'],['3','3+'],['4','4+'],['5','5+']]))+
      lvCampo('Suítes (mín.)',lvOpt('suites',[['','Tanto faz'],['1','1+'],['2','2+'],['3','3+']]))+
      lvCampo('Vagas (mín.)',lvOpt('vagas',[['','Tanto faz'],['1','1+'],['2','2+'],['3','3+'],['4','4+']]))+
    '</div>'+
    '<div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:10px;font-size:13px">'+lvChk('piscina','Com piscina')+'</div>'+
    '<div style="'+LV_SEC+'">🔨 Leilão e pagamento</div>'+
    '<div style="'+g+'">'+
      lvCampo('Valor (R$)',lvDupla('vmin','vmax'))+
      lvCampo('Preço por m² até (R$)',lvInp('m2max','sem limite',true))+
      lvCampo('Desconto mínimo (%)',lvInp('desc','ex.: 30',true))+
      lvCampo('Modalidade',lvOpt('modalidade',[['','Tanto faz'],['Judicial','Judicial'],['Extrajudicial','Extrajudicial (banco)']]))+
      lvCampo('Praça',lvOpt('praca',[['','Tanto faz'],['1','1º leilão'],['2','2º leilão (mais barato)']]))+
      lvCampo('Ocupação',lvOpt('ocupacao',[['','Tanto faz'],['Desocupado','Desocupado'],['Ocupado','Ocupado']]))+
      lvCampo('Dívidas (IPTU/condomínio)',lvOpt('debitos',[['','Tanto faz'],['Quitados com o lance','Quitadas com o lance'],['Arrematante paga','Arrematante paga']]))+
      lvCampo('Leilão a partir de','<input type="date" data-lv-f="de" value="'+lvEsc(f.de)+'" style="'+LV_INP+'">')+
      lvCampo('Leilão até','<input type="date" data-lv-f="ate" value="'+lvEsc(f.ate)+'" style="'+LV_INP+'">')+
    '</div>'+
    '<div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:10px;font-size:13px">'+
      lvChk('fin','Aceita financiamento')+lvChk('fgts','Aceita FGTS')+lvChk('parc','Aceita parcelamento')+
    '</div>'+
    '<div style="display:flex;gap:18px;flex-wrap:wrap;align-items:center;font-size:13px;margin-top:14px;padding-top:12px;border-top:1px solid #f0efed">'+
      lvChk('semInfo','<b>Incluir imóveis sem a informação filtrada</b>','Muitos anúncios não dizem bairro, quartos, ocupação etc. Ligado: eles continuam aparecendo (marcados como "não informado"). Desligado: só aparece quem tem a informação e bate com o filtro.')+
      lvChk('encerrados','Mostrar leilões já passados')+
    '</div></div>';
}

function lvTag(txt,cor,fundo){return '<span style="font-size:11px;font-weight:700;color:'+cor+';background:'+fundo+';padding:2px 8px;border-radius:10px;white-space:nowrap">'+txt+'</span>';}
function lvHtmlCard(it){
  var d=lvDesconto(it),img=it.img?'<img src="'+lvEsc(it.img)+'" loading="lazy" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover" onerror="this.style.display=\'none\'">':'';
  var valores='';
  if(it.valor1!=null&&it.valor2!=null){
    valores='<div style="font-size:12px;color:#78716c'+(it.praca===2?';text-decoration:line-through':'')+'">1º leilão: <b style="color:#1c1917">'+lvMoeda(it.valor1)+'</b>'+(it.data1?' · '+lvFmtData(it.data1):'')+'</div>'+
            '<div style="font-size:12px;color:#78716c">2º leilão: <b style="color:#1c1917">'+lvMoeda(it.valor2)+'</b>'+(it.data2?' · '+lvFmtData(it.data2):'')+'</div>';
  }
  var carac=[];
  if(it.areaTerreno)carac.push('📐 Terreno '+lvFmtN(it.areaTerreno)+' m²');
  if(it.areaConstruida)carac.push('🏗️ Construída '+lvFmtN(it.areaConstruida)+' m²');
  if(it.hectares)carac.push('🌾 '+lvFmtN(it.hectares,2)+' ha');
  if(it.quartos)carac.push('🛏️ '+it.quartos+' quarto'+(it.quartos>1?'s':'')+(it.suites?' ('+it.suites+' suíte'+(it.suites>1?'s':'')+')':''));
  if(it.vagas)carac.push('🚗 '+it.vagas+' vaga'+(it.vagas>1?'s':''));
  if(it.piscina)carac.push('🏊 Piscina');
  if(it.quadra)carac.push('Qd. '+lvEsc(it.quadra)+(it.lote?' Lt. '+lvEsc(it.lote):''));
  var tags=[lvTag(lvEsc(it.tipo),'#b45309','#fff7ed')];
  if(it.condominio)tags.push(lvTag('Condomínio','#6d28d9','#f5f3ff'));
  if(it.modalidade)tags.push(lvTag(it.modalidade,'#57534e','#f5f5f4'));
  if(it.ocupacao)tags.push(lvTag(it.ocupacao,it.ocupacao==='Desocupado'?'#15803d':'#b91c1c',it.ocupacao==='Desocupado'?'#dcfce7':'#fee2e2'));
  if(it.fin)tags.push(lvTag('Financiamento','#1d4ed8','#eff6ff'));
  if(it.fgts)tags.push(lvTag('FGTS','#1d4ed8','#eff6ff'));
  if(it.parc)tags.push(lvTag('Parcela','#1d4ed8','#eff6ff'));
  if(it.debitos)tags.push(lvTag(it.debitos==='Arrematante paga'?'Dívidas: arrematante paga':'Dívidas quitadas no lance',it.debitos==='Arrematante paga'?'#b45309':'#15803d',it.debitos==='Arrematante paga'?'#fef3c7':'#dcfce7'));
  var local=[it.bairro,it.cidade,it.uf].filter(Boolean);
  return '<div style="background:#fff;border:1px solid #e7e5e4;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 1px 2px rgba(0,0,0,.04)">'+
    '<div style="position:relative;height:150px;background:#f5f5f4;display:flex;align-items:center;justify-content:center;font-size:34px;color:#d6d3d1">🏠'+
      '<div style="position:absolute;inset:0">'+img+'</div>'+
      '<span style="position:absolute;top:8px;left:8px;background:rgba(28,25,23,.82);color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:12px">'+lvEsc(it.site)+'</span>'+
      (d!=null&&d>0?'<span style="position:absolute;top:8px;right:8px;background:#16a34a;color:#fff;font-size:11.5px;font-weight:800;padding:3px 8px;border-radius:12px">-'+d+'%</span>':'')+
    '</div>'+
    '<div style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;flex:1">'+
      '<div style="display:flex;gap:5px;flex-wrap:wrap">'+tags.join('')+'</div>'+
      '<div style="font-weight:700;font-size:13.5px;line-height:1.3;color:#1c1917;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden" title="'+lvEsc(it.titulo)+'">'+lvEsc(it.titulo)+'</div>'+
      '<div style="font-size:12.5px;color:#57534e">📍 '+(local.length?lvEsc(local.join(' · ')):'<i style="color:#a8a29e">Local não informado — veja no site</i>')+'</div>'+
      (it.endereco?'<div style="font-size:11.5px;color:#a8a29e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="'+lvEsc(it.endereco)+'">'+lvEsc(it.endereco)+'</div>':'')+
      (carac.length?'<div style="font-size:12px;color:#44403c;display:flex;flex-wrap:wrap;gap:4px 10px">'+carac.map(function(c){return '<span>'+c+'</span>';}).join('')+'</div>':'')+
      '<div style="margin-top:auto;padding-top:6px">'+
        (valores||'<div style="font-size:19px;font-weight:800;color:#1c1917">'+lvMoeda(it.valor)+'</div>'+(it.lanceAtual?'<div style="font-size:11.5px;color:#78716c">Lance atual · inicial '+lvMoeda(it.valor1)+'</div>':''))+
        (it.vista?'<div style="font-size:11.5px;color:#15803d;font-weight:700">À vista: '+lvMoeda(it.vista)+'</div>':'')+
        (it.avaliacao&&!valores?'<div style="font-size:11.5px;color:#78716c">Avaliação: '+lvMoeda(it.avaliacao)+'</div>':'')+
        (it.m2?'<div style="font-size:11.5px;color:#78716c">'+lvMoeda(it.m2)+'/m²</div>':'')+
        (it.porHa?'<div style="font-size:11.5px;color:#78716c">'+lvMoeda(it.porHa)+'/hectare</div>':'')+
        '<div style="font-size:12px;color:#57534e;margin-top:4px">🗓️ '+lvFmtData(it.data)+'</div>'+
      '</div>'+
      '<div style="display:flex;gap:6px;margin-top:6px">'+
        '<a href="'+lvEsc(it.link)+'" target="_blank" rel="noopener" style="flex:1;text-align:center;'+lvBtn('#1c1917','#fff')+';text-decoration:none;padding:8px">Ver no site ↗</a>'+
        (it.edital?'<a href="'+lvEsc(it.edital)+'" target="_blank" rel="noopener" style="'+lvBtn('#fff','#1c1917','1.5px solid #e7e5e4')+';text-decoration:none;padding:8px 10px">Edital</a>':'')+
      '</div>'+
    '</div></div>';
}

// características em texto, para a lista e a planilha
function lvCaracTexto(it){
  var c=[];
  if(it.areaTerreno)c.push('Terreno '+lvFmtN(it.areaTerreno)+' m²');
  if(it.areaConstruida)c.push('Construída '+lvFmtN(it.areaConstruida)+' m²');
  if(it.hectares)c.push(lvFmtN(it.hectares,2)+' ha');
  if(it.quartos)c.push(it.quartos+' quarto'+(it.quartos>1?'s':'')+(it.suites?' ('+it.suites+' suíte'+(it.suites>1?'s':'')+')':''));
  if(it.vagas)c.push(it.vagas+' vaga'+(it.vagas>1?'s':''));
  if(it.piscina)c.push('Piscina');
  if(it.condominio)c.push('Condomínio');
  if(it.quadra)c.push('Qd. '+it.quadra+(it.lote?' Lt. '+it.lote:''));
  return c;
}
function lvCondTexto(it){
  var c=[];
  if(it.modalidade)c.push(it.modalidade);
  if(it.praca)c.push(it.praca+'º leilão');
  if(it.ocupacao)c.push(it.ocupacao);
  if(it.fin)c.push('Financiamento');if(it.fgts)c.push('FGTS');if(it.parc)c.push('Parcelamento');
  if(it.debitos)c.push(it.debitos==='Arrematante paga'?'Dívidas: arrematante paga':'Dívidas quitadas no lance');
  return c;
}
function lvHtmlLinha(it){
  var d=lvDesconto(it),local=[it.bairro,it.cidade,it.uf].filter(Boolean);
  var img=it.img?'<img src="'+lvEsc(it.img)+'" loading="lazy" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover" onerror="this.style.display=\'none\'">':'';
  var car=lvCaracTexto(it),cond=lvCondTexto(it);
  var precoSub=[];
  if(it.valor1!=null&&it.valor2!=null)precoSub.push('1º '+lvMoeda(it.valor1)+' · 2º '+lvMoeda(it.valor2));
  if(it.vista)precoSub.push('À vista '+lvMoeda(it.vista));
  if(it.avaliacao)precoSub.push('Avaliação '+lvMoeda(it.avaliacao));
  if(it.m2)precoSub.push(lvMoeda(it.m2)+'/m²');
  if(it.porHa)precoSub.push(lvMoeda(it.porHa)+'/ha');
  return '<div class="lvLinha" style="background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:10px;display:grid;grid-template-columns:110px 1fr auto;gap:12px;align-items:start">'+
    '<a href="'+lvEsc(it.link)+'" target="_blank" rel="noopener" style="position:relative;display:block;width:110px;height:84px;border-radius:8px;overflow:hidden;background:#f5f5f4;text-align:center;line-height:84px;font-size:26px;text-decoration:none">🏠<span style="position:absolute;inset:0">'+img+'</span></a>'+
    '<div style="min-width:0;display:flex;flex-direction:column;gap:4px">'+
      '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">'+lvTag(lvEsc(it.tipo),'#b45309','#fff7ed')+
        '<span style="font-size:11px;color:#78716c;font-weight:700">'+lvEsc(it.site)+'</span>'+
        (d!=null&&d>0?lvTag('-'+d+'%','#fff','#16a34a'):'')+'</div>'+
      '<a href="'+lvEsc(it.link)+'" target="_blank" rel="noopener" style="font-weight:700;font-size:14px;color:#1c1917;text-decoration:none;line-height:1.3">'+lvEsc(it.titulo)+'</a>'+
      '<div style="font-size:12.5px;color:#57534e">📍 '+(local.length?lvEsc(local.join(' · ')):'<i style="color:#a8a29e">Local não informado</i>')+(it.endereco?' <span style="color:#a8a29e">— '+lvEsc(it.endereco)+'</span>':'')+'</div>'+
      (car.length?'<div style="font-size:12.5px;color:#44403c">📐 '+lvEsc(car.join(' · '))+'</div>':'')+
      (cond.length?'<div style="font-size:12.5px;color:#44403c">🔨 '+lvEsc(cond.join(' · '))+'</div>':'')+
      '<div style="font-size:12px;color:#57534e">🗓️ '+lvFmtData(it.data)+'</div>'+
    '</div>'+
    '<div class="lvLinhaPreco" style="text-align:right;display:flex;flex-direction:column;gap:4px;align-items:flex-end;min-width:150px">'+
      '<div style="font-size:18px;font-weight:800;color:#1c1917;white-space:nowrap">'+lvMoeda(it.valor)+'</div>'+
      (precoSub.length?'<div style="font-size:11.5px;color:#78716c;line-height:1.4">'+precoSub.map(lvEsc).join('<br>')+'</div>':'')+
      '<a href="'+lvEsc(it.link)+'" target="_blank" rel="noopener" style="'+lvBtn('#1c1917','#fff')+';text-decoration:none;padding:7px 12px;margin-top:4px">Ver anúncio ↗</a>'+
      (it.edital?'<a href="'+lvEsc(it.edital)+'" target="_blank" rel="noopener" style="font-size:12px;color:#57534e">Edital ↗</a>':'')+
    '</div></div>';
}
// planilha (CSV que abre no Excel) com a lista filtrada
function lvBaixarPlanilha(){
  var res=lvFiltrar(),sep=';';
  var cab=['Site','Tipo','Título','Bairro','Cidade','UF','Endereço','Valor','1º leilão','2º leilão','Avaliação','Desconto %','R$/m²','Terreno m²','Construída m²','Hectares','Quartos','Suítes','Vagas','Piscina','Condomínio','Quadra','Lote','Modalidade','Praça','Ocupação','Dívidas','Financiamento','FGTS','Parcelamento','Data do leilão','Link'];
  var q=function(v){v=v==null?'':String(v);return /[";\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
  var nb=function(v){return v==null?'':String(v).replace('.',',');};
  var sim=function(v){return v===true?'Sim':'';};
  var linhas=[cab.join(sep)].concat(res.map(function(it){return [it.site,it.tipo,it.titulo,it.bairro,it.cidade,it.uf,it.endereco,nb(it.valor),nb(it.valor1),nb(it.valor2),nb(it.avaliacao),lvDesconto(it),nb(it.m2),nb(it.areaTerreno),nb(it.areaConstruida),nb(it.hectares),it.quartos,it.suites,it.vagas,sim(it.piscina),sim(it.condominio),it.quadra,it.lote,it.modalidade,it.praca?it.praca+'º':'',it.ocupacao,it.debitos,sim(it.fin),sim(it.fgts),sim(it.parc),it.data?lvFmtData(it.data):'',it.link].map(q).join(sep);}));
  var blob=new Blob(['\ufeff'+linhas.join('\r\n')],{type:'text/csv;charset=utf-8'});
  var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='leilao-imoveis-'+new Date().toISOString().slice(0,10)+'.csv';
  document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},1000);
}

var LV_ROTULOS={q:'Busca livre',uf:'Estado',cidade:'Cidade',bairro:'Bairro',quadra:'Quadra',lote:'Lote',condominio:'Condomínio',tipos:'Tipo de imóvel',
  atMin:'Terreno mín.',atMax:'Terreno máx.',acMin:'Construída mín.',acMax:'Construída máx.',haMin:'Hectares mín.',haMax:'Hectares máx.',quartos:'Quartos',suites:'Suítes',vagas:'Vagas',
  piscina:'Piscina',modalidade:'Modalidade',praca:'Praça',vmin:'Valor mín.',vmax:'Valor máx.',de:'Data de',ate:'Data até',desc:'Desconto',fin:'Aceita financiamento',fgts:'Aceita FGTS',
  parc:'Aceita parcelamento',ocupacao:'Ocupação',debitos:'Dívidas',m2max:'Preço por m²'};
// Mostra quais filtros estão zerando o resultado e quantos imóveis apareceriam sem cada um
function lvHtmlDiagnostico(n){
  var f0=LV.f,vaz=lvFiltrosVazios(),ativos=Object.keys(vaz).filter(function(k){if(k==='ordem'||k==='semInfo'||k==='encerrados')return false;var a=f0[k];return Array.isArray(a)?a.length:(a&&a!==vaz[k]);});
  var sug=[];
  ativos.forEach(function(k){var c=JSON.parse(JSON.stringify(f0));c[k]=vaz[k];LV.f=c;var m=lvFiltrar().length;if(m>n)sug.push([k,m]);});
  var semI=null;if(f0.semInfo===false){var c2=JSON.parse(JSON.stringify(f0));c2.semInfo=true;LV.f=c2;semI=lvFiltrar().length;}
  LV.f=f0;
  sug.sort(function(a,b){return b[1]-a[1];});
  var h='<div style="'+LV_CARD+';border-color:#fde68a;background:#fffbeb;color:#78350f;font-size:13.5px">'+
    '<b>'+(n?'Poucos imóveis':'Nenhum imóvel')+' com todos esses filtros juntos.</b> Os sites foram lidos; quem está cortando os resultados são os filtros. Clique para tirar um:'+
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">';
  sug.slice(0,8).forEach(function(s){h+='<button data-lv-tirar="'+s[0]+'" style="'+lvBtn('#fff','#92400e','1.5px solid #fcd34d')+';padding:6px 12px">✕ '+lvEsc(LV_ROTULOS[s[0]]||s[0])+' → '+s[1]+' imóve'+(s[1]===1?'l':'is')+'</button>';});
  if(semI!=null&&semI>n)h+='<button data-lv-tirar="semInfo" style="'+lvBtn('#fff','#92400e','1.5px solid #fcd34d')+';padding:6px 12px">Incluir sem a informação → '+semI+' imóveis</button>';
  h+='</div>';
  // funil: aplica os filtros um a um e mostra onde o número cai
  var c=lvFiltrosVazios();c.semInfo=f0.semInfo;c.encerrados=f0.encerrados;LV.f=c;
  var passos=['<b>'+lvFiltrar().length+'</b> imóveis no total'];
  ativos.forEach(function(k){c[k]=JSON.parse(JSON.stringify(f0[k]));LV.f=JSON.parse(JSON.stringify(c));var m=lvFiltrar().length;passos.push(lvEsc(LV_ROTULOS[k]||k)+': <b style="color:'+(m?'#78350f':'#b91c1c')+'">'+m+'</b>');});
  LV.f=f0;
  h+='<div style="margin-top:10px;font-size:12.5px;line-height:1.7">Onde o número cai: '+passos.join(' → ')+'</div>';
  return h+'<div style="font-size:12px;margin-top:8px;color:#92400e">Lembre: muitos anúncios não dizem se aceitam financiamento, quantos quartos têm etc. Esses filtros cortam bastante.</div></div>';
}

function lvDraw(){
  var root=document.getElementById('lvRoot');if(!root)return;
  // preserva foco/cursor ao redesenhar enquanto o usuário digita
  var ae=document.activeElement,foco=ae&&root.contains(ae)?(ae.getAttribute('data-lv-f')||ae.id||null):null,pos=ae&&ae.selectionStart;
  var extOk=lvExtOk(),ativos=(LV.sites||[]).filter(function(s){return s.ativo!==false;}).length;
  var todos=lvTodos();
  var h='<div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:14px">'+
    '<div><h2 style="margin:0;font-size:21px;color:#1c1917">🏠 Leilão de imóveis</h2>'+
    '<p style="margin:4px 0 0;font-size:13px;color:#78716c">Busca em todos os sites da lista e abre cada imóvel para ler bairro, áreas, quartos, ocupação etc. Os filtros funcionam na hora.</p></div>'+
    '<div style="display:flex;gap:8px;flex-wrap:wrap">'+
      '<button data-lv="buscar" '+(LV.rodando||!extOk?'disabled':'')+' style="'+lvBtn(LV.rodando||!extOk?'#d6d3d1':'#d97706','#fff')+'">'+(LV.rodando?'⏳ Buscando...':'🔎 Buscar em '+ativos+' site'+(ativos===1?'':'s'))+'</button>'+
      '<button data-lv="atualizar" '+(LV.rodando||!extOk?'disabled':'')+' title="Ignora o que foi lido nos últimos 30 minutos" style="'+lvBtn('#fff','#57534e','1.5px solid #e7e5e4')+'">🔄</button>'+
    '</div></div>';
  if(!extOk){
    h+='<div style="'+LV_CARD+';border-color:#fde68a;background:#fffbeb;font-size:13.5px;color:#92400e">'+
      '⚠️ Esta aba precisa da extensão <b>Mais Acessível — Leilões</b> neste Chrome (separada da extensão de vendas).'+
      ' <button data-lv="ext" style="'+lvBtn('#d97706','#fff')+';padding:6px 12px;margin-left:6px">🧩 Instalar extensão Leilões</button>'+
      '<div style="font-size:12px;margin-top:6px">Depois de instalar, recarregue o app (F5).</div></div>';
  }
  h+=lvHtmlSites();
  h+=lvHtmlFiltros(todos);
  h+='<div id="lvStatus" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">'+lvHtmlStatus()+'</div>';
  if(!todos.length){
    h+='<div style="'+LV_CARD+';text-align:center;color:#78716c;padding:34px">'+(LV.rodando?'⏳ Lendo os sites...':'Clique em <b>🔎 Buscar</b> para carregar os imóveis dos sites.')+'</div>';
  } else {
    var res=lvFiltrar(),mostra=res.slice(0,LV.limite);
    var vb=function(v,rot){var on=LV.vista===v;return '<button data-lv-vista="'+v+'" style="border:none;padding:6px 12px;font-weight:700;font-size:12.5px;cursor:pointer;font-family:inherit;background:'+(on?'#1c1917':'#fff')+';color:'+(on?'#fff':'#57534e')+'">'+rot+'</button>';};
    h+='<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">'+
      '<div style="font-size:13.5px;color:#57534e"><b style="color:#1c1917">'+res.length+'</b> de '+todos.length+' imóveis batem com os filtros</div>'+
      '<div style="display:flex;gap:8px;align-items:center">'+
        '<div style="display:flex;border:1.5px solid #e7e5e4;border-radius:8px;overflow:hidden">'+vb('lista','☰ Lista')+vb('cartoes','▦ Cartões')+'</div>'+
        (res.length?'<button data-lv="planilha" style="'+lvBtn('#fff','#15803d','1.5px solid #bbf7d0')+';padding:6px 12px">⬇️ Baixar planilha</button>':'')+
      '</div></div>';
    if(res.length<3)h+=lvHtmlDiagnostico(res.length);
    if(LV.vista==='cartoes')h+='<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px">'+mostra.map(lvHtmlCard).join('')+'</div>';
    else h+='<style>@media(max-width:640px){#lvRoot .lvLinha{grid-template-columns:84px 1fr!important}#lvRoot .lvLinha>a:first-child{width:84px!important;height:70px!important;line-height:70px!important}#lvRoot .lvLinhaPreco{grid-column:1/-1;align-items:stretch!important;text-align:left!important;flex-direction:row!important;flex-wrap:wrap;justify-content:space-between}}</style>'+
      '<div style="display:flex;flex-direction:column;gap:10px">'+mostra.map(lvHtmlLinha).join('')+'</div>';
    if(res.length>mostra.length)h+='<div style="text-align:center;margin-top:16px"><button data-lv="mais" style="'+lvBtn('#fff','#1c1917','1.5px solid #e7e5e4')+'">Mostrar mais ('+(res.length-mostra.length)+')</button></div>';
  }
  root.innerHTML=h;

  root.querySelectorAll('[data-lv]').forEach(function(b){b.onclick=function(){
    var a=b.getAttribute('data-lv');
    if(a==='buscar')lvBuscar(false);
    else if(a==='atualizar')lvBuscar(true);
    else if(a==='sites'){LV.mostrarSites=!LV.mostrarSites;try{localStorage.setItem('ma_leilao_sites_aberto',LV.mostrarSites?'1':'0');}catch(e){}lvDraw();}
    else if(a==='addSite')lvAdicionarSites();
    else if(a==='mais'){LV.limite+=48;lvDraw();}
    else if(a==='planilha')lvBaixarPlanilha();
    else if(a==='filtros'){LV.mostrarFiltros=!LV.mostrarFiltros;try{localStorage.setItem('ma_leilao_filtros_aberto',LV.mostrarFiltros?'1':'0');}catch(e){}lvDraw();}
    else if(a==='ext'){STATE.showExtPanel=true;render();}
    else if(a==='limpar'){var o=LV.f.ordem;LV.f=lvFiltrosVazios();LV.f.ordem=o;lvSalvarFiltros();LV.limite=48;lvDraw();}
  };});
  root.querySelectorAll('[data-lv-tirar]').forEach(function(b){b.onclick=function(){var k=b.getAttribute('data-lv-tirar');
    if(k==='semInfo')LV.f.semInfo=true;else LV.f[k]=lvFiltrosVazios()[k];lvSalvarFiltros();LV.limite=48;lvDraw();};});
  root.querySelectorAll('[data-lv-vista]').forEach(function(b){b.onclick=function(){LV.vista=b.getAttribute('data-lv-vista');try{localStorage.setItem('ma_leilao_vista',LV.vista);}catch(e){}lvDraw();};});
  var inpN=root.querySelector('#lvNovosSites');
  if(inpN){inpN.oninput=function(){LV.novosSites=inpN.value;};inpN.onkeydown=function(e){if(e.key==='Enter'&&(e.ctrlKey||e.metaKey))lvAdicionarSites();};}
  root.querySelectorAll('[data-lv-ativo]').forEach(function(c){c.onchange=function(){LV.sites[+c.getAttribute('data-lv-ativo')].ativo=c.checked;lvSalvarSites();lvDraw();};});
  root.querySelectorAll('[data-lv-rem]').forEach(function(b){b.onclick=function(){
    var i=+b.getAttribute('data-lv-rem'),s=LV.sites[i];
    if(!confirm('Remover '+lvNomeSite(s)+' da lista?'))return;
    LV.sites.splice(i,1);lvSalvarSites();delete LV.coleta[lvHost(s.url)];lvDraw();};});
  root.querySelectorAll('[data-lv-tipo]').forEach(function(b){b.onclick=function(){
    var t=b.getAttribute('data-lv-tipo'),i=LV.f.tipos.indexOf(t);if(i>=0)LV.f.tipos.splice(i,1);else LV.f.tipos.push(t);
    lvSalvarFiltros();LV.limite=48;lvDraw();};});
  root.querySelectorAll('[data-lv-grupo]').forEach(function(b){b.onclick=function(){
    var gr=LV_GRUPOS_TIPO.filter(function(g){return g[0]===b.getAttribute('data-lv-grupo');})[0];if(!gr)return;
    var todosOn=gr[1].every(function(t){return LV.f.tipos.indexOf(t)>=0;});
    LV.f.tipos=LV.f.tipos.filter(function(t){return gr[1].indexOf(t)<0;});if(!todosOn)LV.f.tipos=LV.f.tipos.concat(gr[1]);
    lvSalvarFiltros();LV.limite=48;lvDraw();};});
  var tmr=null;
  root.querySelectorAll('[data-lv-f]').forEach(function(el){
    var k=el.getAttribute('data-lv-f');
    var aplica=function(){LV.f[k]=el.type==='checkbox'?el.checked:el.value;lvSalvarFiltros();LV.limite=48;lvDraw();};
    if(el.tagName==='SELECT'||el.type==='checkbox'||el.type==='date')el.onchange=aplica;
    else el.oninput=function(){clearTimeout(tmr);tmr=setTimeout(aplica,400);};
  });
  if(foco){var el=root.querySelector('[data-lv-f="'+foco+'"]')||document.getElementById(foco);if(el){el.focus();try{if(pos!=null)el.setSelectionRange(pos,pos);}catch(e){}}}
}

