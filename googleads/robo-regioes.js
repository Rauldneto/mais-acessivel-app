/**
 * Robô do Google Ads — Mais Acessível
 * Roda 1x por dia dentro do Google Ads (Ferramentas › Ações em massa › Scripts).
 * Exporta para a planilha "Mais Acessível · Robô Google Ads":
 *   geo   → dia a dia, por estado e cidade: buscas (impressões), cliques, gasto, conversões
 *   alvos → filtro atual de cada campanha: locais incluídos/excluídos e ajuste de lance
 *   meta  → data da última atualização e orçamento diário das campanhas
 * O app (Lead › Google Ads › Regiões) lê essa planilha e filtra pelo período escolhido.
 * O robô só LÊ a conta. Ele não muda lances, orçamentos nem locais.
 */
var NOME_PLANILHA = 'Mais Acessível · Robô Google Ads';
var DIAS = 180;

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
