/**
 * Robô do Google Ads — Mais Acessível
 * Roda 1x por dia dentro do Google Ads (Ferramentas › Ações em massa › Scripts).
 * Exporta para a planilha "Mais Acessível · Robô Google Ads":
 *   geo   → dia a dia, por estado e cidade: buscas (impressões), cliques, gasto, conversões
 *   alvos → filtro atual de cada campanha: locais incluídos/excluídos e ajuste de lance
 *   meta  → data da última atualização e orçamento diário das campanhas
 * O app (Lead › Google Ads › Regiões) lê essa planilha e filtra pelo período escolhido.
 *   resumo/alertas/termos → números de ontem x média de 7 dias, alertas e termos que gastam sem converter
 *   execucoes → mudanças aplicadas pelo robô
 *   dia   → dia a dia por campanha (~14 meses): gasto, impressões, cliques, conversões (Visão geral: mês x mês anterior x ano anterior)
 *   acoes → conversões por mês e por ação de conversão (mostra o que o Google está contando como "conversão")
 * Mudanças: o robô só aplica o que estiver em googleads/aprovadas.json com status "aprovada"
 * (gravado pelo Claude depois que o Raul aprovou na conversa). Cada id é aplicado uma única vez.
 * Pode rodar de hora em hora: a coleta é leve e as aprovações entram em até 1 hora.
 */
var NOME_PLANILHA = 'Mais Acessível · Robô Google Ads';
var DIAS = 90;

var UF = {
  'acre':'AC','alagoas':'AL','amapa':'AP','amazonas':'AM','bahia':'BA','ceara':'CE','federal district':'DF','distrito federal':'DF',
  'espirito santo':'ES','goias':'GO','maranhao':'MA','mato grosso':'MT','mato grosso do sul':'MS','minas gerais':'MG','para':'PA',
  'paraiba':'PB','parana':'PR','pernambuco':'PE','piaui':'PI','rio de janeiro':'RJ','rio grande do norte':'RN','rio grande do sul':'RS',
  'rondonia':'RO','roraima':'RR','santa catarina':'SC','sao paulo':'SP','sergipe':'SE','tocantins':'TO'
};
function semAcento(s){ return String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/^state of /,'').trim(); }
function ufDe(nomeEstado){ return UF[semAcento(nomeEstado)] || ''; }

