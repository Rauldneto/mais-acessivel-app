// Cloudflare Worker: "saldo-anthropic"
// Devolve o gasto REAL da conta Anthropic (Admin API /v1/organizations/cost_report), dia a dia, para a aba T.I. › Controle.
// A chave de administrador fica SÓ aqui, como segredo (Settings → Variables and Secrets → ADMIN_KEY). Nunca no app.
// Uso: GET https://saldo-anthropic.<sua-conta>.workers.dev/?de=2026-10-01   (de = primeiro dia, UTC)
// Resposta: {ok:true, dias:{"2026-10-01":1.23,...}, total:12.34, ts:...}   (valores em US$)

const ORIGENS = ['https://rauldneto.github.io', 'https://maisacessivelapp.pages.dev'];

// ── Login do app (dez/2026): o Origin sozinho não protege — qualquer script forja esse cabeçalho.
// Agora o pedido precisa levar  Authorization: Bearer <token do Firebase>  de um usuário da lista "acl".
// Variável MODO_AUTH (Text): (vazia)/'aviso' = aceita sem login mas registra no log  ·  'obrigatorio' = recusa (401/403)
const FB_PROJETO = 'maisacessivel-1d0ad';
const FB_DB = 'https://maisacessivel-1d0ad-default-rtdb.firebaseio.com';
const FB_JWK = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let FB_CHAVES = null, FB_CHAVES_ATE = 0;
const FB_ACL = new Map();
function b64urlBytes(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
async function fbChaves(forcar) {
  if (!forcar && FB_CHAVES && Date.now() < FB_CHAVES_ATE) return FB_CHAVES;
  const r = await fetch(FB_JWK);
  if (!r.ok) throw new Error('chaves do Google ' + r.status);
  const j = await r.json(), novas = {};
  for (const k of j.keys) novas[k.kid] = await crypto.subtle.importKey('jwk', k, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const m = /max-age=(\d+)/.exec(r.headers.get('Cache-Control') || '');
  FB_CHAVES = novas; FB_CHAVES_ATE = Date.now() + (m ? parseInt(m[1], 10) : 3600) * 1000;
  return FB_CHAVES;
}
async function fbConferirToken(token) {
  const p = String(token || '').split('.');
  if (p.length !== 3) return null;
  let h, c;
  try { h = JSON.parse(new TextDecoder().decode(b64urlBytes(p[0]))); c = JSON.parse(new TextDecoder().decode(b64urlBytes(p[1]))); } catch (e) { return null; }
  if (h.alg !== 'RS256' || !h.kid) return null;
  const agora = Math.floor(Date.now() / 1000);
  if (c.aud !== FB_PROJETO || c.iss !== 'https://securetoken.google.com/' + FB_PROJETO) return null;
  if (!c.sub || !(c.exp > agora) || (c.iat && c.iat > agora + 300)) return null;
  let ks = await fbChaves();
  if (!ks[h.kid]) ks = await fbChaves(true);
  if (!ks[h.kid]) return null;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', ks[h.kid], b64urlBytes(p[2]), new TextEncoder().encode(p[0] + '.' + p[1]));
  return ok ? { uid: c.sub, email: c.email || '' } : null;
}
async function fbPapel(uid, token) {
  const x = FB_ACL.get(uid);
  if (x && Date.now() < x.ate) return x.papel;
  const r = await fetch(FB_DB + '/acl/' + encodeURIComponent(uid) + '.json?auth=' + encodeURIComponent(token));
  const v = r.ok ? await r.json().catch(() => null) : null;
  const papel = v === 'admin' ? 'admin' : (v === 'user' ? 'user' : null);
  FB_ACL.set(uid, { papel, ate: Date.now() + 300000 });
  return papel;
}
// A pessoa tem a aba liberada no cadastro? (aclAbas/{uid}/{aba} = true; o próprio usuário pode ler o seu). Guardado 5 min.
const FB_ABA = new Map();
async function fbTemAba(uid, token, aba) {
  const k = uid + '|' + aba, x = FB_ABA.get(k);
  if (x && Date.now() < x.ate) return x.ok;
  const r = await fetch(FB_DB + '/aclAbas/' + encodeURIComponent(uid) + '/' + encodeURIComponent(aba) + '.json?auth=' + encodeURIComponent(token));
  const ok = r.ok && (await r.json().catch(() => null)) === true;
  FB_ABA.set(k, { ok, ate: Date.now() + 300000 });
  return ok;
}
// Devolve null se pode seguir; senão a Response de recusa (só no modo 'obrigatorio')
async function exigirLogin(req, env, resp, soAdmin) {
  const modo = env.MODO_AUTH === 'obrigatorio' ? 'obrigatorio' : 'aviso';
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') || '');
  let motivo = 'sem login', quem = null, papel = null;
  if (m) {
    try {
      quem = await fbConferirToken(m[1]);
      if (!quem) motivo = 'token inválido ou vencido';
      else { papel = await fbPapel(quem.uid, m[1]); motivo = !papel ? 'usuário fora da lista do app' : (soAdmin && papel !== 'admin' ? 'só administrador' : '');
        // soAdmin = 'modX': também vale para quem tem a aba liberada no cadastro
        if (motivo === 'só administrador' && typeof soAdmin === 'string' && await fbTemAba(quem.uid, m[1], soAdmin)) motivo = ''; }
    } catch (e) { motivo = 'erro ao conferir: ' + (e.message || e); }
  }
  if (!motivo) return null;
  console.log(JSON.stringify({ seg: 'SEM ACESSO', motivo, modo, rota: req.method + ' ' + new URL(req.url).pathname, quem: quem && (quem.email || quem.uid), ip: req.headers.get('CF-Connecting-IP') || '' }));
  if (modo !== 'obrigatorio') return null;
  return resp({ ok: false, erro: 'Entre no app Mais Acessível para usar esta função (' + motivo + ').', login: true }, quem ? 403 : 401);
}

export default {
  async fetch(req, env, ctx) {
    const origem = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ORIGENS.includes(origem) ? origem : ORIGENS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (origem && !ORIGENS.includes(origem)) return new Response('{"ok":false,"erro":"origem"}', { status: 403, headers: cors });
    if (!env.ADMIN_KEY) return new Response('{"ok":false,"erro":"ADMIN_KEY não configurada no Worker"}', { status: 500, headers: cors });
    { const negado = await exigirLogin(req, env, (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: cors }), 'mod15'); if (negado) return negado; }

    const url = new URL(req.url);
    const de = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('de') || '') ? url.searchParams.get('de') : new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);

    // cache de 2 minutos para não martelar a API
    const cache = caches.default;
    const chave = new Request('https://cache.local/custo?de=' + de);
    const emCache = await cache.match(chave);
    if (emCache) { const r = new Response(emCache.body, emCache); Object.entries(cors).forEach(([k, v]) => r.headers.set(k, v)); return r; }

    const fim = new Date(Date.now() + 864e5).toISOString().slice(0, 10) + 'T00:00:00Z';
    const dias = {};
    let total = 0, pagina = null, voltas = 0;
    try {
      do {
        const q = new URLSearchParams({ starting_at: de + 'T00:00:00Z', ending_at: fim, bucket_width: '1d', limit: '31' });
        if (pagina) q.set('page', pagina);
        const r = await fetch('https://api.anthropic.com/v1/organizations/cost_report?' + q, {
          headers: { 'x-api-key': env.ADMIN_KEY, 'anthropic-version': '2023-06-01' },
        });
        const j = await r.json();
        if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
        (j.data || []).forEach((b) => {
          const dia = String(b.starting_at).slice(0, 10);
          // amount vem em centavos de dólar (string decimal)
          const usd = (b.results || []).reduce((s, x) => s + (parseFloat(x.amount) || 0), 0) / 100;
          dias[dia] = (dias[dia] || 0) + usd;
          total += usd;
        });
        pagina = j.has_more ? j.next_page : null;
      } while (pagina && ++voltas < 20);
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, erro: String(e.message || e) }), { status: 502, headers: cors });
    }
    const resp = new Response(JSON.stringify({ ok: true, dias, total, ts: Date.now() }), {
      headers: { ...cors, 'Cache-Control': 'max-age=120' },
    });
    ctx.waitUntil(cache.put(chave, resp.clone()));
    return resp;
  },
};
