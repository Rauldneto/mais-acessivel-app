// Contador e FREIO de acessos ao Sicoob (Raul, 15/12/2026).
// Todo pedido ao Sicoob passa pela ponte, então é aqui que se conta e se freia — vale para qualquer rotina do app.
//  - conta LOGINS (auth.sicoob.com.br) e CONSULTAS (api.sicoob.com.br) por dia, por hora e por app do Sicoob;
//  - FREIA (não repassa ao Sicoob) quando um app passa do limite, devolvendo 429 "Freio da ponte" ao Worker;
//  - guarda os números em /var/lib/ponte-sicoob/contador.json (30 dias) — sobrevive a reinício.
// Limites por app (mudam pelo systemd: Environment=FREIO_LOGIN_HORA=... etc.):
'use strict';
const fs = require('fs');
const path = require('path');

const LIM = {
  loginHora: Number(process.env.FREIO_LOGIN_HORA || 30),      // logins por app em 60 min
  login5min: Number(process.env.FREIO_LOGIN_5MIN || 8),       // logins por app em 5 min (rajada)
  consultaHora: Number(process.env.FREIO_CONSULTA_HORA || 900), // consultas por app em 60 min
  pausaMin: Number(process.env.FREIO_PAUSA_MIN || 15),        // depois de frear, segura o app por N min
};
const APPS = { '2e3ad77c': 'Integração Bling (PIX/boletos)', '072eaf06': 'Baixa Contas a Pagar (extrato/DDA)' };
const DIR = process.env.STATE_DIRECTORY || process.env.PONTE_ESTADO || '/var/lib/ponte-sicoob';
const ARQ = path.join(DIR, 'contador.json');

let E = { dias: {}, freios: [] };
try { E = JSON.parse(fs.readFileSync(ARQ, 'utf8')) || E; } catch (e) {}
E.dias = E.dias || {}; E.freios = E.freios || [];
const janela = {};   // app → { logins:[ms], consultas:[ms], pausaAte }

function hojeBR(ms) { return new Date((ms || Date.now()) - 3 * 3600e3).toISOString().slice(0, 10); }
function horaBR(ms) { return new Date((ms || Date.now()) - 3 * 3600e3).getUTCHours(); }
function nomeApp(cid) { const k = String(cid || '').slice(0, 8); return APPS[k] || (k ? 'app ' + k : 'sem app'); }

// classifica o pedido que o Worker mandou: { tipo: 'login'|'consulta', app, rota }
function classificar(b) {
  let u; try { u = new URL(b.url); } catch (e) { return null; }
  if (u.hostname === 'auth.sicoob.com.br') {
    const m = String(b.corpo || '').match(/(?:^|&)client_id=([^&]+)/);
    return { tipo: 'login', app: nomeApp(m && decodeURIComponent(m[1])), rota: 'login' };
  }
  const h = b.headers || {};
  const cid = h.client_id || h['client-id'] || h.Client_id || h['Client-Id'] || '';
  const p = u.pathname;
  const rota = /^\/pix\//.test(p) ? 'pix' : /^\/cobranca-bancaria\//.test(p) ? 'boletos' : /^\/conta-corrente\//.test(p) ? 'extrato' : /^\/pagamentos\//.test(p) ? 'pagamentos/DDA' : 'outro';
  return { tipo: 'consulta', app: nomeApp(cid), rota };
}

function limpar(arr, ms) { const lim = Date.now() - ms; while (arr.length && arr[0] < lim) arr.shift(); }

// Devolve null (pode seguir) ou o texto do freio
function antes(b) {
  const c = classificar(b); if (!c) return null;
  const agora = Date.now();
  const j = janela[c.app] = janela[c.app] || { logins: [], consultas: [], pausaAte: 0 };
  limpar(j.logins, 3600e3); limpar(j.consultas, 3600e3);
  let motivo = '';
  if (j.pausaAte > agora) motivo = 'app em pausa até ' + new Date(j.pausaAte - 3 * 3600e3).toISOString().slice(11, 16);
  else if (c.tipo === 'login') {
    const em5 = j.logins.filter(t => t > agora - 300e3).length;
    if (j.logins.length >= LIM.loginHora) motivo = LIM.loginHora + ' logins na última hora';
    else if (em5 >= LIM.login5min) motivo = LIM.login5min + ' logins em 5 min';
  } else if (j.consultas.length >= LIM.consultaHora) motivo = LIM.consultaHora + ' consultas na última hora';
  const d = E.dias[hojeBR()] = E.dias[hojeBR()] || {};
  const a = d[c.app] = d[c.app] || { logins: 0, consultas: 0, freados: 0, horas: {}, rotas: {} };
  if (motivo) {
    if (j.pausaAte <= agora) {   // primeiro freio: segura o app por pausaMin e registra
      j.pausaAte = agora + LIM.pausaMin * 60e3;
      E.freios.push({ em: agora, app: c.app, motivo });
      E.freios = E.freios.slice(-50);
      console.log(JSON.stringify({ ponte: 'FREIO acionado', app: c.app, motivo, pausaMin: LIM.pausaMin }));
    }
    a.freados++;
    return 'Freio da ponte: ' + c.app + ' — ' + motivo + '. Pausado por ' + LIM.pausaMin + ' min para o Sicoob não bloquear.';
  }
  (c.tipo === 'login' ? j.logins : j.consultas).push(agora);
  if (c.tipo === 'login') a.logins++; else a.consultas++;
  const hr = String(horaBR()); a.horas[hr] = a.horas[hr] || { l: 0, c: 0 }; a.horas[hr][c.tipo === 'login' ? 'l' : 'c']++;
  a.rotas[c.rota] = (a.rotas[c.rota] || 0) + 1;
  return null;
}

function resumo() {
  const hoje = hojeBR(), agora = Date.now();
  const ultHora = {};
  for (const [app, j] of Object.entries(janela)) {
    limpar(j.logins, 3600e3); limpar(j.consultas, 3600e3);
    ultHora[app] = { logins: j.logins.length, consultas: j.consultas.length, pausado: j.pausaAte > agora ? j.pausaAte : 0 };
  }
  const dias = Object.keys(E.dias).sort().slice(-7).reverse().map(d => {
    const apps = E.dias[d], tot = { logins: 0, consultas: 0, freados: 0 };
    for (const a of Object.values(apps)) { tot.logins += a.logins; tot.consultas += a.consultas; tot.freados += a.freados; }
    return { dia: d, total: tot, apps };
  });
  return { hoje, limites: LIM, ultimaHora: ultHora, dias, freios: E.freios.slice(-10).reverse() };
}

function gravar() {
  const lim = hojeBR(Date.now() - 30 * 86400e3);
  for (const d of Object.keys(E.dias)) if (d < lim) delete E.dias[d];
  try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(ARQ + '.tmp', JSON.stringify(E)); fs.renameSync(ARQ + '.tmp', ARQ); } catch (e) {}
}
setInterval(gravar, 60e3).unref();
process.on('SIGTERM', () => { gravar(); process.exit(0); });

module.exports = { antes, resumo, classificar, _lim: LIM };