function main() {
  var tz = AdsApp.currentAccount().getTimeZone();
  var hoje = new Date();
  var ate = Utilities.formatDate(new Date(hoje.getTime() - 864e5), tz, 'yyyy-MM-dd');
  var de = Utilities.formatDate(new Date(hoje.getTime() - DIAS * 864e5), tz, 'yyyy-MM-dd');

  // 1) Métricas por dia, estado e cidade (local de presença do usuário)
  var linhas = [], geos = {};
  var q = 'SELECT segments.date, campaign.name, segments.geo_target_region, segments.geo_target_city, ' +
          'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions ' +
          'FROM geographic_view ' +
          "WHERE geographic_view.location_type = 'LOCATION_OF_PRESENCE' " +
          "AND segments.date BETWEEN '" + de + "' AND '" + ate + "' AND metrics.impressions > 0";
  var it = AdsApp.search(q);
  while (it.hasNext()) {
    var r = it.next(), s = r.segments || {}, m = r.metrics || {};
    var reg = s.geoTargetRegion || '', cid = s.geoTargetCity || '';
    if (reg) geos[reg] = 1; if (cid) geos[cid] = 1;
    linhas.push([s.date, r.campaign.name, reg, cid, Number(m.impressions || 0), Number(m.clicks || 0),
                 Number(m.costMicros || 0) / 1e6, Number(m.conversions || 0)]);
  }

  // 2) Filtro atual: locais incluídos e excluídos por campanha
  var alvos = [];
  var q2 = 'SELECT campaign.name, campaign.status, campaign_criterion.location.geo_target_constant, ' +
           'campaign_criterion.negative, campaign_criterion.bid_modifier FROM campaign_criterion ' +
           "WHERE campaign_criterion.type = 'LOCATION' AND campaign.status != 'REMOVED'";
  var it2 = AdsApp.search(q2);
  while (it2.hasNext()) {
    var c = it2.next(), cc = c.campaignCriterion || {};
    var g = cc.location && cc.location.geoTargetConstant; if (!g) continue;
    geos[g] = 1;
    alvos.push([c.campaign.name, c.campaign.status, g, cc.negative ? 'excluído' : 'incluído',
                cc.bidModifier ? Math.round((cc.bidModifier - 1) * 100) : 0]);
  }

  // 3) Nomes dos locais
  var nomes = {}, lista = Object.keys(geos);
  for (var i = 0; i < lista.length; i += 200) {
    var pedaco = lista.slice(i, i + 200).map(function (x) { return "'" + x + "'"; }).join(',');
    var it3 = AdsApp.search('SELECT geo_target_constant.resource_name, geo_target_constant.name, geo_target_constant.canonical_name, ' +
                            'geo_target_constant.target_type FROM geo_target_constant WHERE geo_target_constant.resource_name IN (' + pedaco + ')');
    while (it3.hasNext()) { var gt = it3.next().geoTargetConstant; nomes[gt.resourceName] = gt; }
  }
  function nome(rn) { return nomes[rn] ? nomes[rn].name : ''; }
  function ufDoLocal(rn) {
    var g = nomes[rn]; if (!g) return '';
    if (g.targetType === 'State' || g.targetType === 'Federal District') return ufDe(g.name);
    var partes = String(g.canonicalName || '').split(',');
    for (var k = 1; k < partes.length; k++) { var u = ufDe(partes[k]); if (u) return u; }
    return '';
  }

  var geo = [['data', 'campanha', 'uf', 'estado', 'cidade', 'buscas', 'cliques', 'gasto', 'conversoes']];
  linhas.forEach(function (l) {
    geo.push([l[0], l[1], ufDoLocal(l[2]) || ufDoLocal(l[3]), nome(l[2]), nome(l[3]), l[4], l[5], Math.round(l[6] * 100) / 100, l[7]]);
  });
  var alv = [['campanha', 'status', 'local', 'tipo_local', 'uf', 'situacao', 'ajuste_lance_pct']];
  alvos.forEach(function (a) {
    var g = nomes[a[2]] || {};
    alv.push([a[0], a[1], g.name || a[2], g.targetType || '', ufDoLocal(a[2]), a[3], a[4]]);
  });

  // 4) Orçamento diário das campanhas ativas
  var meta = [['chave', 'valor'], ['atualizado', Utilities.formatDate(hoje, tz, "yyyy-MM-dd'T'HH:mm:ss")], ['de', de], ['ate', ate]];
  var it4 = AdsApp.search("SELECT campaign.name, campaign.status, campaign_budget.amount_micros FROM campaign WHERE campaign.status = 'ENABLED'");
  var totalOrc = 0;
  while (it4.hasNext()) {
    var cp = it4.next(), v = Number(cp.campaignBudget.amountMicros || 0) / 1e6;
    totalOrc += v; meta.push(['orcamento:' + cp.campaign.name, v]);
  }
  meta.push(['orcamento_total', totalOrc]);

  // 5) Grava na planilha (cria na primeira vez, com link de leitura para o app)
  var arqs = DriveApp.getFilesByName(NOME_PLANILHA), ss;
  if (arqs.hasNext()) ss = SpreadsheetApp.open(arqs.next());
  else {
    ss = SpreadsheetApp.create(NOME_PLANILHA);
    DriveApp.getFileById(ss.getId()).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }
  grava(ss, 'geo', geo); grava(ss, 'alvos', alv); grava(ss, 'meta', meta);
  gravaResumo(ss, tz);
  try { gravaHistorico(ss, tz); } catch (e) { Logger.log('Histórico (dia/acoes) falhou: ' + e); }
  aplicaAprovadas(ss, tz);
  Logger.log('Planilha: ' + ss.getUrl());
  Logger.log('ID para colar no app: ' + ss.getId());
  Logger.log('Linhas geo: ' + (geo.length - 1) + ' · alvos: ' + (alv.length - 1));
}
function grava(ss, nomeAba, dados) {
  var sh = ss.getSheetByName(nomeAba) || ss.insertSheet(nomeAba);
  sh.clearContents();
  if (dados.length) sh.getRange(1, 1, dados.length, dados[0].length).setValues(dados);
  var p = ss.getSheetByName('Página1') || ss.getSheetByName('Sheet1');
  if (p && ss.getSheets().length > 1) ss.deleteSheet(p);
}

