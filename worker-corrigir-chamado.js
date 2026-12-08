// Cloudflare Worker: "corrigir-chamado"
// Ponte entre o app (aba T.I. › Reportar Problema) e o robô de correção automática no GitHub
// (workflow .github/workflows/corrigir-chamado.yml). O token do GitHub fica SÓ aqui, nunca no app.
//
// Configuração no painel da Cloudflare (Workers → corrigir-chamado → Settings → Variables and Secrets):
//   GITHUB_TOKEN = token "fine-grained" do GitHub, só deste repositório, permissão Contents: Read and write  (tipo Secret)
//   REPO         = Rauldneto/mais-acessivel-app                                                            (tipo Text, opcional)
//
// Rotas (só aceitam chamadas vindas do app https://rauldneto.github.io):
//   GET  /status    → {ok, configurado}
//   POST /corrigir  {chave, numero, relatorio} → dispara o robô (repository_dispatch "corrigir-chamado")
// O próprio robô limita a 10 correções por dia e não repete chamado já tratado.

const ORIGENS = ['https://rauldneto.github.io', 'https://maisacessivelapp.pages.dev', 'http://localhost:8080', 'http://127.0.0.1:8080'];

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
// Devolve null se pode seguir; senão a Response de recusa (só no modo 'obrigatorio')
async function exigirLogin(req, env, resp, soAdmin) {
  const modo = env.MODO_AUTH === 'obrigatorio' ? 'obrigatorio' : 'aviso';
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') || '');
  let motivo = 'sem login', quem = null, papel = null;
  if (m) {
    try {
      quem = await fbConferirToken(m[1]);
      if (!quem) motivo = 'token inválido ou vencido';
      else { papel = await fbPapel(quem.uid, m[1]); motivo = !papel ? 'usuário fora da lista do app' : (soAdmin && papel !== 'admin' ? 'só administrador' : ''); }
    } catch (e) { motivo = 'erro ao conferir: ' + (e.message || e); }
  }
  if (!motivo) return null;
  console.log(JSON.stringify({ seg: 'SEM ACESSO', motivo, modo, rota: req.method + ' ' + new URL(req.url).pathname, quem: quem && (quem.email || quem.uid), ip: req.headers.get('CF-Connecting-IP') || '' }));
  if (modo !== 'obrigatorio') return null;
  return resp({ ok: false, erro: 'Entre no app Mais Acessível para usar esta função (' + motivo + ').', login: true }, quem ? 403 : 401);
}

export default {
  async fetch(req, env) {
    const origem = req.headers.get('Origin') || '';
    const okOrigem = ORIGENS.includes(origem);
    const cors = {
      'Access-Control-Allow-Origin': okOrigem ? origem : ORIGENS[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Content-Type': 'application/json; charset=utf-8',
      'Vary': 'Origin',
    };
    const resp = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: cors });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (!okOrigem) return resp({ ok: false, erro: 'Origem não autorizada' }, 403);
    { const negado = await exigirLogin(req, env, resp, false); if (negado) return negado; }

    const url = new URL(req.url);
    const repo = env.REPO || 'Rauldneto/mais-acessivel-app';
    if (url.pathname === '/status') return resp({ ok: true, configurado: !!env.GITHUB_TOKEN, repo });

    if (url.pathname === '/corrigir' && req.method === 'POST') {
      if (!env.GITHUB_TOKEN) return resp({ ok: false, erro: 'GITHUB_TOKEN não configurado no Worker' }, 500);
      let b;
      try { b = await req.json(); } catch (e) { return resp({ ok: false, erro: 'JSON inválido' }, 400); }
      const chave = String(b.chave || ''), numero = String(b.numero || ''), relatorio = String(b.relatorio || '');
      if (!/^-?[A-Za-z0-9_-]{5,40}$/.test(chave) || !/^[0-9]{1,6}$/.test(numero) || relatorio.length < 20)
        return resp({ ok: false, erro: 'Pedido inválido' }, 400);
      const r = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
          'Accept': 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'mais-acessivel-corrigir-chamado',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ event_type: 'corrigir-chamado', client_payload: { chave, numero, relatorio: relatorio.slice(0, 12000) } }),
      });
      if (r.status === 204) return resp({ ok: true });
      const t = await r.text();
      return resp({ ok: false, erro: 'GitHub respondeu ' + r.status + ': ' + t.slice(0, 200) }, 502);
    }
    return resp({ ok: false, erro: 'Rota não encontrada' }, 404);
  },
};
