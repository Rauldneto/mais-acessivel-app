// Monitor do site maisacessivel.com.br — roda no GitHub Actions (.github/workflows/monitor-site.yml)
//   node site/monitor.mjs status     → a cada 10 min: o site está no ar? avisa no celular se cair e quando voltar
//   node site/monitor.mjs qualidade  → 1x por dia: PageSpeed, SEO da página, imagens pesadas, links quebrados, SSL
// Grava em Firebase leadsOnline/site/... e a aba Lead › Site do app lê de lá.
// Avisos: push do próprio app (Worker bling /push/chat) para os usuários em leadsOnline/site/config/avisar (padrão: raul).
import tls from 'node:tls';

const SITE = 'https://maisacessivel.com.br/';
const HOST = 'maisacessivel.com.br';
const FB = 'https://maisacessivel-1d0ad-default-rtdb.firebaseio.com';
const P = FB + '/leadsOnline/site';
const UA = 'Mozilla/5.0 (compatible; MaisAcessivelMonitor/1.0; +https://rauldneto.github.io/mais-acessivel-app/)';
const modo = process.argv[2] || 'status';

const agora = new Date();
const brt = new Date(agora.getTime() - 3 * 3600e3); // horário de Brasília (sem horário de verão)
const dia = brt.toISOString().slice(0, 10);
const hhmm = brt.toISOString().slice(11, 16).replace(':', '');
const iso = brt.toISOString().slice(0, 16);