// ---------------- Resumo diário, alertas e termos ----------------
function linhasCampanhas(onde) {
  var out = {}, it = AdsApp.search('SELECT campaign.name, campaign.status, metrics.cost_micros, metrics.clicks, metrics.impressions, ' +
    'metrics.conversions FROM campaign WHERE ' + onde + " AND campaign.status != 'REMOVED'");
  while (it.hasNext()) { var r = it.next(), m = r.metrics || {}, n = r.campaign.name;
    var o = out[n] || (out[n] = { nome: n, status: r.campaign.status, gasto: 0, cliques: 0, impr: 0, conv: 0 });
    o.gasto += Number(m.costMicros || 0) / 1e6; o.cliques += Number(m.clicks || 0); o.impr += Number(m.impressions || 0); o.conv += Number(m.conversions || 0); }
  return out;
}
function soma(obj) { var t = { gasto: 0, cliques: 0, impr: 0, conv: 0 }; Object.keys(obj).forEach(function (k) { var o = obj[k]; t.gasto += o.gasto; t.cliques += o.cliques; t.impr += o.impr; t.conv += o.conv; }); return t; }
function r2(v) { return Math.round(v * 100) / 100; }
function gravaResumo(ss, tz) {
  var hoje = new Date(), d = function (n) { return Utilities.formatDate(new Date(hoje.getTime() - n * 864e5), tz, 'yyyy-MM-dd'); };
  var ontem = linhasCampanhas("segments.date = '" + d(1) + "'"), sete = linhasCampanhas("segments.date BETWEEN '" + d(8) + "' AND '" + d(2) + "'");
  var o = soma(ontem), s7 = soma(sete), m = { gasto: s7.gasto / 7, cliques: s7.cliques / 7, impr: s7.impr / 7, conv: s7.conv / 7 };
  var cpa = o.conv ? o.gasto / o.conv : null, cpaM = s7.conv ? s7.gasto / s7.conv : null, cpc = o.cliques ? o.gasto / o.cliques : null, cpcM = s7.cliques ? s7.gasto / s7.cliques : null;
  var res = [['chave', 'valor'], ['gerado', Utilities.formatDate(hoje, tz, "yyyy-MM-dd'T'HH:mm")], ['ref', d(1)],
    ['gasto', r2(o.gasto)], ['conv', r2(o.conv)], ['cliques', o.cliques], ['impr', o.impr], ['cpc', cpc == null ? '' : r2(cpc)], ['cpa', cpa == null ? '' : r2(cpa)],
    ['m7_gasto', r2(m.gasto)], ['m7_conv', r2(m.conv)], ['m7_cliques', r2(m.cliques)], ['m7_impr', r2(m.impr)], ['m7_cpc', cpcM == null ? '' : r2(cpcM)], ['m7_cpa', cpaM == null ? '' : r2(cpaM)]];
  // Hoje até agora x mesmas horas na média dos 7 dias (para o vigia acompanhar durante o dia) e últimos 3 dias x 7 anteriores (tendência)
  try {
    var H = Number(Utilities.formatDate(hoje, tz, 'H')), hj = soma(linhasCampanhas("segments.date = '" + d(0) + "' AND segments.hour < " + H)),
        h7 = soma(linhasCampanhas("segments.date BETWEEN '" + d(7) + "' AND '" + d(1) + "' AND segments.hour < " + H));
    res.push(['hoje_ate_hora', H], ['hoje_gasto', r2(hj.gasto)], ['hoje_conv', r2(hj.conv)], ['hoje_cliques', hj.cliques], ['hoje_impr', hj.impr],
      ['hoje_cpc', hj.cliques ? r2(hj.gasto / hj.cliques) : ''], ['h7_gasto', r2(h7.gasto / 7)], ['h7_conv', r2(h7.conv / 7)], ['h7_cliques', r2(h7.cliques / 7)],
      ['h7_impr', r2(h7.impr / 7)], ['h7_cpc', h7.cliques ? r2(h7.gasto / h7.cliques) : '']);
    var u3 = soma(linhasCampanhas("segments.date BETWEEN '" + d(3) + "' AND '" + d(1) + "'")), a7 = soma(linhasCampanhas("segments.date BETWEEN '" + d(10) + "' AND '" + d(4) + "'"));
    res.push(['u3_gasto', r2(u3.gasto / 3)], ['u3_conv', r2(u3.conv / 3)], ['u3_cliques', r2(u3.cliques / 3)], ['u3_cpc', u3.cliques ? r2(u3.gasto / u3.cliques) : ''], ['u3_cpa', u3.conv ? r2(u3.gasto / u3.conv) : ''],
      ['a7_gasto', r2(a7.gasto / 7)], ['a7_conv', r2(a7.conv / 7)], ['a7_cliques', r2(a7.cliques / 7)], ['a7_cpc', a7.cliques ? r2(a7.gasto / a7.cliques) : ''], ['a7_cpa', a7.conv ? r2(a7.gasto / a7.conv) : '']);
  } catch (e) { Logger.log('Hoje/tendência falhou: ' + e); }
  Object.keys(ontem).forEach(function (k) { var c = ontem[k]; res.push(['campanha:' + c.nome, c.status + ' | gasto ' + r2(c.gasto) + ' | conv ' + r2(c.conv) + ' | cliques ' + c.cliques]); });
  // orçamento e status das ativas
  var orc = {}, it = AdsApp.search("SELECT campaign.name, campaign_budget.amount_micros FROM campaign WHERE campaign.status = 'ENABLED'");
  while (it.hasNext()) { var r = it.next(); orc[r.campaign.name] = Number(r.campaignBudget.amountMicros || 0) / 1e6; }
  var alertas = [['nivel', 'texto']];
  Object.keys(orc).forEach(function (n) {
    var c = ontem[n];
    if (!c || c.impr === 0) alertas.push(['crítica', 'Campanha ativa sem nenhuma impressão ontem: ' + n]);
    else if (orc[n] && c.gasto < orc[n] * 0.5) alertas.push(['alta', n + ' gastou só R$ ' + r2(c.gasto) + ' de R$ ' + orc[n] + ' de orçamento ontem']);
  });
  if (cpc && cpcM && cpc > cpcM * 1.3) alertas.push(['alta', 'CPC de ontem R$ ' + r2(cpc) + ' está ' + Math.round((cpc / cpcM - 1) * 100) + '% acima da média de 7 dias (R$ ' + r2(cpcM) + ')']);
  if (cpa && cpaM && cpa > cpaM * 1.3 && o.conv >= 2) alertas.push(['alta', 'Custo por conversão de ontem R$ ' + r2(cpa) + ' está ' + Math.round((cpa / cpaM - 1) * 100) + '% acima da média (R$ ' + r2(cpaM) + ')']);
  if (m.conv >= 2 && o.conv < m.conv * 0.5) alertas.push(['alta', 'Conversões de ontem (' + r2(o.conv) + ') caíram mais de 50% frente à média de 7 dias (' + r2(m.conv) + ')']);
  var rep = AdsApp.search("SELECT campaign.name, ad_group.name, ad_group_ad.ad.id FROM ad_group_ad WHERE ad_group_ad.status = 'ENABLED' AND campaign.status = 'ENABLED' AND ad_group_ad.policy_summary.approval_status = 'DISAPPROVED'");
  while (rep.hasNext()) { var a = rep.next(); alertas.push(['crítica', 'Anúncio reprovado em ' + a.campaign.name + ' › ' + a.adGroup.name]); }
  var termos = [['termo', 'campanha', 'cliques', 'gasto', 'conversoes']];
  var tq = AdsApp.search("SELECT search_term_view.search_term, campaign.name, metrics.clicks, metrics.cost_micros, metrics.conversions FROM search_term_view " +
    "WHERE segments.date BETWEEN '" + d(7) + "' AND '" + d(1) + "' AND metrics.cost_micros > 0 ORDER BY metrics.cost_micros DESC LIMIT 60");
  while (tq.hasNext()) { var t = tq.next(), mt = t.metrics || {}; if (Number(mt.conversions || 0) > 0) continue;
    termos.push([t.searchTermView.searchTerm, t.campaign.name, Number(mt.clicks || 0), r2(Number(mt.costMicros || 0) / 1e6), 0]); if (termos.length > 16) break; }
  grava(ss, 'resumo', res); grava(ss, 'alertas', alertas); grava(ss, 'termos', termos);
}

// ---------------- Histórico para a Visão geral do app ----------------
var DIAS_HIST = 430; // cobre o mês atual, o anterior e o mesmo mês do ano passado
function gravaHistorico(ss, tz) {
  var hoje = new Date(), d = function (n) { return Utilities.formatDate(new Date(hoje.getTime() - n * 864e5), tz, 'yyyy-MM-dd'); };
  var periodo = "segments.date BETWEEN '" + d(DIAS_HIST) + "' AND '" + d(1) + "'";
  var dia = [['data', 'campanha', 'canal', 'gasto', 'impr', 'cliques', 'conv']];
  var it = AdsApp.search('SELECT segments.date, campaign.name, campaign.advertising_channel_type, metrics.cost_micros, metrics.impressions, ' +
    'metrics.clicks, metrics.conversions FROM campaign WHERE ' + periodo + ' AND metrics.impressions > 0');
  while (it.hasNext()) { var r = it.next(), m = r.metrics || {};
    dia.push([r.segments.date, r.campaign.name, r.campaign.advertisingChannelType, r2(Number(m.costMicros || 0) / 1e6), Number(m.impressions || 0), Number(m.clicks || 0), r2(Number(m.conversions || 0))]); }
  var ac = {}, it2 = AdsApp.search('SELECT segments.month, segments.conversion_action_name, metrics.conversions, metrics.all_conversions FROM campaign WHERE ' +
    periodo + ' AND metrics.all_conversions > 0');
  while (it2.hasNext()) { var x = it2.next(), k = x.segments.month + '|' + x.segments.conversionActionName, mm = x.metrics || {};
    var o = ac[k] || (ac[k] = { mes: x.segments.month, acao: x.segments.conversionActionName, conv: 0, todas: 0 });
    o.conv += Number(mm.conversions || 0); o.todas += Number(mm.allConversions || 0); }
  var acoes = [['mes', 'acao', 'conv', 'todas']];
  Object.keys(ac).sort().forEach(function (k) { var o = ac[k]; acoes.push([o.mes, o.acao, r2(o.conv), r2(o.todas)]); });
  grava(ss, 'dia', dia); grava(ss, 'acoes', acoes);
}