async function fb(path, method = 'GET', body) {
  const r = await fetch(P + path + '.json', { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error('Firebase ' + r.status + ' em ' + path);
  return r.json();
}
async function pega(url, ms = 20000, metodo = 'GET') {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { method: metodo, redirect: 'follow', signal: AbortSignal.timeout(ms), headers: { 'User-Agent': UA, 'Cache-Control': 'no-cache' } });
    const txt = metodo === 'GET' ? await r.text() : '';
    return { code: r.status, ms: Date.now() - t0, txt, url: r.url, tam: Number(r.headers.get('content-length')) || txt.length, tipo: r.headers.get('content-type') || '' };
  } catch (e) {
    return { code: 0, ms: Date.now() - t0, txt: '', erro: String(e.name === 'TimeoutError' ? 'demorou mais de ' + ms / 1000 + ' s' : e.message || e).slice(0, 120) };
  }
}
function sslDias() {
  return new Promise(res => {
    const s = tls.connect(443, HOST, { servername: HOST, timeout: 15000 }, () => {
      const c = s.getPeerCertificate(); s.end();
      res(c && c.valid_to ? { dias: Math.floor((new Date(c.valid_to) - agora) / 864e5), ate: new Date(c.valid_to).toISOString().slice(0, 10), emissor: (c.issuer && (c.issuer.O || c.issuer.CN)) || '' } : null);
    });
    s.on('error', () => res(null)); s.on('timeout', () => { s.destroy(); res(null); });
  });
}
async function avisar(txt, forte = true) {
  let quem = ['raul'], worker = '';
  try { const c = await fb('/config'); if (c && Array.isArray(c.avisar) && c.avisar.length) quem = c.avisar; } catch (e) {}
  try { worker = String((await (await fetch(FB + '/bling/config/workerUrl.json')).json()) || '').replace(/\/+$/, ''); } catch (e) {}
  const res = [];
  for (const para of quem) {
    try {
      const r = await fetch(worker + '/push/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ para, de: 'monitor-site', nome: 'Site maisacessivel.com.br', conv: 'site', txt: txt.slice(0, 200), av: forte ? 1 : 0 }) });
      const j = await r.json(); res.push(para + ':' + (j.enviados || 0) + '/' + (j.total || 0));
    } catch (e) { res.push(para + ':erro'); }
  }
  try { await fb('/avisos/' + Date.now(), 'PUT', { em: iso, txt, para: res.join(' ') }); } catch (e) {}
  console.log('AVISO:', txt, '→', res.join(' '));
}
const minutos = (a, b) => Math.round((new Date(b) - new Date(a)) / 60000);
const fmtDur = m => m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';

// ---------------------------------------------------------------- STATUS (a cada 10 min)
async function status() {
  let h = await pega(SITE);
  const okDe = x => x.code === 200 && /mais\s*acess/i.test(x.txt);
  if (!okDe(h)) { await new Promise(r => setTimeout(r, 30000)); h = await pega(SITE, 30000); } // confirma antes de alarmar
  const ok = okDe(h);
  const motivo = ok ? '' : h.code === 0 ? 'sem resposta (' + (h.erro || 'erro de conexão') + ')' : h.code === 200 ? 'abriu, mas sem o conteúdo da Mais Acessível' : 'erro ' + h.code;
  const prev = (await fb('/status').catch(() => null)) || {};
  const st = { ok, code: h.code, ms: h.ms, motivo, verificado: iso, desde: prev.ok === ok && prev.desde ? prev.desde : iso, ultimoAviso: prev.ultimoAviso || '', incidente: prev.incidente || '' };
  let falhou = false;
  if (!ok && prev.ok !== false) {
    st.incidente = 'i' + dia.replace(/-/g, '') + hhmm;
    await fb('/incidentes/' + st.incidente, 'PUT', { inicio: iso, motivo, code: h.code });
    await avisar('🔴 O site maisacessivel.com.br saiu do ar (' + motivo + '). Estou acompanhando e aviso quando voltar.');
    st.ultimoAviso = iso; falhou = true;
  } else if (!ok && prev.ok === false && minutos(prev.ultimoAviso || prev.desde, iso) >= 60) {
    await avisar('🔴 O site continua fora do ar há ' + fmtDur(minutos(prev.desde, iso)) + ' (' + motivo + '). Vale chamar o suporte da C2TI.');
    st.ultimoAviso = iso;
  } else if (ok && prev.ok === false) {
    const dur = minutos(prev.desde, iso);
    if (prev.incidente) await fb('/incidentes/' + prev.incidente, 'PATCH', { fim: iso, minutos: dur });
    await avisar('🟢 O site maisacessivel.com.br voltou ao ar. Ficou fora por cerca de ' + fmtDur(dur) + '.', false);
    st.incidente = '';
  }
  await fb('/status', 'PUT', st);
  await fb('/checks/' + dia + '/' + hhmm, 'PUT', { ok: ok ? 1 : 0, ms: h.ms, c: h.code });
  console.log(iso, ok ? 'NO AR' : 'FORA', h.code, h.ms + 'ms', motivo);
  if (falhou) process.exitCode = 1; // o GitHub também manda e-mail quando a verificação falha
}

// ---------------------------------------------------------------- QUALIDADE (1x por dia)
function absol(u, base) { try { return new URL(u.replace(/&amp;/g, '&'), base).href; } catch (e) { return ''; } }
function attr(tag, nome) { const m = tag.match(new RegExp(nome + '\\s*=\\s*["\']([^"\']*)["\']', 'i')); return m ? m[1] : ''; }
function analisaPagina(html) {
  const head = html.split(/<\/head>/i)[0] || '';
  const title = ((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim();
  const metaD = (html.match(/<meta[^>]+name=["']description["'][^>]*>/i) || [''])[0];
  const desc = attr(metaD, 'content').trim();
  const h1 = (html.match(/<h1[\s>]/gi) || []).length;
  const imgs = html.match(/<img[^>]*>/gi) || [];
  const semAlt = imgs.filter(t => !attr(t, 'alt').trim()).length;
  return { title, titleLen: title.length, desc, descLen: desc.length, h1, imgs: imgs.length, semAlt,
    canonical: /rel=["']canonical["']/i.test(head), og: /property=["']og:title["']/i.test(head), viewport: /name=["']viewport["']/i.test(head), kb: Math.round(html.length / 1024) };
}
async function psi(estrategia) {
  const u = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=' + encodeURIComponent(SITE) + '&strategy=' + estrategia +
    ['performance', 'accessibility', 'seo', 'best-practices'].map(c => '&category=' + c).join('') + (process.env.PSI_KEY ? '&key=' + process.env.PSI_KEY : '');
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(120000) });
      if (!r.ok) { console.log('PSI', estrategia, r.status); await new Promise(x => setTimeout(x, 20000)); continue; }
      const j = await r.json(), c = j.lighthouseResult.categories, a = j.lighthouseResult.audits;
      const n = k => c[k] ? Math.round(c[k].score * 100) : null;
      const v = k => a[k] ? a[k].displayValue || '' : '';
      const oportunidades = Object.values(a).filter(x => x.details && x.details.type === 'opportunity' && x.score !== null && x.score < 0.9 && (x.details.overallSavingsMs || 0) > 300)
        .sort((x, y) => (y.details.overallSavingsMs || 0) - (x.details.overallSavingsMs || 0)).slice(0, 4).map(x => ({ t: x.title, s: Math.round((x.details.overallSavingsMs || 0) / 100) / 10 }));
      return { desempenho: n('performance'), acessibilidade: n('accessibility'), seo: n('seo'), boasPraticas: n('best-practices'),
        lcp: v('largest-contentful-paint'), fcp: v('first-contentful-paint'), cls: v('cumulative-layout-shift'), tbt: v('total-blocking-time'), peso: v('total-byte-weight'), oportunidades };
    } catch (e) { console.log('PSI erro', estrategia, e.message); }
  }
  return null;
}
async function qualidade() {
  const h = await pega(SITE, 30000);
  const html = h.txt || '';
  const pg = analisaPagina(html);
  const head = html.split(/<\/head>/i)[0] || '';
  const http = await pega('http://' + HOST + '/', 20000);
  const www = await pega('https://www.' + HOST + '/', 20000);
  const robots = await pega(SITE + 'robots.txt', 15000);
  const sitemap = await pega(SITE + 'sitemap.xml', 15000);
  const ssl = await sslDias();

  // Imagens da página inicial: peso de cada uma
  const srcs = [...new Set((html.match(/<img[^>]*>/gi) || []).map(t => absol(attr(t, 'src') || attr(t, 'data-src'), SITE)).filter(u => /^https?:/.test(u)))].slice(0, 70);
  const pesos = [];
  for (let i = 0; i < srcs.length; i += 10) {
    const lote = await Promise.all(srcs.slice(i, i + 10).map(async u => {
      try {
        const r = await fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': UA } });
        let b = Number(r.headers.get('content-length')) || 0;
        if (!b) { const g = await fetch(u, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': UA } }); b = (await g.arrayBuffer()).byteLength; }
        return { u, kb: Math.round(b / 1024), c: r.status };
      } catch (e) { return { u, kb: 0, c: 0 }; }
    }));
    pesos.push(...lote);
  }
  const pesadas = pesos.filter(x => x.kb > 400).sort((a, b) => b.kb - a.kb);
  const imgKb = pesos.reduce((s, x) => s + x.kb, 0);

  // Páginas internas: abrem? têm descrição?
  const links = [...new Set((html.match(/<a[^>]+href=["'][^"'#]+["']/gi) || []).map(t => absol(attr(t, 'href'), SITE))
    .filter(u => u.startsWith(SITE) && !/\.(jpg|jpeg|png|gif|webp|pdf)(\?|$)/i.test(u) && !/carrinho|login|logout|whatsapp|javascript:/i.test(u)))].slice(0, 40);
  const paginas = [];
  for (let i = 0; i < links.length; i += 6) {
    const lote = await Promise.all(links.slice(i, i + 6).map(async u => {
      const r = await pega(u, 25000); const a = r.txt ? analisaPagina(r.txt) : {};
      return { u: u.replace(SITE, '/'), c: r.code, ms: r.ms, t: (a.title || '').slice(0, 80), d: a.descLen || 0, h1: a.h1 || 0 };
    }));
    paginas.push(...lote);
  }
  const quebradas = paginas.filter(p => p.c === 0 || p.c >= 400);

  const mob = await psi('mobile');
  const desk = await psi('desktop');

  const ck = [];
  const item = (id, ok, t, d, nivel = 'media') => ck.push({ id, ok: ok ? 1 : 0, t, d, nivel });
  item('https', http.url && http.url.startsWith('https://'), 'Endereço sem https leva para o seguro', http.url ? 'http:// vai para ' + http.url : 'não respondeu', 'alta');
  item('www', www.code === 200, 'www.maisacessivel.com.br abre', www.code ? 'código ' + www.code : (www.erro || 'não respondeu'), 'media');
  item('ssl', ssl && ssl.dias > 15, 'Certificado de segurança (cadeado) em dia', ssl ? 'vence em ' + ssl.ate + ' (' + ssl.dias + ' dias)' : 'não consegui ler', 'alta');
  item('titulo', pg.titleLen >= 30 && pg.titleLen <= 65, 'Título da página inicial com tamanho bom (30 a 65 letras)', pg.titleLen + ' letras: ' + pg.title, 'media');
  item('descricao', pg.descLen >= 70 && pg.descLen <= 160, 'Descrição para o Google com tamanho bom (70 a 160 letras)', pg.descLen + ' letras', 'media');
  item('h1', pg.h1 === 1, 'Página inicial com um título principal (H1)', pg.h1 + ' encontrado(s)', 'media');
  item('alt', pg.semAlt === 0, 'Todas as imagens com texto alternativo', pg.semAlt + ' de ' + pg.imgs + ' imagens sem texto alternativo', 'baixa');
  item('pesadas', pesadas.length === 0, 'Nenhuma imagem acima de 400 KB na página inicial', pesadas.length + ' imagens pesadas, ' + Math.round(imgKb / 1024 * 10) / 10 + ' MB de imagens no total', 'alta');
  item('robots', robots.code === 200 && robots.txt.trim().length > 0, 'robots.txt publicado', robots.code === 200 ? robots.txt.trim().length + ' caracteres' : 'código ' + robots.code, 'media');
  item('sitemap', sitemap.code === 200 && /<urlset|<sitemapindex/i.test(sitemap.txt), 'Mapa do site (sitemap.xml) publicado', sitemap.code === 200 ? 'ok' : 'não existe (código ' + sitemap.code + '); depende da C2TI', 'alta');
  item('gtm', /GTM-TGX4JL6/.test(head), 'Google Tag Manager carregando no cabeçalho', /GTM-TGX4JL6/.test(head) ? 'ok' : 'não encontrado', 'alta');
  item('gtmns', /googletagmanager\.com\/ns\.html/.test(html), 'Parte "noscript" do Tag Manager no corpo da página', 'pedido à C2TI', 'baixa');
  item('quebradas', quebradas.length === 0, 'Páginas do menu abrindo sem erro', quebradas.length ? quebradas.map(p => p.u + ' (' + (p.c || 'sem resposta') + ')').join(', ').slice(0, 200) : paginas.length + ' páginas conferidas', 'alta');
  const semDesc = paginas.filter(p => p.c === 200 && p.d < 50);
  item('descpaginas', semDesc.length === 0, 'Páginas internas com descrição para o Google', semDesc.length + ' de ' + paginas.length + ' sem descrição (produtos e categorias contam)', 'baixa');
  item('velocidade', h.ms < 3000, 'Página inicial responde em menos de 3 s', (h.ms / 1000).toFixed(1) + ' s para o servidor entregar a página', 'media');

  const nota = Math.round(100 * ck.filter(c => c.ok).length / ck.length);
  const res = { em: iso, dia, nota, resposta: h.ms, kbHtml: pg.kb, pagina: pg, ssl, mob, desk, checklist: ck,
    imagens: { total: pesos.length, mb: Math.round(imgKb / 102.4) / 10, pesadas: pesadas.slice(0, 8).map(x => ({ u: x.u.split('/').pop().slice(0, 60), kb: x.kb })) },
    paginas, robots: robots.code === 200 ? robots.txt.slice(0, 400) : '' };
  const ant = (await fb('/qualidade/atual').catch(() => null)) || null;
  await fb('/qualidade/atual', 'PUT', res);
  await fb('/qualidade/hist/' + dia, 'PUT', { nota, mob: mob && mob.desempenho, desk: desk && desk.desempenho, seo: mob && mob.seo, acess: mob && mob.acessibilidade, ms: h.ms, pesadas: pesadas.length, quebradas: quebradas.length });

  // Avisa só o que piorou de ontem para hoje (não repete todo dia)
  if (ant && ant.checklist) {
    const antes = {}; ant.checklist.forEach(c => { antes[c.id] = c.ok; });
    const novos = ck.filter(c => !c.ok && antes[c.id] === 1 && c.nivel === 'alta');
    if (novos.length) await avisar('⚠️ Site: ' + novos.map(c => c.t + ' — ' + c.d).join(' · '), false);
  }
  if (ssl && ssl.dias <= 15) await avisar('⚠️ O certificado de segurança do site vence em ' + ssl.dias + ' dias (' + ssl.ate + '). Peça à C2TI para renovar.', true);
  console.log('Falhas:', ck.filter(c => !c.ok).map(c => c.id + ' = ' + c.d).join(' | '));
  console.log('Páginas', paginas.length, 'imagens', pesos.length, Math.round(imgKb / 1024) + ' MB');
  console.log('Qualidade', nota, 'mob', mob && mob.desempenho, 'desk', desk && desk.desempenho, 'pesadas', pesadas.length, 'quebradas', quebradas.length);
}

const fn = modo === 'qualidade' ? qualidade : status;
fn().catch(e => { console.error(e); process.exitCode = 1; });