// ---------------- Aplicar mudanças aprovadas ----------------
var URL_APROVADAS = 'https://rauldneto.github.io/mais-acessivel-app/googleads/aprovadas.json';
var URL_PEDIDOS = 'https://maisacessivel-1d0ad-default-rtdb.firebaseio.com/leadsOnline/googleAds/pedidos.json';
function aplicaAprovadas(ss, tz) {
  var lista = [];
  try { lista = JSON.parse(UrlFetchApp.fetch(URL_APROVADAS + '?t=' + Date.now(), { muteHttpExceptions: true }).getContentText()).acoes || []; }
  catch (e) { Logger.log('Sem aprovadas.json: ' + e); }
  // pedidos marcados pelo Raul no app (Lead › Google Ads › Regiões › Aplicar marcadas)
  try { var ped = JSON.parse(UrlFetchApp.fetch(URL_PEDIDOS, { muteHttpExceptions: true }).getContentText()) || {};
        Object.keys(ped).forEach(function (k) { if (ped[k] && ped[k].acao) lista.push(ped[k]); }); }
  catch (e) { Logger.log('Sem pedidos do app: ' + e); }
  var sh = ss.getSheetByName('execucoes') || ss.insertSheet('execucoes');
  if (sh.getLastRow() === 0) sh.appendRow(['id', 'quando', 'resultado', 'detalhe']);
  var feitos = {}; if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { feitos[r[0]] = 1; });
  lista.forEach(function (a) {
    if (a.status !== 'aprovada' || feitos[a.id]) return;
    var res = 'ok', det = '';
    try { det = executa(a.acao || {}); } catch (e) { res = 'erro'; det = String(e && e.message || e); }
    sh.appendRow([a.id, Utilities.formatDate(new Date(), tz, "yyyy-MM-dd'T'HH:mm"), res, det]);
    Logger.log(a.id + ': ' + res + ' ' + det);
  });
}
function campanha(nome) {
  var cond = "campaign.name = '" + String(nome).replace(/'/g, "\\'") + "'";
  var it = AdsApp.campaigns().withCondition(cond).get();
  if (it.hasNext()) return it.next();
  // Performance Max não aparece em AdsApp.campaigns(): procurar também lá (só pausar/ativar/orçamento)
  it = AdsApp.performanceMaxCampaigns().withCondition(cond).get();
  if (it.hasNext()) return it.next();
  throw new Error('campanha não encontrada: ' + nome);
}
function semAc(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim(); }
function executa(ac) {
  var c = campanha(ac.campanha);
  if (ac.tipo === 'negativa') {
    var t = String(ac.texto || '').trim(); if (!t) throw new Error('texto vazio');
    var kw = ac.correspondencia === 'exata' ? '[' + t + ']' : ac.correspondencia === 'ampla' ? t : '"' + t + '"';
    c.createNegativeKeyword(kw); return 'negativa ' + kw + ' em ' + ac.campanha;
  }
  if (ac.tipo === 'lance_local') {
    var it = c.targeting().targetedLocations().get(), n = 0, antes = null;
    while (it.hasNext()) { var l = it.next(); if (semAc(l.getName()) === semAc(ac.local)) { if (antes === null) antes = l.getBidModifier(); l.setBidModifier(1 + Number(ac.ajuste_pct) / 100); n++; } }
    if (!n) throw new Error('local não está no filtro: ' + ac.local);
    return ac.local + ': ' + Math.round((antes - 1) * 100) + '% → ' + ac.ajuste_pct + '%' + (n > 1 ? ' (' + n + ' locais com esse nome)' : '');
  }
  if (ac.tipo === 'adicionar_local') {
    var b = c.addLocation(Number(ac.geo_id), 1 + Number(ac.ajuste_pct || 0) / 100);
    if (!b.isSuccessful()) throw new Error('não consegui incluir o local ' + ac.geo_id); return 'local ' + ac.geo_id + ' incluído';
  }
  if (ac.tipo === 'pausar_campanha') { c.pause(); return 'pausada'; }
  if (ac.tipo === 'ativar_campanha') { c.enable(); return 'ativada'; }
  if (ac.tipo === 'orcamento') { var orc = c.getBudget(), ant = orc.getAmount(); orc.setAmount(Number(ac.valor)); return 'orçamento R$ ' + ant + ' → R$ ' + ac.valor; }
  throw new Error('tipo de ação desconhecido: ' + ac.tipo);
}
