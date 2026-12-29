// Cloudflare Worker: "bling"
// Ponte entre o app (aba BLING) e a API oficial do Bling (v3), usando o aplicativo "JDFER Financeiro Sicoob".
// Nada de senha no app: o acesso ao Bling fica guardado SÓ aqui.
//
// Configuração no painel da Cloudflare (Workers → bling → Settings):
//   Bindings → KV namespace:  nome da variável  BLING_KV   (crie um namespace chamado "bling")
//   Variables and Secrets:
//     BLING_CLIENT_ID      = Client ID do app no Bling               (tipo Text)
//     BLING_CLIENT_SECRET  = Client Secret do app no Bling           (tipo Secret)
//   PIX pelo Sicoob (opcional; sem isso o botão Gerar PIX fica desligado):
//     Bindings → Certificado mTLS:  SICOOB_MTLS  (certificado A1 da JDFER enviado pela API da Cloudflare)
//     SICOOB_CLIENT_ID     = client_id do app no portal Sicoob        (tipo Text)
//     PIX_CHAVE            = chave PIX que recebe as cobranças (CNPJ) (tipo Text)
//   Avisos de TEF no celular (opcional): NTFY_TOPICO = nome do tópico no app ntfy (grátis). Sem isso, o aviso aparece só no app.
//
// Rotas (todas só aceitam chamadas vindas do app https://rauldneto.github.io):
//   GET  /status            → {ok, conectado, empresa?}
//   GET  /oauth/inicio      → {ok, url}  (o app abre essa URL; o Bling volta para o app com ?code=&state=)
//   POST /oauth/troca       {code, state} → guarda o acesso no KV
//   GET  /abertos[?forcar=1]→ pedidos de venda "Em aberto" e notas com conta a receber em aberto,
//                             só com pagamento PIX ou cartão de crédito (link). Cache de 60 s.
//   POST /pix {tipo,id,numero,valor,usuario,cliente,doc} → cria cobrança imediata no Sicoob e devolve o copia e cola
//   GET  /pix/status?txid=  → situação da cobrança no Sicoob (ATIVA / CONCLUIDA ...)
//   GET  /pagamentos         → PIX pagos e ações planejadas/feitas no Bling (para o administrador)
//   POST /pagamentos/verificar → roda a verificação agora (a mesma do gatilho cron a cada 5 min)
//   GET  /pedido-compra?numero=N → pedido de compra pelo número (itens, fornecedor, frete, impostos, parcelas)
//   GET  /proposta?numero=N      → proposta comercial (cotação de venda) pelo número (itens, cliente, vendedor)
//   POST /proposta/precos        → grava o preço de venda dos itens na proposta (Cotação avulsa › Outros)
//   GET  /proposta/lista?id=N    → % da lista de preço usada na proposta (preço na proposta ÷ preço do cadastro)
//   POST /compra/criar           → cria pedido de compra no Bling (Cotação avulsa › Outros: um por fornecedor)
//                             para a aba Compras › Cotação compra. Precisa do escopo "Pedidos de compra" no app do Bling.
//   GET  /produtos-lista[?forcar=1] → todos os produtos ATIVOS do Bling (id, código, nome, preço de venda, preço de COMPRA do fornecedor
//                             padrão = valor da NF, e preço de CUSTO = com frete por fora e impostos das informações de preço),
//                             para sincronizar a aba Formação de preço. Cache de 10 min.
//   GET  /categorias-produtos       → categorias de produtos do Bling (id, nome, pai). Cache de 1 dia.
//   GET  /produtos-categoria?id=N   → ids dos produtos ativos dessa categoria (o app chama uma por categoria). Cache de 1 dia.
//   GET  /produtos-fornecedores?ids=1,2,3 → códigos que cada fornecedor usa para esses produtos (cadastro do Bling),
//                             usados como pista para ligar a cotação do fornecedor aos itens do pedido. Cache de 1 dia.
//   GET  /boletos, POST /boletos/verificar|vincular|ignorar|simular|simular/passo → boletos Sicoob liquidados (ver o fim do arquivo)
//   Contas a Pagar: tarifas de boleto (múltiplos de R$ 1,60) lançadas e baixadas sozinhas todo dia às 13h e 18h (GET /pagar/auto = situação, POST = rodar agora).
//   GET /pagar/conciliar?mes=AAAA-MM (ou ?de=&ate=), GET /pagar/conta?id=, POST /pagar/baixar|lancar|marcar → extrato Sicoob × Contas a Pagar (fim do arquivo)
//     Precisa: escopo cco_extrato liberado no app do portal Sicoob (ou num 2º app: SICOOB_CLIENT_ID_CCO; o nº da conta é descoberto num boleto Sicoob; SICOOB_CONTA opcional) e permissão Contas a pagar (ler/gravar) no app do Bling.
//   Chat: POST /push/chat {para,de,nome,conv,txt,av} → notificação no Chrome só dos navegadores do destinatário (GET /push/ultimos?u= devolve as dele)
//   ECONF: GET /econf/pendentes|painel|diag|xml?k=, POST /econf/enviar|auto|certificado|registrar → evento de conciliação à Sefaz
//   Entrada de NF: GET /nfe-entrada/lista|chave?c=|xml?c=, contas, POST /nfe-entrada/atualizar|preparar|ver → notas emitidas contra o CNPJ (SEFAZ, 1x por dia às 17h35) × entradas no Bling
// Gatilho (Settings → Trigger Events → Cron): */5 * * * *  (PIX a cada 5 min; boletos a cada 30 min)
// Modo: KV "modo" = "simulacao" (padrão: só anota o que faria) ou "real" (executa no Bling).
//
// SEGURANÇA (dez/2026): o Origin NÃO é proteção (qualquer script forja esse cabeçalho). Agora toda rota,
// menos a página pública de pagamento /p/*, exige o login do app: Authorization: Bearer <token do Firebase>.
// O Worker confere a assinatura do token (chaves públicas do Google), o projeto, a validade e se o usuário
// está na lista "acl" do app. Rotas de administrador (ROTAS_ADMIN) exigem acl = 'admin'.
//   Variável MODO_AUTH (Text):  (vazia)/'aviso' = aceita sem login mas registra em /seguranca/log  ·  'obrigatorio' = recusa (401/403)
// Ponte Sicoob: cada pedido vai ASSINADO (HMAC-SHA256 com SICOOB_PONTE_CHAVE sobre horário+método+url+corpo).

const ORIGENS = ['https://rauldneto.github.io', 'https://maisacessivelapp.pages.dev', 'http://localhost:8080', 'http://127.0.0.1:8080'];

// ── Login do app (Firebase) ──────────────────────────────────────────────
const FB_PROJETO = 'maisacessivel-1d0ad';
const FB_DB = 'https://maisacessivel-1d0ad-default-rtdb.firebaseio.com';
const FB_JWK = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
// Rotas que só o administrador pode chamar
// Rota de admin que também vale para quem tem a aba liberada no cadastro (Raul, 17/12/2026: liberou a aba = pode usar).
const ROTA_ABA = { '/cartao/baixar': 'mod35', '/pagar/grupo': 'mod16', '/nfe-entrada/lista': 'mod36', '/nfe-entrada/atualizar': 'mod36', '/nfe-entrada/chave': 'mod36', '/nfe-entrada/xml': 'mod36', '/nfe-entrada/preparar': 'mod36', '/nfe-entrada/contas': 'mod36', '/nfe-entrada/ver': 'mod36' };
const ROTAS_ADMIN = ['/modo', '/econf/certificado', '/oauth/troca', '/pagamentos/retroativo', '/boletos/simular', '/boletos/simular/passo', '/diag/sicoob', '/sicoob/diag', '/certificado/mtls', '/cartao/baixar',
  '/nfe-entrada/lista', '/nfe-entrada/atualizar', '/nfe-entrada/chave', '/nfe-entrada/xml', '/nfe-entrada/preparar', '/nfe-entrada/contas', '/nfe-entrada/ver'];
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
// Devolve {uid, email} se o token for válido; senão null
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
  if (!ks[h.kid]) ks = await fbChaves(true);   // o Google troca as chaves de tempos em tempos
  if (!ks[h.kid]) return null;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', ks[h.kid], b64urlBytes(p[2]), new TextEncoder().encode(p[0] + '.' + p[1]));
  return ok ? { uid: c.sub, email: c.email || '' } : null;
}
// Papel do usuário na lista do app (acl): 'admin', 'user' ou null. Guardado 5 min.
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
// Confere o pedido. Devolve { quem, papel } ou { motivo }
async function conferirLogin(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') || '');
  if (!m) return { motivo: 'sem login' };
  try {
    const q = await fbConferirToken(m[1]);
    if (!q) return { motivo: 'token inválido ou vencido' };
    const papel = await fbPapel(q.uid, m[1]);
    if (!papel) return { motivo: 'usuário fora da lista do app', quem: q };
    return { quem: q, papel };
  } catch (e) { return { motivo: 'erro ao conferir: ' + (e.message || e) }; }
}
async function registrarSemAcesso(env, item) {
  try {
    const l = (await env.BLING_KV.get('seg:semacesso', 'json')) || [];
    l.unshift(item);
    await env.BLING_KV.put('seg:semacesso', JSON.stringify(l.slice(0, 100)), { expirationTtl: 30 * 86400 });
  } catch (e) {}
}
// Assinatura dos pedidos à ponte Sicoob (mesma regra da ponte: "<ms>\n<MÉTODO>\n<url>\n<sha256 do corpo>")
async function hexDe(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function assinarPonte(chave, ts, metodo, url, corpo) {
  const hc = await hexDe(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(corpo || ''))));
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(chave), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hexDe(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(ts + '\n' + String(metodo || 'GET').toUpperCase() + '\n' + url + '\n' + hc)));
}
// ---------------- Backup do app (lido pela ponte, 12h e 19h) ----------------
const BACKUP_FORA = [/^sicoob:token/, /^extr:/, /^alerta:/, /^lembrete:/, /^state:/, /^vigia:/, /^dda:trava:/, /^recente:/];
const BACKUP_POR_PAGINA = 300;   // 1 listagem + até 300 leituras por chamada (o limite do plano grátis é 1.000 operações por chamada)
let BACKUP_VISTOS = new Map();
async function backupKV(req, env) {
  const chave = String(env.SICOOB_PONTE_CHAVE || '').trim();
  const ts = String(req.headers.get('x-ponte-ts') || ''), sig = String(req.headers.get('x-ponte-assinatura') || '').toLowerCase();
  if (chave.length < 32 || !/^\d{13}$/.test(ts) || Math.abs(Date.now() - Number(ts)) > 120000 || !/^[0-9a-f]{64}$/.test(sig)) return { ok: false, erro: 'não autorizado' };
  const certo = await assinarPonte(chave, ts, 'GET', req.url, '');
  let dif = certo.length ^ sig.length; for (let i = 0; i < certo.length; i++) dif |= certo.charCodeAt(i) ^ sig.charCodeAt(i);
  if (dif) return { ok: false, erro: 'não autorizado' };
  const agora = Date.now(); for (const [k, v] of BACKUP_VISTOS) if (v < agora) BACKUP_VISTOS.delete(k);
  if (BACKUP_VISTOS.has(sig)) return { ok: false, erro: 'pedido repetido' };
  BACKUP_VISTOS.set(sig, agora + 120000);
  const cursor = new URL(req.url).searchParams.get('cursor') || undefined;
  const l = await env.BLING_KV.list({ cursor, limit: BACKUP_POR_PAGINA });
  const itens = {};
  const nomes = l.keys.map(k => k.name).filter(n => !BACKUP_FORA.some(re => re.test(n)));
  for (let i = 0; i < nomes.length; i += 25) {   // 25 leituras ao mesmo tempo (uma por vez levava ~1 min por página)
    const lote = nomes.slice(i, i + 25), vals = await Promise.all(lote.map(n => env.BLING_KV.get(n).catch(() => null)));
    lote.forEach((n, j) => { if (vals[j] != null) itens[n] = vals[j]; });
  }
  return { ok: true, itens, n: l.keys.length, cursor: l.list_complete ? null : l.cursor, fim: !!l.list_complete };
}
const API = 'https://api.bling.com.br/Api/v3';
const TOKEN_URL = 'https://www.bling.com.br/Api/v3/oauth/token';
const AUTH_URL = 'https://www.bling.com.br/Api/v3/oauth/authorize';
const SIT_PEDIDO_ABERTO = 6;              // "Em aberto" (módulo Vendas)
const COD_PIX = 17, COD_CREDITO = 3;      // códigos fiscais da forma de pagamento (tPag da NF-e)
const DIAS_PEDIDOS = 120;                 // pedidos em aberto criados nos últimos N dias
const DIAS_CONTAS = 180;                  // contas a receber em aberto emitidas nos últimos N dias

export default {
  async scheduled(evento, env, ctx) {
    ctx.waitUntil(retornoFechar(env).catch(e => registrarErro(env, 'Aviso do retorno de boletos: ' + String(e.message || e))));
    ctx.waitUntil(retornoConferir(env).catch(e => registrarErro(env, 'Conferência do retorno no Bling: ' + String(e.message || e))));   // 30 min depois de cada retorno, 1 vez
    if (new Date().getUTCMinutes() >= 50 && new Date().getUTCMinutes() < 55) ctx.waitUntil(vigiarDuplicidade(env).catch(e => registrarErro(env, 'Vigia de duplicidade: ' + String(e.message || e))));
    ctx.waitUntil(verificarUso(env).catch(() => {}));   // de hora em hora: confere o consumo do plano grátis do Cloudflare
    { const hr = new Date(Date.now() - 3 * 3600e3).getUTCHours();   // 17h dos dias úteis: registra no Sicoob (API) os boletos novos do Bling
      if (hr === REMAPI_HORA && !fimDeSemana(hojeLocal())) ctx.waitUntil((async () => {
        const k = 'remapi:cron:' + hojeLocal(), novo = !(await env.BLING_KV.get(k));   // 1ª rodada das 17h: fila nova, mesmo que já tenha rodado à mão hoje
        if (novo) await env.BLING_KV.put(k, '1', { expirationTtl: 2 * 86400 });
        await remapiRodar(env, 'automático 17h', novo);
      })().catch(e => registrarErro(env, 'Registro de boletos pela API: ' + String(e.message || e)))); }
    ctx.waitUntil(nfentAgendado(env).catch(e => registrarErro(env, 'Notas contra o CNPJ: ' + String(e.message || e))));   // 17h35: notas emitidas contra o CNPJ (Compras › Entrada de NF)
    ctx.waitUntil(vigiarPonte(env).catch(() => {}));    // a cada 5 min: a ponte do Sicoob (VPS) responde? A1 perto de vencer?
    // 13h e 18h: a rodada é do ECONF automático (envio à Sefaz); nas outras, conferência de PIX e boletos
    if (await econfAgendado(env).catch(e => { registrarErro(env, 'ECONF automático: ' + String(e.message || e)); return false; })) return;
    // EXTRATO: lido no Sicoob só às 8h, 12h, 14h e 18h (rodada hh:00–hh:04). Todo o resto usa essa cópia.
    { const hx = new Date(Date.now() - 3 * 3600e3).getUTCHours(), mx = new Date().getUTCMinutes();
      if (env.SICOOB_CLIENT_ID_CCO && EXTR_HORAS.includes(hx) && mx < 5) {
        const sl = hojeLocal() + '-' + hx;
        if (!String((await env.BLING_KV.get('extr:slot').catch(() => '')) || '').startsWith(sl)) {
          await env.BLING_KV.put('extr:slot', sl + '-horario').catch(() => {});   // marca antes: se falhar, não insiste neste horário
          await extratoAtualizar(env, 'horario').catch(e => registrarErro(env, 'Leitura do extrato (' + hx + 'h): ' + String(e.message || e)));
        }
      } }
    // 17h: tarifas de boleto do extrato Sicoob → Contas a Pagar (usa a leitura das 14h; o que entrar depois é lançado no dia seguinte — a janela é de 35 dias). Lê o extrato UMA vez, lança e baixa tudo (as rodadas seguintes da hora só esvaziam a fila).
    const horaAgora = new Date(Date.now() - 3 * 3600e3).getUTCHours();
    if (env.SICOOB_CLIENT_ID_CCO && PAG_AUTO_HORAS.includes(horaAgora)) {
      const st = (await env.BLING_KV.get('pagar:auto', 'json')) || {};
      if (!(st.slot === hojeLocal() + '-' + horaAgora && st.fim)) { ctx.waitUntil(pagarTaxasAuto(env).catch(e => registrarErro(env, 'Tarifas automáticas: ' + String(e.message || e)))); return; }
    }
    const minAgora = new Date().getUTCMinutes();
    // Lembrete (Raul, 13/12/2026): enquanto a API do extrato está bloqueada, às 12h e 18h dos dias úteis pede para importar o OFX
    if ((horaAgora === 12 || horaAgora === 18) && minAgora < 10 && !fimDeSemana(hojeLocal())) {
      const k = 'lembrete:ofx:' + hojeLocal() + '-' + horaAgora;
      if (!(await env.BLING_KV.get(k))) {
        await env.BLING_KV.put(k, '1', { expirationTtl: 86400 });
        const bloq = !!(await env.BLING_KV.get(chaveBloqSicoob(env, ESCOPO_EXTRATO)).catch(() => null)) || !(await env.BLING_KV.get('extr:' + hojeLocal().slice(0, 7) + ':a').catch(() => null));
        if (bloq) ctx.waitUntil(pushAvisar(env, { uso: true, titulo: '📄 Importar extrato do Sicoob (' + horaAgora + 'h)', cliente: 'A leitura automática do extrato está bloqueada. Baixe o OFX no Internet Banking (Extrato › Exportar OFX) e importe em Contas a pagar › Situação dos pagamentos.', numero: '', valor: 0, forma: '' }, ['raul']).catch(() => {}));
      }
    }
    // MANHÃ DOS DIAS ÚTEIS, a partir das 9h, nesta ordem (Raul, 13/12/2026): 1º o RETORNO dos boletos (pagos em dia e com atraso → baixa);
    // 2º a conferência dos boletos em aberto; 3º o relatório do que venceu e não foi pago. Cada etapa só começa quando a anterior terminou.
    if (horaAgora >= 9 && horaAgora < 12 && !fimDeSemana(hojeLocal())) {
      if ((await env.BLING_KV.get('bol:retorno:dia')) !== hojeLocal()) { ctx.waitUntil(verificarBoletos(env).catch(e => registrarErro(env, 'Retorno de boletos (9h): ' + String(e.message || e)))); return; }
      const st = (await env.BLING_KV.get('bolabertos', 'json')) || {};
      if (!(st.dia === hojeLocal() && st.fim)) { ctx.waitUntil(conferirBoletosAbertos(env).catch(e => registrarErro(env, 'Boletos em aberto (09h): ' + String(e.message || e)))); return; }
      const ra = await env.BLING_KV.get('relatraso:' + hojeLocal(), 'json');
      if (!ra) { ctx.waitUntil(relatorioAtraso(env).catch(e => registrarErro(env, 'Relatório de atraso: ' + String(e.message || e)))); return; }
    }
    // Contas a Pagar: cruzamento extrato Sicoob × Bling só às 13h e às 19h. Lê o Sicoob UMA vez (13h15/19h15); xx:20 e xx:25 só terminam as baixas da fila.
    if (env.SICOOB_CLIENT_ID_CCO && PAG_CRUZ_HORAS.includes(horaAgora) && minAgora >= 15 && minAgora < 30) {
      ctx.waitUntil(pagarAutoCruzar(env).catch(e => registrarErro(env, 'Cruzamento automático (pagar): ' + String(e.message || e)))); return;
    }
    // Vigia: a baixa automática NÃO pode ficar em simulação sem o Raul saber (aviso 1x por dia, 08h)
    // Vigia do certificado A1: confere a validade 1x por dia (8h) e, faltando 5 dias ou menos, avisa o Raul com o passo a passo
    if (horaAgora === 8 && minAgora >= 10 && minAgora < 15) ctx.waitUntil(vigiarCertificado(env).catch(e => registrarErro(env, 'Vigia do certificado: ' + String(e.message || e))));
    if (horaAgora === 8 && minAgora < 10) {
      const k = 'vigia:modo:' + hojeLocal();
      if (!(await env.BLING_KV.get(k)) && 'real' !== 'real') {
        await env.BLING_KV.put(k, '1', { expirationTtl: 2 * 86400 });
        ctx.waitUntil(avisarMudanca(env, '⚠️ Atenção: a baixa automática no Bling está em SIMULAÇÃO — os pagamentos reconhecidos NÃO estão sendo baixados.', 'vigia'));
      }
    }
    // (o relatório de atraso saiu das 08h10: agora vem depois do retorno e da conferência das 9h — ver acima)
    // Lista de pedidos/NF em aberto (aba Buscar e cobrar): remonta 3x por dia, logo depois das rotinas que já leem o Bling
    // (9h40: depois do retorno/relatório; 13h55 e 19h55: depois do cruzamento) — aproveita os detalhes já guardados (20 min).
    if ((horaAgora === 9 && minAgora >= 40 && minAgora < 45) || ((horaAgora === 13 || horaAgora === 19) && minAgora >= 55)) {
      const ca = await env.BLING_KV.get('cache:abertos', 'json').catch(() => null);
      if (!ca || Date.now() - Number(ca.ts || 0) > 30 * 60e3) ctx.waitUntil(reconstruirAbertos(env).catch(e => registrarErro(env, 'Lista de abertos: ' + String(e.message || e))));
    }
    // Contas a Receber: cruzamento (PIX na chave, TED, boletos) só às 13h e às 19h (rodadas das :30 às :59). PIX gerado pelo app segue a cada 5 min.
    if (env.SICOOB_CLIENT_ID_CCO && CRUZ_HORAS.includes(horaAgora) && minAgora >= 30) {
      ctx.waitUntil(receberAuto(env).catch(e => registrarErro(env, 'Cruzamento automático: ' + String(e.message || e)))); return;
    }
    // PIX recebidos: de 30 em 30 min (rodadas hh:00 e hh:30) — Raul, 15/12/2026. Fora disso só pelo botão "Verificar agora".
    const pixAgora = minAgora < 5 || (minAgora >= 30 && minAgora < 35);
    ctx.waitUntil((pixAgora ? verificarPagamentos(env).then(() => registrarErro(env, null)).catch(e => registrarErro(env, String(e.message || e))) : Promise.resolve())
      .then(() => verificarBoletos(env)).catch(e => registrarErro(env, 'Boletos: ' + String(e.message || e))));
  },
  async fetch(req, env, ctx) {
    let quemLogin = '';   // e-mail/uid de quem chamou (login do app), para registrar quem mudou o quê
    const origem = req.headers.get('Origin') || '';
    const okOrigem = ORIGENS.includes(origem);
    const cors = {
      'Access-Control-Allow-Origin': okOrigem ? origem : ORIGENS[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-push-chave',
      'Access-Control-Max-Age': '86400',
      'Content-Type': 'application/json; charset=utf-8',
      'Vary': 'Origin',
    };
    const resp = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: cors });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    // Página pública de pagamento (link curto que vai para o cliente): /p/AB12CD
    { const m = new URL(req.url).pathname.match(/^\/p\/([A-Za-z0-9]{4,12})\/?$/); if (m && env.BLING_KV) return paginaPix(env, m[1]); }
    // Dados públicos do link (usados pelo site de pagamento maisacessivel.pages.dev): /p/AB12CD.json
    { const m = new URL(req.url).pathname.match(/^\/p\/([A-Za-z0-9]{4,12})\.json$/); if (m && env.BLING_KV) {
      const d = await pixPublico(env, m[1]);
      return new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
    } }
    // Backup do app (Raul, 15/12/2026): o servidor com IP fixo (ponte) busca a memória (KV) em páginas.
    // Sem login do app e sem chave da Cloudflare: só aceita pedido ASSINADO com o segredo da ponte (SICOOB_PONTE_CHAVE), válido por 2 min.
    if (new URL(req.url).pathname === '/backup/kv') return resp(await backupKV(req, env));
    if (!okOrigem) return resp({ ok: false, erro: 'Origem não autorizada' }, 403);
    // Login obrigatório (o Origin sozinho não protege nada)
    {
      const caminho = new URL(req.url).pathname;
      const modoAuth = env.MODO_AUTH === 'obrigatorio' ? 'obrigatorio' : 'aviso';
      // /push/ultimos é chamado pelo service worker (sem login): confere a chave do navegador na própria rota
      const L = (caminho === '/push/ultimos' || caminho === '/push/visto') ? { papel: 'push' } : await conferirLogin(req);
      const ehAdmin = ROTAS_ADMIN.includes(caminho);
      let falta = !L.papel ? L.motivo : (ehAdmin && L.papel !== 'admin' ? 'rota só de administrador' : '');
      if (falta === 'rota só de administrador' && ROTA_ABA[caminho] && L.quem) {
        const tk = (/^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') || '') || [])[1];
        try { if (tk && await fbTemAba(L.quem.uid, tk, ROTA_ABA[caminho])) falta = ''; } catch (e) {}
      }
      quemLogin = (L.quem && (L.quem.email || L.quem.uid)) || '';
      if (falta) {
        const item = { em: new Date().toISOString(), rota: req.method + ' ' + caminho, motivo: falta, modo: modoAuth,
          quem: (L.quem && (L.quem.email || L.quem.uid)) || '', ip: req.headers.get('CF-Connecting-IP') || '', pais: (req.cf && req.cf.country) || '', ua: String(req.headers.get('User-Agent') || '').slice(0, 80) };
        console.log(JSON.stringify({ seg: 'SEM ACESSO', ...item }));
        ctx.waitUntil(registrarSemAcesso(env, item));
        if (ehAdmin && req.method === 'POST') ctx.waitUntil(avisarMudanca(env, '🚫 Tentativa BLOQUEADA de alterar configuração (' + caminho + ')' + (item.quem ? ' por ' + item.quem : ' sem login') + (item.ip ? ' · IP ' + item.ip + (item.pais ? ' (' + item.pais + ')' : '') : ''), item.quem || 'desconhecido'));
        if (modoAuth === 'obrigatorio') return resp({ ok: false, erro: 'Entre no app Mais Acessível para usar esta função (' + falta + ').', login: true }, (L.papel || L.quem) ? 403 : 401);
      }
      if (caminho === '/seguranca/log') {
        if (L.papel !== 'admin') return resp({ ok: false, erro: 'Só o administrador.' }, 403);
        return resp({ ok: true, modo: modoAuth, semAcesso: (await env.BLING_KV.get('seg:semacesso', 'json')) || [] });
      }
    }
    if (!env.BLING_KV || !env.BLING_CLIENT_ID || !env.BLING_CLIENT_SECRET)
      return resp({ ok: false, erro: 'Worker sem configuração (BLING_KV, BLING_CLIENT_ID, BLING_CLIENT_SECRET).' }, 500);

    const url = new URL(req.url);
    try {
      if (url.pathname === '/status') {
        const t = await env.BLING_KV.get('tokens', 'json');
        const pixAtivo = !!(env.SICOOB_MTLS && env.SICOOB_CLIENT_ID && env.PIX_CHAVE);
        if (!t) return resp({ ok: true, conectado: false, pixAtivo });
        try {
          const emp = await bling(env, '/empresas/me/dados-basicos');
          return resp({ ok: true, conectado: true, pixAtivo, empresa: emp && emp.data && emp.data.nome });
        } catch (e) { return resp({ ok: true, conectado: false, pixAtivo, erro: String(e.message || e) }); }
      }
      if (url.pathname === '/oauth/inicio') {
        const state = 'wb' + crypto.randomUUID().replace(/-/g, '');
        await env.BLING_KV.put('state:' + state, '1', { expirationTtl: 900 });
        return resp({ ok: true, url: AUTH_URL + '?response_type=code&client_id=' + encodeURIComponent(env.BLING_CLIENT_ID) + '&state=' + state });
      }
      if (url.pathname === '/oauth/troca' && req.method === 'POST') {
        ctx.waitUntil(avisarMudanca(env, '⚠️ A conexão com o Bling foi refeita (nova autorização) — por ' + (quemLogin || 'desconhecido'), quemLogin));
        const b = await req.json();
        if (!b || !b.code || !b.state) return resp({ ok: false, erro: 'Faltou code/state' }, 400);
        const st = await env.BLING_KV.get('state:' + b.state);
        if (!st) return resp({ ok: false, erro: 'Autorização expirada ou não iniciada por este app. Comece de novo.' }, 400);
        await env.BLING_KV.delete('state:' + b.state);
        await trocarToken(env, 'grant_type=authorization_code&code=' + encodeURIComponent(b.code));
        await env.BLING_KV.delete('tokenBloqueio').catch(() => {}); TOKEN_MEM = null;
        await abertosVelho(env);
        const emp = await bling(env, '/empresas/me/dados-basicos');
        return resp({ ok: true, empresa: emp && emp.data && emp.data.nome });
      }
      if (url.pathname === '/abertos') {
        // Responde na hora com a última lista montada; se ela tiver mais de 1 min, monta outra por trás (o app busca de novo em seguida).
        let c = ABERTOS_MEM;
        if (!c) { c = await env.BLING_KV.get('cache:abertos', 'json'); if (c && c.itens) ABERTOS_MEM = c; }
        if (url.searchParams.get('soCache')) return resp(Object.assign({ ok: true, cache: true, idade: c ? Date.now() - Number(c.ts || 0) : null }, c && c.itens ? c : { itens: [] }));
        if (c && c.itens && !url.searchParams.get('forcar')) {
          const idade = Date.now() - Number(c.ts || 0);
          if (idade > 60000 && ctx) ctx.waitUntil(reconstruirAbertos(env).catch(() => {}));
          return resp(Object.assign({ ok: true, cache: true, idade, atualizando: idade > 60000 }, c));
        }
        return resp(Object.assign({ ok: true }, await reconstruirAbertos(env, true)));
      }
      if (url.pathname === '/pix' && req.method === 'POST') {
        const b = await req.json();
        return resp(await gerarPix(env, b || {}));
      }
      if (url.pathname === '/receber/dia') return resp(await receberDia(env, url.searchParams.get('dia'), url.searchParams.get('forcar') === '1'));
      if (url.pathname === '/receber/liq') return resp({ ok: true, l: (await env.BLING_KV.get('bolliq:' + soData(url.searchParams.get('dia')), 'json')) || [] });
      if (url.pathname === '/receber/vencidas') {
        const hoje = hojeLocal();
        const limite = somaDias(hoje, -92);   // só os vencidos dos últimos 3 meses
        const l = (await contasAbertasJanela(env)).filter(c => c.venc && c.venc >= limite && vencUtil(c.venc) < hoje && c.forma !== 3 && c.forma !== 4).map(c => Object.assign(c, { blingConta: ehBlingConta(c) }));
        return resp({ ok: true, itens: l.sort((a, b) => String(b.venc).localeCompare(String(a.venc))) });
      }
      if (url.pathname === '/boletos/consulta') {   // diagnóstico: o que o Sicoob devolve para um boleto
        const j = await sicoobCob(env, 'GET', '/boletos?numeroCliente=' + SICOOB_NUM_CLIENTE + '&codigoModalidade=1&nossoNumero=' + encodeURIComponent(url.searchParams.get('nn') || '')).catch(e => ({ erro: String(e.message || e) }));
        return resp({ ok: true, j });
      }
      if (url.pathname === '/remessa/api' && req.method === 'POST') { const b = (await req.json().catch(() => ({}))) || {}; return resp(Object.assign({ ok: true }, await remapiRodar(env, quemLogin || 'app', !!b.novo))); }
      if (url.pathname === '/remessa/api') return resp(await remapiTela(env));
      if (url.pathname === '/boletos/abertos' && req.method === 'POST') return resp(Object.assign({ ok: true }, await conferirBoletosAbertos(env, true)));
      if (url.pathname === '/boletos/abertos') return resp(Object.assign({ ok: true }, (await env.BLING_KV.get('bolabertos', 'json')) || {}));
      if (url.pathname === '/receber/atrasados') return resp(await buscarAtrasados(env, url.searchParams.get('q') || '', Number(url.searchParams.get('valor') || 0)));
      if (url.pathname === '/receber/abater' && req.method === 'POST') return resp(await receberAbater(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/receber/estornar' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {}, cid = Number(b.contaId), bid = Number(b.borderoId);
        const c = ((await bling(env, '/contas/receber/' + cid).catch(() => null)) || {}).data || {};
        if (!(c.borderos || []).map(Number).includes(bid)) return resp({ ok: false, erro: 'Esse recebimento não é desta conta.' });
        const tok = await tokenValido(env);
        const r = await fetch(API + '/borderos/' + bid, { method: 'DELETE', headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' } });
        const t = await r.text();
        await logAcao(env, { modo: 'real', origem: 'cruzamento', acao: 'estorno', contaId: cid, data: hojeLocal(), resultado: r.ok ? 'ok — recebimento ' + bid + ' excluído' : 'erro ' + r.status, por: String(b.usuario || ''), detalhe: 'Estorno de baixa feita errado: recebimento ' + bid + ' da conta ' + cid });
        await env.BLING_KV.delete('recAbertas').catch(() => {}); if (b.dia) await env.BLING_KV.delete('recdia:' + soData(b.dia)).catch(() => {});
        return resp({ ok: r.ok, status: r.status, corpo: t.slice(0, 200) });
      }
      if (url.pathname === '/receber/pixboleto' && req.method === 'POST') { const b = (await req.json().catch(() => ({}))) || {}; return resp(Object.assign({ ok: true }, await pixEmContaBoleto(env, Number(b.contaId), b))); }
      if (url.pathname === '/doc/busca') return resp(await buscarDoc(env, url.searchParams.get('q')));
      if (url.pathname === '/pagamentos/inicio') return resp(await pagamentosInicio(env));
      if (url.pathname === '/receber/relatorio-atraso') {
        const dia = soData(url.searchParams.get('dia')) || hojeLocal();
        let r = await env.BLING_KV.get('relatraso:' + dia, 'json');
        if (!r && url.searchParams.get('gerar') === '1') r = await relatorioAtraso(env, dia);
        return resp({ ok: true, rel: r || null });
      }
      if (url.pathname === '/receber/acordos') return resp({ ok: true, acordos: (await env.BLING_KV.get('recacordos', 'json')) || {} });
      if (url.pathname === '/receber/acordo' && req.method === 'POST') return resp(await receberAcordo(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/receber/clientes') return resp(await finSrvBuscarContato(env, { nome: url.searchParams.get('q') || '', doc: url.searchParams.get('doc') || '' }));
      if (url.pathname === '/receber/conta') { const d = ((await bling(env, '/contas/receber/' + Number(url.searchParams.get('id'))).catch(e => ({ erro: String(e) }))) || {}); return resp({ ok: true, d: d.data || d }); }
      if (url.pathname === '/receber/mes') return resp(await receberMes(env, url.searchParams.get('mes')));
      if (url.pathname === '/receber/baixar' && req.method === 'POST') return resp(await receberBaixar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/cobranca/extra' && req.method === 'POST') return resp(await cobrancaExtra(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/pagamentos') {
        let acoes = (await env.BLING_KV.get('acoes', 'json')) || [];
        if (acoes.some(x => x.acao === 'erro')) { acoes = acoes.filter(x => x.acao !== 'erro'); await env.BLING_KV.put('acoes', JSON.stringify(acoes)); }
        const modo = 'real';
        const ult = await env.BLING_KV.get('pix:ultimaVerificacao');
        return resp({ ok: true, modo, ultimaVerificacao: ult ? Number(ult) : 0, acoes: acoes.slice(-100).reverse() });
      }
      if (url.pathname === '/modo' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        // só muda com pedido explícito (antes, uma chamada sem corpo virava SIMULAÇÃO sem ninguém perceber — 07/12/2026)
        // Regra do Raul (13/12/2026): NÃO existe mais simulação. A baixa automática é sempre real; ninguém liga simulação pelo app.
        if (b.modo !== 'real') return resp({ ok: false, erro: 'A simulação foi desativada: a baixa automática é sempre real.' }, 400);
        const modo = b.modo;
        const antes = 'real';
        await env.BLING_KV.put('modo', modo);
        const quemMudou = String(b.usuario || '').trim() || quemLogin || 'desconhecido (sem usuário)';
        if (antes !== modo) ctx.waitUntil(avisarMudanca(env, '⚠️ Baixa automática no Bling mudou para ' + (modo === 'real' ? 'MODO REAL' : 'SIMULAÇÃO (não baixa mais no Bling)') + ' — por ' + quemMudou, quemMudou));
        await logAcao(env, { acao: 'modo', modo, detalhe: 'Baixa automática no Bling: ' + (modo === 'real' ? 'MODO REAL (executa no Bling)' : 'SIMULAÇÃO') + (b.usuario ? ' — por ' + String(b.usuario).slice(0, 60) : '') });
        return resp({ ok: true, modo });
      }
      if (url.pathname === '/pagamentos/executar' && req.method === 'POST') {
        // executa no Bling as ações que ficaram só anotadas na simulação (de um pedido/nota)
        const b = (await req.json().catch(() => ({}))) || {};
        const acoes = (await env.BLING_KV.get('acoes', 'json')) || [];
        const alvo = acoes.filter(a => a.tipo === b.tipo && String(a.id) === String(b.id) && ['baixa', 'contas_pedido'].includes(a.acao) && ((a.modo === 'simulacao' && (!a.executado || /^ERRO/.test(a.executado))) || (a.modo === 'real' && /^ERRO/.test(String(a.resultado || '')) && (!a.executado || /^ERRO/.test(a.executado)))));
        if (!alvo.length) return resp({ ok: false, erro: 'Nada pendente de executar para este ' + (b.tipo === 'nota' ? 'nota' : 'pedido') + '.' });
        const res = [];
        for (const a of alvo) {
          // boleto com juros/multa/desconto: a baixa leva os mesmos valores que a simulação anotou (senão a conta fica sem os juros)
          const reg = { tipo: a.tipo, id: a.id, numero: a.numero, cliente: a.cliente, txid: a.txid || '', juros: a.juros, acrescimo: a.acrescimo, desconto: a.desconto, historico: a.historico, conferir: true };
          let r;
          try { r = a.acao === 'baixa' ? await executarBaixa(env, a.contaId, a.valorBaixa, a.data, reg) : await executarContasPedido(env, reg, a.valorBaixa, a.data); }
          catch (e) { r = 'ERRO: ' + String(e.message || e).slice(0, 200); }
          a.executado = r; res.push(r);
          await logAcao(env, { modo: 'real', acao: a.acao, tipo: a.tipo, id: a.id, numero: a.numero, cliente: a.cliente, valor: a.valor, detalhe: a.detalhe + ' (executado depois, a partir da simulação' + (b.usuario ? ' — ' + String(b.usuario).slice(0, 60) : '') + ')', resultado: r }).catch(() => {});   // limite do KV não pode esconder que a baixa já foi feita
        }
        const lista = (await env.BLING_KV.get('acoes', 'json')) || [];
        for (const a of alvo) { const x = lista.find(y => y.quando === a.quando && y.acao === a.acao && y.contaId === a.contaId && String(y.id) === String(a.id)); if (x) x.executado = a.executado; }
        await env.BLING_KV.put('acoes', JSON.stringify(lista.slice(-300))).catch(() => {});
        await abertosVelho(env).catch(() => {});
        return resp({ ok: true, resultados: res });
      }
      if (url.pathname === '/diag/bling-escrita') {
        // testa a permissão de escrita com IDs que não existem (não altera nada): 403 = falta permissão; 404/400 = permissão ok
        const tok = await tokenValido(env), out = {};
        for (const [nome, cam] of [['baixar_conta', '/contas/receber/1/baixar'], ['lancar_contas_pedido', '/pedidos/vendas/1/lancar-contas'], ['situacao_pedido', '/pedidos/vendas/1/situacoes/9']]) {
          const r = await fetch(API + cam, { method: nome === 'situacao_pedido' ? 'PATCH' : 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Accept: 'application/json' }, body: nome === 'baixar_conta' ? '{}' : undefined });
          out[nome] = { status: r.status, corpo: (await r.text()).slice(0, 220) };
        }
        return resp({ ok: true, testes: out });
      }
      if (url.pathname === '/pagamentos/verificar' && req.method === 'POST') {
        const r = await verificarPagamentos(env);
        let boletos = null;
        // retorno de boletos: só às 9h dos dias úteis (Raul, 13/12/2026) — o "Verificar agora" confere só o PIX
        boletos = { aviso: 'Retorno de boletos só às 9h dos dias úteis.' };
        return resp(Object.assign({ ok: true, boletos }, r));
      }
      if (url.pathname === '/pagamentos/retroativo' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const dias = Math.min(Math.max(Number(b.dias || 10), 1), 30);
        let tot = { novos: 0, vistos: 0, pendentes: 0 };
        for (let d = dias; d > 0; d -= 4) {
          const ini = Date.now() - d * 86400e3, fim = Math.min(Date.now(), ini + 4 * 86400e3);
          const r = await verificarPagamentos(env, { inicio: ini, fim, semMarcar: true });
          tot.novos += r.novos; tot.vistos += r.vistos; tot.pendentes += r.pendentes || 0;
        }
        return resp(Object.assign({ ok: true, dias }, tot));
      }
      if (url.pathname === '/boletos') return resp(await boletosPainel(env));
      if (url.pathname === '/boletos/verificar' && req.method === 'POST') return resp(Object.assign({ ok: true }, await verificarBoletos(env, true)));
      if (url.pathname === '/boletos/vincular' && req.method === 'POST') return resp(await boletosVincular(env, (await req.json()) || {}));
      if (url.pathname === '/boletos/ignorar' && req.method === 'POST') {
        const b = (await req.json()) || {};
        const x = await env.BLING_KV.get('bolpend:' + b.nossoNumero, 'json');
        if (x) { x.resolvido = 'ignorado'; x.por = String(b.usuario || '').slice(0, 60); await env.BLING_KV.put('bolpend:' + b.nossoNumero, JSON.stringify(x), { expirationTtl: 180 * 86400 }); }
        return resp({ ok: true });
      }
      if (url.pathname === '/boletos/simular' && req.method === 'POST') return resp(await simularIniciar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/boletos/simular/passo' && req.method === 'POST') return resp(await simularPasso(env));
      if (url.pathname === '/boletos/simular') {
        const sim = await env.BLING_KV.get('bolsim:estado', 'json');
        return resp({ ok: true, sim: sim ? resumoSim(sim) : null, rel: sim ? ((await env.BLING_KV.get('bolsim:rel', 'json')) || []) : [] });
      }
      // Conciliação contas a Pagar: débitos do extrato Sicoob × Contas a Pagar do Bling (ver o fim do arquivo)
      if (url.pathname === '/pagar/conciliar') return resp(await pagarConciliar(env, url.searchParams.get('de'), url.searchParams.get('ate'), url.searchParams.get('mes')));
      if (url.pathname === '/pagar/baixar' && req.method === 'POST') return resp(await pagarBaixar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/pagar/lancar' && req.method === 'POST') return resp(await pagarLancar(env, (await req.json().catch(() => ({}))) || {}));
      // Conciliação DDA (celular/tablet): DDA do dia × contas a pagar do Bling; pagar pelo Sicoob e baixar no Bling
      if (url.pathname === '/dda/painel') return resp(await ddaPainel(env, url.searchParams.get('dia'), url.searchParams.get('ate')));
      if (url.pathname === '/dda/ib' && req.method === 'POST') return resp(await ddaIbSalvar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/dda/manual' && req.method === 'POST') return resp(await ddaManualSalvar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/extrato/ib' && req.method === 'POST') return resp(await extratoIbImportar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/extrato/ofx' && req.method === 'POST') return resp(await extratoOfxImportar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/sicoob/acessos') {   // contador de acessos ao Sicoob (guardado na ponte com IP fixo)
        if (!env.SICOOB_PONTE_URL) return resp({ ok: false, erro: 'Ponte não configurada.' });
        const base = String(env.SICOOB_PONTE_URL).trim().replace(/\/api\/fwd\/?$/, '');
        const r = await fetch(base + '/saude').catch(() => null);
        const j = r && await r.json().catch(() => null);
        if (!j || !j.acessos) return resp({ ok: false, erro: 'A ponte ainda não tem o contador (precisa atualizar a ponte no Lightsail).' });
        return resp({ ok: true, acessos: j.acessos, backup: j.backup || null });
      }
      if (url.pathname === '/extrato/atualizar' && req.method === 'POST') return resp(await extratoAtualizar(env, 'botao').catch(e => ({ ok: false, erro: String(e.message || e) })));
      if (url.pathname === '/extrato/leitura') { const l = (await env.BLING_KV.get('extr:leitura', 'json')) || {}; return resp({ ok: true, em: l.em || 0, horas: EXTR_HORAS, proxima: extratoProxima(), botaoMin: EXTR_BOTAO_MIN }); }
      if (url.pathname === '/extrato/ofx') { const i = await env.BLING_KV.get('extr:ofx:info', 'json'); return resp(Object.assign({ ok: true }, i || {})); }
      if (url.pathname === '/pagar/cruz' && req.method === 'POST') return resp(await pagarAutoCruzar(env, { forcar: true }));
      if (url.pathname === '/pagar/cruz') { const c = (await env.BLING_KV.get('pagar:cruz', 'json')) || {}; return resp(Object.assign({ ok: true }, c, { fila: undefined })); }
      if (url.pathname === '/dda/diag') return resp(await ddaDiag(env));
      if (url.pathname === '/dda/pagar' && req.method === 'POST') return resp(await ddaPagar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/dda/pendente' && req.method === 'POST') return resp(await ddaPendenteResolver(env, (await req.json().catch(() => ({}))) || {}));
      // Despesas pelo celular (sem a extensão do Chrome): as mesmas operações do Bling que a extensão faz, pela API oficial
      if (url.pathname === '/fin/bling' && req.method === 'POST') { const b = (await req.json().catch(() => ({}))) || {}; return resp(await finBlingOp(env, b.op, b.dados || {})); }
      if (url.pathname === '/pagar/auto' && req.method === 'POST') return resp(await pagarTaxasAuto(env, { forcar: true }));
      if (url.pathname === '/pagar/auto') return resp(Object.assign({ ok: true }, (await env.BLING_KV.get('pagar:auto', 'json')) || {}));
      if (url.pathname === '/pagar/marcar' && req.method === 'POST') return resp(await pagarMarcar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/pagar/grupo' && req.method === 'POST') return resp(await pagarGrupo(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/pagar/conta') return resp(await pagarContaPorId(env, url.searchParams.get('id')));
      // Baixa Cartão de crédito (Raul, 16/12/2026): fatura do cartão (PDF lido no app) × contas do cartão no Bling naquele vencimento
      if (url.pathname === '/cartao/contas') return resp(await cartaoContas(env, url.searchParams.get('venc'), url.searchParams.get('forma'), url.searchParams.get('dias')).catch(e => ({ ok: false, erro: String(e.message || e) })));
      if (url.pathname === '/cartao/detalhes') return resp(await cartaoDetalhes(env, String(url.searchParams.get('ids') || '').split(',')).catch(e => ({ ok: false, erro: String(e.message || e) })));
      if (url.pathname === '/cartao/estado' && req.method === 'POST') return resp(await cartaoEstadoSalvar(env, (await req.json().catch(() => ({}))) || {}, quemLogin));
      if (url.pathname === '/cartao/estado') return resp(await cartaoEstadoLer(env, url.searchParams.get('chave')));
      if (url.pathname === '/cartao/baixar' && req.method === 'POST') return resp(await cartaoBaixar(env, (await req.json().catch(() => ({}))) || {}, quemLogin).catch(e => ({ ok: false, erro: String(e.message || e) })));
      if (url.pathname === '/uso') return resp(Object.assign({ ok: true }, (await env.BLING_KV.get('uso:estado', 'json')) || { semToken: !env.CF_API_TOKEN }));
      if (url.pathname === '/uso/verificar' && req.method === 'POST') return resp(Object.assign({ ok: true }, await verificarUso(env, true)));
      if (url.pathname === '/push/visto' && req.method === 'POST') {   // botão "Já vi" da notificação (service worker, sem login): vale a chave do navegador
        const pch = String(req.headers.get('x-push-chave') || '');
        const dono = /^[0-9a-f]{64}$/.test(pch) ? await (async () => { const h = await sha256hex(pch); return ((await env.BLING_KV.get('push:subs', 'json')) || []).find(x => x.ch === h); })() : null;
        if (!dono) return resp({ ok: false, erro: 'Chave de aviso inválida. Abra o app.' }, 401);
        const b = (await req.json().catch(() => ({}))) || {};
        return resp(await retornoVisto(env, b.id, dono.usuario));
      }
      if (url.pathname === '/receber/duplicidade') return resp(req.method === 'POST' ? await vigiarDuplicidade(env, true) : Object.assign({ ok: true }, (await env.BLING_KV.get('dup:ultima', 'json')) || {}));
      if (url.pathname === '/retornos/conferir' && req.method === 'POST') { const b = (await req.json().catch(() => ({}))) || {}; return resp((await retornoConferir(env, b.id)) || { ok: false, erro: 'Retorno não encontrado.' }); }
      if (url.pathname === '/retornos/reconstruir' && req.method === 'POST') { const b = (await req.json().catch(() => ({}))) || {}; return resp(await retornosReconstruir(env, Number(b.dias || 45), !!b.refazer)); }
      if (url.pathname === '/certificado/status') return resp(Object.assign({ ok: true }, url.searchParams.get('agora') ? await vigiarCertificado(env, true) : ((await env.BLING_KV.get('cert:status', 'json')) || await vigiarCertificado(env, true))));
      if (url.pathname === '/certificado/mtls' && req.method === 'POST') {   // registra a validade do novo certificado mTLS depois da troca na Cloudflare
        const b = (await req.json().catch(() => ({}))) || {};
        if (!/^\d{4}-\d{2}-\d{2}/.test(String(b.validade || ''))) return resp({ ok: false, erro: 'Informe validade (AAAA-MM-DD).' }, 400);
        await env.BLING_KV.put('cert:mtls:validade', String(b.validade));
        ctx.waitUntil(avisarMudanca(env, '⚠️ Validade do certificado mTLS registrada como ' + b.validade + ' — por ' + (b.usuario || quemLogin || 'desconhecido'), b.usuario || quemLogin));
        return resp(Object.assign({ ok: true }, await vigiarCertificado(env, true)));
      }
      if (url.pathname === '/retornos') return resp({ ok: true, retornos: ((await env.BLING_KV.get('retornos', 'json')) || []).slice(0, 30), aberto: await env.BLING_KV.get('retorno:aberto', 'json') });
      if (url.pathname === '/retornos/visto' && req.method === 'POST') { const b = (await req.json().catch(() => ({}))) || {}; return resp(await retornoVisto(env, b.id, b.usuario || quemLogin)); }
      if (url.pathname === '/push/chave') return resp({ ok: true, chave: (await vapid(env)).pub });
      if (url.pathname === '/push/inscrever' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        const sub = b.sub || {};
        if (!/^https:\/\//.test(String(sub.endpoint || ''))) return resp({ ok: false, erro: 'Inscrição inválida' }, 400);
        const subs = ((await env.BLING_KV.get('push:subs', 'json')) || []).filter(x => x.endpoint !== sub.endpoint);
        // chave própria deste navegador: o service worker manda no x-push-chave para buscar os avisos (só o hash fica guardado)
        const chave = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
        subs.push({ endpoint: sub.endpoint, usuario: String(b.usuario || '').slice(0, 60), aparelho: String(b.aparelho || '').slice(0, 80), desde: Date.now(), ch: await sha256hex(chave) });
        await env.BLING_KV.put('push:subs', JSON.stringify(subs.slice(-300)));
        return resp({ ok: true, chave });
      }
      if (url.pathname === '/push/sair' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        const subs = ((await env.BLING_KV.get('push:subs', 'json')) || []).filter(x => x.endpoint !== b.endpoint);
        await env.BLING_KV.put('push:subs', JSON.stringify(subs));
        return resp({ ok: true });
      }
      if (url.pathname === '/push/ultimos') {
        const fila = (await env.BLING_KV.get('push:fila', 'json')) || [];
        const pch = String(req.headers.get('x-push-chave') || '');
        const dono = /^[0-9a-f]{64}$/.test(pch) ? await (async () => { const h = await sha256hex(pch); return ((await env.BLING_KV.get('push:subs', 'json')) || []).find(x => x.ch === h); })() : null;
        if (!dono) {
          const modoAuth = env.MODO_AUTH === 'obrigatorio' ? 'obrigatorio' : 'aviso';
          const item = { em: new Date().toISOString(), rota: 'GET /push/ultimos', motivo: pch ? 'chave de push inválida' : 'sem chave de push', modo: modoAuth, quem: String(url.searchParams.get('u') || ''), ip: req.headers.get('CF-Connecting-IP') || '', pais: (req.cf && req.cf.country) || '', ua: String(req.headers.get('User-Agent') || '').slice(0, 80) };
          ctx.waitUntil(registrarSemAcesso(env, item));
          if (modoAuth === 'obrigatorio') return resp({ ok: false, erro: 'Chave de aviso inválida. Abra o app para renovar.' }, 401);
        }
        const u = dono ? dono.usuario : String(url.searchParams.get('u') || '');   // com chave: só as mensagens do dono do navegador
        const chat = u ? ((await env.BLING_KV.get('push:chat', 'json')) || []).filter(a => a.para === u && Date.now() - a.quando < 2 * 86400e3).slice(0, 5) : [];
        const ul = String(u || '').toLowerCase();
        return resp({ ok: true, avisos: fila.filter(a => Date.now() - a.quando < 30 * 60e3 && (!a.para || a.para.includes(ul))).slice(0, 5), chat });
      }
      // Chat do app (aba T.I. › Chat): avisa no Chrome SÓ os navegadores do destinatário, mesmo com o app fechado
      if (url.pathname === '/push/chat' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        const para = String(b.para || '').slice(0, 60);
        if (!para) return resp({ ok: false, erro: 'Sem destinatário' }, 400);
        const fila = (await env.BLING_KV.get('push:chat', 'json')) || [];
        fila.unshift({ id: 'c' + Date.now() + Math.floor(Math.random() * 1000), quando: Date.now(), para, de: String(b.de || '').slice(0, 60),
          nome: String(b.nome || b.de || '').slice(0, 60), conv: String(b.conv || '').slice(0, 130), txt: String(b.txt || '').slice(0, 200), av: b.av ? 1 : 0 });
        await env.BLING_KV.put('push:chat', JSON.stringify(fila.filter(a => Date.now() - a.quando < 2 * 86400e3).slice(0, 60)));
        const todos = (await env.BLING_KV.get('push:subs', 'json')) || [];
        const dele = todos.filter(x => x.usuario === para);
        if (!dele.length) return resp({ ok: true, enviados: 0, total: 0 });
        const r = await pushTocar(env, dele);
        const vivos = r.vivos.map(x => x.endpoint);
        await env.BLING_KV.put('push:subs', JSON.stringify(todos.filter(x => x.usuario !== para || vivos.indexOf(x.endpoint) >= 0).map(x => r.vivos.find(v => v.endpoint === x.endpoint) || x)));
        return resp({ ok: true, enviados: r.ok, total: dele.length });
      }
      if (url.pathname === '/push/inscritos') {
        const subs = (await env.BLING_KV.get('push:subs', 'json')) || [];
        return resp({ ok: true, inscritos: subs.map(x => ({ usuario: x.usuario, aparelho: x.aparelho, desde: x.desde, ultimoOk: x.ultimoOk || 0, ultimoErro: x.ultimoErro || 0 })) });
      }
      if (url.pathname === '/push/teste' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        return resp(Object.assign({ ok: true }, await pushAvisar(env, { teste: true, numero: '', valor: 0, cliente: 'Teste de aviso enviado por ' + String(b.usuario || '?').slice(0, 40), forma: '' })));
      }
      if (url.pathname === '/sicoob/diag') {
        const out = {};
        try { await sicoobToken(env); out.token = 'ok'; } catch (e) { out.token = String(e.message || e); }
        try {
          const tok = await sicoobToken(env);
          const r = await sicoobFetch(env, SICOOB_PIX + '/cob?inicio=' + encodeURIComponent(isoSemMs(Date.now() - 3600e3)) + '&fim=' + encodeURIComponent(isoSemMs(Date.now())), { headers: { Authorization: 'Bearer ' + tok, client_id: env.SICOOB_CLIENT_ID, Accept: 'application/json' } });
          out.pix = { status: r.status, server: r.headers.get('server') || '', corpo: (await r.text()).slice(0, 1500) };
        } catch (e) { out.pix = String(e.message || e); }
        return resp({ ok: true, quando: new Date().toISOString(), diag: out });
      }
      if (url.pathname === '/erros') {
        return resp(Object.assign({ ok: true }, (await env.BLING_KV.get('erros', 'json')) || {}));
      }
      if (url.pathname === '/diag/sicoob') {
        const n = Math.min(Number(url.searchParams.get('n') || 5), 10), out = [];
        for (let i = 0; i < n; i++) {
          const t0 = Date.now();
          try {
            const r = await pedirTokenSicoob(env);
            const tx = await r.text();
            out.push({ status: r.status, ms: Date.now() - t0, server: r.headers.get('server'), tipo: r.headers.get('content-type'), corpo: r.ok ? '(token ok)' : tx.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) });
          } catch (e) { out.push({ erro: String(e.message || e), ms: Date.now() - t0 }); }
          await new Promise(x => setTimeout(x, 1500));
        }
        return resp({ ok: true, testes: out });
      }
      if (url.pathname === '/econf/pendentes') {
        return resp(Object.assign({ ok: true }, await econfPendentes(env)));
      }
      if (url.pathname === '/econf/certificado' && req.method === 'POST') {
        ctx.waitUntil(avisarMudanca(env, '⚠️ Certificado digital (ECONF) foi trocado no servidor — por ' + (quemLogin || 'desconhecido'), quemLogin));
        return resp(await econfGuardarCertificado(env, await req.json().catch(() => null)));
      }
      if (url.pathname === '/econf/painel') return resp(Object.assign({ ok: true }, await econfPainel(env)));
      if (url.pathname === '/tef/alertas') {
        const l = (await env.BLING_KV.get('tef:alertas', 'json')) || [];
        // aviso de um pagamento cujo TEF já foi aceito depois: some sozinho
        let mud = false;
        for (const a of l) {
          if (a.visto || !a.e2e || a.e2e === 'geral') continue;
          const r = await env.BLING_KV.get('econf:' + a.e2e, 'json');
          if (r && r.ok) { a.visto = Date.now(); a.resolvido = r.ignorado ? 'marcado como teste' : 'aceito depois (' + (r.cStat || 'ok') + ')'; mud = true; }
          else if (/\b429\b/.test(a.motivo || '')) { a.visto = Date.now(); a.resolvido = 'Bling ocupado na hora — não era erro do pagamento'; mud = true; }
        }
        if (mud) await env.BLING_KV.put('tef:alertas', JSON.stringify(l));
        return resp({ ok: true, alertas: l.slice(0, 60), naoVistos: l.filter(a => !a.visto).length });
      }
      if (url.pathname === '/tef/alertas/visto' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        const l = (await env.BLING_KV.get('tef:alertas', 'json')) || [];
        l.forEach(a => { if (b.todos || (b.ids || []).includes(a.id)) { a.visto = Date.now(); a.por = String(b.usuario || '').slice(0, 60); } });
        await env.BLING_KV.put('tef:alertas', JSON.stringify(l));
        return resp({ ok: true });
      }
      if (url.pathname === '/econf/enviar' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        return resp(await econfEnviar(env, { ambiente: b.ambiente, origem: 'manual (app)', usuario: String(b.usuario || '').slice(0, 60), maxChamadas: 25, maxEnvios: 15 }));
      }
      if (url.pathname === '/econf/auto' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        await env.BLING_KV.put('econf:auto', b.ligado ? 'ligado' : 'desligado');
        await logAcao(env, { acao: 'econf', modo: 'real', detalhe: 'ECONF automático ' + (b.ligado ? 'LIGADO' : 'DESLIGADO') + (b.usuario ? ' por ' + String(b.usuario).slice(0, 60) : '') });
        return resp({ ok: true, auto: !!b.ligado });
      }
      if (url.pathname === '/econf/xml') {
        const k = url.searchParams.get('k') || '';
        if (!k.startsWith('econfxml:')) return resp({ ok: false, erro: 'Chave inválida' }, 400);
        return resp(Object.assign({ ok: true }, (await env.BLING_KV.get(k, 'json')) || { erro: 'Não encontrado' }));
      }
      if (url.pathname === '/econf/diag') {
        const out = {};
        for (const amb of ['teste', 'producao']) {
          try { const r = await env.SICOOB_MTLS.fetch(ECONF_URL[amb] + '?wsdl'); out[amb] = { status: r.status, inicio: (await r.text()).slice(0, 80) }; }
          catch (e) { out[amb] = { erro: String(e.message || e) }; }
        }
        try { const a1 = await econfCarregarA1(env); out.certificado = a1 ? { ok: true, validade: a1.validade } : { ok: false }; } catch (e) { out.certificado = { erro: String(e.message || e) }; }
        return resp({ ok: true, diag: out });
      }
      if (url.pathname === '/econf/ignorar' && req.method === 'POST') {
        // pagamento de teste (ou que não é venda): nunca informar à Sefaz
        const b = (await req.json().catch(() => ({}))) || {};
        const lista = [].concat(b.e2e || []).filter(Boolean);
        for (const e2e of lista) {
          const atual = await env.BLING_KV.get('econf:' + e2e, 'json');
          if (atual && atual.ok && !atual.ignorado) continue; // já informado de verdade: não mexe
          await env.BLING_KV.put('econf:' + e2e, JSON.stringify({ ok: true, ignorado: true, motivo: String(b.motivo || 'teste').slice(0, 120), por: String(b.usuario || '').slice(0, 60), quando: Date.now() }), { expirationTtl: 5 * 365 * 86400 });
        }
        await abertosVelho(env);
        await logAcao(env, { acao: 'econf', modo: 'real', tipo: b.tipo, id: b.id, numero: b.numero, detalhe: 'TEF: ' + lista.length + ' pagamento(s) marcado(s) para NÃO informar à Sefaz (' + String(b.motivo || 'teste') + ')' + (b.usuario ? ' — ' + String(b.usuario).slice(0, 60) : '') });
        return resp({ ok: true, ignorados: lista.length });
      }
      if (url.pathname === '/econf/registrar' && req.method === 'POST') {
        const b = await req.json();
        return resp(await econfRegistrar(env, b || {}));
      }
      if (url.pathname === '/cartao/importar' && req.method === 'POST') return resp(await cartaoImportar(env, (await req.json().catch(() => null)) || {}));
      if (url.pathname === '/cartao/pendentes') return resp(await cartaoPendentes(env));
      if (url.pathname === '/cartao/tef' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        await env.BLING_KV.put('econf:cartao', b.ligado ? 'ligado' : 'desligado');
        await logAcao(env, { acao: 'econf', modo: 'real', detalhe: 'TEF de cartão ' + (b.ligado ? 'LIGADO' : 'DESLIGADO') + (b.usuario ? ' — ' + String(b.usuario).slice(0, 60) : '') });
        return resp({ ok: true, ligado: !!b.ligado });
      }
      if (url.pathname === '/cartao/vincular' && req.method === 'POST') return resp(await cartaoVincular(env, (await req.json().catch(() => null)) || {}));
      if (url.pathname === '/docs/ocultar' && req.method === 'POST') {
        // tira um pedido/nota da lista (ex.: teste). Não apaga nada no Bling; dá para desfazer com {desfazer:true}
        const b = (await req.json().catch(() => ({}))) || {};
        if (!b.tipo || !b.id) return resp({ ok: false, erro: 'Faltou tipo/id' }, 400);
        const k = 'oculto:' + b.tipo + ':' + b.id;
        if (b.desfazer) await env.BLING_KV.delete(k); else await env.BLING_KV.put(k, JSON.stringify({ por: String(b.usuario || '').slice(0, 60), quando: Date.now(), motivo: String(b.motivo || 'teste').slice(0, 120) }));
        await abertosVelho(env);
        await logAcao(env, { acao: 'ocultar', tipo: b.tipo, id: b.id, numero: b.numero || '', detalhe: (b.desfazer ? 'Voltou para a lista' : 'Excluído da lista (' + String(b.motivo || 'teste') + ')') + (b.usuario ? ' — ' + String(b.usuario).slice(0, 60) : '') });
        return resp({ ok: true });
      }
      if (url.pathname === '/pendentes/recasar' && req.method === 'POST') {
        // tenta de novo casar os PIX sem vínculo (com as regras novas: contas já baixadas à mão, pedidos faturados)
        const ids = (await env.BLING_KV.get('pendentes', 'json')) || [];
        const ctx = {}; let casados = 0, abertos = 0; const lista = [];
        for (const e of ids.slice(-80)) {
          const x = await env.BLING_KV.get('pend:' + e, 'json');
          if (!x || x.resolvido || (await env.BLING_KV.get('pago:' + e))) continue;
          const p = { endToEndId: x.e2e, valor: x.valor, horario: x.horario, pagador: { nome: x.pagador } };
          let reg = null;
          const itens = await itensAbertos(env, ctx);
          const restante = it => Math.round((Number(it.aReceber || 0) - Number(it.pago || 0)) * 100) / 100;
          const alias = x.doc ? await env.BLING_KV.get('alias:' + x.doc) : null;
          const ok = itens.filter(it => { const d = String(it.doc || '').replace(/\D/g, ''); return d && (mesmaEmpresaPix(d, x.doc) || d === alias) && (it.formas || []).some(f => f === 'pix' || f === 'credito') && Math.abs(restante(it) - x.valor) <= 0.01; });
          if (ok.length) { reg = regDeItem(ok[0]); await registrarPagamento(env, reg, p, 'direto'); abertos++; }
          else reg = await casarRecebida(env, p, ctx, x.doc).catch(() => null);
          if (!reg) continue;
          if (!ok.length) casados++;
          x.resolvido = 'vinculado'; x.vinculo = { tipo: reg.tipo, id: reg.id, numero: reg.numero }; x.por = 'automático (recasar)';
          await env.BLING_KV.put('pend:' + e, JSON.stringify(x), { expirationTtl: 180 * 86400 });
          lista.push((reg.tipo === 'nota' ? 'NF ' : 'Pedido ') + reg.numero + ' — R$ ' + Number(x.valor).toFixed(2) + ' — ' + x.pagador);
        }
        await abertosVelho(env);
        return resp({ ok: true, vinculadosJaBaixados: casados, vinculadosEmAberto: abertos, lista });
      }
      if (url.pathname === '/pendentes') {
        const ids = (await env.BLING_KV.get('pendentes', 'json')) || [];
        const out = [];
        for (const e of ids.slice(-60).reverse()) { const x = await env.BLING_KV.get('pend:' + e, 'json'); if (x && !x.resolvido) out.push(x); }
        return resp({ ok: true, pendentes: out });
      }
      if (url.pathname === '/conciliar' && req.method === 'POST') {
        const b = await req.json();
        return resp(await conciliarManual(env, b || {}));
      }
      if (url.pathname === '/ignorar' && req.method === 'POST') {
        const b = await req.json();
        const x = await env.BLING_KV.get('pend:' + b.e2e, 'json');
        if (x) { x.resolvido = 'ignorado'; x.por = String(b.usuario || '').slice(0, 60); await env.BLING_KV.put('pend:' + b.e2e, JSON.stringify(x), { expirationTtl: 180 * 86400 }); }
        return resp({ ok: true });
      }
      if (url.pathname === '/nfe-entrada/lista') return resp(await nfentLista(env));
      if (url.pathname === '/nfe-entrada/atualizar' && req.method === 'POST') { const soBling = !!((await req.json().catch(() => ({}))) || {}).soBling, a = await nfentAtualizar(env, 'botão (' + (quemLogin || '?') + ')', !soBling); return resp(a.ok ? Object.assign(await nfentLista(env), { esperar: a.esperar }) : a); }
      if (url.pathname === '/nfe-entrada/preparar' && req.method === 'POST') return resp(await nfentPreparar(env, ((await req.json().catch(() => ({}))) || {}).chave, quemLogin));
      if (url.pathname === '/nfe-entrada/contas') return resp(await nfentContas(env));
      if (url.pathname === '/nfe-entrada/ver' && req.method === 'POST') return resp(await nfentVer(env, ((await req.json().catch(() => ({}))) || {}).chave, quemLogin));
      if (url.pathname === '/nfe-entrada/chave') return resp(await nfentChave(env, url.searchParams.get('c')));
      if (url.pathname === '/nfe-entrada/xml') {
        const c = String(url.searchParams.get('c') || '').replace(/\D/g, ''), x = c.length === 44 ? await env.BLING_KV.get('nfent:xml:' + c) : null;
        return resp(x ? { ok: true, xml: x } : { ok: false, erro: 'A SEFAZ ainda não liberou o XML completo desta nota.' });
      }
      if (url.pathname === '/pedido-compra') {
        const numero = String(url.searchParams.get('numero') || '').replace(/\D/g, '');
        if (!numero) return resp({ ok: false, erro: 'Informe o número do pedido de compra' }, 400);
        return resp(await pedidoCompra(env, numero));
      }
      if (url.pathname === '/compra/criar' && req.method === 'POST') return resp(await compraCriar(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/proposta/lista') return resp(await propostaLista(env, Number(url.searchParams.get('id')) || 0));
      if (url.pathname === '/proposta/precos' && req.method === 'POST') return resp(await propostaPrecos(env, (await req.json().catch(() => ({}))) || {}));
      if (url.pathname === '/proposta') {
        const numero = String(url.searchParams.get('numero') || '').replace(/\D/g, '');
        if (!numero) return resp({ ok: false, erro: 'Informe o número da cotação (proposta comercial)' }, 400);
        return resp(await propostaComercial(env, numero));
      }
      if (url.pathname === '/categorias-produtos') {
        const forcar = url.searchParams.get('forcar');
        const c = forcar ? null : await env.BLING_KV.get('prod:cats', 'json');
        if (c) return resp({ ok: true, categorias: c });
        const lista = (await paginas(env, '/categorias/produtos', 5)).map(x => ({ id: x.id, nome: x.descricao || '', pai: (x.categoriaPai && x.categoriaPai.id) || 0 }));
        await env.BLING_KV.put('prod:cats', JSON.stringify(lista), { expirationTtl: 86400 });
        return resp({ ok: true, categorias: lista });
      }
      if (url.pathname === '/produtos-categoria') {
        const id = String(url.searchParams.get('id') || '').replace(/\D/g, '');
        if (!id) return resp({ ok: false, erro: 'Faltou id' }, 400);
        const forcar = url.searchParams.get('forcar');
        const c = forcar ? null : await env.BLING_KV.get('prod:cat:' + id, 'json');
        if (c) return resp({ ok: true, id: Number(id), produtos: c });
        const ids = (await paginas(env, '/produtos?criterio=2&tipo=P&idCategoria=' + id, 30)).map(x => x.id);
        await env.BLING_KV.put('prod:cat:' + id, JSON.stringify(ids), { expirationTtl: 86400 });
        return resp({ ok: true, id: Number(id), produtos: ids });
      }
      if (url.pathname === '/produtos-lista') {
        const cache = url.searchParams.get('forcar') ? null : await env.BLING_KV.get('prod:lista', 'json');
        if (cache) return resp({ ok: true, cache: true, ...cache });
        const lista = await paginas(env, '/produtos?criterio=2&tipo=P', 40);
        const produtos = lista.filter(x => x && x.id && x.nome).map(x => ({
          id: x.id, cod: String(x.codigo || '').trim(), nome: String(x.nome || '').trim(), estoque: Number((x.estoque && x.estoque.saldoVirtualTotal) || 0),
          preco: Number(x.preco || 0), custo: Number(x.precoCusto || 0), un: x.unidade || '', pai: x.idProdutoPai || 0, formato: x.formato || '',
        }));
        // preço de compra (valor da NF) e preço de custo (com frete por fora/impostos das "informações de preço" da nota de entrada)
        // do fornecedor padrão de cada produto
        const forn = await paginas(env, '/produtos/fornecedores', 60).catch(() => []);
        const pf = {};
        for (const f of forn) {
          const pid = f && f.produto && f.produto.id; if (!pid) continue;
          const atual = pf[pid];
          if (!atual || (f.padrao && !atual.padrao)) pf[pid] = { padrao: !!f.padrao, compra: Number(f.precoCompra || 0), custo: Number(f.precoCusto || 0), fornId: (f.fornecedor && f.fornecedor.id) || 0, codForn: f.codigo || '' };
        }
        // fornecedores cadastrados (tipo de contato "Fornecedor"): nome e CNPJ
        let fornecedores = {};
        try {
          const tipos = (await bling(env, '/contatos/tipos')).data || [];
          const t = tipos.find(x => /fornecedor/i.test(x.descricao || ''));
          if (t) for (const c of await paginas(env, '/contatos?idTipoContato=' + t.id, 20)) fornecedores[c.id] = { nome: c.nome || '', cnpj: c.numeroDocumento || '' };
        } catch (e) { /* segue sem a lista de fornecedores */ }
        produtos.forEach(p => {
          const f = pf[p.id]; p.compra = f ? f.compra : 0; p.custoBling = f && f.custo ? f.custo : p.custo; p.fornId = f ? f.fornId : 0; p.codForn = f ? f.codForn : '';
          const c = p.fornId && fornecedores[p.fornId]; p.forn = c ? c.nome : ''; p.fornCnpj = c ? c.cnpj : '';
        });
        const out = { em: new Date().toISOString(), total: produtos.length, produtos, fornecedores };
        await env.BLING_KV.put('prod:lista', JSON.stringify(out), { expirationTtl: 600 });
        return resp({ ok: true, ...out });
      }
      if (url.pathname === '/produtos-fornecedores') {
        const ids = String(url.searchParams.get('ids') || '').split(',').map(x => x.replace(/\D/g, '')).filter(Boolean).slice(0, 60);
        if (!ids.length) return resp({ ok: false, erro: 'Faltou ids' }, 400);
        const out = {};
        for (const id of ids) {
          const c = await env.BLING_KV.get('pf:' + id, 'json');
          if (c) { out[id] = c; continue; }
          try {
            const j = await bling(env, '/produtos/fornecedores?idProduto=' + id + '&limite=100');
            const l = ((j && j.data) || []).filter(x => x.fornecedor && x.fornecedor.id && (x.codigo || x.descricao))
              .map(x => ({ fornecedorId: x.fornecedor.id, codigo: x.codigo || '', descricao: x.descricao || '' }));
            out[id] = l;
            await env.BLING_KV.put('pf:' + id, JSON.stringify(l), { expirationTtl: 86400 });
          } catch (e) { out[id] = []; }
        }
        return resp({ ok: true, produtos: out });
      }
      if (url.pathname === '/pix/cancelar' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        return resp(await cancelarPix(env, String(b.txid || '').replace(/[^A-Za-z0-9]/g, ''), String(b.usuario || '').slice(0, 60)));
      }
      // Botão "Conferir pagamento" (Aguardando pagamento): confere AQUELE PIX (1 consulta) e, no máximo a cada 25 s
      // para todo mundo junto, a lista de PIX recebidos (pega os outros PIX, inclusive os pagos direto na chave).
      if (url.pathname === '/pix/conferir' && req.method === 'POST') {
        const b = (await req.json().catch(() => ({}))) || {};
        const txids = [].concat(b.txids || (b.txid ? [b.txid] : [])).map(t => String(t || '').replace(/[^A-Za-z0-9]/g, '')).filter(Boolean).slice(0, 3);
        const out = { ok: true, itens: [], novos: 0, lista: false };
        for (const txid of txids) {
          const reg = await env.BLING_KV.get('pix:' + txid, 'json');
          if (!reg) { out.itens.push({ txid, achou: false }); continue; }
          if (reg.status === 'PAGO') { out.itens.push({ txid, pago: true, ja: true }); continue; }
          const tk = 'pixconf:' + txid;   // o mesmo PIX no máximo 1x a cada 25 s
          if (await env.BLING_KV.get(tk)) { out.itens.push({ txid, pago: false, status: 'ATIVA', espera: true }); continue; }
          await env.BLING_KV.put(tk, '1', { expirationTtl: 60 });
          try {
            const c = await sicoob(env, 'GET', '/cob/' + txid);
            const pg = (c.pix || []).find(p => p && p.endToEndId);
            if (c.status === 'CONCLUIDA' && pg && !(await env.BLING_KV.get('pago:' + pg.endToEndId))) { await registrarPagamento(env, reg, pg, 'app'); out.novos++; }
            out.itens.push({ txid, pago: c.status === 'CONCLUIDA', status: c.status });
          } catch (e) { out.itens.push({ txid, pago: false, erro: String(e.message || e) }); }
        }
        const ult = Number((await env.BLING_KV.get('pixconf:lista')) || 0);
        if (b.outros !== false && Date.now() - ult > 25e3) {
          await env.BLING_KV.put('pixconf:lista', String(Date.now()), { expirationTtl: 120 });
          try { const r = await verificarPagamentos(env); out.novos += Number(r.novos || 0); out.lista = true; } catch (e) { out.erroLista = String(e.message || e); }
        }
        return resp(out);
      }
      if (url.pathname === '/pix/status') {
        const txid = (url.searchParams.get('txid') || '').replace(/[^A-Za-z0-9]/g, '');
        if (!txid) return resp({ ok: false, erro: 'Faltou txid' }, 400);
        const c = await sicoob(env, 'GET', '/cob/' + txid);
        return resp({ ok: true, status: c.status, pix: c.pix || [] });
      }
      return resp({ ok: false, erro: 'Rota inexistente' }, 404);
    } catch (e) {
      return resp({ ok: false, erro: String((e && e.message) || e) }, 500);
    }
  },
};

// ---------------- acesso ao Bling ----------------
async function trocarToken(env, corpo) {
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': '1.0',
      'Authorization': 'Basic ' + btoa(env.BLING_CLIENT_ID + ':' + env.BLING_CLIENT_SECRET),
    },
    body: corpo,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Bling recusou o acesso: ' + ((j.error && (j.error.description || j.error.message)) || j.error_description || r.status));
  const t = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (Number(j.expires_in || 21600) - 120) * 1000 };
  await env.BLING_KV.put('tokens', JSON.stringify(t));
  return t;
}

let TOKEN_MEM = null;
async function tokenValido(env) {
  if (TOKEN_MEM && Date.now() < TOKEN_MEM.exp) return TOKEN_MEM.access;
  let t = await env.BLING_KV.get('tokens', 'json');
  if (!t) throw new Error('Bling não conectado. Peça ao administrador para conectar na aba BLING.');
  if (Date.now() < t.exp) { TOKEN_MEM = t; return t.access; }
  // renovar: se o Bling recusou há pouco (429 = muitas tentativas), espera antes de tentar de novo — insistir só prolonga o bloqueio
  const bq = await env.BLING_KV.get('tokenBloqueio', 'json');
  if (bq && Date.now() < bq.ate) throw new Error('Bling recusou o acesso: ' + bq.motivo + ' (nova tentativa às ' + new Date(bq.ate - 3 * 3600e3).toISOString().slice(11, 16) + ')');
  // uma renovação por vez (outra rodada/aba pode estar renovando agora)
  const trava = await env.BLING_KV.get('tokenRenovando', 'json');
  if (trava && Date.now() - trava.ts < 20000) { await new Promise(r => setTimeout(r, 2500)); const t2 = await env.BLING_KV.get('tokens', 'json'); if (t2 && Date.now() < t2.exp) { TOKEN_MEM = t2; return t2.access; } }
  await env.BLING_KV.put('tokenRenovando', JSON.stringify({ ts: Date.now() }), { expirationTtl: 60 }).catch(() => {});
  try {
    t = await trocarToken(env, 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(t.refresh));
    await env.BLING_KV.delete('tokenBloqueio').catch(() => {});
    TOKEN_MEM = t; return t.access;
  } catch (e) {
    const msg = String(e.message || e), n = ((bq && bq.n) || 0) + 1;
    const min = Math.min(60, 5 * n);   // 5, 10, 15 … até 60 minutos entre tentativas
    await env.BLING_KV.put('tokenBloqueio', JSON.stringify({ ate: Date.now() + min * 60e3, n, motivo: msg.replace(/^Bling recusou o acesso: /, ''), ts: Date.now() }), { expirationTtl: 2 * 3600 }).catch(() => {});
    throw e;
  } finally { await env.BLING_KV.delete('tokenRenovando').catch(() => {}); }
}

let ultimaChamada = 0;
async function bling(env, caminho, tentativa) {
  // o Bling aceita ~3 chamadas por segundo
  const espera = ultimaChamada + 360 - Date.now();
  if (espera > 0) await new Promise(r => setTimeout(r, espera));
  ultimaChamada = Date.now();
  const tok = await tokenValido(env);
  const r = await fetch(API + caminho, { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' } });
  if (r.status === 429 && (tentativa || 0) < 3) { await new Promise(x => setTimeout(x, 1200)); return bling(env, caminho, (tentativa || 0) + 1); }
  if (r.status === 401 && !tentativa) { // token derrubado: força renovar uma vez
    const t = await env.BLING_KV.get('tokens', 'json');
    TOKEN_MEM = null;
    if (t) { t.exp = 0; await env.BLING_KV.put('tokens', JSON.stringify(t)); }
    return bling(env, caminho, 1);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Bling ' + r.status + ': ' + ((j.error && (j.error.description || j.error.message)) || caminho));
  return j;
}

async function paginas(env, base, max) {
  const out = [];
  for (let p = 1; p <= (max || 20); p++) {
    const j = await bling(env, base + (base.includes('?') ? '&' : '?') + 'limite=100&pagina=' + p);
    const d = (j && j.data) || [];
    out.push(...d);
    if (d.length < 100) break;
  }
  return out;
}

function isoDia(d) { return d.toISOString().slice(0, 10); }
function diasAtras(n) { return isoDia(new Date(Date.now() - n * 864e5)); }

// formas de pagamento (id → {nome, codigo}), guardadas por 6 h
async function formas(env) {
  const c = await env.BLING_KV.get('cache:formas', 'json');
  if (c && Date.now() - c.ts < 6 * 3600e3) return c.mapa;
  const lista = await paginas(env, '/formas-pagamentos', 5);
  const mapa = {};
  lista.forEach(f => { mapa[f.id] = { nome: f.descricao || '', codigo: Number(f.tipoPagamento || f.codigoFiscal || 0) }; });
  await env.BLING_KV.put('cache:formas', JSON.stringify({ ts: Date.now(), mapa }));
  return mapa;
}

async function vendedores(env) {
  const c = await env.BLING_KV.get('cache:vendedores', 'json');
  if (c && Date.now() - c.ts < 12 * 3600e3) return c.mapa;
  const mapa = {};
  try {
    const lista = await paginas(env, '/vendedores', 3);
    lista.forEach(v => { mapa[v.id] = (v.contato && v.contato.nome) || ''; });
  } catch (e) {}
  await env.BLING_KV.put('cache:vendedores', JSON.stringify({ ts: Date.now(), mapa }));
  return mapa;
}

function tipoForma(f) {
  if (!f) return '';
  if (f.codigo === COD_PIX || /pix/i.test(f.nome)) return 'pix';
  if (f.codigo === COD_CREDITO || /cr[eé]dito|link/i.test(f.nome)) return 'credito';
  if (f.codigo === 15 || /boleto/i.test(f.nome)) return 'boleto';
  return '';
}

// ---- lista de pedidos/notas em aberto: guardada no KV e remontada por trás ----
// A lista fica na memória do servidor (sem custo); no KV só uma cópia a cada 10 min (o plano grátis tem 1.000 gravações/dia).
let ABERTOS_MEM = null, ABERTOS_KV_TS = 0, ABERTOS_TRAVA = 0;
async function abertosVelho(env) {
  if (ABERTOS_MEM) ABERTOS_MEM = Object.assign({}, ABERTOS_MEM, { ts: 0 });
}
async function reconstruirAbertos(env, forcado) {
  if (!forcado && Date.now() - ABERTOS_TRAVA < 90000) return null;   // já tem uma montagem rodando
  ABERTOS_TRAVA = Date.now();
  try {
    const dados = await listarAbertos(env);
    const out = { ts: Date.now(), itens: dados.itens, faltaram: dados.faltaram };
    ABERTOS_MEM = dados.faltaram ? Object.assign({}, out, { ts: Date.now() - 55000 }) : out;
    if (Date.now() - ABERTOS_KV_TS > 10 * 60e3) { ABERTOS_KV_TS = Date.now(); await env.BLING_KV.put('cache:abertos', JSON.stringify(ABERTOS_MEM), { expirationTtl: 3 * 86400 }); }
    return out;
  } finally { ABERTOS_TRAVA = 0; }
}
// roda várias leituras do KV ao mesmo tempo (de 20 em 20) em vez de uma por uma
async function emLotes(lista, fn, n) {
  const out = [];
  for (let i = 0; i < lista.length; i += (n || 20)) out.push(...await Promise.all(lista.slice(i, i + (n || 20)).map(fn)));
  return out;
}

// nomes das chaves do KV com um prefixo (1 operação para cada 1000 chaves) — evita ler chave por chave o que nem existe
async function kvNomes(env, prefixo) {
  const out = new Set(); let cur;
  do { const l = await env.BLING_KV.list({ prefix: prefixo, cursor: cur }); l.keys.forEach(k => out.add(k.name)); cur = l.list_complete ? null : l.cursor; } while (cur);
  return out;
}
async function listarAbertos(env) {
  const fp = await formas(env);
  const vend = await vendedores(env);
  const itens = [];

  // 1) Pedidos de venda em aberto (o detalhe traz as parcelas com a forma de pagamento)
  const pedidos = await paginas(env, '/pedidos/vendas?idsSituacoes[]=' + SIT_PEDIDO_ABERTO + '&dataInicial=' + diasAtras(DIAS_PEDIDOS) + '&dataFinal=' + isoDia(new Date()), 5);
  // plano grátis da Cloudflare: no máx. 50 chamadas externas por vez → detalhe dos pedidos fica guardado 20 min
  let novasBuscas = 0, faltaram = 0;
  const cachePed = await emLotes(pedidos, p => env.BLING_KV.get('ped:' + p.id, 'json'));   // lê todos os guardados de uma vez
  for (let ip = 0; ip < pedidos.length; ip++) {
    const p = pedidos[ip];
    let d = null;
    const ck = 'ped:' + p.id;
    const c = cachePed[ip];
    // guardado há menos de 20 min, ou há menos de 2 h com o mesmo total → não precisa buscar de novo no Bling
    // se o pedido foi editado no Bling (total ou datas mudaram), busca de novo na hora
    const mudou = c && c.d && (Math.abs(Number(c.d.total) - Number(p.total)) >= 0.01 || (p.data && c.d.data !== p.data) || (p.dataPrevista && c.d.dataPrevista !== p.dataPrevista) || (p.dataSaida && c.d.dataSaida !== p.dataSaida));
    if (c && !mudou && Date.now() - c.ts < (Date.now() - c.ts < 20 * 60e3 ? 20 * 60e3 : 45 * 60e3)) d = c.d;
    else if (novasBuscas < 18) {   // no máx. 18 detalhes por montagem (o resto vem nas próximas, a cada ~1 min) — cabe nas 50 chamadas do plano grátis
      novasBuscas++;
      try { d = (await bling(env, '/pedidos/vendas/' + p.id)).data; } catch (e) { d = null; }
      if (d) await env.BLING_KV.put(ck, JSON.stringify({ ts: Date.now(), d }), { expirationTtl: 3 * 3600 });
    } else faltaram++;
    if (!d) continue;
    const parc = (d.parcelas || []).map(x => ({ valor: Number(x.valor || 0), venc: x.dataVencimento, forma: fp[x.formaPagamento && x.formaPagamento.id], formaId: (x.formaPagamento && x.formaPagamento.id) || 0 }));
    const tipos = [...new Set(parc.map(x => tipoForma(x.forma)).filter(Boolean))];
    if (!tipos.length) continue;
    itens.push({
      tipo: 'pedido', id: d.id, numero: String(d.numero || ''), data: d.data, prevista: d.dataPrevista || '',
      cliente: (d.contato && d.contato.nome) || '', doc: (d.contato && d.contato.numeroDocumento) || '',
      total: Number(d.total || 0), aReceber: parc.filter(x => tipoForma(x.forma)).reduce((s, x) => s + x.valor, 0),
      formas: tipos, formaNome: parc.map(x => x.forma && x.forma.nome).filter(Boolean)[0] || '',
      vendedor: vend[d.vendedor && d.vendedor.id] || '', situacao: 'Em aberto', loja: (d.loja && d.loja.id) || 0,
      nf: (d.notaFiscal && d.notaFiscal.id) ? true : false,
      venc: parc.filter(x => tipoForma(x.forma)).map(x => x.venc).filter(Boolean).sort()[0] || '',
      contatoId: (d.contato && d.contato.id) || 0,
      // cada parcela é uma cobrança separada (ex.: PIX hoje + PIX daqui a 10 dias)
      parcelas: parc.filter(x => tipoForma(x.forma)).map(x => ({ valor: r2(x.valor), venc: x.venc || '', t: tipoForma(x.forma), forma: (x.forma && x.forma.nome) || '' })).sort((a, b) => String(a.venc).localeCompare(String(b.venc))),
    });
  }

  // 2) Notas fiscais com conta a receber em aberto por PIX/crédito
  const contas = await paginas(env, '/contas/receber?situacoes[]=1&tipoFiltroData=E&dataInicial=' + diasAtras(DIAS_CONTAS) + '&dataFinal=' + isoDia(new Date()), 10);
  const porNota = {};
  for (const c of contas) {
    const o = c.origem || {};
    if (o.tipoOrigem !== 'notafiscal' && o.tipoOrigem !== 'venda') continue;
    const f = fp[c.formaPagamento && c.formaPagamento.id] || { codigo: Number(c.formaPagamento && c.formaPagamento.codigoFiscal), nome: '' };
    const t = tipoForma(f);
    if (!t) continue;
    if (o.tipoOrigem === 'venda' && itens.some(x => x.tipo === 'pedido' && String(x.id) === String(o.id))) continue; // pedido em aberto já está na lista
    const k = (o.tipoOrigem === 'venda' ? 'p' : '') + o.id;
    if (!porNota[k]) porNota[k] = {
      tipo: o.tipoOrigem === 'venda' ? 'pedido' : 'nota', id: o.id, numero: String(o.numero || ''), data: o.dataEmissao || c.dataEmissao, prevista: '',
      cliente: (c.contato && c.contato.nome) || '', doc: (c.contato && c.contato.numeroDocumento) || '',
      total: Number(o.valor || 0), aReceber: 0, formas: [], formaNome: f.nome || '', vendedor: '', situacao: 'Em aberto',
      contas: [], link: o.url || '', contatoId: (c.contato && c.contato.id) || 0,
    };
    const n = porNota[k];
    n.aReceber += Number(c.valor || 0);
    if (!n.formas.includes(t)) n.formas.push(t);
    n.contas.push({ id: c.id, valor: Number(c.valor || 0), venc: c.vencimento, pixBling: c.linkQRCodePix || '', t, forma: f.nome || '', boleto: c.linkBoleto || '' });
  }
  Object.values(porNota).forEach(n => { n.contas.sort((a, b) => String(a.venc).localeCompare(String(b.venc))); n.venc = n.contas.map(c => c.venc).filter(Boolean).sort()[0] || ''; });
  itens.push(...Object.values(porNota));

  // 3) Pedidos/notas já pagos pelo app que saíram do "em aberto" do Bling (ex.: conta baixada) — continuam na lista como "pago"
  const ja = new Set(itens.map(it => it.tipo + ':' + it.id));
  let acoesLog = null, cur;
  do {
    const l = await env.BLING_KV.list({ prefix: 'pagosdoc:', cursor: cur });
    const chaves = l.keys.filter(k => { const [, t, i] = k.name.split(':'); return !ja.has(t + ':' + i); })
      .sort((a, b) => Number(b.name.split(':')[2]) - Number(a.name.split(':')[2])).slice(0, 40);   // só os 40 mais recentes (limite de operações do plano grátis)
    const lidos = await emLotes(chaves, async k => [k, await env.BLING_KV.get('docmeta:' + k.name.split(':')[1] + ':' + k.name.split(':')[2], 'json'), await env.BLING_KV.get(k.name, 'json')]);
    for (const [k, m0, pg0] of lidos) {
      const [, tipo, id] = k.name.split(':');
      let m = m0;
      if (!m) {
        if (!acoesLog) acoesLog = (await env.BLING_KV.get('acoes', 'json')) || [];
        const a = acoesLog.slice().reverse().find(x => x.tipo === tipo && String(x.id) === String(id) && x.numero);
        const nf = tipo === 'nota' ? await env.BLING_KV.get('nfdados:' + id, 'json') : null;
        m = { numero: (a && a.numero) || (nf && nf.numero) || String(id), cliente: (a && a.cliente) || '', doc: '', total: nf ? Number(nf.valor || 0) : 0, aReceber: 0, data: (nf && nf.emissao) || '' };
      }
      const pg = pg0 || [];
      const pago = Math.round(pg.reduce((t, x) => t + Number(x.valor || 0), 0) * 100) / 100;
      const ultimo = pg.map(x => diaLocal(x.horario)).sort().pop() || '';
      if (ultimo && ultimo < diasAtras(DIAS_CONTAS)) continue;
      itens.push({ tipo, id: Number(id), numero: String(m.numero || id), data: m.data || ultimo, prevista: '', cliente: m.cliente || (pg[0] && pg[0].pagador) || '', doc: m.doc || '',
        total: Number(m.total || pago), aReceber: Math.max(Number(m.aReceber || 0), pago), formas: [...new Set(pg.map(x => x.boleto ? 'boleto' : x.cartao ? 'credito' : 'pix'))], formaNome: pg.some(x => x.boleto) ? 'Boleto' : pg.some(x => x.cartao) ? 'Cartão' : 'PIX', vendedor: '', situacao: 'Pago', fora: true });
    }
    cur = l.list_complete ? null : l.cursor;
  } while (cur);

  // linhas tiradas da lista à mão (ex.: pedidos de teste)
  const temOculto = await kvNomes(env, 'oculto:');
  for (let i = itens.length - 1; i >= 0; i--) if (temOculto.has('oculto:' + itens[i].tipo + ':' + itens[i].id)) itens.splice(i, 1);
  const temPixdoc = await kvNomes(env, 'pixdoc:'), temExtras = await kvNomes(env, 'extras:'), temPagos = await kvNomes(env, 'pagosdoc:');

  await enriquecerItens(env, itens, { temPixdoc, temExtras, temPagos });
  // baixas automáticas feitas no Bling (para o filtro "Baixa automática" / dia da baixa)
  const log = (await env.BLING_KV.get('acoes', 'json')) || [];
  const baixas = {};
  for (const a of log) {
    if (a.modo !== 'real' || !['baixa', 'contas_pedido'].includes(a.acao) || !/^ok/.test(String(a.resultado || ''))) continue;
    (baixas[a.tipo + ':' + a.id] = baixas[a.tipo + ':' + a.id] || []).push({ quando: a.quando, dia: new Date(a.quando - 3 * 3600e3).toISOString().slice(0, 10), valor: Number(a.valorBaixa || a.valor || 0), resultado: a.resultado });
  }
  for (const it of itens) if (baixas[it.tipo + ':' + it.id]) it.baixasAuto = baixas[it.tipo + ':' + it.id];
  itens.sort((a, b) => String(b.data).localeCompare(String(a.data)) || Number(b.numero) - Number(a.numero));
  return { itens, faltaram };
}

// PIX ativos, cobranças extras, pagamentos já recebidos e TEF de cada pedido/nota (tudo do KV do app — nenhuma chamada ao Bling)
async function enriquecerItens(env, itens, tem) {
  tem = tem || {};
  const temPixdoc = tem.temPixdoc || await kvNomes(env, 'pixdoc:'), temExtras = tem.temExtras || await kvNomes(env, 'extras:'), temPagos = tem.temPagos || await kvNomes(env, 'pagosdoc:');
  const ctxTef = { alertas: (await env.BLING_KV.get('tef:alertas', 'json')) || [] };
  await emLotes(itens, async it => {
    // PIX gerados pelo app que continuam valendo (não pagos, não cancelados, dentro das 24 h): o app mostra de novo ao reabrir
    const pd = temPixdoc.has('pixdoc:' + it.tipo + ':' + it.id) ? ((await env.BLING_KV.get('pixdoc:' + it.tipo + ':' + it.id, 'json')) || []) : [];
    const vivos = [];
    for (const x of pd) {
      if (x.cancelado || Date.now() > Number(x.expira || (Number(x.criado || 0) + 86400e3))) continue;
      const reg = await env.BLING_KV.get('pix:' + x.txid, 'json');
      if (!reg || reg.status === 'PAGO' || reg.status === 'CANCELADA') continue;
      if (!reg.curto) { reg.curto = await linkCurto(env, x.txid, Number(reg.expira || (Number(reg.criado || 0) + 86400e3))); await env.BLING_KV.put('pix:' + x.txid, JSON.stringify(reg), { expirationTtl: 90 * 86400 }); }
      vivos.push({ txid: x.txid, curto: reg.curto, valor: reg.valor, criado: reg.criado, copia: reg.copia, usuario: reg.usuario || '', validoAte: Number(reg.expira || (Number(reg.criado || 0) + 86400e3)),
        parcela: (reg.parcela && reg.parcela.chave) || '', extra: !!reg.extraConta });
    }
    if (vivos.length) it.pixAtivos = vivos.sort((a, b) => b.criado - a.criado);
    const ex = temExtras.has('extras:' + it.tipo + ':' + it.id) ? await env.BLING_KV.get('extras:' + it.tipo + ':' + it.id, 'json') : null;
    if (ex && ex.length) it.extras = ex;
    const pg = temPagos.has('pagosdoc:' + it.tipo + ':' + it.id) ? ((await env.BLING_KV.get('pagosdoc:' + it.tipo + ':' + it.id, 'json')) || []) : [];
    if (pg.length) { it.pago = Math.round(pg.reduce((s, x) => s + Number(x.valor || 0), 0) * 100) / 100; it.pagos = pg; }
    if (it.parcelasOk && it.fonte === 'pedido' && it.parcelas.length) {
      let solto = 0;
      for (const x of pg) {
        let ch = x.parcela || '';
        if (!ch && x.txid) { const reg = await env.BLING_KV.get('pix:' + x.txid, 'json'); ch = (reg && reg.parcela && reg.parcela.chave) || ''; }
        const alvo = it.parcelas.find(c => !c.pago && ch && c.chave === ch && Math.abs(c.valor - Number(x.valor || 0)) < 0.01)
          || it.parcelas.find(c => !c.pago && Math.abs(c.valor - Number(x.valor || 0)) < 0.01);
        if (alvo) alvo.pago = true; else solto = r2(solto + Number(x.valor || 0));
      }
      if (solto > 0) it.pagoSemParcela = solto;   // pago pelo app, mas não bate com nenhuma parcela do pedido como ele está hoje
    }
    if (it.parcelasOk) {
      it.aReceber = r2(it.parcelas.filter(c => !c.pago).reduce((s2, c) => s2 + c.valor, 0));
      if (it.parcelas.length && it.parcelas.every(c => c.pago)) it.situacao = 'Pago';
    }
    // TEF/ECONF (evento 110750): quantos PIX recebidos deste pedido/nota já foram informados à Sefaz
    const pix = pg.filter(x => x.e2e);
    if (pix.length && !ctxTef.alertas) ctxTef.alertas = (await env.BLING_KV.get('tef:alertas', 'json')) || [];
    if (pix.length) {
      const t = { total: pix.length, informados: 0, erros: 0, protocolos: [], ultimoErro: '' };
      for (const x of pix) {
        const r = await env.BLING_KV.get('econf:' + x.e2e, 'json');
        if (r && r.ignorado) { t.total--; t.ignorados = (t.ignorados || 0) + 1; }
        else if (r && r.ok) { t.informados++; if (r.nProt) t.protocolos.push(r.nProt); }
        else if (r && r.ambiente === 'producao') { t.erros++; t.ultimoErro = ((r.cStat || '') + ' ' + (r.xMotivo || '')).trim(); }
        else { const al = ctxTef.alertas.find(a => a.e2e === x.e2e); if (al) { t.erros++; t.ultimoErro = al.motivo; } }
      }
      it.tef = t;
    }
  });
  return itens;
}

// ================= Pagamentos por busca (Raul, 03/12/2026): a tela abre sem chamar o Bling; o Bling só é consultado na busca =================
function itemDoContas(tipo, id, contas, fp, base) {
  const it = Object.assign({ tipo, id, numero: '', data: '', prevista: '', cliente: '', doc: '', total: 0, aReceber: 0, formas: [], formaNome: '', vendedor: '', situacao: 'Em aberto', contas: [], link: '', contatoId: 0 }, base || {});
  let pago = 0;
  it.parcelas = []; it.parcelasOk = true; it.fonte = 'contas';
  for (const c of contas) {
    const f = fp[c.formaPagamento && c.formaPagamento.id] || { codigo: Number(c.formaPagamento && c.formaPagamento.codigoFiscal), nome: '' };
    const t = tipoForma(f);
    it.parcelas.push({ chave: 'c' + c.id, contaId: c.id, valor: r2(c.valor), venc: c.vencimento || '', t, forma: f.nome || '', boleto: c.linkBoleto || '', pago: Number(c.situacao) === 2, parcial: Number(c.situacao) === 3 });
    if (Number(c.situacao) === 2) { pago = r2(pago + Number(c.valor || 0)); continue; }
    if (!t) continue;
    it.aReceber = r2(it.aReceber + Number(c.valor || 0));
    if (!it.formas.includes(t)) it.formas.push(t);
    if (!it.formaNome) it.formaNome = f.nome || '';
    it.contas.push({ id: c.id, valor: Number(c.valor || 0), venc: c.vencimento, pixBling: c.linkQRCodePix || '', t, forma: f.nome || '', boleto: c.linkBoleto || '' });
  }
  it.contas.sort((a, b) => String(a.venc).localeCompare(String(b.venc)));
  it.parcelas.sort((a, b) => String(a.venc).localeCompare(String(b.venc)));
  it.pagoBling = pago;
  it.venc = it.contas.map(c => c.venc).filter(Boolean).sort()[0] || '';
  if (!it.contas.length && pago > 0) it.situacao = 'Pago';
  return it;
}
// contas a receber de um pedido/nota (procura pelo cliente, a partir da data de emissão)
async function contasDaOrigem(env, contatoId, origemId, desde) {
  if (!contatoId) return [];
  const ini = somaDias(soData(desde) || hojeLocal(), -3), fim = [somaDias(ini, 360), hojeLocal()].sort()[0];
  const l = await paginas(env, '/contas/receber?situacoes[]=1&situacoes[]=2&situacoes[]=3&tipoFiltroData=E&idContato=' + Number(contatoId) + '&dataInicial=' + ini + '&dataFinal=' + fim, 2);
  return l.filter(c => c.origem && String(c.origem.id) === String(origemId));
}
async function itemDoPedido(env, pedidoId, fp, vend) {
  const d = ((await bling(env, '/pedidos/vendas/' + pedidoId).catch(() => null)) || {}).data;
  if (!d) return null;
  const base = { numero: String(d.numero || ''), data: d.data, prevista: d.dataPrevista || '', cliente: (d.contato && d.contato.nome) || '', doc: (d.contato && d.contato.numeroDocumento) || '',
    total: Number(d.total || 0), vendedor: vend[d.vendedor && d.vendedor.id] || '', loja: (d.loja && d.loja.id) || 0, nf: !!(d.notaFiscal && d.notaFiscal.id), contatoId: (d.contato && d.contato.id) || 0 };
  let contas;
  try { contas = await contasDaOrigem(env, base.contatoId, d.id, d.data); } catch (e) { throw new Error('O Bling não respondeu ao ler as contas do pedido ' + base.numero + '. Tente de novo em instantes.'); }
  if (contas.length) return Object.assign(itemDoContas('pedido', d.id, contas, fp, base), { lidoEm: Date.now() });   // pedido já com o "C" (contas lançadas)
  const parc = (d.parcelas || []).map(x => ({ valor: Number(x.valor || 0), venc: x.dataVencimento, forma: fp[x.formaPagamento && x.formaPagamento.id] }));
  const pg = parc.filter(x => tipoForma(x.forma));
  return Object.assign({ tipo: 'pedido', id: d.id, situacao: Number(d.situacao && d.situacao.id) === SIT_PEDIDO_ABERTO ? 'Em aberto' : 'Em aberto',
    aReceber: r2(pg.reduce((s2, x) => s2 + x.valor, 0)), formas: [...new Set(pg.map(x => tipoForma(x.forma)))], formaNome: pg.map(x => x.forma && x.forma.nome).filter(Boolean)[0] || '',
    venc: pg.map(x => x.venc).filter(Boolean).sort()[0] || '',
    parcelasOk: true, fonte: 'pedido', lidoEm: Date.now(),
    parcelas: parc.map(x => ({ chave: 'v' + (x.venc || '') + '|' + r2(x.valor).toFixed(2), valor: r2(x.valor), venc: x.venc || '', t: tipoForma(x.forma), forma: (x.forma && x.forma.nome) || '', pago: false })).sort((a, b) => String(a.venc).localeCompare(String(b.venc))) }, base);
}
async function itemDaNota(env, nf, fp) {
  const ct = nf.contato || {};
  const base = { numero: String(nf.numero || ''), data: soData(nf.dataEmissao), cliente: ct.nome || '', doc: ct.numeroDocumento || '', total: Number(nf.valorNota || nf.valor || 0), contatoId: ct.id || 0 };
  let contas;
  try { contas = await contasDaOrigem(env, ct.id, nf.id, nf.dataEmissao); } catch (e) { throw new Error('O Bling não respondeu ao ler as contas da NF ' + base.numero + '. Tente de novo em instantes.'); }
  return Object.assign(itemDoContas('nota', nf.id, contas, fp, base), { lidoEm: Date.now() });
}
// GET /doc/busca?q=  — número do pedido/NF, ou nome/CNPJ do cliente
async function buscarDoc(env, q) {
  try { return await buscarDoc0(env, q); } catch (e) { return { ok: false, erro: String((e && e.message) || e) }; }
}
async function buscarDoc0(env, q) {
  q = String(q || '').trim();
  if (q.length < 2) return { ok: false, erro: 'Digite o número do pedido/NF ou o nome/CNPJ do cliente.' };
  const fp = await formas(env), vend = await vendedores(env);
  const itens = [];
  const so = dig(q);
  const porId = q.match(/^(pedido|nota):(\d+)$/);
  if (porId) {
    if (porId[1] === 'pedido') { const it = await itemDoPedido(env, porId[2], fp, vend); if (it) itens.push(it); }
    else { const nf = ((await bling(env, '/nfe/' + porId[2]).catch(() => null)) || {}).data; if (nf) itens.push(await itemDaNota(env, nf, fp)); }
    await enriquecerItens(env, itens);
    return { ok: true, itens, q };
  }
  if (so && so.length <= 9 && /^[\s#nNfF.º°:-]*\d+\s*$/.test(q.replace(/^(nf|pedido|ped)\s*/i, ''))) {
    const n = Number(so);
    const peds = ((await bling(env, '/pedidos/vendas?numero=' + n).catch(() => null)) || {}).data || [];
    for (const p of peds.filter(p => Number(p.numero) === n).slice(0, 2)) { const it = await itemDoPedido(env, p.id, fp, vend); if (it) itens.push(it); }
    // a NF no Bling tem zeros à esquerda (004159): tenta assim primeiro
    let nfs = ((await bling(env, '/nfe?numero=' + String(n).padStart(6, '0') + '&tipo=1').catch(() => null)) || {}).data || [];
    if (!nfs.length) nfs = ((await bling(env, '/nfe?numero=' + n + '&tipo=1').catch(() => null)) || {}).data || [];
    for (const nf of nfs.filter(x => Number(x.numero) === n).slice(0, 2)) itens.push(await itemDaNota(env, nf, fp));
  } else {
    // cliente: pedidos em aberto + contas a receber em aberto dele (últimos 6 meses)
    const cts = ((await bling(env, '/contatos?' + (so.length >= 11 ? 'numeroDocumento=' + so : 'pesquisa=' + encodeURIComponent(q)) + '&limite=5').catch(() => null)) || {}).data || [];
    for (const ct of cts.slice(0, 2)) {
      const peds = ((await bling(env, '/pedidos/vendas?idContato=' + ct.id + '&idsSituacoes[]=' + SIT_PEDIDO_ABERTO + '&limite=10').catch(() => null)) || {}).data || [];
      const contas = await paginas(env, '/contas/receber?situacoes[]=1&situacoes[]=3&tipoFiltroData=E&idContato=' + ct.id + '&dataInicial=' + somaDias(hojeLocal(), -180) + '&dataFinal=' + hojeLocal(), 2).catch(() => []);
      const porOrig = {};
      for (const c of contas) { const o = c.origem || {}; if (o.tipoOrigem !== 'notafiscal' && o.tipoOrigem !== 'venda') continue; const k = o.tipoOrigem + ':' + o.id; (porOrig[k] = porOrig[k] || { o, l: [] }).l.push(c); }
      for (const { o, l } of Object.values(porOrig)) itens.push(itemDoContas(o.tipoOrigem === 'venda' ? 'pedido' : 'nota', o.id, l, fp, { numero: String(o.numero || ''), data: o.dataEmissao || '', cliente: ct.nome || '', doc: ct.numeroDocumento || '', total: Number(o.valor || 0), contatoId: ct.id, link: o.url || '' }));
      for (const p of peds.slice(0, 6)) { if (itens.some(x => x.tipo === 'pedido' && String(x.id) === String(p.id))) continue; const it = await itemDoPedido(env, p.id, fp, vend); if (it) itens.push(it); }
      if (itens.length >= 12) break;
    }
  }
  const out = itens.filter(Boolean).filter(it => it.aReceber > 0 || it.situacao === 'Pago' || (it.parcelas || []).length);
  await enriquecerItens(env, out);
  out.sort((a, b) => String(b.data).localeCompare(String(a.data)));
  return { ok: true, itens: out, q };
}
// GET /pagamentos/inicio — cobranças aguardando e pagamentos recebidos pelo app (só KV, nenhuma chamada ao Bling)
async function pagamentosInicio(env) {
  const itens = [], vistos = new Set();
  let faltaMeta = 0;
  const temPixdoc = await kvNomes(env, 'pixdoc:'), temPagos = await kvNomes(env, 'pagosdoc:'), temExtras = await kvNomes(env, 'extras:');
  const recentes = l => [...l].sort((a, b) => Number(b.split(':')[2]) - Number(a.split(':')[2])).slice(0, 60);
  for (const k of recentes(temPixdoc)) {
    const [, tipo, id] = k.split(':');
    const pd = (await env.BLING_KV.get(k, 'json')) || [];
    const vivo = pd.filter(x => !x.cancelado && Date.now() < Number(x.expira || (Number(x.criado || 0) + 86400e3))).pop();
    if (!vivo) continue;
    const reg = await env.BLING_KV.get('pix:' + vivo.txid, 'json');
    if (!reg || reg.status === 'PAGO' || reg.status === 'CANCELADA') continue;
    vistos.add(tipo + ':' + id);
    itens.push({ tipo, id: Number(id), numero: String(reg.numero || id), data: new Date(Number(reg.criado || Date.now()) - 3 * 3600e3).toISOString().slice(0, 10), cliente: reg.cliente || '', doc: reg.doc || '', total: Number(reg.total || reg.valor || 0),
      aReceber: Number(reg.aReceber || reg.valor || 0), formas: ['pix'], formaNome: 'PIX', situacao: 'Em aberto', contas: reg.contas || [], venc: reg.venc || '', leve: true, grupo: 'aguardando' });
  }
  for (const k of recentes(temPagos).slice(0, 40)) {
    const [, tipo, id] = k.split(':');
    if (vistos.has(tipo + ':' + id)) continue;
    const pg = (await env.BLING_KV.get(k, 'json')) || [];
    const ultimo = pg.map(x => diaLocal(x.horario)).sort().pop() || '';
    if (!ultimo || ultimo < somaDias(hojeLocal(), -15)) continue;
    let m = (await env.BLING_KV.get('docmeta:' + tipo + ':' + id, 'json')) || {};
    if (!m.numero && faltaMeta < 8) {   // pago por boleto/extrato sem o nº guardado: lê 1x no Bling e guarda
      faltaMeta++;
      try {
        const d = ((await bling(env, (tipo === 'nota' ? '/nfe/' : '/pedidos/vendas/') + id)) || {}).data || {};
        if (d.numero) {
          m = Object.assign(m, { numero: String(d.numero), cliente: m.cliente || (d.contato && d.contato.nome) || '', doc: m.doc || (d.contato && d.contato.numeroDocumento) || '', total: Number(m.total || d.valorNota || d.total || 0), data: m.data || d.dataEmissao || d.data || '' });
          await env.BLING_KV.put('docmeta:' + tipo + ':' + id, JSON.stringify(m), { expirationTtl: 400 * 86400 });
        }
      } catch (e) {}
    }
    const pago = r2(pg.reduce((t, x) => t + Number(x.valor || 0), 0));
    itens.push({ tipo, id: Number(id), numero: String(m.numero || id), data: ultimo, cliente: m.cliente || (pg[0] && pg[0].pagador) || '', doc: m.doc || '', total: Number(m.total || pago),
      aReceber: Math.max(Number(m.aReceber || 0), pago), formas: [...new Set(pg.map(x => x.boleto ? 'boleto' : x.cartao ? 'credito' : 'pix'))], formaNome: pg.some(x => x.boleto) ? 'Boleto' : pg.some(x => x.cartao) ? 'Cartão' : 'PIX',
      situacao: Number(m.aReceber || 0) > pago + 0.009 ? 'Em aberto' : 'Pago', leve: true, grupo: 'pagos' });
  }
  await enriquecerItens(env, itens, { temPixdoc, temExtras, temPagos });
  itens.sort((a, b) => String(b.data).localeCompare(String(a.data)));
  return { ok: true, itens, ts: Date.now() };
}

// ---------------- PIX pelo Sicoob (cobrança imediata) ----------------
const SICOOB_TOKEN = 'https://auth.sicoob.com.br/auth/realms/cooperado/protocol/openid-connect/token';
const SICOOB_PIX = 'https://api.sicoob.com.br/pix/api/v2';

const ESCOPO_PIX = 'cob.write cob.read pix.read';
const ESCOPO_BOLETOS = 'boletos_consulta';
const ESCOPO_BOLETOS_ALT = 'boletos_alteracao';
const FORMA_PIX_VENDA = 3901857;

// O extrato (Conta Corrente) pode vir de um 2º app do portal Sicoob: variável SICOOB_CLIENT_ID_CCO (opcional)
// Chamadas ao Sicoob: direto pelo certificado mTLS da Cloudflare, ou pela PONTE (servidor fora da Cloudflare)
// quando SICOOB_PONTE_URL estiver configurada — o Sicoob passou a recusar chamadas vindas da Cloudflare em 05/12/2026.
async function sicoobFetch(env, url, init) {
  init = init || {};
  if (!env.SICOOB_PONTE_URL) return env.SICOOB_MTLS.fetch(url, init);
  const PONTE = String(env.SICOOB_PONTE_URL).trim();
  const h = {};
  const hh = init.headers || {};
  if (hh instanceof Headers) hh.forEach((v, k) => { h[k] = v; }); else Object.assign(h, hh);
  const metodo = String(init.method || 'GET').toUpperCase(), corpo = typeof init.body === 'string' ? init.body : '';
  const ts = String(Date.now());
  const assinatura = await assinarPonte(String(env.SICOOB_PONTE_CHAVE || '').trim(), ts, metodo, url, corpo);
  const r = await fetch(PONTE, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ponte-ts': ts, 'x-ponte-assinatura': assinatura },
    body: JSON.stringify({ url, metodo, headers: h, corpo }) });
  const j = await r.json().catch(() => null);
  if (!j || j.status == null) throw new Error('Ponte do Sicoob falhou (' + r.status + '): ' + ((j && j.erro) || 'sem resposta'));
  if (j.freio) {   // o contador da ponte segurou o pedido para o Sicoob não bloquear: avisa o Raul (1x por dia)
    let txt = 'Freio da ponte acionado'; try { txt = JSON.parse(j.corpo).error_description || txt; } catch (e) {}
    await alertaSicoob(env, 'freio', txt + ' Alguma rotina está acessando o Sicoob demais — veja em Situação dos pagamentos › Acessos ao Sicoob.');
  }
  return new Response(j.corpo || '', { status: j.status, headers: { 'Content-Type': (j.headers && j.headers['content-type']) || 'application/json', server: 'ponte/' + ((j.headers && j.headers.server) || '') } });
}
// Apps do portal Sicoob: SICOOB_CLIENT_ID (PIX/cobrança) · SICOOB_CLIENT_ID_CCO (extrato, Conta Corrente) ·
// SICOOB_CLIENT_ID_PAG (opcional: pagamentos/DDA num app separado, com IP cadastrado). Sem _PAG, pagamentos usam o app do extrato.
function clientSicoob(env, escopo) {
  escopo = escopo || '';
  if (/^pagamentos_/.test(escopo)) return env.SICOOB_CLIENT_ID_PAG || env.SICOOB_CLIENT_ID_CCO || env.SICOOB_CLIENT_ID;
  return (/^cco_/.test(escopo) && env.SICOOB_CLIENT_ID_CCO) || env.SICOOB_CLIENT_ID;
}
function pedirTokenSicoob(env, escopo) {
  return sicoobFetch(env, SICOOB_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: 'grant_type=client_credentials&client_id=' + encodeURIComponent(clientSicoob(env, escopo)) + '&scope=' + encodeURIComponent(escopo || ESCOPO_PIX),
  });
}

function chaveTokenSicoob(env, escopo) {
  escopo = escopo || ESCOPO_PIX;
  return escopo === ESCOPO_PIX ? 'sicoob:token' : escopo === ESCOPO_BOLETOS ? 'sicoob:token:boletos' : 'sicoob:token:' + escopo.replace(/\W+/g, '_') + ':' + String(clientSicoob(env, escopo)).slice(0, 8); // troca de app = token novo
}
const TOK_MEM = {};   // tokens do Sicoob na memória do servidor (economiza gravações do KV)
// Proteção contra o limite do Sicoob (429 = muitos pedidos de login): o app do extrato/DDA (SICOOB_CLIENT_ID_CCO) guarda o token no KV
// (cada rodada do cron começa do zero na memória e pedia login de novo) e, quando o Sicoob devolve 429, PARA de pedir por 15 min.
// Insistir enquanto está limitado só prolonga o bloqueio — foi o que travou o extrato e o DDA em dez/2026.
const SICOOB_ESPERA_429 = 15 * 60;
function chaveBloqSicoob(env, escopo) { return 'sicoob:bloq429:' + String(clientSicoob(env, escopo)).slice(0, 8); }
// Alerta ativo: quando o Sicoob trava (limite, fora do ar ou credencial recusada), avisa o Raul no celular — 1 vez por dia por motivo.
async function alertaSicoob(env, motivo, texto) {
  const k = 'alerta:sicoob:' + motivo + ':' + hojeLocal();
  if (await env.BLING_KV.get(k).catch(() => null)) return;
  await env.BLING_KV.put(k, '1', { expirationTtl: 86400 }).catch(() => {});
  const para = String(env.AVISO_MUDANCA || 'raul').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  try { await pushAvisar(env, { uso: true, titulo: '⚠️ Sicoob parou de responder ao app', cliente: texto, numero: '', valor: 0, forma: '' }, para); } catch (e) {}
}
// Vigia da ponte (VPS com IP fixo): GET /saude. Se não responder 2 vezes seguidas, ou se o A1 estiver a ≤ 20 dias de vencer, avisa o Raul (1x/dia).
async function vigiarPonte(env) {
  if (!env.SICOOB_PONTE_URL) return;
  const base = String(env.SICOOB_PONTE_URL).trim().replace(/\/api\/fwd\/?$/, '');
  if (/vercel\.app/.test(base)) return;            // a ponte antiga do Vercel não tem /saude
  let j = null, st = 0;
  try { const r = await fetch(base + '/saude', { cf: { cacheTtl: 0 } }); st = r.status; j = await r.json().catch(() => null); } catch (e) {}
  const falhas = Number((await env.BLING_KV.get('ponte:falhas').catch(() => null)) || 0);
  if (!j || !j.ok) {
    if (falhas + 1 >= 2) await alertaSicoob(env, 'ponte', 'A PONTE do Sicoob (servidor com IP fixo) não responde (' + (st || 'sem conexão') + '). Extrato, PIX, cobrança e DDA param. Veja no Lightsail se a máquina está ligada e rode: sudo ponte-status');
    if (falhas < 5) await env.BLING_KV.put('ponte:falhas', String(falhas + 1), { expirationTtl: 3600 }).catch(() => {});
    return;
  }
  if (falhas) await env.BLING_KV.delete('ponte:falhas').catch(() => {});
  // backup do app (12h e 19h na ponte): falhou, ou o último tem mais de 14 h → avisa o Raul (1x/dia)
  const bk = j.backup;
  if (bk && (!bk.ok || Date.now() - Number(bk.fim || 0) > 14 * 3600e3))
    await alertaSicoob(env, 'backup', bk.ok ? 'O backup do app não roda há mais de 14 h (último: ' + horaBR(bk.fim) + '). Veja no Lightsail: sudo ponte-status' : 'O backup do app FALHOU: ' + String(bk.erro || '').slice(0, 150));
  if (typeof j.certDias === 'number' && j.certDias <= 20) await alertaSicoob(env, 'certificado', 'O certificado A1 da JDFER na ponte vence em ' + j.certDias + ' dia(s). Renove e envie com: sudo ponte-cert arquivo.pfx');
}
function horaBR(ms) { return new Date(ms).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }); }
async function sicoobToken(env, escopo) {
  escopo = escopo || ESCOPO_PIX;
  const chave = chaveTokenSicoob(env, escopo);
  const c = TOK_MEM[chave];
  if (c && Date.now() < c.exp) return c.access;
  const cco = escopo !== ESCOPO_PIX && escopo !== ESCOPO_BOLETOS;
  // todo token (PIX, boletos, extrato) fica guardado enquanto vale: o mesmo login serve para todas as consultas desses minutos (Raul, 15/12/2026)
  { const kv = await env.BLING_KV.get(chave, 'json').catch(() => null);
    if (kv && kv.access && Date.now() < kv.exp) { TOK_MEM[chave] = kv; return kv.access; } }
  if (cco) {
    const bl = await env.BLING_KV.get(chaveBloqSicoob(env, escopo), 'json').catch(() => null);
    if (bl && Date.now() < bl.ate) throw new Error((bl.motivo === 'credencial' ? 'O Sicoob recusou a credencial do app "JDFER Baixa Contas a Pagar" (401). Verificar no Portal Sicoob Developers.' : 'Sicoob limitou os acessos (429 — muitas tentativas).') + ' O app tenta de novo sozinho depois das ' + horaBR(bl.ate) + '.');
  }
  let r, txt = '', j = {};
  for (let t = 0; t < 2; t++) {
    r = await pedirTokenSicoob(env, escopo);
    txt = await r.text();
    try { j = JSON.parse(txt); } catch (e) { j = {}; }
    if (r.ok && j.access_token) break;
    if (r.status === 429 || r.status === 400 || r.status === 401) break;   // limite ou recusa: repetir na hora não adianta
    if (t === 0) await new Promise(x => setTimeout(x, 2500));
  }
  if (r.status === 429 && cco) {
    const ate = Date.now() + SICOOB_ESPERA_429 * 1000;
    await env.BLING_KV.put(chaveBloqSicoob(env, escopo), JSON.stringify({ ate, escopo, motivo: 'limite' }), { expirationTtl: SICOOB_ESPERA_429 }).catch(() => {});
    await alertaSicoob(env, 'limite', 'O Sicoob limitou os acessos do app do extrato/DDA (429). As baixas automáticas ficam pausadas e voltam sozinhas.');
    throw new Error('Sicoob limitou os acessos (429 — muitas tentativas). O app espera e tenta de novo sozinho depois das ' + horaBR(ate) + '.');
  }
  if (r.status === 401 && cco && /invalid client/i.test(txt)) {   // credencial do app recusada: insistir não resolve — pausa 2 h e avisa
    const ate = Date.now() + 2 * 3600e3;
    await env.BLING_KV.put(chaveBloqSicoob(env, escopo), JSON.stringify({ ate, escopo, motivo: 'credencial' }), { expirationTtl: 2 * 3600 }).catch(() => {});
    await alertaSicoob(env, 'credencial', 'O Sicoob RECUSOU a credencial do app "JDFER Baixa Contas a Pagar" (401 Invalid client). Extrato, tarifas e baixas automáticas pararam. Verifique no Portal Sicoob Developers se o app está Ativo.');
    throw new Error('O Sicoob recusou a credencial do app "JDFER Baixa Contas a Pagar" (401 Invalid client). Verificar no Portal Sicoob Developers se o app está ativo. Nova tentativa depois das ' + horaBR(ate) + '.');
  }
  if (!r.ok || !j.access_token) {
    const info = 'status ' + r.status + ' · servidor ' + (r.headers.get('server') || '?') + ' · ' + (j.error_description || j.error || txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160));
    throw new Error('Sicoob recusou o acesso (' + r.status + '): ' + info);
  }
  const vida = Math.max(60, Number(j.expires_in || 300) - 30);
  TOK_MEM[chave] = { access: j.access_token, exp: Date.now() + vida * 1000 };
  await env.BLING_KV.put(chave, JSON.stringify(TOK_MEM[chave]), { expirationTtl: Math.max(60, vida) }).catch(() => {});
  return j.access_token;
}

async function sicoob(env, metodo, caminho, corpo) {
  if ((!env.SICOOB_MTLS && !env.SICOOB_PONTE_URL) || !env.SICOOB_CLIENT_ID) throw new Error('PIX do Sicoob ainda não ativado no Worker.');
  const tok = await sicoobToken(env);
  const r = await sicoobFetch(env, SICOOB_PIX + caminho, {
    method: metodo,
    headers: { Authorization: 'Bearer ' + tok, client_id: env.SICOOB_CLIENT_ID, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const ms = Array.isArray(j.mensagens) ? j.mensagens.map(x => (x.mensagem || '') + (x.codigo ? ' [código ' + x.codigo + ']' : '')).join(' | ') : '';
    throw new Error('Sicoob ' + r.status + ': ' + (ms || j.detail || j.title || j.mensagem || JSON.stringify(j).slice(0, 200)));
  }
  return j;
}

function txidNovo(tipo, id) {
  // 26 a 35 caracteres [A-Za-z0-9]: MA + P/N + id do Bling + sufixo aleatório
  const base = 'MA' + (tipo === 'nota' ? 'N' : 'P') + String(id).replace(/\D/g, '');
  const rnd = crypto.randomUUID().replace(/-/g, '').toUpperCase();
  return (base + 'X' + rnd).slice(0, 35);
}

// ---- dias úteis (fim de semana + feriados nacionais, inclusive Carnaval, Sexta-feira Santa e Corpus Christi) ----
function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(ano, mes - 1, dia, 12));
}
function feriado(iso) {
  const md = iso.slice(5);
  if (['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].includes(md)) return true;
  const p = pascoa(Number(iso.slice(0, 4))), rel = n => new Date(p.getTime() + n * 864e5).toISOString().slice(0, 10);
  return [rel(-48), rel(-47), rel(-2), rel(60)].includes(iso);   // Carnaval (seg e ter), Sexta-feira Santa, Corpus Christi
}
function diaUtil(iso) { const w = new Date(iso + 'T12:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && !feriado(iso); }
// vencimento em sábado, domingo ou feriado vale até o próximo dia útil (pagar nesse dia não é atraso)
function vencUtil(iso) { return iso && !diaUtil(iso) ? proxDiaUtil(iso) : iso; }
function diasAtraso(pago, venc) { if (!pago || !venc) return 0; const v = vencUtil(venc); return pago > v ? Math.round((Date.parse(pago) - Date.parse(v)) / 864e5) : 0; }
function proxDiaUtil(iso) { let d = iso; do { d = new Date(new Date(d + 'T12:00:00Z').getTime() + 864e5).toISOString().slice(0, 10); } while (!diaUtil(d)); return d; }
// validade do PIX: vencimento do pedido/NF + 1 dia útil, até 23:59 (Brasília). Vencido ou sem vencimento: hoje + 1 dia útil.
function validadePix(venc) {
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const base = /^\d{4}-\d{2}-\d{2}$/.test(String(venc || '')) && venc >= hoje ? venc : hoje;
  const dia = proxDiaUtil(base);
  return { dia, ms: Date.parse(dia + 'T23:59:59-03:00') };
}

// ---------------- Link curto + página de pagamento para o cliente ----------------
const CURTO_LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // sem 0/O, 1/I para não confundir
async function linkCurto(env, txid, expiraMs) {
  for (let t = 0; t < 5; t++) {
    const b = crypto.getRandomValues(new Uint8Array(6));
    const cod = Array.from(b, x => CURTO_LETRAS[x % CURTO_LETRAS.length]).join('');
    if (await env.BLING_KV.get('pixcurto:' + cod)) continue;
    await env.BLING_KV.put('pixcurto:' + cod, txid, { expirationTtl: Math.max(7 * 86400, Math.ceil(((expiraMs || Date.now()) - Date.now()) / 1000) + 30 * 86400) });
    return cod;
  }
  return '';
}
const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brlH = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// só o necessário para o cliente pagar (sem dados internos)
async function pixPublico(env, cod) {
  const txid = await env.BLING_KV.get('pixcurto:' + String(cod).toUpperCase());
  const reg = txid ? await env.BLING_KV.get('pix:' + txid, 'json') : null;
  if (!reg) return { ok: false, status: 'NAO_ENCONTRADO' };
  let status = reg.status || 'ATIVA';
  const expira = Number(reg.expira || (Number(reg.criado || 0) + 86400e3));
  if (status === 'ATIVA' && env.SICOOB_MTLS) {
    try { const c = await sicoob(env, 'GET', '/cob/' + txid); if (c.status === 'CONCLUIDA') status = 'PAGO'; else if (c.status && c.status !== 'ATIVA') status = 'CANCELADA'; } catch (e) {}
  }
  if (status === 'ATIVA' && Date.now() > expira) status = 'VENCIDA';
  if (status === 'PAGO' || status === 'CONCLUIDA') status = 'PAGO';
  return { ok: true, status, tipo: reg.tipo, numero: reg.numero, valor: reg.valor, cliente: reg.cliente || '', expira, copia: status === 'ATIVA' ? reg.copia : '' };
}

async function paginaPix(env, cod) {
  const LOGO = 'https://rauldneto.github.io/mais-acessivel-app/logo.jpg';
  const css = '*{box-sizing:border-box}body{margin:0;background:#eef2f1;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1c1c1e;-webkit-font-smoothing:antialiased}' +
    '.top{background:linear-gradient(135deg,#0a7d6b,#075e51);color:#fff;padding:16px 18px 64px}.tl{display:flex;align-items:center;gap:12px;max-width:460px;margin:0 auto}' +
    '.tl img{height:46px;background:#fff;border-radius:12px;padding:5px 9px}.tl b{font-size:17px;display:block}.tl small{opacity:.9;font-size:12.5px}' +
    '.seg{display:flex;align-items:center;justify-content:center;gap:6px;max-width:460px;margin:12px auto 0;font-size:12.5px;background:rgba(255,255,255,.14);border-radius:999px;padding:6px 12px}' +
    '.wrap{padding:0 14px}.card{background:#fff;margin:-46px auto 14px;max-width:460px;border-radius:22px;padding:22px 18px;box-shadow:0 10px 30px rgba(0,0,0,.08);text-align:center}' +
    '.ref{font-size:14px;color:#636366}.val{font-size:42px;font-weight:800;color:#0a7d6b;margin:4px 0 2px;letter-spacing:-.5px}.vld{display:inline-block;font-size:13px;color:#92400e;background:#fef3c7;border-radius:999px;padding:4px 12px;font-weight:600}' +
    '.cli{font-size:13px;color:#636366;margin-top:8px}' +
    '.btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;border:0;border-radius:14px;background:#16a34a;color:#fff;font:inherit;font-size:17px;font-weight:800;padding:16px;margin-top:16px;cursor:pointer;text-decoration:none}' +
    '.btn.sec{background:#fff;color:#0a7d6b;border:2px solid #0a7d6b;margin-top:10px}.btn.ok{background:#0a7d6b;color:#fff}' +
    '.msg{font-size:13px;color:#15803d;margin-top:8px;min-height:18px}' +
    '.passos{text-align:left;background:#f7f9f8;border-radius:14px;padding:12px 14px;margin-top:14px;font-size:14px;line-height:1.6}.passos b{color:#0a7d6b}' +
    '.conf{max-width:460px;margin:0 auto 14px;background:#fff;border-radius:18px;padding:16px 18px;box-shadow:0 6px 18px rgba(0,0,0,.05)}' +
    '.conf h3{margin:0 0 10px;font-size:15px;display:flex;align-items:center;gap:8px}.ln{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid #f0f0f3;font-size:13.5px}.ln span{color:#636366}.ln b{text-align:right}' +
    '.alerta{margin-top:10px;font-size:12.5px;color:#475569;background:#f1f5f9;border-radius:12px;padding:10px 12px;line-height:1.5}' +
    '.qr{margin:14px auto 4px;width:190px;min-height:190px}.qr svg{width:190px;height:190px}.ou{font-size:12px;color:#8e8e93}' +
    'details{margin-top:12px;text-align:left}summary{cursor:pointer;color:#0a7d6b;font-weight:700;font-size:14px}.cod{width:100%;margin-top:8px;font-size:11px;font-family:monospace;border:1px solid #e5e5ea;border-radius:10px;padding:8px;height:70px;resize:none;color:#555}' +
    '.st{font-size:22px;font-weight:800;margin:12px 0 6px}.st.pago{color:#16a34a}.st.off{color:#b91c1c}.rod{font-size:12px;color:#8e8e93;text-align:center;padding:4px 20px 26px;line-height:1.6}';
  const html = (corpo, titulo, desc) => new Response('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escH(titulo) + '</title><meta property="og:title" content="' + escH(titulo) + '"><meta property="og:description" content="' + escH(desc) + '">' +
    '<meta property="og:image" content="' + LOGO + '"><meta name="robots" content="noindex"><meta name="theme-color" content="#0a7d6b"><style>' + css + '</style></head><body>' +
    '<div class="top"><div class="tl"><img src="' + LOGO + '" alt="Mais Acessível"><div><b>Mais Acessível</b><small>JDFER Comércio e Serviços Ltda</small></div></div>' +
    '<div class="seg">🔒 Pagamento seguro via PIX · Banco Sicoob</div></div><div class="wrap">' + corpo + '</div>' +
    '<div class="rod">Mais Acessível · Goiânia/GO<br>Nunca pedimos senha, código de verificação ou dados de cartão.</div></body></html>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' } });
  const txid = await env.BLING_KV.get('pixcurto:' + String(cod).toUpperCase());
  const reg = txid ? await env.BLING_KV.get('pix:' + txid, 'json') : null;
  if (!reg) return html('<div class="card"><div class="st off">Link não encontrado</div><p>Este link de pagamento não existe ou já expirou. Fale com quem te atendeu para receber um novo.</p></div>', 'Pagamento PIX · Mais Acessível', 'Link não encontrado');
  let status = reg.status || 'ATIVA';
  const expira = Number(reg.expira || (Number(reg.criado || 0) + 86400e3));
  if (status === 'ATIVA' && env.SICOOB_MTLS) {   // confere na hora se já foi pago ou cancelado
    try { const c = await sicoob(env, 'GET', '/cob/' + txid); if (c.status === 'CONCLUIDA') status = 'PAGO'; else if (c.status && c.status !== 'ATIVA') status = 'CANCELADA'; } catch (e) {}
  }
  const ref = (reg.tipo === 'nota' ? 'Nota fiscal nº ' : 'Pedido nº ') + escH(reg.numero);
  const vd = new Date(expira - 3 * 3600e3).toISOString();
  const validade = vd.slice(8, 10) + '/' + vd.slice(5, 7) + '/' + vd.slice(0, 4) + ' às ' + vd.slice(11, 16);
  const titulo = 'Pagamento PIX · Mais Acessível · ' + (reg.tipo === 'nota' ? 'NF ' : 'Pedido ') + reg.numero;
  const topo = '<div class="ref">' + ref + '</div><div class="val">R$ ' + brlH(reg.valor) + '</div>';
  if (status === 'PAGO') return html('<div class="card">' + topo + '<div class="st pago">✅ Pagamento recebido</div><p>Obrigado! Já recebemos este pagamento. Não é preciso pagar de novo.</p></div>', titulo, 'Pagamento recebido');
  if (status === 'CANCELADA') return html('<div class="card">' + topo + '<div class="st off">PIX cancelado</div><p>Este PIX foi cancelado. Fale com quem te atendeu para receber um novo link.</p></div>', titulo, 'PIX cancelado');
  if (Date.now() > expira) return html('<div class="card">' + topo + '<div class="st off">PIX vencido</div><p>Este PIX venceu em ' + validade + '. Fale com quem te atendeu para receber um novo link.</p></div>', titulo, 'PIX vencido');
  const corpo = '<div class="card">' + topo + '<div class="vld">⏰ Válido até ' + validade + '</div>' + (reg.cliente ? '<div class="cli">' + escH(reg.cliente) + '</div>' : '') +
    '<button class="btn" id="banco">🏦 Pagar no app do meu banco</button>' +
    '<button class="btn sec" id="cp">📋 Copiar código PIX</button><div class="msg" id="msg"></div>' +
    '<div class="passos"><b>1.</b> Toque em <b>Pagar no app do meu banco</b> (ou copie o código)<br><b>2.</b> No app do banco, entre em <b>PIX › Pix Copia e Cola</b><br><b>3.</b> Cole o código, <b>confira o recebedor</b> abaixo e confirme</div>' +
    '<details><summary>Ver o código PIX</summary><textarea class="cod" id="cod" readonly>' + escH(reg.copia) + '</textarea></details>' +
    '<div class="qr" id="qr"></div><div class="ou">No computador? Leia o QR Code com a câmera do app do banco.</div></div>' +
    '<div class="conf"><h3>🛡️ Confira antes de pagar</h3>' +
    '<div class="ln"><span>Recebedor</span><b>JDFER COMÉRCIO E SERVIÇOS LTDA</b></div>' +
    '<div class="ln"><span>CNPJ</span><b>35.017.646/0001-66</b></div>' +
    '<div class="ln"><span>Banco</span><b>Sicoob</b></div>' +
    '<div class="ln"><span>Valor</span><b>R$ ' + brlH(reg.valor) + '</b></div>' +
    '<div class="ln"><span>Referente a</span><b>' + ref + '</b></div>' +
    '<div class="alerta">No app do seu banco, antes de confirmar, o recebedor deve aparecer como <b>JDFER COMÉRCIO E SERVIÇOS LTDA</b> e o valor deve ser <b>R$ ' + brlH(reg.valor) + '</b>. Se algo for diferente, não pague e fale com a gente.</div></div>' +
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js"></script><script>' +
    'var c=document.getElementById("cod").value,m=document.getElementById("msg");' +
    'function copiar(fim){var ok=function(){fim&&fim(true);};try{navigator.clipboard.writeText(c).then(ok).catch(function(){var t=document.getElementById("cod");t.parentNode.open=true;t.select();try{document.execCommand("copy");ok();}catch(e){fim&&fim(false);}});}catch(e){fim&&fim(false);}}' +
    'document.getElementById("cp").onclick=function(){var b=this;copiar(function(ok){if(ok){b.textContent="✓ Código copiado";b.className="btn ok";m.textContent="Agora abra o app do seu banco › PIX › Pix Copia e Cola e cole o código.";}else{document.querySelector("details").open=true;m.textContent="Selecione o código abaixo e copie.";}});};' +
    'document.getElementById("banco").onclick=function(){copiar(function(){' +
      'if(navigator.share){navigator.share({text:c}).catch(function(){});m.textContent="Código copiado. Escolha o app do seu banco na lista ou abra o banco e use Pix Copia e Cola.";}' +
      'else{m.textContent="Código copiado. Abra o app do seu banco › PIX › Pix Copia e Cola e cole.";}});};' +
    'try{var q=qrcode(0,"M");q.addData(c);q.make();document.getElementById("qr").innerHTML=q.createSvgTag({cellSize:4,margin:1});}catch(e){}</script>';
  return html(corpo, titulo, 'R$ ' + brlH(reg.valor) + ' · válido até ' + validade + ' · Recebedor JDFER Comércio e Serviços Ltda');
}

async function gerarPix(env, b) {
  const valor = Math.round(Number(b.valor) * 100) / 100;
  if (!(valor > 0) || valor > 1e7) return { ok: false, erro: 'Valor inválido.' };
  if (!b.id || !b.tipo) return { ok: false, erro: 'Faltou o pedido/nota.' };
  if (!env.PIX_CHAVE) return { ok: false, erro: 'Chave PIX não configurada no Worker.' };
  const txid = txidNovo(b.tipo, b.id);
  const doc = String(b.doc || '').replace(/\D/g, '');
  const nome = String(b.cliente || '').slice(0, 200);
  const parcela = b.parcela && typeof b.parcela === 'object' ? { chave: String(b.parcela.chave || '').slice(0, 60), venc: soData(b.parcela.venc), valor: r2(b.parcela.valor), contaId: b.parcela.contaId || 0 } : null;
  // PIX de uma parcela: vale até o vencimento DELA + 1 dia útil
  // já existe PIX valendo para a mesma parcela e o mesmo valor? devolve o mesmo (cliques repetidos não geram PIX duplicado)
  if (!b.novo) {
    const ja = ((await env.BLING_KV.get('pixdoc:' + b.tipo + ':' + b.id, 'json')) || []).filter(x => !x.cancelado && Date.now() < Number(x.expira || 0) && Math.abs(Number(x.valor) - valor) < 0.01 && (x.parcela || '') === ((parcela && parcela.chave) || '')).pop();
    const rj = ja && await env.BLING_KV.get('pix:' + ja.txid, 'json');
    if (rj && rj.status !== 'PAGO' && rj.status !== 'CANCELADA' && rj.copia) {
      const d = new Date(Number(rj.expira) - 3 * 3600e3).toISOString().slice(0, 10);
      return { ok: true, reaproveitado: true, txid: rj.txid, curto: rj.curto || '', copiaECola: rj.copia, validade: d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) + ' 23:59', expira: rj.expira };
    }
  }
  const vencs = (parcela && parcela.venc ? [parcela.venc] : [b.venc].concat(Array.isArray(b.contas) ? b.contas.map(c => c && c.venc) : [])).filter(v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))).sort();
  const val = validadePix(vencs[0]);
  const corpo = {
    calendario: { expiracao: Math.max(3600, Math.floor((val.ms - Date.now()) / 1000)) },
    valor: { original: valor.toFixed(2) },
    chave: env.PIX_CHAVE,
    solicitacaoPagador: ((b.tipo === 'nota' ? 'NF ' : 'Pedido ') + String(b.numero || '') + (b.extraConta ? ' - cobrança extra' : parcela && b.nParcelas > 1 ? ' - parcela venc. ' + brData(parcela.venc) : '')).slice(0, 140),
    infoAdicionais: [{ nome: b.tipo === 'nota' ? 'Nota fiscal' : 'Pedido', valor: String(b.numero || '').slice(0, 50) }],
  };
  if (nome && (doc.length === 11 || doc.length === 14)) corpo.devedor = doc.length === 14 ? { cnpj: doc, nome } : { cpf: doc, nome };
  const c = await sicoob(env, 'PUT', '/cob/' + txid, corpo);
  let contas = Array.isArray(b.contas) ? b.contas.slice(0, 24).map(x => ({ id: x.id, valor: Number(x.valor || 0), venc: x.venc || '' })) : [];
  if (parcela && parcela.contaId) contas = contas.filter(x => String(x.id) === String(parcela.contaId));   // baixa só a conta desta parcela
  const reg = { txid, tipo: b.tipo, id: b.id, numero: b.numero || '', valor, cliente: nome, doc, usuario: String(b.usuario || '').slice(0, 60),
    total: Number(b.total || 0), aReceber: Number(b.aReceber || 0), contas, parcela, extraConta: b.extraConta || 0,
    criado: Date.now(), expira: val.ms, venc: vencs[0] || '', copia: c.brcode || '', status: c.status || 'ATIVA' };
  await env.BLING_KV.put('pix:' + txid, JSON.stringify(reg), { expirationTtl: 90 * 86400 });
  // lista por pedido/nota, para mostrar no app e conciliar pagamentos parciais
  const k = 'pixdoc:' + b.tipo + ':' + b.id;
  const lista = (await env.BLING_KV.get(k, 'json')) || [];
  lista.push({ txid, valor, criado: reg.criado, expira: val.ms, parcela: (parcela && parcela.chave) || '' });
  await env.BLING_KV.put(k, JSON.stringify(lista.slice(-20)), { expirationTtl: 90 * 86400 });
  await abertosVelho(env);
  reg.curto = await linkCurto(env, txid, val.ms);
  await env.BLING_KV.put('pix:' + txid, JSON.stringify(reg), { expirationTtl: 90 * 86400 });
  return { ok: true, txid, curto: reg.curto, copiaECola: c.brcode || '', validade: val.dia.slice(8, 10) + '/' + val.dia.slice(5, 7) + '/' + val.dia.slice(0, 4) + ' 23:59', expira: val.ms };
}

// ---- Cobrança extra: despesa nova depois do pedido/nota (ex.: já pagou e surgiu outro item/frete) ----
// Cria a conta a receber no Bling (para a baixa automática ter onde cair) e gera a cobrança:
//  pix    → conta com forma PIX na conta Sicoob + PIX do Sicoob (baixa sozinha quando pagar)
//  boleto → conta com forma "Boleto - Bling Conta" (a Bling Conta emite o boleto e dá a baixa sozinha quando pagar)
const FORMA_EXTRA = { pix: { forma: 3901857, portador: 14890739452 }, boleto: { forma: 11272919, portador: 14893994469 } };
const CAT_VENDAS = 14634451775;   // Vendas de mercadorias
async function cobrancaExtra(env, b) {
  const valor = r2(b.valor);
  if (!(valor > 0) || valor > 1e6) return { ok: false, erro: 'Informe o valor da cobrança.' };
  const f = FORMA_EXTRA[b.forma];
  if (!f) return { ok: false, erro: 'Escolha PIX ou boleto (link de cartão entra com a nova maquininha).' };
  if (!b.contatoId) return { ok: false, erro: 'Cliente sem cadastro no Bling (falta o contato).' };
  const hoje = hojeLocal();
  const venc = soData(b.venc) && soData(b.venc) >= hoje ? soData(b.venc) : (b.forma === 'boleto' ? somaDias(hoje, 3) : hoje);
  const ref = (b.tipo === 'nota' ? 'NF nº ' : 'pedido de venda nº ') + String(b.numero || '');
  const motivo = String(b.motivo || '').trim().slice(0, 200);
  const historico = 'Ref. ao ' + ref + ' | ' + (b.forma === 'pix' ? 'PIX' : 'BOLETO') + ' - cobrança extra' + (motivo ? ': ' + motivo : '') + ' (app Mais Acessível' + (b.usuario ? ', ' + String(b.usuario).slice(0, 40) : '') + ')';
  const tok = await tokenValido(env);
  const r = await fetch(API + '/contas/receber', {
    method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ vencimento: venc, valor, contato: { id: Number(b.contatoId) }, formaPagamento: { id: f.forma }, portador: { id: f.portador }, categoria: { id: CAT_VENDAS },
      dataEmissao: hoje, competencia: hoje, historico, numeroDocumento: String(b.numero || '').slice(0, 20) + '-EXTRA' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, erro: 'O Bling não criou a conta a receber: ' + ((j.error && (j.error.description || j.error.message || JSON.stringify(j.error.fields || ''))) || r.status) };
  const contaId = (j.data && j.data.id) || j.id;
  await logAcao(env, { acao: 'cobranca_extra', tipo: b.tipo, id: b.id, numero: b.numero, cliente: b.cliente, valor, contaId, forma: b.forma, por: b.usuario || '',
    detalhe: 'Cobrança extra de R$ ' + valor.toFixed(2) + ' (' + (b.forma === 'pix' ? 'PIX' : 'boleto Bling Conta') + ', venc. ' + brData(venc) + ') criada no Contas a Receber do Bling' + (motivo ? ' — ' + motivo : '') + (b.usuario ? ' por ' + b.usuario : '') + '.' });
  const extras = (await env.BLING_KV.get('extras:' + b.tipo + ':' + b.id, 'json')) || [];
  extras.push({ contaId, valor, venc, forma: b.forma, motivo, criado: Date.now(), por: b.usuario || '' });
  await env.BLING_KV.put('extras:' + b.tipo + ':' + b.id, JSON.stringify(extras.slice(-20)), { expirationTtl: 180 * 86400 });
  if (b.forma === 'pix') {
    const px = await gerarPix(env, { tipo: b.tipo, id: b.id, numero: b.numero, valor, venc, cliente: b.cliente, doc: b.doc, total: valor, aReceber: valor,
      contas: [{ id: contaId, valor, venc }], extraConta: contaId, parcela: { chave: 'x' + contaId, venc, valor, contaId }, usuario: b.usuario });
    return Object.assign({}, px, { contaId, venc });
  }
  // boleto: a Bling Conta emite sozinha; confere se o link do boleto já saiu
  let link = '';
  for (let i = 0; i < 3 && !link; i++) {
    await new Promise(x => setTimeout(x, 2000 * (i + 1)));
    const c = ((await bling(env, '/contas/receber/' + contaId).catch(() => null)) || {}).data || {};
    link = c.linkBoleto || '';
  }
  await abertosVelho(env);
  return { ok: true, contaId, venc, boleto: link, aviso: link ? '' : 'Conta criada no Bling com a forma Boleto - Bling Conta. O boleto ainda não apareceu: abra a conta no Bling e clique em emitir boleto.' };
}

// cancela a cobrança no Sicoob (o QR Code para de aceitar pagamento). Padrão do Banco Central: PATCH /cob/{txid} status REMOVIDA_PELO_USUARIO_RECEBEDOR
async function cancelarPix(env, txid, usuario) {
  if (!txid) return { ok: false, erro: 'Faltou o txid.' };
  const atual = await sicoob(env, 'GET', '/cob/' + txid);
  if (atual.status === 'CONCLUIDA') return { ok: false, pago: true, erro: 'Este PIX já foi pago — não dá para cancelar.' };
  if (atual.status !== 'ATIVA') return { ok: true, status: atual.status, jaEstava: true };
  const c = await sicoob(env, 'PATCH', '/cob/' + txid, { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' });
  const reg = await env.BLING_KV.get('pix:' + txid, 'json');
  if (reg) {
    reg.status = 'CANCELADA'; reg.canceladoEm = Date.now(); reg.canceladoPor = usuario;
    await env.BLING_KV.put('pix:' + txid, JSON.stringify(reg), { expirationTtl: 90 * 86400 });
    const k = 'pixdoc:' + reg.tipo + ':' + reg.id;
    const lista = ((await env.BLING_KV.get(k, 'json')) || []).map(x => x.txid === txid ? Object.assign({}, x, { cancelado: Date.now() }) : x);
    await env.BLING_KV.put(k, JSON.stringify(lista), { expirationTtl: 90 * 86400 });
    await logAcao(env, { acao: 'pix_cancelado', tipo: reg.tipo, id: reg.id, numero: reg.numero, cliente: reg.cliente, txid, valor: reg.valor,
      detalhe: 'PIX de R$ ' + Number(reg.valor || 0).toFixed(2) + ' cancelado' + (usuario ? ' por ' + usuario : '') + ' (QR Code não aceita mais pagamento).' });
  }
  await abertosVelho(env);
  return { ok: true, status: c.status || 'REMOVIDA_PELO_USUARIO_RECEBEDOR' };
}

// ---------------- Pagamentos: confere PIX recebidos e planeja/executa as ações no Bling ----------------
const PORTADOR_SICOOB = 14890739452;   // conta "Sicoob" no Bling

async function registrarErro(env, msg) {
  const e = (await env.BLING_KV.get('erros', 'json')) || { total: 0, seguidos: 0, ultimos: [] };
  if (!msg) { if (e.seguidos) { e.seguidos = 0; e.ultimoOk = Date.now(); await env.BLING_KV.put('erros', JSON.stringify(e)); } else if (!e.ultimoOk || Date.now() - e.ultimoOk > 3600e3) { e.ultimoOk = Date.now(); await env.BLING_KV.put('erros', JSON.stringify(e)); } return; }
  // mesmo erro repetido em menos de 30 min: não grava de novo (economiza gravações do KV)
  const ult = (e.ultimos || [])[0];
  if (ult && ult.msg === msg.slice(0, 300) && Date.now() - ult.quando < 30 * 60e3) return;
  e.total++; e.seguidos++; e.ultimo = Date.now();
  e.ultimos = [{ quando: Date.now(), msg: msg.slice(0, 300) }].concat(e.ultimos || []).slice(0, 40);
  await env.BLING_KV.put('erros', JSON.stringify(e));
}

async function logAcao(env, a) {
  const lista = (await env.BLING_KV.get('acoes', 'json')) || [];
  lista.push(Object.assign({ quando: Date.now() }, a));
  await env.BLING_KV.put('acoes', JSON.stringify(lista.slice(-300)));
  // pagamento confirmado → notificação no Chrome de todos os inscritos (mesmo com o app fechado)
  if (a.acao === 'pix_pago' || a.acao === 'boleto_pago') {
    const t = Date.parse(a.horario || '');
    if (isNaN(t) || Date.now() - t < 2 * 86400e3) {   // não avisa pagamento antigo achado em conferência retroativa
      try { await pushAvisar(env, { tipo: a.tipo, numero: a.numero || '', valor: Number(a.valor || 0), cliente: a.cliente || a.pagador || '', forma: a.acao === 'boleto_pago' ? 'boleto' : 'PIX' }, await destinosAviso(env, a, a.acao === 'boleto_pago')); } catch (e) {}
    }
  }
}

// ---------------- Consumo do plano grátis do Cloudflare (aviso antes de acabar) ----------------
// Lê as estatísticas do dia (o limite zera às 21h de Brasília = 00h UTC) pela API do Cloudflare e avisa quando passar de 70% / 90%.
// Precisa do segredo CF_API_TOKEN (token com permissão "Account Analytics: Read"). Sem ele, não faz nada.
const CF_CONTA = 'b1227592690312fc1ee86c5994980366';
const USO_LIMITES = { requisicoes: { nome: 'Chamadas ao servidor', max: 100000 }, leituras: { nome: 'Leituras do KV', max: 100000 },
  gravacoes: { nome: 'Gravações do KV', max: 1000 }, exclusoes: { nome: 'Exclusões do KV', max: 1000 }, listagens: { nome: 'Listagens do KV', max: 1000 } };
async function verificarUso(env, agora) {
  if (!env.CF_API_TOKEN) return { semToken: true };
  if (!agora) {   // no máximo 1 vez por hora, sem gastar gravação (guarda no cache do Cloudflare)
    const cache = caches.default, chave = new Request('https://uso.interno/ultimo');
    if (await cache.match(chave)) return { pulou: true };
    await cache.put(chave, new Response('1', { headers: { 'Cache-Control': 'max-age=3300' } }));
  }
  const hoje = new Date().toISOString().slice(0, 10);
  const q = 'query($c:String!,$d:Date!){viewer{accounts(filter:{accountTag:$c}){' +
    'kv:kvOperationsAdaptiveGroups(limit:20,filter:{date:$d}){sum{requests}dimensions{actionType}}' +
    'w:workersInvocationsAdaptive(limit:100,filter:{date:$d}){sum{requests}}}}}';
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: 'Bearer ' + env.CF_API_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q, variables: { c: CF_CONTA, d: hoje } }) });
  const j = await r.json().catch(() => ({}));
  const conta = j && j.data && j.data.viewer && j.data.viewer.accounts && j.data.viewer.accounts[0];
  if (!conta) { const e = { quando: Date.now(), erro: 'Não consegui ler o consumo: ' + JSON.stringify((j && j.errors) || j).slice(0, 200) }; await env.BLING_KV.put('uso:estado', JSON.stringify(e)); return e; }
  const kv = {}; (conta.kv || []).forEach(g => { kv[g.dimensions.actionType] = (kv[g.dimensions.actionType] || 0) + Number(g.sum.requests || 0); });
  const uso = { requisicoes: (conta.w || []).reduce((t, g) => t + Number(g.sum.requests || 0), 0), leituras: kv.read || 0, gravacoes: kv.write || 0, exclusoes: kv.delete || 0, listagens: kv.list || 0 };
  const itens = Object.keys(USO_LIMITES).map(k => ({ k, nome: USO_LIMITES[k].nome, usado: uso[k], max: USO_LIMITES[k].max, pct: Math.round(100 * uso[k] / USO_LIMITES[k].max) }));
  const pior = itens.reduce((a, b) => (b.pct > a.pct ? b : a), itens[0]);
  const nivel = pior.pct >= 90 ? 90 : pior.pct >= 70 ? 70 : 0;
  const ant = (await env.BLING_KV.get('uso:estado', 'json')) || {};
  const est = { quando: Date.now(), dia: hoje, itens, nivel, avisado: ant.dia === hoje ? (ant.avisado || 0) : 0 };
  if (nivel && nivel > est.avisado) {   // avisa uma vez por nível por dia (70% e 90%)
    est.avisado = nivel;
    const txt = pior.nome + ' em ' + pior.pct + '% do limite grátis de hoje (' + pior.usado + ' de ' + pior.max + '). Zera às 21h.';
    try { await pushAvisar(env, { uso: true, cliente: txt, numero: '', valor: 0, forma: '' }, String(env.USO_AVISAR || 'raul').toLowerCase().split(',').map(x => x.trim())); } catch (e) {}
    await logAcao(env, { acao: 'uso_alerta', modo: 'real', detalhe: '⚠️ Consumo do servidor: ' + txt });
  }
  // grava só quando muda de nível ou a cada ~3 h (para não gastar gravação à toa)
  if (agora || nivel !== ant.nivel || est.avisado !== ant.avisado || ant.dia !== hoje || Date.now() - Number(ant.quando || 0) > 3 * 3600e3) await env.BLING_KV.put('uso:estado', JSON.stringify(est));
  return est;
}

// ---------------- Notificação no navegador (Web Push, sem custo) ----------------
// O servidor cria sozinho o par de chaves VAPID (guardado no KV) e manda um "toque" vazio para cada navegador inscrito;
// o sw.js do app busca /push/ultimos e mostra a notificação. Navegador inscrito que sumiu (404/410) sai da lista.
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function vapid(env) {
  let v = await env.BLING_KV.get('push:vapid', 'json');
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    v = { pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
    await env.BLING_KV.put('push:vapid', JSON.stringify(v));
  }
  return v;
}
async function vapidJwt(env, aud) {
  const v = await vapid(env);
  const enc = o => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const corpo = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://rauldneto.github.io' });
  const chave = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const ass = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, chave, new TextEncoder().encode(corpo));
  return { jwt: corpo + '.' + b64u(ass), pub: v.pub };
}
async function pushTocar(env, subs) {
  const vivos = [], porAud = {};
  let ok = 0;
  for (const s of subs) {
    try {
      const aud = new URL(s.endpoint).origin;
      if (!porAud[aud]) porAud[aud] = await vapidJwt(env, aud);
      const r = await fetch(s.endpoint, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', Authorization: 'vapid t=' + porAud[aud].jwt + ', k=' + porAud[aud].pub, 'Content-Length': '0' } });
      if (r.status === 404 || r.status === 410) continue;
      if (r.ok) { ok++; s.ultimoOk = Date.now(); } else s.ultimoErro = r.status;
      vivos.push(s);
    } catch (e) { vivos.push(s); }
  }
  return { ok, vivos };
}
// Quem recebe o aviso de pagamento: Raul e Renata recebem TODOS (AVISO_TODOS);
// os demais só o do próprio pedido/nota — quem gerou o PIX no app e o vendedor do documento no Bling.
function normNome(x) { return String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
// "ricardocarrijo" = "RICARDO SILVA CARRIJO"; "luis" = "LUIS MIGUEL ..."; "renatasimao" = "RENATA SIMÃO FONSECA"
// (o usuário é o primeiro nome seguido de alguns dos sobrenomes, na ordem; pode pular nomes do meio)
function usuarioEhVendedor(usuario, vendedor) {
  const nu = normNome(usuario), tk = String(vendedor || '').split(/\s+/).map(normNome).filter(Boolean);
  if (nu.length < 3 || !tk.length || !nu.startsWith(tk[0])) return false;
  const anda = (resto, i) => !resto || tk.slice(i).some((t, j) => resto.startsWith(t) ? anda(resto.slice(t.length), i + j + 1) : (t.startsWith(resto) && resto.length >= 3));
  return anda(nu.slice(tk[0].length), 1);
}
async function destinosAviso(env, a, semTodos) {
  // semTodos (boleto): Raul e Renata recebem o RESUMO do retorno (com "Já vi"), não um aviso por boleto
  const quem = new Set(semTodos ? [] : String(env.AVISO_TODOS || 'raul,renatasimao').toLowerCase().split(',').map(x => x.trim()).filter(Boolean));
  if (a.usuarioPix) quem.add(String(a.usuarioPix).toLowerCase());
  let vend = a.vendedor || '';
  if (!vend && a.id) {
    try {
      const d = ((await bling(env, (a.tipo === 'nota' ? '/nfe/' : '/pedidos/vendas/') + a.id)) || {}).data || {};
      vend = (await vendedores(env))[d.vendedor && d.vendedor.id] || '';
    } catch (e) {}
  }
  if (normNome(vend)) {
    const usuarios = new Set(((await env.BLING_KV.get('push:subs', 'json')) || []).map(x => String(x.usuario || '').toLowerCase()).filter(Boolean));
    for (const u of usuarios) if (usuarioEhVendedor(u, vend)) quem.add(u);
  }
  return [...quem];
}
// ---------------- Vigia de baixa em DUPLICIDADE (ex.: retorno do Sicoob importado de novo no Bling) ----------------
// De hora em hora (no minuto :50), confere as contas a receber de boleto (Sicoob) recebidas nos últimos 20 dias:
// conta com mais de um recebimento e saldo negativo = recebida em dobro → avisa Raul e Renata (uma vez por conta).
async function vigiarDuplicidade(env, forcar) {
  const hoje = hojeLocal();
  const lista = await paginas(env, '/contas/receber?situacoes[]=2&tipoFiltroData=R&dataInicial=' + somaDias(hoje, -20) + '&dataFinal=' + hoje + '&idPortador=' + PORTADOR_SICOOB, 3);
  const bol = lista.filter(c => Number(c.formaPagamento && c.formaPagamento.codigoFiscal) === 15);
  const achados = [];
  let olhadas = 0;
  for (const c of bol) {
    if (olhadas >= 25) break;   // limite por rodada (poupa o Bling); o resto fica para a próxima hora
    const ck = 'dupok:' + c.id;
    if (!forcar && await env.BLING_KV.get(ck)) continue;
    olhadas++;
    const d = ((await bling(env, '/contas/receber/' + c.id).catch(() => null)) || {}).data;
    if (!d) continue;
    const nb = (d.borderos || []).length, saldo = Number(d.saldo || 0);
    if (nb > 1 && saldo < -0.01) {
      const ja = await env.BLING_KV.get('dupaviso:' + c.id);
      const it = { contaId: c.id, nf: (d.origem && d.origem.numero) || '', cliente: (d.contato && d.contato.nome) || '', valor: Number(d.valor || 0), saldo, borderos: d.borderos, historico: String(d.historico || '').slice(0, 160) };
      achados.push(it);
      if (!ja) {
        await env.BLING_KV.put('dupaviso:' + c.id, '1', { expirationTtl: 90 * 86400 });
        await logAcao(env, { acao: 'duplicidade', tipo: 'nota', numero: it.nf, cliente: it.cliente, valor: it.valor, detalhe: 'Conta ' + c.id + ' recebida em DUPLICIDADE no Bling: ' + nb + ' recebimentos, saldo R$ ' + saldo.toFixed(2) + ' (' + it.historico + ')' });
        try {
          await pushAvisar(env, { uso: true, titulo: '⚠️ Baixa em DUPLICIDADE no Bling', cliente: 'NF ' + it.nf + ' · ' + String(it.cliente).slice(0, 30) + ' — ' + nb + ' recebimentos na mesma parcela (saldo R$ ' + saldo.toFixed(2).replace('.', ',') + '). Provável retorno do Sicoob importado de novo no Bling — apague o lançamento repetido.', numero: '', valor: 0, forma: '' },
            String(env.AVISO_RETORNO || 'raul,renatasimao').toLowerCase().split(',').map(x => x.trim()).filter(Boolean));
        } catch (e) {}
      }
    } else {
      // conta ok: só volta a conferir depois de 2 dias (um retorno importado tarde ainda é pego dentro dos 20 dias)
      await env.BLING_KV.put(ck, '1', { expirationTtl: 2 * 86400 });
    }
  }
  await env.BLING_KV.put('dup:ultima', JSON.stringify({ ts: Date.now(), conferidas: olhadas, total: bol.length, achados }));
  return { ok: true, conferidas: olhadas, total: bol.length, achados };
}
// ---------------- Retorno de boletos Sicoob: resumo para Raul e Renata, com "Já vi" ----------------
// Cada boleto pago entra num lote aberto; 5 min sem boleto novo, o lote vira um "retorno" e é avisado.
// status: baixado | simulado | erro | ja-recebida | bling-conta | pendente (não bateu com conta no Bling)
async function retornoRegistrar(env, x, m, status, extra) {
  const conta = (m && m.conta) || {};
  const it = Object.assign({
    nn: x.nossoNumero || '', seu: x.seuNumero || '', numero: conta.numero || '', origemTipo: conta.origemTipo || '', contaId: conta.id || 0,
    cliente: conta.cliente || x.pagadorNome || '', pagador: x.pagadorNome || '', doc: x.pagadorDoc || '',
    venc: x.dataVencimento || conta.venc || '', liq: x.dataLiquidacao || '', credito: x.dataCredito || '', atraso: diasAtraso(x.dataLiquidacao, x.dataVencimento || conta.venc || ''),
    valorTitulo: Number(x.valorTitulo || 0), valorConta: Number(conta.valor || 0), pago: Number(x.pago || 0), mora: Number(x.mora || 0), multa: Number(x.multa || 0), desconto: Number(x.desconto || 0), tarifa: Number(x.tarifa || 0),
    status, motivo: (m && m.motivo) || '', quando: Date.now()
  }, extra || {});
  const ab = (await env.BLING_KV.get('retorno:aberto', 'json')) || { itens: [], inicio: Date.now() };
  const i = ab.itens.findIndex(y => y.nn && y.nn === it.nn);
  if (i >= 0) ab.itens[i] = Object.assign(ab.itens[i], it); else ab.itens.push(it);
  ab.ult = Date.now();
  await env.BLING_KV.put('retorno:aberto', JSON.stringify(ab));
}
async function retornoFechar(env, forcar) {
  const ab = await env.BLING_KV.get('retorno:aberto', 'json');
  if (!ab || !ab.itens || !ab.itens.length) return null;
  if (!forcar && Date.now() - Number(ab.ult || 0) < 4 * 60e3) return null;
  await env.BLING_KV.delete('retorno:aberto');
  const modo = 'real';
  const total = Math.round(ab.itens.reduce((t, x) => t + Number(x.pago || x.valor || 0), 0) * 100) / 100;
  const seq = Number((await env.BLING_KV.get('retorno:seq')) || 0) + 1;
  await env.BLING_KV.put('retorno:seq', String(seq));
  const cont = {}; ab.itens.forEach(x => { cont[x.status || 'ok'] = (cont[x.status || 'ok'] || 0) + 1; });
  const r = { id: 'ret' + Date.now(), num: seq, inicio: ab.inicio, quando: Date.now(), conferirEm: Date.now() + 30 * 60e3, modo, itens: ab.itens, total, cont, para: String(env.AVISO_RETORNO || 'raul,renatasimao').toLowerCase().split(',').map(x => x.trim()).filter(Boolean), vistos: {} };
  const lista = (await env.BLING_KV.get('retornos', 'json')) || [];
  lista.unshift(r);
  await env.BLING_KV.put('retornos', JSON.stringify(lista.slice(0, 200)));
  const n = r.itens.length, ruins = (cont.pendente || 0) + (cont.erro || 0);
  const brl2 = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const corpo = 'Nº ' + seq + ' · ' + n + (n > 1 ? ' boletos pagos' : ' boleto pago') + ' · R$ ' + brl2(total) +
    (ruins ? ' · ⚠️ ' + ruins + ' NÃO BATEU' + (ruins > 1 ? 'RAM' : '') : '') + (cont.baixado ? ' · ' + cont.baixado + ' baixado(s)' : '') + (cont.simulado ? ' · ⚠️ ' + cont.simulado + ' só simulado(s)' : '') + '\n' +
    r.itens.slice(0, 4).map(x => (x.status === 'pendente' || x.status === 'erro' ? '❌ ' : '') + (x.numero ? 'NF ' + x.numero : 'Boleto ' + x.nn) + ' ' + String(x.cliente).slice(0, 22) + ' R$ ' + brl2(x.pago)).join('\n') + (n > 4 ? '\n+' + (n - 4) + ' outro(s)' : '');
  try { await pushAvisar(env, { retorno: r.id, uso: true, titulo: (ruins ? '⚠️ ' : '📄 ') + 'Retorno de boletos Sicoob nº ' + seq, cliente: corpo, numero: '', valor: total, forma: '' }, r.para); } catch (e) {}
  return r;
}
// Conferência do retorno no Bling: UMA vez, 30 min depois do retorno, olha cada conta no Bling (1 consulta por boleto) e avisa
// Raul e Renata se ficou tudo baixado ou o que ficou em aberto. Fora disso, só confere quando alguém pede (rota /retornos/conferir).
async function retornoConferir(env, id) {
  const lista = (await env.BLING_KV.get('retornos', 'json')) || [];
  const r = id ? lista.find(x => x.id === id) : lista.find(x => x.conferirEm && !x.conferido && Date.now() >= x.conferirEm);
  if (!r) return null;
  let baixadas = 0, abertas = [];
  for (const it of r.itens || []) {
    if (!it.contaId || it.status === 'bling-conta') continue;
    const ct = ((await bling(env, '/contas/receber/' + it.contaId).catch(() => null)) || {}).data;
    if (!ct) continue;
    const sit = Number(ct.situacao);
    it.blingSit = sit; it.conferidoEm = Date.now();
    if (sit === 2) { baixadas++; if (it.status !== 'baixado') { it.status = 'ja-recebida'; it.resultado = 'Conferido no Bling em ' + brData(hojeLocal()) + ': a conta está Recebida.'; } }
    else { abertas.push(it); if (it.status === 'baixado' || it.status === 'simulado') { it.status = 'pendente'; it.resultado = 'Conferido no Bling: a conta continua ' + (sit === 3 ? 'PARCIALMENTE recebida' : 'EM ABERTO') + ' — dar baixa.'; } }
  }
  r.cont = {}; (r.itens || []).forEach(x => { r.cont[x.status || 'ok'] = (r.cont[x.status || 'ok'] || 0) + 1; });
  r.conferido = Date.now();
  await env.BLING_KV.put('retornos', JSON.stringify(lista.slice(0, 200)));
  const brl2 = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const corpo = abertas.length ? '⚠️ ' + abertas.length + ' conta(s) ainda NÃO baixada(s) no Bling:\n' + abertas.slice(0, 5).map(x => (x.numero ? 'NF ' + x.numero : 'Boleto ' + x.nn) + ' ' + String(x.cliente).slice(0, 22) + ' R$ ' + brl2(x.pago)).join('\n')
    : '✅ Todas as ' + baixadas + ' conta(s) deste retorno estão baixadas no Bling.';
  try { await pushAvisar(env, { retorno: r.id, uso: true, titulo: (abertas.length ? '⚠️ ' : '✅ ') + 'Retorno nº ' + r.num + ' conferido no Bling', cliente: corpo, numero: '', valor: r.total, forma: '' }, r.para && r.para.length ? r.para : String(env.AVISO_RETORNO || 'raul,renatasimao').toLowerCase().split(',').map(x => x.trim()).filter(Boolean)); } catch (e) {}
  return { ok: true, id: r.id, baixadas, abertas: abertas.length };
}

// Reconstrói o histórico de retornos a partir do que o app já guardava (boletos liquidados por dia de crédito)
async function retornosReconstruir(env, dias, refazer) {
  const lista = (await env.BLING_KV.get('retornos', 'json')) || [];
  const ja = new Set(lista.filter(r => r.dia).map(r => r.dia));
  const hoje = hojeLocal(), novos = [];
  // o que foi feito com cada boleto (log de ações): baixa real, simulação ou erro
  const feito = {};
  ((await env.BLING_KV.get('acoes', 'json')) || []).forEach(a => { if (a.acao === 'baixa' && a.nossoNumero) feito[a.nossoNumero] = a; });
  if (refazer) { for (let i = lista.length - 1; i >= 0; i--) if (lista[i].reconstruido) lista.splice(i, 1); ja.clear(); lista.filter(r => r.dia).forEach(r => ja.add(r.dia)); }
  for (let k = Math.min(Number(dias || 45), 90); k >= 1; k--) {
    const dia = somaDias(hoje, -k);
    if (ja.has(dia)) continue;
    const l = (await env.BLING_KV.get('bolliq:' + dia, 'json')) || [];
    if (!l.length) continue;
    const itens = [];
    for (const y of l) {
      const marca = await env.BLING_KV.get('bolpago:' + y.nn);
      const pend = marca === 'pendente' ? await env.BLING_KV.get('bolpend:' + y.nn, 'json') : null;
      const fz = feito[y.nn];
      let status = marca === 'pendente' ? (pend && pend.resolvido ? 'baixado' : 'pendente') : marca === 'bling-conta' ? 'bling-conta' : marca === 'ja-recebida' ? 'ja-recebida' : (y.contaId || /^\d+$/.test(String(marca || ''))) ? 'vinculado' : 'pendente';
      if (status === 'vinculado' && fz) status = fz.modo !== 'real' ? 'simulado' : /^ERRO/i.test(String(fz.resultado || '')) ? 'erro' : /^ok/i.test(String(fz.resultado || '')) ? 'baixado' : 'ja-recebida';
      // simulação executada depois (ou erro refeito): vale o resultado da execução
      if ((status === 'simulado' || status === 'erro') && fz && fz.executado && !/^ERRO/i.test(String(fz.executado))) status = /já estava baixada/i.test(fz.executado) ? 'ja-recebida' : 'baixado';
      // ainda simulado/erro: confere na hora no Bling se a conta já está Recebida (baixada à mão, pelo retorno no Bling ou executada sem registro)
      let conferidoBling = '';
      const cid = y.contaId || (/^\d+$/.test(String(marca || '')) ? Number(marca) : 0);
      if ((status === 'simulado' || status === 'erro') && cid) {
        const ct = ((await bling(env, '/contas/receber/' + cid).catch(() => null)) || {}).data;
        if (ct && Number(ct.situacao) === 2) { status = 'ja-recebida'; conferidoBling = 'Conferido no Bling em ' + brData(hoje) + ': a conta está Recebida.'; }
      }
      itens.push({ nn: y.nn, seu: y.seu || '', numero: y.numero || '', contaId: y.contaId || (/^\d+$/.test(String(marca || '')) ? Number(marca) : 0), cliente: y.nome || '', pagador: y.nome || '', doc: y.doc || '',
        venc: y.venc || '', liq: y.liq || '', credito: y.credito || dia, atraso: diasAtraso(y.liq, y.venc), valorTitulo: Number(y.titulo || 0), pago: Number(y.pago || 0),
        mora: r2(Number(y.juros || 0) + Number(y.multa || 0)), multa: Number(y.multa || 0), desconto: Number(y.desconto || 0), tarifa: Number(y.tarifa || 0), status,
        resultado: conferidoBling ? conferidoBling : status === 'pendente' ? 'NÃO BATEU com conta do Bling' + (pend && pend.motivo ? ': ' + pend.motivo : '') + ' — veja em "Boletos sem vínculo".'
          : status === 'bling-conta' ? 'Boleto da Bling Conta: a própria Bling dá a baixa.' : status === 'ja-recebida' ? 'A conta já estava Recebida no Bling (nada feito).'
          : status === 'simulado' ? 'SIMULAÇÃO: a baixa NÃO foi feita no Bling. ' + ((fz && fz.detalhe) || '')
          : status === 'erro' ? 'ERRO na baixa: ' + String((fz && fz.resultado) || '') + ' — ' + ((fz && fz.detalhe) || '')
          : status === 'baixado' && fz ? String(fz.resultado || 'ok') + ' — ' + (fz.detalhe || '')
          : 'Vinculado à conta ' + (y.contaId || marca) + ' do Bling' + (pend && pend.resolvido ? ' (vinculado à mão em "Boletos sem vínculo")' : '') + ' (registro antigo, sem o detalhe da baixa).',
        fonte: 'histórico (reconstruído)' });
    }
    const cont = {}; itens.forEach(x => { cont[x.status] = (cont[x.status] || 0) + 1; });
    novos.push({ id: 'retd' + dia.replace(/-/g, ''), dia, inicio: Date.parse(dia + 'T09:00:00-03:00'), quando: Date.parse(dia + 'T09:00:00-03:00'), modo: '', reconstruido: true,
      itens, total: r2(itens.reduce((t, x) => t + x.pago, 0)), cont, para: [], vistos: {} });
  }
  if (!novos.length) return { ok: true, novos: 0 };
  const todos = lista.concat(novos).sort((a, b) => b.quando - a.quando);
  // numeração pela ordem cronológica
  todos.slice().reverse().forEach((r, i) => { r.num = i + 1; });
  await env.BLING_KV.put('retorno:seq', String(todos.length));
  await env.BLING_KV.put('retornos', JSON.stringify(todos.slice(0, 200)));
  return { ok: true, novos: novos.length };
}
async function retornoVisto(env, id, usuario) {
  const u = String(usuario || '').toLowerCase().trim();
  if (!u) return { ok: false, erro: 'Sem usuário' };
  const lista = (await env.BLING_KV.get('retornos', 'json')) || [];
  const r = lista.find(x => x.id === id);
  if (!r) return { ok: false, erro: 'Retorno não encontrado' };
  if (!r.vistos[u]) { r.vistos[u] = Date.now(); await env.BLING_KV.put('retornos', JSON.stringify(lista)); }
  return { ok: true, vistos: r.vistos };
}
// ---------------- Vigia do certificado digital A1 da JDFER ----------------
// O mesmo A1 é usado em vários lugares; quando faltar CERT_AVISO_DIAS (padrão 5) ou menos, avisa todo dia até ser trocado.
const CERT_ONDE = [
  { k: 'windows', onde: '1) Windows do PC do Raul', como: 'Instale o novo A1: dois cliques no arquivo .pfx e digite a senha.' },
  { k: 'sicoob', onde: '2) Portal Sicoob Developers (FAZER ANTES DA PONTE)', como: 'Entre no aplicativo da JDFER e envie o novo certificado (chave pública .cer/.pem). Sem isso o Sicoob recusa PIX, boletos, retorno e pagamentos.' },
  { k: 'ponte', onde: '3) Ponte Sicoob (servidor Lightsail, IP fixo)', como: 'No PC: rode pc/exportar-a1-ponte.ps1; no terminal do Lightsail: sudo ponte-cert ~/arquivo.pfx. Usado por PIX, boletos, retorno, extrato e DDA.' },
  { k: 'mtls', onde: '4) Cloudflare — certificado mTLS do Worker (SICOOB_MTLS)', como: 'Subir o novo certificado na Cloudflare e trocar o binding do Worker "bling". Usado na conexão com a Sefaz (TEF/ECONF). Peça ao Claude.' },
  { k: 'econf', onde: '5) Assinatura do ECONF (TEF) guardada no servidor', como: 'No PC: rode de novo o CONFIGURAR-ECONF-AUTOMATICO.' },
  { k: 'bling', onde: '6) Bling (fora do app)', como: 'Bling → Configurações → Certificado digital → enviar o novo (emissão de NF-e).' }
];
async function vigiarCertificado(env, forcar) {
  const hoje = hojeLocal();
  if (!forcar && await env.BLING_KV.get('cert:vigia:' + hoje)) return (await env.BLING_KV.get('cert:status', 'json')) || null;
  const fontes = [];
  const dd = iso => Math.floor((Date.parse(iso) - Date.now()) / 86400e3);
  // ponte (VPS) informa os dias que faltam
  try {
    const base = String(env.SICOOB_PONTE_URL || '').trim().replace(/\/api\/fwd\/?$/, '');
    if (base && !/vercel\.app/.test(base)) { const r = await fetch(base + '/saude'); const j = await r.json().catch(() => null); if (j && typeof j.certDias === 'number') fontes.push({ k: 'ponte', dias: j.certDias }); }
  } catch (e) {}
  // ECONF (A1 guardado no servidor)
  try { const a1 = await econfCarregarA1(env); if (a1 && a1.validade) fontes.push({ k: 'econf', dias: dd(a1.validade), validade: a1.validade }); } catch (e) {}
  // certificado mTLS da Cloudflare (validade registrada quando foi enviado)
  const mt = (await env.BLING_KV.get('cert:mtls:validade')) || env.CERT_MTLS_VALIDADE || '2027-01-12T12:40:54Z';
  fontes.push({ k: 'mtls', dias: dd(mt), validade: mt });
  const menor = fontes.reduce((m, f) => Math.min(m, f.dias), 9999);
  const limite = Number(env.CERT_AVISO_DIAS || 5);
  const venc = new Date(Date.now() + menor * 86400e3 + 3 * 3600e3);
  const st = { ts: Date.now(), menorDias: menor, vence: (fontes.find(f => f.dias === menor) || {}).validade || venc.toISOString().slice(0, 10), fontes, limite, avisar: menor <= limite, onde: CERT_ONDE };
  await env.BLING_KV.put('cert:status', JSON.stringify(st));
  await env.BLING_KV.put('cert:vigia:' + hoje, '1', { expirationTtl: 2 * 86400 });
  if (st.avisar) {
    const dt = String(st.vence).slice(0, 10).split('-').reverse().join('/');
    const corpo = (menor < 0 ? 'VENCEU há ' + (-menor) + ' dia(s)' : menor === 0 ? 'VENCE HOJE' : 'Vence em ' + menor + ' dia(s), ' + dt) + '. Atualize nesta ordem:\n' +
      CERT_ONDE.map(o => o.onde.replace(/ \(.*\)$/, '')).join('\n') + '\nAbra o app para o passo a passo de cada um.';
    await logAcao(env, { acao: 'certificado', detalhe: 'Certificado A1 da JDFER: ' + corpo.replace(/\n/g, ' · ') }).catch(() => {});
    try { await pushAvisar(env, { uso: true, titulo: '🔐 Certificado A1 da JDFER: ' + (menor <= 0 ? 'VENCIDO/HOJE' : 'faltam ' + menor + ' dia(s)'), cliente: corpo, numero: '', valor: 0, forma: '' },
      String(env.AVISO_CERT || 'raul').toLowerCase().split(',').map(x => x.trim()).filter(Boolean)); } catch (e) {}
  }
  return st;
}
// Mudança em configuração importante: avisa o Raul (no Chrome/celular) quando NÃO foi ele nem o Claude que mudou.
// Também fica registrada nas Ações. AVISO_MUDANCA = quem recebe (padrão: raul).
async function avisarMudanca(env, texto, quem) {
  const q = String(quem || '').toLowerCase();
  await logAcao(env, { acao: 'mudanca_config', detalhe: texto, quem: quem || '' }).catch(() => {});
  if (/^(raul|rauldias|claude)\b/.test(q) || q.startsWith('rauldias@')) return;
  const para = String(env.AVISO_MUDANCA || 'raul').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  try { await pushAvisar(env, { uso: true, titulo: '🔐 Mudança no app Mais Acessível', cliente: texto, numero: '', valor: 0, forma: '' }, para); } catch (e) {}
}
async function pushAvisar(env, aviso, so) {
  const fila = (await env.BLING_KV.get('push:fila', 'json')) || [];
  fila.unshift(Object.assign({ id: 'p' + Date.now() + Math.floor(Math.random() * 1000), quando: Date.now() }, aviso, so ? { para: so } : {}));
  await env.BLING_KV.put('push:fila', JSON.stringify(fila.slice(0, 30)));
  const todos = (await env.BLING_KV.get('push:subs', 'json')) || [];
  const subs = so ? todos.filter(x => so.includes(String(x.usuario || '').toLowerCase())) : todos;   // so = lista de usuários (ex.: só o admin)
  if (!subs.length) return { ok: 0, total: 0 };
  const r = await pushTocar(env, subs);
  const vivosEp = new Set(r.vivos.map(x => x.endpoint));
  await env.BLING_KV.put('push:subs', JSON.stringify(todos.filter(x => !subs.includes(x) || vivosEp.has(x.endpoint))));
  return { ok: r.ok, total: subs.length };
}

function isoSemMs(ms) { return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z'); }

async function verificarPagamentos(env, opt) {
  opt = opt || {};
  if ((!env.SICOOB_MTLS && !env.SICOOB_PONTE_URL) || !env.SICOOB_CLIENT_ID) return { novos: 0, aviso: 'PIX não ativado' };
  const agora = Date.now();
  const ult = Number((await env.BLING_KV.get('pix:ultimaVerificacao')) || (agora - 6 * 3600e3));
  const inicio = isoSemMs(opt.inicio || Math.max(ult - 15 * 60e3, agora - 4 * 86400e3));
  const fim = isoSemMs(opt.fim || agora);
  let pagina = 0, novos = 0, vistos = 0, pendentes = 0;
  const ctx = {};
  while (pagina < 10) {
    const j = await sicoob(env, 'GET', '/pix?inicio=' + encodeURIComponent(inicio) + '&fim=' + encodeURIComponent(fim) + '&paginacao.paginaAtual=' + pagina + '&paginacao.itensPorPagina=100');
    const lista = (j && j.pix) || [];
    for (const p of lista) {
      vistos++;
      if (!p.endToEndId) continue;
      if (await env.BLING_KV.get('pago:' + p.endToEndId)) continue;
      const reg = p.txid ? await env.BLING_KV.get('pix:' + p.txid, 'json') : null;
      if (reg) { await registrarPagamento(env, reg, p, 'app'); novos++; continue; }
      // PIX direto na chave (ou cobrança que não foi do app): tenta casar por CNPJ/CPF + valor
      if (await env.BLING_KV.get('visto:' + p.endToEndId)) continue;
      const r = await conciliarDireto(env, p, ctx);
      if (r === 'auto') novos++; else if (r === 'pendente') pendentes++;
    }
    const tp = j && j.parametros && j.parametros.paginacao && j.parametros.paginacao.quantidadeDePaginas;
    pagina++;
    if (!tp || pagina >= tp || lista.length < 100) break;
  }
  if (!opt.semMarcar && agora - ult > 3600e3) await env.BLING_KV.put('pix:ultimaVerificacao', String(agora));   // 1x por hora (a janela de busca cobre a diferença)
  if (novos) await abertosVelho(env);
  return { novos, vistos, pendentes, inicio, fim };
}

// mesma empresa: CNPJ igual OU mesma raiz (8 primeiros dígitos = matriz e filiais) — Raul, 29/12/2026 (VEPP pagou pela filial /0005)
function mesmaEmpresaPix(a, b) { a = String(a || '').replace(/\D/g, ''); b = String(b || '').replace(/\D/g, ''); if (!a || !b) return false; if (a === b) return true; return a.length === 14 && b.length === 14 && a.slice(0, 8) === b.slice(0, 8); }
function docPagador(p) { const g = p.pagador || {}; return String(g.cnpj || g.cpf || '').replace(/\D/g, ''); }
function diaLocal(horario) { const t = Date.parse(horario || ''); return isNaN(t) ? new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10) : new Date(t - 3 * 3600e3).toISOString().slice(0, 10); }

async function registrarPagamento(env, reg, p, origem) {
  const valor = Number(p.valor || 0);
  await env.BLING_KV.put('pago:' + p.endToEndId, reg.txid || ('direto:' + reg.tipo + ':' + reg.id), { expirationTtl: 365 * 86400 });
  if (reg.txid) {
    reg.pagamentos = (reg.pagamentos || []).concat([{ e2e: p.endToEndId, valor, horario: p.horario }]);
    reg.status = 'PAGO';
    await env.BLING_KV.put('pix:' + reg.txid, JSON.stringify(reg), { expirationTtl: 180 * 86400 });
  }
  const kd = 'pagosdoc:' + reg.tipo + ':' + reg.id;
  // dados do pedido/nota guardados para a lista continuar mostrando o documento depois de baixado no Bling
  await env.BLING_KV.put('docmeta:' + reg.tipo + ':' + reg.id, JSON.stringify({ numero: reg.numero || '', cliente: reg.cliente || '', doc: reg.doc || '', total: Number(reg.total || 0), aReceber: Number(reg.aReceber || reg.total || 0), data: reg.data || '' }), { expirationTtl: 365 * 86400 });
  const pd = (await env.BLING_KV.get(kd, 'json')) || [];
  pd.push({ txid: reg.txid || '', e2e: p.endToEndId, valor, horario: p.horario, pagador: (p.pagador && p.pagador.nome) || '', pagadorDoc: docPagador(p), origem, parcela: (reg.parcela && reg.parcela.chave) || '' });
  await env.BLING_KV.put(kd, JSON.stringify(pd), { expirationTtl: 365 * 86400 });
  await planejarAcoes(env, reg, valor, p, pd, origem);
}

async function itensAbertos(env, ctx) {
  if (ctx.itens) return ctx.itens;
  const c = ABERTOS_MEM || await env.BLING_KV.get('cache:abertos', 'json');
  if (c && Date.now() - c.ts < 30 * 60e3) ctx.itens = c.itens;
  else { const d = await listarAbertos(env); ctx.itens = d.itens; if (!d.faltaram) ABERTOS_MEM = { ts: Date.now(), itens: d.itens, faltaram: 0 }; }
  return ctx.itens;
}

function regDeItem(it) {
  return { txid: '', tipo: it.tipo, id: it.id, numero: it.numero, cliente: it.cliente, data: it.data || '', doc: it.doc || '', total: it.total, aReceber: it.aReceber,
    contas: (it.contas || []).map(c => ({ id: c.id, valor: c.valor, venc: c.venc })) };
}

// PIX que caiu para uma conta que alguém JÁ baixou à mão no Bling: casa pelo CNPJ/CPF + valor exato com as contas recebidas
// (últimos 45 dias) para o pagamento ficar vinculado ao pedido/nota — e o TEF (ECONF) ser informado. Não baixa nada de novo.
async function casarRecebida(env, p, ctx, docForcado) {
  const valor = Math.round(Number(p.valor || 0) * 100) / 100;
  const doc = docForcado || docPagador(p);
  if (!doc) return null;
  const alias = await env.BLING_KV.get('alias:' + doc);
  if (!ctx.recebidas) ctx.recebidas = await paginas(env, '/contas/receber?situacoes[]=2&tipoFiltroData=E&dataInicial=' + diasAtras(60) + '&dataFinal=' + isoDia(new Date()), 5).catch(() => []);
  // mesmo CNPJ/CPF; se não achar, mesma empresa (raiz do CNPJ: matriz paga a conta da filial e vice-versa)
  const raiz = d => d.length === 14 ? d.slice(0, 8) : d;
  const filtra = (cmp) => ctx.recebidas.filter(c => {
    const d = String((c.contato && c.contato.numeroDocumento) || '').replace(/\D/g, '');
    const o = c.origem || {};
    return d && cmp(d) && Math.abs(Number(c.valor || 0) - valor) <= 0.01 && (o.tipoOrigem === 'notafiscal' || o.tipoOrigem === 'venda');
  });
  let cands = filtra(d => d === doc || d === alias);
  if (!cands.length && doc.length === 14) cands = filtra(d => d.length === 14 && raiz(d) === raiz(doc));
  const livres = [];
  for (const c of cands) if (!(await env.BLING_KV.get('contapix:' + c.id))) livres.push(c);
  if (livres.length !== 1) return null;   // nenhuma ou mais de uma possível: fica para vincular à mão
  const c = livres[0], o = c.origem;
  const reg = { txid: '', tipo: o.tipoOrigem === 'venda' ? 'pedido' : 'nota', id: o.id, numero: String(o.numero || ''), cliente: (c.contato && c.contato.nome) || '', doc,
    total: Number(o.valor || 0), aReceber: Number(c.valor || 0), data: o.dataEmissao || '', contas: [{ id: c.id, valor: Number(c.valor || 0), venc: c.vencimento }] };
  await env.BLING_KV.put('contapix:' + c.id, p.endToEndId, { expirationTtl: 400 * 86400 });
  await registrarPagamento(env, reg, p, 'direto-recebida');
  return reg;
}

async function conciliarDireto(env, p, ctx) {
  const valor = Math.round(Number(p.valor || 0) * 100) / 100;
  const doc = docPagador(p);
  const alias = doc ? await env.BLING_KV.get('alias:' + doc) : null;
  const itens = await itensAbertos(env, ctx);
  const restante = it => Math.round((Number(it.aReceber || 0) - Number(it.pago || 0)) * 100) / 100;
  const docOk = it => { const d = String(it.doc || '').replace(/\D/g, ''); return d && (mesmaEmpresaPix(d, doc) || d === alias); };
  const aceitaPix = it => (it.formas || []).some(f => f === 'pix' || f === 'credito');
  const exatos = itens.filter(it => aceitaPix(it) && docOk(it) && Math.abs(restante(it) - valor) <= 0.01)
    .sort((a, b) => String(a.data).localeCompare(String(b.data)));
  await env.BLING_KV.put('visto:' + p.endToEndId, '1', { expirationTtl: 365 * 86400 });
  if (exatos.length) {
    // mesma empresa e mesmo valor: baixa automática, não importa a data combinada
    const it = exatos[0];
    await registrarPagamento(env, regDeItem(it), p, alias && String(it.doc || '').replace(/\D/g, '') === alias ? 'direto-apelido' : 'direto');
    it.pago = Number(it.pago || 0) + valor;
    return 'auto';
  }
  const jaBaixada = await casarRecebida(env, p, ctx).catch(() => null);
  if (jaBaixada) return 'auto';
  const sug = [];
  itens.forEach(it => {
    const r = restante(it);
    if (r <= 0.009) return;
    if (docOk(it) && valor < r) sug.push({ tipo: it.tipo, id: it.id, numero: it.numero, cliente: it.cliente, restante: r, data: it.data, motivo: 'Mesma empresa, valor menor (pagamento parcial?)' });
    else if (!docOk(it) && Math.abs(r - valor) <= 0.01) sug.push({ tipo: it.tipo, id: it.id, numero: it.numero, cliente: it.cliente, restante: r, data: it.data, motivo: 'Mesmo valor, pagador diferente' });
  });
  const pend = { e2e: p.endToEndId, valor, horario: p.horario, dia: diaLocal(p.horario), pagador: (p.pagador && p.pagador.nome) || p.nomePagador || '', doc,
    info: p.infoPagador || '', sugestoes: sug.slice(0, 6), criado: Date.now() };
  await env.BLING_KV.put('pend:' + p.endToEndId, JSON.stringify(pend), { expirationTtl: 180 * 86400 });
  const ids = (await env.BLING_KV.get('pendentes', 'json')) || [];
  if (!ids.includes(p.endToEndId)) { ids.push(p.endToEndId); await env.BLING_KV.put('pendentes', JSON.stringify(ids.slice(-300))); }
  return 'pendente';
}

async function conciliarManual(env, b) {
  const x = await env.BLING_KV.get('pend:' + b.e2e, 'json');
  if (!x) return { ok: false, erro: 'PIX não encontrado.' };
  if (x.resolvido) return { ok: false, erro: 'Este PIX já foi tratado.' };
  if (await env.BLING_KV.get('pago:' + b.e2e)) return { ok: false, erro: 'Este PIX já foi vinculado.' };
  const itens = await itensAbertos(env, {});
  const it = itens.find(i => i.tipo === b.tipo && String(i.id) === String(b.id));
  if (!it) return { ok: false, erro: 'Pedido/nota não está mais em aberto.' };
  const p = { endToEndId: x.e2e, valor: x.valor, horario: x.horario, pagador: { nome: x.pagador } };
  await registrarPagamento(env, regDeItem(it), p, 'manual');
  const dItem = String(it.doc || '').replace(/\D/g, '');
  if (x.doc && dItem && x.doc !== dItem && b.aprender !== false) {
    await env.BLING_KV.put('alias:' + x.doc, dItem);   // da próxima vez esse pagador já cai sozinho neste cliente
    await logAcao(env, { acao: 'apelido', tipo: it.tipo, numero: it.numero, cliente: it.cliente, detalhe: 'Aprendido: PIX de "' + x.pagador + '" passa a ser do cliente ' + it.cliente + '.' });
  }
  x.resolvido = 'vinculado'; x.vinculo = { tipo: it.tipo, id: it.id, numero: it.numero }; x.por = String(b.usuario || '').slice(0, 60);
  await env.BLING_KV.put('pend:' + b.e2e, JSON.stringify(x), { expirationTtl: 180 * 86400 });
  await abertosVelho(env);
  return { ok: true };
}

async function planejarAcoes(env, reg, valor, p, pagosDoc, origem) {
  const modo = 'real';
  const totalPago = Math.round(pagosDoc.reduce((s, x) => s + Number(x.valor || 0), 0) * 100) / 100;
  const base = { modo, tipo: reg.tipo, id: reg.id, numero: reg.numero, cliente: reg.cliente, txid: reg.txid, valor, horario: p.horario, pagador: (p.pagador && p.pagador.nome) || '' };
  const data = diaLocal(p.horario);
  const dataBr = data.split('-').reverse().join('/');
  const como = origem === 'direto' ? ' (PIX direto na chave — CNPJ e valor conferem)' : origem === 'direto-apelido' ? ' (PIX direto — pagador já conhecido deste cliente)' : origem === 'manual' ? ' (vinculado manualmente)' : '';
  await logAcao(env, Object.assign({}, base, { acao: 'pix_pago', usuarioPix: reg.usuario || '', detalhe: 'PIX de R$ ' + valor.toFixed(2) + ' recebido em ' + dataBr + (base.pagador ? ' de ' + base.pagador : '') + como + (reg.extraConta ? ' — cobrança extra' : '') }));
  if (reg.extraConta) {
    // cobrança extra: a conta a receber foi criada pelo app no Bling — baixa exatamente ela
    const acao = { acao: 'baixa', contaId: reg.extraConta, valorBaixa: valor, data, detalhe: 'Baixa de R$ ' + valor.toFixed(2) + ' na conta da cobrança extra (' + reg.extraConta + '), conta Sicoob' };
    if (modo === 'real') acao.resultado = await executarBaixa(env, reg.extraConta, valor, data, reg).catch(e => 'ERRO: ' + (e.message || e));
    await logAcao(env, Object.assign({}, base, acao));
    return;
  }
  if (reg.tipo === 'nota') {
    // reparte o valor pelas parcelas em aberto da nota, da mais antiga para a mais nova
    let resto = valor;
    const contas = (reg.contas || []).slice().sort((a, b) => String(a.venc).localeCompare(String(b.venc)));
    for (const c of contas) {
      if (resto <= 0.009) break;
      const v = Math.min(resto, c.valor);
      resto = Math.round((resto - v) * 100) / 100;
      const acao = { acao: 'baixa', contaId: c.id, valorBaixa: Math.round(v * 100) / 100, data,
        detalhe: 'Baixa de R$ ' + v.toFixed(2) + ' na parcela ' + (c.venc ? 'venc. ' + c.venc.split('-').reverse().join('/') : c.id) + ' (conta Sicoob)' + (v < c.valor - 0.009 ? ' — parcial' : '') };
      if (modo === 'real') acao.resultado = await executarBaixa(env, c.id, v, data, reg).catch(e => 'ERRO: ' + (e.message || e));
      await logAcao(env, Object.assign({}, base, acao));
    }
    if (resto > 0.009) await logAcao(env, Object.assign({}, base, { acao: 'sobra', detalhe: 'Sobrou R$ ' + resto.toFixed(2) + ' sem parcela em aberto para baixar — conferir.' }));
  } else {
    const alvo = reg.aReceber || reg.total || 0;
    const sit = alvo && totalPago >= alvo - 0.009 ? 'Pago' : 'Parcialmente pago';
    await logAcao(env, Object.assign({}, base, { acao: 'situacao', situacao: sit,
      detalhe: 'Pedido ' + reg.numero + ' → situação "' + sit + '" (pago R$ ' + totalPago.toFixed(2) + (alvo ? ' de R$ ' + alvo.toFixed(2) : '') + ').' }));
    const acao = { acao: 'contas_pedido', data, valorBaixa: valor,
      detalhe: 'Lançar as contas do pedido ' + reg.numero + ' e dar baixa de R$ ' + valor.toFixed(2) + ' com data ' + dataBr + ' (conta Sicoob). A nota emitida depois herda as contas do pedido já baixadas.' };
    if (modo === 'real') acao.resultado = await executarContasPedido(env, reg, valor, data).catch(e => 'ERRO: ' + (e.message || e));
    await logAcao(env, Object.assign({}, base, acao));
  }
}

async function executarBaixa(env, contaId, valor, data, reg) {
  // ativado só no modo "real", depois de conferido na simulação
  const tok = await tokenValido(env);
  // se alguém já baixou essa conta no Bling (à mão), não baixa de novo
  const atual = ((await bling(env, '/contas/receber/' + contaId).catch(() => null)) || {}).data;
  if (atual && ![1, 3].includes(Number(atual.situacao))) return 'já estava baixada no Bling (nada feito)';
  // campos do Bling (API v3, ContasBaixarContaDTO): valorRecebido = TOTAL que entrou (parcela + juros + multa − desconto);
  // juros, acréscimo (multa) e desconto vão informados à parte. Conferido em 11/12/2026: com valorRecebido só da parcela,
  // o Bling deixava a conta "parcialmente recebida" com saldo = juros (o retorno do Sicoob no Bling grava o total).
  // A tarifa do boleto NÃO entra aqui: já é lançada sozinha como "Tarifa bancária" a partir do extrato (não duplica).
  const cent = v => Math.round(Number(v || 0) * 100) / 100;
  const hist = reg.historico ? ((reg.historicoConta && atual && atual.historico ? String(atual.historico).trim() + ' - ' : '') + reg.historico)
    : ('PIX ' + (reg.txid || 'direto') + ' - app Mais Acessível');
  const corpo = { data, usarDataVencimento: false, portador: { id: PORTADOR_SICOOB }, historico: hist.slice(0, 1990),
    valorRecebido: cent(Number(valor || 0) + Number((reg.juros != null ? reg.juros : reg.juro) || 0) + Number(reg.acrescimo || 0) - Number(reg.desconto || 0)),
    juros: cent(reg.juros != null ? reg.juros : reg.juro), acrescimo: cent(reg.acrescimo), desconto: cent(reg.desconto), tarifa: 0 };
  const cat = atual && atual.categoria && atual.categoria.id;
  if (cat) corpo.categoria = { id: cat };
  const r = await fetch(API + '/contas/receber/' + contaId + '/baixar', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(corpo),
  });
  const t = await r.text();
  if (!r.ok) throw new Error('Bling ' + r.status + ': ' + t.slice(0, 200));
  if (!reg.conferir) return 'ok';
  // confere como ficou no Bling
  await new Promise(x => setTimeout(x, 1200));
  const dep = ((await bling(env, '/contas/receber/' + contaId).catch(() => null)) || {}).data;
  const sit = dep ? Number(dep.situacao) : 0;
  return 'ok — ' + (sit === 2 ? 'conta Recebida no Bling' : sit === 3 ? 'conta PARCIALMENTE recebida no Bling (conferir)' : 'situação no Bling: ' + (SIT_CONTA[sit] || sit || '?'))
    + (corpo.juros ? ' · juros R$ ' + corpo.juros.toFixed(2) : '') + (corpo.acrescimo ? ' · multa R$ ' + corpo.acrescimo.toFixed(2) : '') + (corpo.desconto ? ' · desconto R$ ' + corpo.desconto.toFixed(2) : '');
}

async function executarContasPedido(env, reg, valor, data) {
  // modo "real". Regras para nunca duplicar conta no Bling:
  //  1) pedido já virou nota → baixa as contas em aberto DA NOTA (não lança nada no pedido);
  //  2) pedido sem nota e já com contas lançadas → só baixa;
  //  3) pedido sem nota e sem contas → lança as contas do pedido e baixa.
  const ped = (await bling(env, '/pedidos/vendas/' + reg.id)).data || {};
  const idContato = ped.contato && ped.contato.id;
  let nfId = ped.notaFiscal && ped.notaFiscal.id;
  if (nfId) { // nota rejeitada/cancelada e reemitida: usa a nota nova do mesmo cliente e valor
    const nf = await nfDados(env, nfId).catch(() => null);
    if (nf && ![5, 6, 7].includes(Number(nf.situacao))) { const sub = await nfSubstituta(env, reg.id, nf).catch(() => null); if (sub) nfId = sub; }
  }
  // as contas podem estar na nota OU no próprio pedido (quando foram lançadas no pedido antes de faturar)
  const origens = [String(reg.id)].concat(nfId ? [String(nfId)] : []);
  const daOrigem = async () => (await paginas(env, '/contas/receber?dataInicial=' + diasAtras(360) + '&dataFinal=' + isoDia(new Date()) + (idContato ? '&idContato=' + idContato : ''), 3))
    .filter(c => origens.includes(String(c.idOrigem || (c.origem && c.origem.id))));
  let contas = await daOrigem();
  let lancou = false;
  if (!contas.length && !nfId) {
    const tok = await tokenValido(env);
    const r = await fetch(API + '/pedidos/vendas/' + reg.id + '/lancar-contas', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' } });
    if (!r.ok && r.status !== 400) throw new Error('Bling ' + r.status + ' ao lançar contas: ' + (await r.text()).slice(0, 160));
    lancou = r.ok;
    for (let i = 0; i < 4 && !contas.length; i++) { await new Promise(x => setTimeout(x, 1500 * (i + 1))); contas = await daOrigem(); }
    if (!contas.length && !r.ok) throw new Error('Bling não lançou as contas do pedido (' + r.status + '): ' + (await r.text().catch(() => '')).slice(0, 160));
  }
  if (!contas.length) throw new Error(nfId ? 'Nem a nota nem o pedido têm contas a receber no Bling.' : 'Contas do pedido não encontradas depois de lançar.');
  // só parcelas de PIX (o pedido pode ter parte em boleto: essas não são baixadas por um PIX)
  const ehPix = c => [17, 18, 20].includes(Number(c.formaPagamento && c.formaPagamento.codigoFiscal));
  if (contas.some(ehPix)) contas = contas.filter(ehPix);
  else if (contas.length > 1 || Math.abs(Number(contas[0].valor || 0) - valor) > 0.01) throw new Error('Nenhuma parcela em PIX ' + (nfId ? 'na nota' : 'no pedido') + ' para baixar este PIX — conferir à mão.');
  const abertas = contas.filter(c => [1, 3].includes(Number(c.situacao))).sort((a, b) => String(a.vencimento).localeCompare(String(b.vencimento)));
  // PIX de uma parcela: baixa primeiro a conta com o mesmo vencimento e valor dessa parcela
  if (reg.parcela && reg.parcela.venc) {
    const i = abertas.findIndex(c => soData(c.vencimento) === reg.parcela.venc && Math.abs(Number(c.valor || 0) - reg.parcela.valor) < 0.01);
    if (i > 0) abertas.unshift(abertas.splice(i, 1)[0]);
  }
  if (!abertas.length) return 'já estava baixada no Bling (nada feito)';
  let resto = valor, feitas = 0;
  for (const c of abertas) {
    if (resto <= 0.009) break;
    const v = Math.min(resto, Number(c.valor || 0));
    await executarBaixa(env, c.id, v, data, feitas ? Object.assign({}, reg, { desconto: 0, juros: 0, acrescimo: 0 }) : reg);   // desconto/juros só na primeira parcela
    resto = Math.round((resto - v) * 100) / 100; feitas++;
  }
  return 'ok (' + (lancou ? 'contas lançadas no pedido; ' : nfId ? 'na nota do pedido; ' : '') + feitas + ' parcela(s) baixada(s))';
}

// ---------------- pedido de compra (aba Compras › Cotação compra) ----------------
// A API do Bling não filtra pedido de compra pelo número (e o filtro de data dela não é confiável):
// varre a lista inteira (poucas páginas) e guarda o mapa número → id no KV. Só varre de novo quando o número não está no mapa.
async function acharPedidoCompra(env, numero) {
  const mapa = (await env.BLING_KV.get('pc:mapa', 'json')) || {};
  if (mapa[numero]) return mapa[numero];
  const novo = {};
  for (let p = 1; p <= 80; p++) {
    const j = await bling(env, '/pedidos/compras?limite=100&pagina=' + p);
    const d = (j && j.data) || [];
    for (const o of d) if (o && o.numero != null) novo[String(o.numero)] = o.id;
    if (d.length < 100) break;
  }
  await env.BLING_KV.put('pc:mapa', JSON.stringify(novo), { expirationTtl: 30 * 86400 });
  return novo[numero] || null;
}

async function pedidoCompra(env, numero) {
  const id = await acharPedidoCompra(env, numero);
  if (!id) return { ok: false, erro: 'Pedido de compra nº ' + numero + ' não encontrado no Bling.' };
  const pc = ((await bling(env, '/pedidos/compras/' + id)) || {}).data || {};
  let forn = { id: pc.fornecedor && pc.fornecedor.id, nome: '', doc: '', uf: '' };
  if (forn.id) {
    try {
      const c = ((await bling(env, '/contatos/' + forn.id)) || {}).data || {};
      forn.nome = c.nome || c.fantasia || '';
      forn.doc = c.numeroDocumento || '';
      forn.uf = (c.endereco && c.endereco.geral && c.endereco.geral.uf) || '';
      // Frete compra (app): endereço de coleta e contato do fornecedor
      const eg = (c.endereco && c.endereco.geral) || {};
      forn.fantasia = c.fantasia || '';
      forn.cep = eg.cep || ''; forn.cidade = eg.municipio || ''; forn.bairro = eg.bairro || '';
      forn.endereco = [eg.endereco, eg.numero, eg.complemento].filter(Boolean).join(', ');
      forn.fone = c.telefone || ''; forn.celular = c.celular || '';
    } catch (e) { forn.nome = 'Fornecedor ' + forn.id; }
  }
  const formas = {};
  for (const pa of pc.parcelas || []) {
    const fid = pa.formaPagamento && pa.formaPagamento.id;
    if (fid && !(fid in formas)) {
      try { const f = ((await bling(env, '/formas-pagamentos/' + fid)) || {}).data || {}; formas[fid] = f.descricao || ''; }
      catch (e) { formas[fid] = ''; }
    }
  }
  const dia = s => s ? Math.round((new Date(s) - new Date(pc.data)) / 864e5) : null;
  const tr = pc.transporte || {}, tb = pc.tributacao || {}, ds = pc.desconto || {};
  return {
    ok: true,
    pedido: {
      id: pc.id, numero: pc.numero, data: pc.data, dataPrevista: pc.dataPrevista || '',
      fornecedor: forn,
      itens: (pc.itens || []).map(i => ({
        produtoId: i.produto && i.produto.id, codigo: (i.produto && i.produto.codigo) || '', descricao: i.descricao || '', codigoFornecedor: i.codigoFornecedor || '',
        unidade: i.unidade || '', quantidade: Number(i.quantidade || 0), valor: Number(i.valor || 0), aliquotaIPI: Number(i.aliquotaIPI || 0),
      })),
      totalProdutos: Number(pc.totalProdutos || 0), total: Number(pc.total || 0),
      desconto: ds.unidade === 'PERCENTUAL' ? Number(pc.totalProdutos || 0) * Number(ds.valor || 0) / 100 : Number(ds.valor || 0),
      frete: Number(tr.frete || 0), transportador: tr.transportador || '',
      // Frete compra (app): volumes, medidas e peso ficam nas observações internas
      observacoesInternas: pc.observacoesInternas || '', observacoes: pc.observacoes || '',
      pesoBruto: Number(tr.pesoBruto || 0), volumes: Number(tr.volumes || 0), fretePorConta: tr.fretePorConta == null ? null : tr.fretePorConta,
      totalIPI: Number(tb.totalIPI || 0), totalICMS: Number(tb.totalICMS || 0),
      parcelas: (pc.parcelas || []).map(pa => ({ vencimento: pa.dataVencimento, dias: dia(pa.dataVencimento), valor: Number(pa.valor || 0),
        forma: formas[pa.formaPagamento && pa.formaPagamento.id] || '' })),
    },
  };
}

// ---------------- proposta comercial (aba Vendas › Cotação avulsa › Outros) ----------------
// A API não filtra proposta pelo número. A lista vem da mais nova para a mais antiga: varre páginas até achar o número
// (para quando passa de números menores) e guarda o mapa número → id no KV.
async function acharProposta(env, numero) {
  // A lista do Bling vem por DATA (não por número) e a API não busca pelo número: lê as páginas e guarda número → id.
  // Limite da Cloudflare (plano grátis): 50 chamadas por pedido → no máximo 25 páginas por vez.
  // Lê sempre as 3 primeiras (cotações novas) e depois continua de onde parou ('_meta.ate'); '_meta.fim' = já leu tudo.
  const mapa = (await env.BLING_KV.get('prop:mapa', 'json')) || {};
  if (mapa[numero]) return mapa[numero];
  const meta = mapa._meta || {};
  let lidas = 0, achou = null;
  const ler = async p => {
    const j = await bling(env, '/propostas-comerciais?limite=100&pagina=' + p); lidas++;
    const d = (j && j.data) || [];
    for (const o of d) if (o && o.numero != null) mapa[String(o.numero)] = o.id;
    if (mapa[numero]) achou = mapa[numero];
    return d.length;
  };
  for (let p = 1; p <= 3 && !achou; p++) if (await ler(p) < 100) { meta.fim = true; meta.ate = p; break; }
  if (!achou && !meta.fim) {
    let p = Math.max(4, (meta.ate || 3) - 1);
    while (!achou && lidas < 25) { const n = await ler(p); meta.ate = p; if (n < 100) { meta.fim = true; break; } p++; }
  }
  const ks = Object.keys(mapa).filter(k => k !== '_meta'), m2 = {};
  for (const k of ks) m2[k] = mapa[k];
  m2._meta = { ate: meta.ate || 3, fim: !!meta.fim };
  await env.BLING_KV.put('prop:mapa', JSON.stringify(m2), { expirationTtl: 30 * 86400 });
  if (achou) return achou;
  return meta.fim ? null : { procurando: true };
}

async function propostaComercial(env, numero) {
  const id = await acharProposta(env, numero);
  if (id && id.procurando) return { ok: false, erro: 'A cotação nº ' + numero + ' é antiga e ainda estou procurando no Bling (ele não busca pelo número). Clique em Puxar cotação de novo para continuar a busca.' };
  if (!id) return { ok: false, erro: 'Cotação (proposta comercial) nº ' + numero + ' não encontrada no Bling.' };
  const pr = ((await bling(env, '/propostas-comerciais/' + id)) || {}).data || {};
  let cliente = { id: pr.contato && pr.contato.id, nome: '', doc: '', uf: '', cidade: '' };
  if (cliente.id) {
    try {
      const c = ((await bling(env, '/contatos/' + cliente.id)) || {}).data || {};
      const eg = (c.endereco && c.endereco.geral) || {}, ec = (c.endereco && c.endereco.cobranca) || {};
      const end = e => ({ endereco: e.endereco || '', numero: e.numero || '', complemento: e.complemento || '', bairro: e.bairro || '', cep: e.cep || '', cidade: e.municipio || '', uf: e.uf || '' });
      cliente.nome = c.nome || c.fantasia || ''; cliente.doc = c.numeroDocumento || '';
      cliente.uf = eg.uf || ''; cliente.cidade = eg.municipio || '';
      // para a impressão da cotação (aba Tendfer): telefone e endereços
      cliente.fantasia = c.fantasia || ''; cliente.fone = c.telefone || c.celular || ''; cliente.celular = c.celular || ''; cliente.email = c.email || '';
      cliente.ie = c.ie || ''; cliente.endereco = end(eg); cliente.enderecoCobranca = (ec.endereco || ec.cep) ? end(ec) : end(eg);
    } catch (e) { cliente.nome = 'Cliente ' + cliente.id; }
  }
  let vendedor = '';
  if (pr.vendedor && pr.vendedor.id) {
    try { const v = ((await bling(env, '/vendedores/' + pr.vendedor.id)) || {}).data || {}; vendedor = (v.contato && v.contato.nome) || ''; } catch (e) { }
  }
  const tr = pr.transporte || {};
  // (peso dos produtos não é mais buscado: o frete da Cotação avulsa é pela nota; economiza chamadas ao Bling)
  // Forma(s) de pagamento das parcelas, com a taxa cadastrada no Bling (Cadastros › Formas de pagamento): vira acréscimo no preço
  const formas = [];
  for (const fid of [...new Set((pr.parcelas || []).map(x => x.formaPagamento && x.formaPagamento.id).filter(Boolean))].slice(0, 3)) {
    let fp = await env.BLING_KV.get('fpag:' + fid, 'json');
    if (!fp) {
      try {
        const d = ((await bling(env, '/formas-pagamentos/' + fid)) || {}).data || {}, tx = d.taxas || {};
        fp = { id: fid, nome: d.descricao || '', tipo: Number(d.tipoPagamento || 0), taxaPct: Number(tx.aliquota || 0), taxaValor: Number(tx.valor || 0) };
        await env.BLING_KV.put('fpag:' + fid, JSON.stringify(fp), { expirationTtl: 86400 });
      } catch (e) { fp = { id: fid, nome: '', tipo: 0, taxaPct: 0, taxaValor: 0 }; }
    }
    formas.push(fp);
  }
  return {
    ok: true,
    proposta: {
      id: pr.id, numero: pr.numero, data: pr.data, situacao: pr.situacao || '',
      cliente, vendedor, aosCuidadosDe: pr.aosCuidadosDe || '',
      itens: (pr.itens || []).map(i => ({
        produtoId: i.produto && i.produto.id, codigo: i.codigo || '', descricao: (i.produto && i.produto.descricao) || i.descricao || '',
        unidade: i.unidade || '', quantidade: Number(i.quantidade || 0), valor: Number(i.valor || 0), desconto: Number(i.desconto || 0),
      })),
      totalProdutos: Number(pr.totalProdutos || 0), total: Number(pr.total || 0),
      frete: Number(tr.frete || 0), transportador: (tr.contato && tr.contato.nome) || '',
      prazoEntrega: pr.prazoEntrega || '', observacaoInterna: pr.observacaoInterna || '',
      formasPagamento: formas, parcelas: (pr.parcelas || []).length,
      parcelasObs: (pr.parcelas || []).map(x => x.observacoes || '').filter(Boolean).slice(0, 3).join(' · '),
      // para a impressão da cotação (aba Tendfer)
      parcelasDet: (pr.parcelas || []).map(x => ({ vencimento: x.dataVencimento || '', valor: Number(x.valor || 0), observacoes: x.observacoes || '', dias: x.numeroDias,
        forma: ((formas.find(f => x.formaPagamento && String(f.id) === String(x.formaPagamento.id)) || {}).nome) || '' })),
      observacoes: pr.observacoes || '', introducao: pr.introducao || '', garantia: pr.garantia || 0,
      desconto: Number(pr.desconto || 0), outrasDespesas: Number(pr.outrasDespesas || 0), totalOutrosItens: Number(pr.totalOutrosItens || 0),
      dataProximoContato: (pr.dataProximoContato && !/^0000/.test(pr.dataProximoContato)) ? pr.dataProximoContato : '',
      freteModalidade: tr.freteModalidade, volumes: Number(tr.quantidadeVolumes || 0), pesoBruto: Number(tr.pesoBruto || 0),
      // endereço de entrega da própria proposta, se o Bling mandar (etiqueta do transporte)
      entrega: (tr.etiqueta && (tr.etiqueta.endereco || tr.etiqueta.cep)) ? { nome: tr.etiqueta.nome || '', endereco: tr.etiqueta.endereco || '', numero: tr.etiqueta.numero || '', complemento: tr.etiqueta.complemento || '',
        bairro: tr.etiqueta.bairro || '', cep: tr.etiqueta.cep || '', cidade: tr.etiqueta.municipio || '', uf: tr.etiqueta.uf || '' } : null,
    },
  };
}

// Descobre o % da lista de preço aplicada na proposta: para cada produto, preço na proposta ÷ preço de venda do cadastro.
// O % que mais se repete é o da lista (ex.: PIX −3% → 0,97). Rota separada para caber no limite de 50 chamadas.
async function propostaLista(env, id) {
  if (!id) return { ok: false, erro: 'Faltou o id da proposta' };
  const pr = ((await bling(env, '/propostas-comerciais/' + id)) || {}).data || {};
  const amostra = [];
  for (const it of (pr.itens || []).slice(0, 20)) {
    const pid = it.produto && it.produto.id, v = Number(it.valor || 0);
    if (!pid || !(v > 0)) continue;
    let base = await env.BLING_KV.get('pprec:' + pid);
    if (base == null) {
      try { const d = ((await bling(env, '/produtos/' + pid)) || {}).data || {}; base = String(Number(d.preco || 0)); await env.BLING_KV.put('pprec:' + pid, base, { expirationTtl: 86400 }); }
      catch (e) { continue; }
    }
    base = Number(base);
    if (base > 0) amostra.push({ codigo: it.codigo || '', base, valor: v, pct: Math.round((v / base - 1) * 10000) / 100 });
  }
  if (!amostra.length) return { ok: true, pct: null, iguais: 0, total: 0, amostra };
  const cont = {};
  amostra.forEach(a => { const k = a.pct.toFixed(2); cont[k] = (cont[k] || 0) + 1; });
  const [kMais, nMais] = Object.entries(cont).sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]))[0];
  return { ok: true, pct: Number(kMais), iguais: nMais, total: amostra.length, amostra };
}

// Cria um pedido de compra. Corpo: { fornecedorId, itens:[{ produtoId, codigo, descricao, unidade, quantidade, valor, ipi, detalhe }],
//   frete, dataPrevista (AAAA-MM-DD), observacoes, observacoesInternas }
async function compraCriar(env, b) {
  const fid = Number(b.fornecedorId);
  if (!fid) return { ok: false, erro: 'Fornecedor sem cadastro no Bling.' };
  const itens = (b.itens || []).filter(x => Number(x.quantidade) > 0 && Number(x.valor) > 0);
  if (!itens.length) return { ok: false, erro: 'Nenhum produto com quantidade e preço.' };
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const corpo = {
    data: hoje, fornecedor: { id: fid },
    itens: itens.map(x => ({
      produto: x.produtoId ? { id: Number(x.produtoId) } : undefined, descricao: String(x.descricao || x.codigo || 'Produto').slice(0, 120),
      codigoFornecedor: x.codigoFornecedor || undefined, unidade: x.unidade || undefined, quantidade: Number(x.quantidade),
      valor: Math.round(Number(x.valor) * 10000) / 10000, aliquotaIPI: Number(x.ipi) || 0,
      descricaoDetalhada: x.detalhe ? String(x.detalhe).slice(0, 500) : undefined,
    })),
    observacoes: String(b.observacoes || '').slice(0, 1000) || undefined,
    observacoesInternas: String(b.observacoesInternas || '').slice(0, 1000) || undefined,
  };
  if (/^\d{4}-\d{2}-\d{2}$/.test(b.dataPrevista || '')) corpo.dataPrevista = b.dataPrevista;
  if (Number(b.frete) > 0) corpo.transporte = { frete: Math.round(Number(b.frete) * 100) / 100, fretePorConta: '1' };
  const r = await blingEnviar(env, 'POST', '/pedidos/compras', JSON.parse(JSON.stringify(corpo)));
  const id = r && r.data && r.data.id;
  let numero = '';
  if (id) { try { numero = String((((await bling(env, '/pedidos/compras/' + id)) || {}).data || {}).numero || ''); } catch (e) { } }
  if (numero) { try { const m = (await env.BLING_KV.get('pc:mapa', 'json')) || {}; m[numero] = id; await env.BLING_KV.put('pc:mapa', JSON.stringify(m), { expirationTtl: 30 * 86400 }); } catch (e) { } }
  return { ok: !!id, id, numero, erro: id ? '' : 'O Bling não devolveu o pedido criado.' };
}

// Grava preços de venda nos itens da proposta comercial. Corpo: { id, numero, itens:[{ i, produtoId, codigo, valor }], usuario }
// Busca a proposta inteira, troca só o valor unitário dos itens pedidos (conferindo índice + produto), recalcula as parcelas
// na mesma proporção, envia de volta (PUT) e confere lendo de novo.
// Observações + texto padrão do DIFAL (Impostos Vendas): tira o parágrafo "ICMS-DIFAL:" anterior e põe o novo no fim — nunca duplica.
function obsComDifal(obs, txt) {
  const base = String(obs || '');
  if (!txt) return base;
  const limpo = base.split(/\r?\n/).filter(l => !/^ICMS-DIFAL:/.test(l.trim())).join('\r\n').replace(/(\r?\n)+$/, '');
  return (limpo ? limpo + '\r\n\r\n' : '') + String(txt).slice(0, 800);
}
async function propostaPrecos(env, b) {
  const id = Number(b.id) || await acharProposta(env, String(b.numero || '').replace(/\D/g, ''));
  if (!id || id.procurando) return { ok: false, erro: 'Proposta não encontrada no Bling. Clique em Atualizar do Bling e tente de novo.' };
  const pr = ((await bling(env, '/propostas-comerciais/' + id)) || {}).data || {};
  if (b.numero && String(pr.numero) !== String(b.numero).replace(/\D/g, '')) return { ok: false, erro: 'O número da proposta não confere.' };
  const itens = pr.itens || [], mud = [];
  for (const x of (b.itens || [])) {
    const it = itens[Number(x.i)], v = Math.round(Number(x.valor) * 100) / 100;
    if (!it || !(v > 0)) continue;
    const pid = it.produto && it.produto.id;
    if ((x.produtoId && pid && String(pid) !== String(x.produtoId)) || (!x.produtoId && x.codigo && String(it.codigo || '') !== String(x.codigo)))
      return { ok: false, erro: 'Os itens da proposta mudaram no Bling desde que a cotação foi puxada. Clique em Atualizar do Bling e envie de novo.' };
    mud.push({ i: Number(x.i), antes: Number(it.valor || 0), depois: v, detalhe: x.detalhe != null ? String(x.detalhe).slice(0, 500) : null });
  }
  if (!mud.length) return { ok: false, erro: 'Nenhum preço para enviar.' };
  const liq = (it, val) => Number(it.quantidade || 0) * val * (1 - Number(it.desconto || 0) / 100);
  const totItensAntes = itens.reduce((a, it) => a + liq(it, Number(it.valor || 0)), 0);
  const novoValor = {}, novoDet = {}; mud.forEach(m => { novoValor[m.i] = m.depois; if (m.detalhe != null) novoDet[m.i] = m.detalhe; });
  const totItensDepois = itens.reduce((a, it, k) => a + liq(it, k in novoValor ? novoValor[k] : Number(it.valor || 0)), 0);
  const totalAntes = Number(pr.total || 0), totalDepois = Math.round((totalAntes + (totItensDepois - totItensAntes)) * 100) / 100;
  const semZero = d => (d && !/^0000/.test(d)) ? d : undefined;
  const corpo = {
    numero: pr.numero, data: pr.data, dataProximoContato: semZero(pr.dataProximoContato), situacao: pr.situacao,
    contato: pr.contato && { id: pr.contato.id }, vendedor: pr.vendedor && pr.vendedor.id ? { id: pr.vendedor.id } : undefined,
    loja: pr.loja && pr.loja.id ? { id: pr.loja.id } : undefined,
    desconto: pr.desconto, outrasDespesas: pr.outrasDespesas, garantia: pr.garantia, prazoEntrega: pr.prazoEntrega,
    introducao: pr.introducao, observacoes: obsComDifal(pr.observacoes, b.obsDifal), observacaoInterna: pr.observacaoInterna, aosCuidadosDe: pr.aosCuidadosDe,
    itens: itens.map((it, k) => ({
      produto: it.produto && it.produto.id ? { id: it.produto.id } : undefined, codigo: it.codigo,
      descricao: (it.produto && it.produto.descricao) || it.descricao, descricaoDetalhada: k in novoDet ? novoDet[k] : it.descricaoDetalhada,
      unidade: it.unidade, quantidade: it.quantidade, desconto: it.desconto, valor: k in novoValor ? novoValor[k] : it.valor,
      aliquotaIPI: it.aliquotaIPI,
    })),
  };
  if (pr.transporte) {
    const t = pr.transporte; corpo.transporte = { frete: t.frete, freteModalidade: t.freteModalidade, pesoBruto: t.pesoBruto, prazoEntrega: t.prazoEntrega, quantidadeVolumes: t.quantidadeVolumes };
    if (t.contato && t.contato.id) corpo.transporte.contato = { id: t.contato.id, nome: t.contato.nome };
  }
  const pa = pr.parcelas || [];
  if (pa.length) {
    const soma = pa.reduce((a, x) => a + Number(x.valor || 0), 0), fator = soma > 0 ? totalDepois / soma : 1;
    let acum = 0;
    corpo.parcelas = pa.map((x, k) => {
      let v = k === pa.length - 1 ? Math.round((totalDepois - acum) * 100) / 100 : Math.round(Number(x.valor || 0) * fator * 100) / 100; acum += v;
      return { dataVencimento: x.dataVencimento, valor: v, observacoes: x.observacoes, formaPagamento: x.formaPagamento && x.formaPagamento.id ? { id: x.formaPagamento.id } : undefined, numeroDias: x.numeroDias };
    });
  }
  await blingEnviar(env, 'PUT', '/propostas-comerciais/' + id, JSON.parse(JSON.stringify(corpo)));
  const dep = ((await bling(env, '/propostas-comerciais/' + id)) || {}).data || {};
  const conf = mud.map(m => ({ i: m.i, antes: m.antes, enviado: m.depois, noBling: Number(((dep.itens || [])[m.i] || {}).valor || 0) }));
  const erradas = conf.filter(x => Math.abs(x.noBling - x.enviado) > 0.005);
  try { await env.BLING_KV.put('propprecos:' + id + ':' + Date.now(), JSON.stringify({ numero: pr.numero, por: String(b.usuario || '').slice(0, 60), mud, totalAntes, totalDepois: Number(dep.total || 0) }), { expirationTtl: 180 * 86400 }); } catch (e) { }
  return { ok: !erradas.length, erro: erradas.length ? 'O Bling não gravou ' + erradas.length + ' preço(s). Confira a proposta no Bling.' : '', itens: conf, totalAntes, totalDepois: Number(dep.total || 0) };
}

// ---------------- ECONF (evento 110750): PIX vinculados a NF-e já emitidas ----------------
// O servidor só monta a lista e guarda os protocolos; a assinatura e o envio à SVRS são feitos
// pelo programa ENVIAR-ECONF no computador (certificado A1 instalado no Windows).
const CNPJ_SICOOB_IF = '02038232000164';   // Banco Cooperativo Sicoob S.A. (participante PIX)

async function nfDados(env, nfId) {
  const ck = 'nfdados:' + nfId;
  const c = await env.BLING_KV.get(ck, 'json');
  if (c && c.chave && Date.now() - c.ts < 7 * 86400e3 && (c.emissaoHora || c.emissao < hojeLocal())) return c;
  const d = (await bling(env, '/nfe/' + nfId)).data || {};
  const out = { ts: Date.now(), id: nfId, numero: String(d.numero || ''), chave: String(d.chaveAcesso || '').replace(/\D/g, ''), situacao: d.situacao, emissao: String(d.dataEmissao || '').slice(0, 10), emissaoHora: String(d.dataEmissao || ''),
    contatoId: (d.contato && d.contato.id) || null, valor: Number(d.valorNota || d.total || 0) };
  if (out.chave.length === 44) await env.BLING_KV.put(ck, JSON.stringify(out), { expirationTtl: 30 * 86400 });
  return out;
}

// Pedido cuja NF foi rejeitada/cancelada e reemitida: acha a NF autorizada do mesmo cliente emitida depois,
// com o mesmo valor do pedido (ou a única candidata). Guarda a escolha.
async function nfSubstituta(env, pedId, nfVelha) {
  const ck = 'pednfsubst:' + pedId;
  const c = await env.BLING_KV.get(ck);
  if (c) return c;
  let contatoId = nfVelha.contatoId;
  const nv = await nfDados(env, nfVelha.id).catch(() => null);
  if (nv && nv.contatoId) contatoId = nv.contatoId;
  if (!contatoId) return null;
  const ped = (await bling(env, '/pedidos/vendas/' + pedId)).data || {};
  const totalPed = Number(ped.total || 0);
  const desde = nfVelha.emissao || String(ped.data || '').slice(0, 10);
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const lista = await paginas(env, '/nfe?tipo=1&dataEmissaoInicial=' + encodeURIComponent(desde + ' 00:00:00') + '&dataEmissaoFinal=' + encodeURIComponent(hoje + ' 23:59:59'), 3);
  const cands = lista.filter(n => n.contato && String(n.contato.id) === String(contatoId) && [5, 6, 7].includes(Number(n.situacao)) && String(n.id) !== String(nfVelha.id));
  let escolha = null;
  for (const n of cands.slice(0, 6)) {
    const d = await nfDados(env, n.id);
    if (totalPed && Math.abs(Number(d.valor || 0) - totalPed) <= 0.05) { escolha = n.id; break; }
  }
  if (!escolha && cands.length === 1) escolha = cands[0].id;
  if (escolha) await env.BLING_KV.put(ck, String(escolha), { expirationTtl: 365 * 86400 });
  return escolha;
}

async function nfDoPedido(env, pedId) {
  const ck = 'pednf:' + pedId;
  const c = await env.BLING_KV.get(ck);
  if (c) return c;
  const d = (await bling(env, '/pedidos/vendas/' + pedId)).data || {};
  const nf = d.notaFiscal && d.notaFiscal.id;
  if (nf) await env.BLING_KV.put(ck, String(nf), { expirationTtl: 90 * 86400 });
  return nf || null;
}

async function econfPendentes(env, maxChamadas) {
  const ctxCartao = {};
  const LIM = maxChamadas || 35;
  const out = [];
  let cursor, chamadas = 0, faltaram = 0;
  do {
    const l = await env.BLING_KV.list({ prefix: 'pagosdoc:', cursor });
    for (const k of l.keys) {
      const [, tipo, id] = k.name.split(':');
      const lista = (await env.BLING_KV.get(k.name, 'json')) || [];
      for (const p of lista) {
        if (!p.e2e) continue;
        const reg = (await env.BLING_KV.get('econf:' + p.e2e, 'json')) || null;
        if (reg && reg.ok) continue;
        const dia = diaLocal(p.horario);
        if (dia < ECONF_DESDE) continue;   // TEF/ECONF só para pagamentos a partir do início da obrigação
        const item = { e2e: p.e2e, valor: Number(p.valor || 0), dia, horario: p.horario, pagador: p.pagador || '', tipo, docId: id, tPag: p.cartao ? (p.credDeb === 'D' ? '04' : '03') : (p.txid ? '17' : '20'),
          ultimaTentativa: reg };
        if (p.cartao) Object.assign(item, { cartao: true, cAut: p.cAut, tBand: p.tBand || '99', indPag: Number(p.parcelas || 1) > 1 ? '1' : '0', pagador: p.pagador || ('Cartão ' + (p.bandeira || '')) });
        if (p.cartao && ctxCartao.ligado === undefined) ctxCartao.ligado = (await env.BLING_KV.get('econf:cartao')) === 'ligado';
        if (p.cartao && !ctxCartao.ligado) { item.status = 'aguardando_config'; item.erro = 'TEF de cartão ainda desligado (falta confirmar o CNPJ da credenciadora Sipag)'; out.push(item); continue; }
        try {
          let nfId = tipo === 'nota' ? id : null;
          if (tipo === 'pedido') { if (chamadas >= LIM) { faltaram++; continue; } chamadas++; nfId = await nfDoPedido(env, id); }
          if (!nfId) { item.status = 'aguardando_nf'; out.push(item); continue; }
          if (chamadas >= LIM) { faltaram++; continue; }
          const cache = await env.BLING_KV.get('nfdados:' + nfId); if (!cache) chamadas++;
          const nf = await nfDados(env, nfId);
          item.nf = nf;
          // Bling: 5 Autorizada, 6 Emitida DANFE, 7 Registrada. Outras (1 pendente, 2 cancelada, 4 rejeitada, 9 denegada...) não recebem ECONF
          const sitNF = Number(nf.situacao);
          const SIT_NOME = { 1: 'pendente', 2: 'cancelada', 3: 'aguardando recibo', 4: 'rejeitada', 8: 'aguardando protocolo', 9: 'denegada', 10: 'em consulta', 11: 'bloqueada' };
          if (nf.chave.length !== 44) item.status = 'nf_sem_chave';
          else if (![5, 6, 7].includes(sitNF) && tipo === 'pedido' && (item.subst = await nfSubstituta(env, id, nf))) {
            const nova = await nfDados(env, item.subst);
            item.nf = nova; item.obs = 'NF ' + nf.numero + ' não autorizada; usando a NF ' + nova.numero + ' emitida depois para o mesmo cliente';
            item.status = 'pronto';
            item.momento = nova.emissao && dia < nova.emissao ? 'anterior' : 'posterior';
            item.nSeq = Number((await env.BLING_KV.get('econfseq:' + nova.chave)) || 0) + 1;
          }
          else if (![5, 6, 7].includes(sitNF)) { item.status = 'nf_nao_autorizada'; item.erro = 'NF ' + nf.numero + ' está ' + (SIT_NOME[sitNF] || ('situação ' + sitNF)) + ' no Bling'; await env.BLING_KV.delete('nfdados:' + nfId); if (tipo === 'pedido') await env.BLING_KV.delete('pednf:' + id); }
          else item.status = 'pronto';
          if (item.status === 'pronto') {
            const nfx = item.nf, t = Date.parse(String(nfx.emissaoHora || '').replace(' ', 'T') + '-03:00');
            if (!isNaN(t) && Date.now() - t < 60 * 60e3) { item.status = 'aguardando_sefaz'; item.erro = 'NF ' + nfx.numero + ' emitida às ' + String(nfx.emissaoHora).slice(11, 16) + ' — espera 1 hora para a nota chegar no ambiente nacional da Sefaz'; }
          }
          if (item.status === 'pronto' && !item.subst) item.momento = nf.emissao && dia < nf.emissao ? 'anterior' : 'posterior';
          if (!item.subst) item.nSeq = Number((await env.BLING_KV.get('econfseq:' + nf.chave)) || 0) + 1;
        } catch (e) {
          const msg = String(e.message || e);
          // Bling ocupado (429 = muitas consultas seguidas) ou fora do ar: não é problema do pagamento — tenta de novo na próxima rodada, sem aviso
          if (/\b(429|5\d\d)\b|timeout|fetch failed|network/i.test(msg)) { item.status = 'aguardando_bling'; item.erro = 'Bling ocupado na consulta (' + msg.slice(0, 80) + ') — tenta de novo na próxima rodada'; }
          else { item.status = 'erro'; item.erro = msg; }
        }
        out.push(item);
      }
    }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  out.sort((a, b) => String(a.dia).localeCompare(String(b.dia)));
  return { cnpj: '35017646000166', uf: 'GO', cnpjIF: CNPJ_SICOOB_IF, itens: out, faltaram };
}

async function econfRegistrar(env, b) {
  if (!b.e2e || !b.chave) return { ok: false, erro: 'Faltou e2e/chave' };
  const ant = await env.BLING_KV.get('econf:' + b.e2e, 'json');
  if (ant && ant.ignorado) return { ok: true, registrado: false, ignorado: true };
  const reg = { quando: Date.now(), chave: b.chave, nSeq: b.nSeq, ambiente: b.ambiente, cStat: String(b.cStat || ''), xMotivo: String(b.xMotivo || '').slice(0, 300), nProt: b.nProt || '' };
  // 135 = evento registrado e vinculado; 136 = registrado sem vínculo; 573 = duplicidade (já existe)
  reg.ok = b.ambiente === 'producao' && ['135', '136', '573'].includes(reg.cStat);
  await env.BLING_KV.put('econf:' + b.e2e, JSON.stringify(reg), { expirationTtl: 5 * 365 * 86400 });
  if (reg.ok) {
    const al = (await env.BLING_KV.get('tef:alertas', 'json')) || [];
    let mud = false; al.forEach(a => { if (a.e2e === b.e2e && !a.visto) { a.visto = Date.now(); a.resolvido = 'aceito depois (' + reg.cStat + ')'; mud = true; } });
    if (mud) await env.BLING_KV.put('tef:alertas', JSON.stringify(al));
  }
  if (b.ambiente === 'producao' && ['135', '136'].includes(reg.cStat)) await env.BLING_KV.put('econfseq:' + b.chave, String(b.nSeq || 1), { expirationTtl: 5 * 365 * 86400 });
  if (b.ambiente === 'producao') await logAcao(env, { acao: 'econf', modo: 'real', detalhe: 'ECONF da chave ' + b.chave.slice(25, 34) + ' (R$ ' + Number(b.valor || 0).toFixed(2) + '): ' + reg.cStat + ' ' + reg.xMotivo + (reg.nProt ? ' · protocolo ' + reg.nProt : '') });
  return { ok: true, registrado: reg.ok };
}

// ======================================================================================================
// ---------------- Boletos Sicoob liquidados → baixa no Contas a Receber do Bling ----------------
// Mesma conciliação dos PIX: o que entra na conta Sicoob vira baixa (valor cheio, data em que o dinheiro entrou)
// e a tarifa do boleto vira despesa separada em "Tarifa bancária".
//
// Fluxo da API de Cobrança Bancária v3 do Sicoob (1 dia por pedido):
//   POST /boletos/movimentacoes {numeroCliente, tipoMovimento:5 (liquidação), dataInicial=dataFinal}
//   GET  /boletos/movimentacoes?numeroCliente&codigoSolicitacao      → quando pronto, traz os ids dos arquivos
//   GET  /boletos/movimentacoes/download?numeroCliente&codigoSolicitacao&idArquivo → base64 (zip com JSON)
// Cada boleto liquidado é completado com GET /boletos?numeroCliente&codigoModalidade=1&nossoNumero=
// (vencimento, seuNumero e CPF/CNPJ do pagador) e casado com a conta a receber do Bling:
//   seuNumero (nº da NF ou id da conta) ou CPF/CNPJ do pagador  +  mesmo valor  +  mesmo vencimento → baixa sozinho
//   só uma pista bate                                                                                 → "Boletos sem vínculo"
//
// Rotas novas (aba Financeiro › Conciliação contas a Receber):
//   GET  /boletos                    → boletos já tratados (log), pendentes e situação da leitura diária
//   POST /boletos/verificar          → roda agora o passo diário (o mesmo do cron, a cada 30 min)
//   POST /boletos/vincular {nossoNumero, contaId, usuario} / POST /boletos/ignorar {nossoNumero, usuario}
//   POST /boletos/simular {de, ate}  → prepara a SIMULAÇÃO com boletos antigos (não mexe no Bling nem no log real)
//   POST /boletos/simular/passo      → avança a simulação um pedaço (o app chama em sequência)
//   GET  /boletos/simular            → andamento + relatório da simulação

const SICOOB_COB = 'https://api.sicoob.com.br/cobranca-bancaria/v3';
const SICOOB_NUM_CLIENTE = 2547538;
const BOL_POR_PASSO = 10;          // boletos tratados por chamada (limite de 50 chamadas externas do plano grátis)
const BOL_INTERVALO = 30 * 60e3;   // leitura diária pelo cron: a cada 30 min

async function sicoobCob(env, metodo, caminho, corpo, escopo) {
  if (!env.SICOOB_MTLS || !env.SICOOB_CLIENT_ID) throw new Error('Sicoob ainda não ativado no Worker.');
  const tok = await sicoobToken(env, escopo || ESCOPO_BOLETOS);
  const r = await sicoobFetch(env, SICOOB_COB + caminho, {
    method: metodo,
    headers: { Authorization: 'Bearer ' + tok, client_id: env.SICOOB_CLIENT_ID, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  if (r.status === 204) return { _vazio: true };
  const txt = await r.text();
  let j = {}; try { j = JSON.parse(txt); } catch (e) { j = { _texto: txt.slice(0, 300) }; }
  if (!r.ok) {
    const m = (j.mensagens && j.mensagens.map(x => x.mensagem).join('; ')) || j.message || j.mensagem || j.detail || j._texto || JSON.stringify(j).slice(0, 200);
    const e = new Error('Sicoob ' + r.status + ': ' + m); e.status = r.status; e.msg = String(m); throw e;
  }
  return j;
}

// ---- REGISTRO DE BOLETOS NO SICOOB PELA API (Raul, 22/12/2026) ----
// Os boletos são criados no Bling (o PDF vai por e-mail ao cliente). Em vez de gerar a remessa no Bling e subir o arquivo no
// Sicoobnet, o app registra cada boleto direto no Sicoob pela API, com o MESMO nosso número, valor e vencimento:
// a linha digitável fica idêntica à do PDF do Bling (testado em 22/12 com a NF 004205/02).
// NÃO enviar remessa do Bling ao Sicoobnet para esses boletos (registraria em dobro).
// Multa, juros, mensagens e espécie são copiados de um boleto já registrado pela remessa (REMAPI_MODELO_NN).
// Rodada: dias úteis às 17h (cron, aos pedaços) ou pelo botão da tela 📤 Remessa. Tela: GET /remessa/api.
const REMAPI_MODELO_NN = 63681;          // NF 004177/01, registrado pela remessa de 11/12/2026
const REMAPI_DESDE = '2026-12-11';       // dia da última remessa por arquivo (nº 255)
const REMAPI_HORA = 17;
function bolMod10(s) { let t = 0, p = 2; for (let i = s.length - 1; i >= 0; i--) { const x = +s[i] * p; t += x > 9 ? x - 9 : x; p = p === 2 ? 1 : 2; } return String((10 - t % 10) % 10); }
function bolMod11(s) { let t = 0, p = 2; for (let i = s.length - 1; i >= 0; i--) { t += +s[i] * p; p = p === 9 ? 2 : p + 1; } const d = 11 - t % 11; return String(d === 0 || d === 1 || d > 9 ? 1 : d); }
// linha digitável que o boleto Sicoob (coop 3054, modalidade 01, cliente 2547538, parcela 001) tem que ter — igual à do PDF do Bling
function linhaEsperada(nn, valor, venc) {
  const fat = 1000 + Math.round((Date.parse(venc + 'T12:00:00Z') - Date.parse('2025-02-22T12:00:00Z')) / 864e5);
  const v = String(Math.round(Number(valor) * 100)).padStart(10, '0'), cl = '1' + '3054' + '01' + '2547538' + String(nn).padStart(8, '0') + '001';
  const sem = '7569' + fat + v + cl, dv = bolMod11(sem);
  const c1 = sem.slice(0, 4) + cl.slice(0, 5), c2 = cl.slice(5, 15), c3 = cl.slice(15, 25);
  return c1 + bolMod10(c1) + c2 + bolMod10(c2) + c3 + bolMod10(c3) + dv + fat + v;
}
function canalSicoob(r) { const h = ((r && r.listaHistorico) || []).map(x => String(x.descricaoHistorico || '')).join(' | ');
  return /API/i.test(h) ? 'API' : /CNAB|REMESSA|INTERNET BANKING/i.test(h) ? 'Remessa (arquivo)' : 'Sicoob'; }
async function remapiModelo(env) {
  let m = await env.BLING_KV.get('remapi:modelo', 'json');
  if (m && m.numeroContaCorrente) return m;
  const r = ((await sicoobCob(env, 'GET', '/boletos?numeroCliente=' + SICOOB_NUM_CLIENTE + '&codigoModalidade=1&nossoNumero=' + REMAPI_MODELO_NN)) || {}).resultado;
  if (!r) throw new Error('Boleto modelo ' + REMAPI_MODELO_NN + ' não encontrado no Sicoob.');
  m = { numeroContaCorrente: r.numeroContaCorrente, codigoEspecieDocumento: r.codigoEspecieDocumento, tipoMulta: r.tipoMulta, valorMulta: r.valorMulta, tipoJurosMora: r.tipoJurosMora,
    valorJurosMora: r.valorJurosMora, aceite: r.aceite, quantidadeDiasFloat: r.quantidadeDiasFloat, mensagensInstrucao: r.mensagensInstrucao, pix: !!r.qrCode, numeroContratoCobranca: r.numeroContratoCobranca };
  await env.BLING_KV.put('remapi:modelo', JSON.stringify(m)).catch(() => {});
  return m;
}
function remapiCorpo(mod, x, ct) {
  const en = (ct.endereco && (ct.endereco.geral || ct.endereco)) || {};
  const corta = (v, n) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
  const dia1 = somaDias(x.venc, 1);
  return {
    numeroCliente: SICOOB_NUM_CLIENTE, codigoModalidade: 1, numeroContaCorrente: mod.numeroContaCorrente, codigoEspecieDocumento: mod.codigoEspecieDocumento || 'DM',
    dataEmissao: x.emissao || hojeLocal(), nossoNumero: x.nn, seuNumero: x.seu, identificacaoBoletoEmpresa: x.seu, identificacaoEmissaoBoleto: 2, identificacaoDistribuicaoBoleto: 2,
    valor: r2(x.valor), dataVencimento: x.venc, valorAbatimento: 0, tipoDesconto: 0,
    tipoMulta: mod.tipoMulta, dataMulta: mod.tipoMulta ? dia1 : undefined, valorMulta: mod.valorMulta,
    tipoJurosMora: mod.tipoJurosMora, dataJurosMora: mod.tipoJurosMora ? dia1 : undefined, valorJurosMora: mod.valorJurosMora,
    numeroParcela: 1, aceite: !!mod.aceite, quantidadeDiasFloat: mod.quantidadeDiasFloat,
    pagador: { numeroCpfCnpj: dig(ct.numeroDocumento), nome: corta(ct.nome, 40), endereco: corta([en.endereco, en.numero, en.complemento].filter(Boolean).join(', '), 40),
      bairro: corta(en.bairro, 15), cidade: corta(en.municipio, 15), cep: dig(en.cep), uf: String(en.uf || '').slice(0, 2), email: String(ct.email || '').split(/[;, ]/)[0] || undefined },
    mensagensInstrucao: (mod.mensagensInstrucao || []).map(v => String(v).trim()).filter(Boolean),
    gerarPdf: false, codigoCadastrarPIX: mod.pix ? 1 : 0, numeroContratoCobranca: mod.numeroContratoCobranca,
  };
}
async function remapiLista(env) { return (await env.BLING_KV.get('remapi:lista', 'json')) || []; }
async function remapiGuardar(env, regs) {
  if (!regs.length) return;
  const l = await remapiLista(env);
  for (const r of regs) { const i = l.findIndex(y => String(y.contaId) === String(r.contaId)); if (i >= 0) l[i] = Object.assign({}, l[i], r); else l.unshift(r); }
  await env.BLING_KV.put('remapi:lista', JSON.stringify(l.slice(0, 600)));
}
// boletos do Bling (forma boleto Sicoob, em aberto) emitidos desde a última remessa que o app ainda não conferiu no Sicoob
async function remapiCandidatos(env) {
  const hoje = hojeLocal(), desde = [REMAPI_DESDE, somaDias(hoje, -60)].sort()[1];
  const l = await paginas(env, '/contas/receber?situacoes[]=1&tipoFiltroData=E&dataInicial=' + desde + '&dataFinal=' + hoje, 6);
  const feitos = new Set((await remapiLista(env)).filter(r => r.status === 'registrado' || r.status === 'ja').map(r => String(r.contaId)));
  return l.filter(x => Number(x.formaPagamento && x.formaPagamento.codigoFiscal) === 15 && !ehBlingConta({ formaId: x.formaPagamento && x.formaPagamento.id, portador: x.contaContabil && x.contaContabil.id })
      && x.origem && x.origem.id && !feitos.has(String(x.id)))
    .map(x => ({ contaId: String(x.id), origemId: String(x.origem.id), tipo: x.origem.tipoOrigem === 'venda' ? 'Pedido' : 'NF', numero: String(x.origem.numero || ''),
      emissao: soData(x.origem.dataEmissao || x.dataEmissao), cliente: (x.contato && x.contato.nome) || '', contatoId: x.contato && x.contato.id, valor: r2(x.valor), venc: soData(x.vencimento) }));
}
// uma rodada: começa a fila (se for nova) e trata alguns boletos; chamar de novo até job.fim
async function remapiRodar(env, quem, forcar) {
  let job = await env.BLING_KV.get('remapi:job', 'json');
  const dia = hojeLocal();
  if (!job || (job.fim && (forcar || job.dia !== dia))) {
    const fila = await remapiCandidatos(env);
    job = { id: 'rem' + Date.now(), dia, inicio: Date.now(), por: quem || 'automático', total: fila.length, fila, cont: { registrado: 0, ja: 0, erro: 0, semNN: 0 }, erros: [] };
    if (!fila.length) { job.fim = Date.now(); await env.BLING_KV.put('remapi:job', JSON.stringify(job)); await remapiAvisar(env, job); return job; }
  }
  if (job.fim) return job;
  const mod = await remapiModelo(env);
  let chamadas = 0; const regs = [], cacheCt = {}, cacheBol = {};
  while (job.fila.length && chamadas < 32) {
    const x = job.fila[0];
    try {
      if (!cacheBol[x.origemId]) { cacheBol[x.origemId] = ((await bling(env, '/contas/receber/boletos?idOrigem=' + x.origemId)) || {}).data || {}; chamadas++; }
      const bl = cacheBol[x.origemId].contas || [], idx = bl.findIndex(y => String(y.id) === x.contaId);
      x.nn = idx >= 0 ? Number(bl[idx].numeroExterno || 0) : 0;
      x.seu = (x.numero || '') + '/' + String((idx >= 0 ? idx : 0) + 1).padStart(2, '0');
      const base = { contaId: x.contaId, origemId: x.origemId, tipo: x.tipo, numero: x.numero, seu: x.seu, cliente: x.cliente, valor: x.valor, venc: x.venc, emissao: x.emissao, nn: x.nn, quando: Date.now(), rodada: job.id, por: job.por };
      if (!x.nn) { regs.push(Object.assign(base, { status: 'semNN', erro: 'O Bling ainda não gerou o boleto (sem nosso número).' })); job.cont.semNN++; job.fila.shift(); continue; }
      const esp = linhaEsperada(x.nn, x.valor, x.venc);
      const ja = await sicoobCob(env, 'GET', '/boletos?numeroCliente=' + SICOOB_NUM_CLIENTE + '&codigoModalidade=1&nossoNumero=' + x.nn).catch(e => ({ _erro: e })); chamadas++;
      if (ja && ja.resultado) {
        const lin = dig(ja.resultado.linhaDigitavel);
        regs.push(Object.assign(base, { status: 'ja', canal: canalSicoob(ja.resultado), linha: lin, linhaOk: lin === esp, situacaoSicoob: ja.resultado.situacaoBoleto }));
        job.cont.ja++; job.fila.shift(); continue;
      }
      if (ja && ja._erro && !/não foram encontrados|nao foram encontrados|404/i.test(String(ja._erro.message || ja._erro))) throw ja._erro;
      if (!cacheCt[x.contatoId]) { cacheCt[x.contatoId] = ((await bling(env, '/contatos/' + x.contatoId)) || {}).data || {}; chamadas++; }
      const res = await sicoobCob(env, 'POST', '/boletos', remapiCorpo(mod, x, cacheCt[x.contatoId]), 'boletos_inclusao'); chamadas++;
      const r = res.resultado || res, lin = dig(r.linhaDigitavel || '');
      regs.push(Object.assign(base, { status: 'registrado', canal: 'API', linha: lin, linhaOk: lin === esp, situacaoSicoob: r.situacaoBoleto || 'Em Aberto', registrado: Date.now() }));
      if (lin !== esp) job.erros.push({ seu: x.seu, cliente: x.cliente, erro: 'Registrado, mas a linha digitável do Sicoob é DIFERENTE da do PDF do Bling — conferir.' });
      job.cont.registrado++; job.fila.shift();
    } catch (e) {
      const msg = String(e.message || e).slice(0, 300);
      if (/Ponte|freio|429|limitou/i.test(msg)) { job.pausa = msg; break; }   // problema de acesso: tenta na próxima rodada
      regs.push({ contaId: x.contaId, origemId: x.origemId, tipo: x.tipo, numero: x.numero, seu: x.seu, cliente: x.cliente, valor: x.valor, venc: x.venc, emissao: x.emissao, nn: x.nn, status: 'erro', erro: msg, quando: Date.now(), rodada: job.id, por: job.por });
      job.erros.push({ seu: x.seu || x.numero, cliente: x.cliente, erro: msg }); job.cont.erro++; job.fila.shift();
    }
  }
  await remapiGuardar(env, regs);
  if (!job.fila.length) {
    job.fim = Date.now();
    await remapiAvisar(env, job);
    await logAcao(env, { origem: 'boleto', acao: 'boletos_registrados_api', detalhe: 'Registro pela API: ' + JSON.stringify(job.cont) + ' (por ' + job.por + ')' }).catch(() => {});
  }
  delete job.cacheCt;
  await env.BLING_KV.put('remapi:job', JSON.stringify(job));
  return job;
}
// aviso de TODO dia (Raul, 22/12/2026): Raul e Renata sabem que a remessa do dia foi feita — mesmo sem boleto novo
async function remapiAvisar(env, job) {
  const c = job.cont || {}, ruim = (c.erro || 0) + (c.semNN || 0) + (job.erros || []).length;
  const lista = await remapiLista(env), dessa = lista.filter(r => r.rodada === job.id && r.status === 'registrado');
  const total = r2(dessa.reduce((s, r) => s + Number(r.valor || 0), 0));
  const para = String(env.AVISO_RETORNO || 'raul,renatasimao').toLowerCase().split(',').map(v => v.trim()).filter(Boolean);
  const titulo = ruim ? '🚨 IMPORTANTE — Remessa de boletos COM PROBLEMA' : '‼️ IMPORTANTE — Remessa de boletos do dia feita';
  const txt = (c.registrado ? c.registrado + ' boleto(s) registrado(s) no Sicoob pela API (R$ ' + total.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) + ')' : 'Nenhum boleto novo para registrar hoje — todos os boletos do Bling já estão no Sicoob')
    + (c.ja ? ' · ' + c.ja + ' já estavam registrados' : '')
    + (ruim ? ' · ⚠️ ' + ruim + ' com problema: ' + (job.erros || []).slice(0, 3).map(e => e.seu + ' ' + e.cliente + ' — ' + e.erro).join(' | ') + (c.semNN ? ' (' + c.semNN + ' sem nosso número no Bling)' : '') : ' · tudo certo ✅')
    + '. Veja em Pagamentos › 📤 Remessa.';
  try { await pushAvisar(env, { uso: true, titulo, cliente: txt, numero: '', valor: total, forma: '' }, para); } catch (e) {}
}
// retorno: boleto registrado pela API foi pago → marca na lista da tela Remessa
async function remapiPago(env, x) {
  const nn = Number(x && x.nossoNumero); if (!nn) return;
  const l = await remapiLista(env); const i = l.findIndex(y => Number(y.nn) === nn);
  if (i < 0 || l[i].pago) return;
  l[i].pago = { liq: x.dataLiquidacao || '', credito: x.dataCredito || '', valor: r2(x.pago || x.valorTitulo || 0) };
  await env.BLING_KV.put('remapi:lista', JSON.stringify(l));
}
async function remapiTela(env) {
  const l = await remapiLista(env), job = await env.BLING_KV.get('remapi:job', 'json');
  // pagos que o retorno já tratou antes de existir a marcação
  for (const r of l.filter(y => !y.pago && y.nn).slice(0, 150)) { const k = await env.BLING_KV.get('bolpago:' + r.nn).catch(() => null); if (k && k !== 'pendente') r.pago = { liq: '', valor: 0, viaRetorno: true }; }
  return { ok: true, lista: l.slice(0, 300), job: job ? Object.assign({}, job, { fila: undefined, faltam: (job.fila || []).length }) : null, hora: REMAPI_HORA };
}

// ---- utilidades ----
const r2 = v => Math.round(Number(v || 0) * 100) / 100;
const dig = s => String(s == null ? '' : s).replace(/\D/g, '');
function brData(iso) { return iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : ''; }
function soData(v) {
  // aceita 2026-07-08, 2026-07-08T00:00:00-03:00, 08/07/2026
  const s = String(v || '');
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/); if (m) return m[3] + '-' + m[2] + '-' + m[1];
  return '';
}
function hojeLocal() { return new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); }
function somaDias(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function fimDeSemana(iso) { const w = new Date(iso + 'T12:00:00Z').getUTCDay(); return w === 0 || w === 6; }
function acharCampo(o, nomes) { // procura um campo pelo nome em qualquer nível (respostas do Sicoob variam entre versões)
  if (!o || typeof o !== 'object') return undefined;
  for (const n of nomes) if (o[n] != null) return o[n];
  for (const k of Object.keys(o)) { const v = acharCampo(o[k], nomes); if (v != null) return v; }
  return undefined;
}
function acharLista(o) { // primeira lista de objetos que tenha nossoNumero/seuNumero
  if (Array.isArray(o)) {
    if (o.length && typeof o[0] === 'object' && o[0] && ('nossoNumero' in o[0] || 'seuNumero' in o[0])) return o;
    for (const x of o) { const l = acharLista(x); if (l) return l; }
    return o.length === 0 ? null : null;
  }
  if (o && typeof o === 'object') for (const k of Object.keys(o)) { const l = acharLista(o[k]); if (l) return l; }
  return null;
}

// zip simples (central directory; aceita "stored" e "deflate") — o arquivo da movimentação vem zipado
async function deszipar(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || dv.getUint32(0, true) !== 0x04034b50) return [new TextDecoder().decode(bytes)];
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Zip da movimentação inválido.');
  const total = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const saida = [];
  for (let n = 0; n < total; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const metodo = dv.getUint16(p + 10, true), tamC = dv.getUint32(p + 20, true);
    const lNome = dv.getUint16(p + 28, true), lExtra = dv.getUint16(p + 30, true), lCom = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const nome = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + lNome));
    p += 46 + lNome + lExtra + lCom;
    if (nome.endsWith('/')) continue;
    const ini = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const dados = bytes.subarray(ini, ini + tamC);
    let plano;
    if (metodo === 0) plano = dados;
    else if (metodo === 8) plano = new Uint8Array(await new Response(new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw new Error('Zip com compressão não suportada (' + metodo + ').');
    saida.push(new TextDecoder().decode(plano));
  }
  return saida;
}

// os nomes dos campos do arquivo de movimentação do Sicoob variam: procura por vários nomes (e um nível dentro de objetos)
function campoMov(x, nomes, re) {
  for (const n of nomes) if (x[n] != null && x[n] !== '') return x[n];
  const planos = [];
  for (const [k, v] of Object.entries(x)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v)) planos.push([k + '.' + k2, v2]);
    else planos.push([k, v]);
  }
  for (const n of nomes) { const a = planos.find(([k]) => k.toLowerCase().endsWith(n.toLowerCase())); if (a && a[1] != null && a[1] !== '') return a[1]; }
  if (re) { const a = planos.find(([k, v]) => re.test(k) && v != null && v !== '' && typeof v !== 'object'); if (a) return a[1]; }
  return '';
}
function normalizarLiquidacao(x) {
  const num = (nomes, re) => r2(Number(String(campoMov(x, nomes, re) || 0).replace(',', '.')) || 0);
  const valorTitulo = num(['valorTitulo', 'valorBoleto', 'valorNominal', 'valor']);
  const juros = r2(num(['valorMora', 'valorJurosMora']) + num(['valorJuros']));
  const multa = num(['valorMulta']), mora = r2(juros + multa);
  const desconto = r2(num(['valorDesconto']) + num(['valorAbatimento']));
  const tarifa = num(['valorTarifaMovimento', 'valorTarifa', 'valorTarifaBancaria'], /tarifa/i);
  const pago = r2(num(['valorPago', 'valorLiquidado', 'valorRecebido', 'valorLiquidacao']) || (valorTitulo + mora - desconto));
  const bruto = {};
  for (const [k, v] of Object.entries(x)) bruto[k] = v && typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : v;
  return {
    nossoNumero: String(campoMov(x, ['nossoNumero', 'numeroNossoNumero', 'numeroTitulo', 'numeroTituloBanco', 'identificacaoBoletoBanco'], /nosso/i) || '').trim(),
    seuNumero: String(campoMov(x, ['seuNumero', 'numeroSeuNumero', 'numeroDocumento'], /seu/i) || '').trim(),
    dataLiquidacao: soData(campoMov(x, ['dataLiquidacao', 'dataPagamento', 'dataMovimento', 'dataMovimentacao'], /liquida|pagamento/i)),
    dataCredito: soData(campoMov(x, ['dataPrevisaoCredito', 'dataCredito', 'dataEfetivacaoCredito'], /credito/i)),
    dataVencimento: soData(campoMov(x, ['dataVencimento', 'dataVencimentoTitulo', 'vencimento'], /venc/i)), valorTitulo, juros, multa, mora, desconto, tarifa, pago, valorLiquido: num(['valorLiquido']),
    pagadorDoc: dig(campoMov(x, ['numeroCpfCnpjPagador', 'cpfCnpjPagador', 'numeroCpfCnpj', 'cpfCnpj'], /cpf|cnpj/i)),
    pagadorNome: String(campoMov(x, ['nomePagador', 'nome', 'nomeRazaoSocialPagador'], /nome/i) || '').trim(),
    bruto,
  };
}

// completa com os dados do boleto (vencimento, seuNumero, pagador). Guardado 1 ano.
async function completarBoleto(env, b) {
  if (!b.nossoNumero || /^S/.test(b.nossoNumero) || (b.dataVencimento && b.pagadorDoc && b.seuNumero)) return b;
  const ck = 'bolinfo:' + b.nossoNumero;
  let info = await env.BLING_KV.get(ck, 'json');
  if (!info) {
    try {
      const j = await sicoobCob(env, 'GET', '/boletos?numeroCliente=' + SICOOB_NUM_CLIENTE + '&codigoModalidade=1&nossoNumero=' + encodeURIComponent(b.nossoNumero));
      const bo = (j && j.resultado) || j || {};
      const pg = bo.pagador || {};
      info = { venc: soData(bo.dataVencimento), seu: String(bo.seuNumero || ''), doc: dig(pg.numeroCpfCnpj || pg.cpfCnpj), nome: String(pg.nome || ''),
        valor: r2(bo.valor || bo.valorTitulo), emissao: soData(bo.dataEmissao) };
      await env.BLING_KV.put(ck, JSON.stringify(info), { expirationTtl: 365 * 86400 });
    } catch (e) { info = { erro: String(e.message || e).slice(0, 160) }; }
  }
  return Object.assign({}, b, {
    dataVencimento: b.dataVencimento || info.venc || '', seuNumero: b.seuNumero || info.seu || '',
    pagadorDoc: b.pagadorDoc || info.doc || '', pagadorNome: b.pagadorNome || info.nome || '',
    valorTitulo: b.valorTitulo || info.valor || 0, infoErro: info.erro || '',
  });
}

// contas a receber do Bling com o mesmo vencimento do boleto (em aberto, parcial e — na simulação — recebidas)
async function contasPorVencimento(env, venc, ctx, incluirRecebidas) {
  const k = venc + (incluirRecebidas ? ':t' : ':a');
  ctx.venc = ctx.venc || {};
  if (ctx.venc[k]) return ctx.venc[k];
  const ck = 'bolcand:' + k;
  const c = await env.BLING_KV.get(ck, 'json');
  if (c && Date.now() - c.ts < (ctx.historico ? 6 * 3600e3 : 10 * 60e3)) return (ctx.venc[k] = c.l);
  const sits = '&situacoes[]=1&situacoes[]=3' + (incluirRecebidas ? '&situacoes[]=2' : '');
  const lista = await paginas(env, '/contas/receber?tipoFiltroData=V&dataInicial=' + venc + '&dataFinal=' + venc + sits, 3);
  const l = lista.map(x => ({ id: x.id, valor: r2(x.valor), venc: x.vencimento, situacao: Number(x.situacao),
    cliente: (x.contato && x.contato.nome) || '', doc: dig(x.contato && x.contato.numeroDocumento),
    origemTipo: (x.origem && x.origem.tipoOrigem) || '', origemId: (x.origem && x.origem.id) || 0, numero: String((x.origem && x.origem.numero) || ''),
    boleto: !!x.linkBoleto, forma: Number(x.formaPagamento && x.formaPagamento.codigoFiscal) || 0,
    formaId: (x.formaPagamento && x.formaPagamento.id) || 0, portador: (x.contaContabil && x.contaContabil.id) || (x.portador && x.portador.id) || 0 }));
  await env.BLING_KV.put(ck, JSON.stringify({ ts: Date.now(), l }), { expirationTtl: 6 * 3600 });
  return (ctx.venc[k] = l);
}

const SIT_CONTA = { 1: 'Em aberto', 2: 'Recebido', 3: 'Parcialmente recebido', 4: 'Devolvido', 5: 'Cancelado' };

// decide a conta do Bling para um boleto liquidado
// contas a receber de uma janela larga de vencimentos (para achar pelo nº da NF quando o arquivo não traz o vencimento)
async function contasJanela(env, ctx, incluirRecebidas) {
  const k = incluirRecebidas ? 'janT' : 'janA';
  if (ctx[k]) return ctx[k];
  const ck = 'bolJanela:' + k, c = await env.BLING_KV.get(ck, 'json');
  if (c && Date.now() - c.ts < 30 * 60e3) return (ctx[k] = c.l);
  const hoje = hojeLocal();
  const sits = '&situacoes[]=1&situacoes[]=3' + (incluirRecebidas ? '&situacoes[]=2' : '');
  const lista = await paginas(env, '/contas/receber?tipoFiltroData=V&dataInicial=' + somaDias(hoje, -150) + '&dataFinal=' + somaDias(hoje, 90) + sits, 15);
  ctx[k] = lista.map(x => ({ id: x.id, valor: r2(x.valor), venc: x.vencimento, situacao: Number(x.situacao),
    cliente: (x.contato && x.contato.nome) || '', doc: dig(x.contato && x.contato.numeroDocumento),
    origemTipo: (x.origem && x.origem.tipoOrigem) || '', origemId: (x.origem && x.origem.id) || 0, numero: String((x.origem && x.origem.numero) || ''),
    boleto: !!x.linkBoleto, forma: Number(x.formaPagamento && x.formaPagamento.codigoFiscal) || 0,
    formaId: (x.formaPagamento && x.formaPagamento.id) || 0, portador: (x.contaContabil && x.contaContabil.id) || (x.portador && x.portador.id) || 0 }));
  await env.BLING_KV.put(ck, JSON.stringify({ ts: Date.now(), l: ctx[k] }), { expirationTtl: 3600 });
  return ctx[k];
}
// seuNumero "003849/02" = NF 3849, parcela 2
async function casarPorNf(env, b, ctx, simulacao) {
  const m = String(b.seuNumero || '').match(/^\s*0*(\d{1,9})\s*[\/-]\s*0*(\d{1,3})\s*$/) || String(b.seuNumero || '').match(/^\s*0*(\d{1,9})\s*$/);
  if (!m) return null;
  const nf = String(Number(m[1])), parc = m[2] ? Number(m[2]) : 0;
  const todas = (await contasJanela(env, ctx, true)).filter(c => c.numero && String(Number(c.numero)) === nf);
  if (!todas.length) return { tipo: 'sem', motivo: 'Nenhuma conta a receber da NF ' + nf + ' no Bling (seu nº ' + b.seuNumero + ').', candidatos: [] };
  const ord = todas.slice().sort((a, c) => String(a.venc).localeCompare(String(c.venc)));
  const valorOk = c => Math.abs(c.valor - b.valorTitulo) <= 0.01;
  let c = parc && ord[parc - 1] && valorOk(ord[parc - 1]) ? ord[parc - 1] : null;
  if (!c) { const v = ord.filter(valorOk); if (v.length === 1) c = v[0]; }
  if (c) return { tipo: 'auto', conta: c, motivo: 'seuNumero ' + b.seuNumero + ' = NF ' + nf + (parc ? ' parcela ' + parc : '') + ' + mesmo valor', pontos: 2 };
  return { tipo: 'sem', motivo: 'NF ' + nf + ' encontrada, mas nenhuma parcela com o valor R$ ' + b.valorTitulo.toFixed(2) + '.',
    candidatos: ord.slice(0, 6).map(a => ({ contaId: a.id, numero: a.numero, origemTipo: a.origemTipo, cliente: a.cliente, valor: a.valor, situacao: a.situacao, motivo: 'mesma NF' })) };
}

async function casarBoleto(env, b, ctx, simulacao) {
  const vinculo = await env.BLING_KV.get('bolvinc:' + b.nossoNumero, 'json');
  if (!b.dataVencimento && !vinculo) {
    const pn = await casarPorNf(env, b, ctx, simulacao).catch(e => ({ tipo: 'sem', motivo: 'Erro ao procurar pela NF: ' + (e.message || e), candidatos: [] }));
    if (pn) return pn;
    return { tipo: 'sem', motivo: 'Sem vencimento do boleto (consulta ao Sicoob falhou' + (b.infoErro ? ': ' + b.infoErro : '') + ').', candidatos: [] };
  }
  const cands = b.dataVencimento ? await contasPorVencimento(env, b.dataVencimento, ctx, simulacao) : [];
  if (vinculo) {
    const c = cands.find(x => String(x.id) === String(vinculo.contaId)) || vinculo.conta;
    if (c) return { tipo: 'auto', conta: c, motivo: 'Vinculado manualmente por ' + (vinculo.por || '?'), pontos: 9 };
  }
  const tokens = (b.seuNumero.match(/\d+/g) || []).map(t => String(Number(t)));
  const avalia = c => {
    const valor = Math.abs(c.valor - b.valorTitulo) <= 0.01;
    const doc = !!(b.pagadorDoc && c.doc && b.pagadorDoc === c.doc);
    const seuConta = tokens.includes(String(c.id));
    const seuNf = !!(c.numero && tokens.length && tokens[0] === String(Number(c.numero)));
    return { c, valor, doc, seu: seuConta || seuNf, seuConta, seuNf };
  };
  const av = cands.map(avalia);
  const fortes = av.filter(a => a.valor && (a.doc || a.seu));
  // prefere quem bate tudo; depois quem tem boleto/forma boleto (código fiscal 15)
  fortes.sort((a, b2) => (Number(b2.doc) + Number(b2.seu) - Number(a.doc) - Number(a.seu)) || (Number(b2.c.forma === 15) - Number(a.c.forma === 15)));
  if (fortes.length === 1 || (fortes.length > 1 && (fortes[0].doc && fortes[0].seu) && !(fortes[1].doc && fortes[1].seu))) {
    const a = fortes[0];
    const m = [a.seu ? (a.seuConta ? 'seuNumero = id da conta' : 'seuNumero = nº da NF') : '', a.doc ? 'mesmo CPF/CNPJ' : '', 'mesmo valor e vencimento'].filter(Boolean).join(' + ');
    return { tipo: 'auto', conta: a.c, motivo: m, pontos: 1 + Number(a.doc) + Number(a.seu) };
  }
  if (!fortes.length) { const pn = await casarPorNf(env, b, ctx, simulacao).catch(() => null); if (pn && pn.tipo === 'auto') return pn; }
  const sug = av.filter(a => a.valor || a.doc || a.seu).slice(0, 6).map(a => ({
    contaId: a.c.id, numero: a.c.numero, origemTipo: a.c.origemTipo, cliente: a.c.cliente, valor: a.c.valor, situacao: a.c.situacao,
    motivo: [a.valor ? 'valor' : '', a.doc ? 'CPF/CNPJ' : '', a.seu ? 'seuNumero' : ''].filter(Boolean).join(' + ') + ' conferem' }));
  return { tipo: 'sem', motivo: fortes.length > 1 ? 'Mais de uma conta com o mesmo valor e pagador — escolha qual.' : (cands.length ? 'Nenhuma conta com o mesmo valor e pagador nesse vencimento.' : 'Nenhuma conta a receber no Bling com vencimento ' + brData(b.dataVencimento) + '.'), candidatos: sug };
}

// o que a automação faria/fará com um boleto casado
function planoBoleto(b, conta) {
  const data = b.dataCredito || b.dataLiquidacao;   // data em que o dinheiro entrou na conta
  const principal = r2(Math.min(r2(b.pago - b.mora + b.desconto), conta.valor));
  const parcial = principal < conta.valor - 0.009;
  // multa separada quando o Sicoob informa; senão tudo vai como juros
  const multa = r2(b.multa || 0), juros = r2(b.mora - multa);
  const venc = b.dataVencimento || conta.venc || '';
  const atraso = diasAtraso(b.dataLiquidacao, venc);
  const historico = 'Boleto Sicoob nº ' + b.nossoNumero + ' pago em ' + brData(b.dataLiquidacao) + (atraso ? ' com ' + atraso + (atraso === 1 ? ' dia' : ' dias') + ' de atraso (venc. ' + brData(venc) + ')' : '') +
    (b.mora ? ' - juros/multa R$ ' + b.mora.toFixed(2).replace('.', ',') : '') + (b.desconto ? ' - desconto R$ ' + b.desconto.toFixed(2).replace('.', ',') : '') + ' - total pago R$ ' + b.pago.toFixed(2).replace('.', ',') +
    (b.tarifa ? ' (tarifa R$ ' + b.tarifa.toFixed(2).replace('.', ',') + ' lançada à parte)' : '') + ' - baixa automática app Mais Acessível';
  const acoes = [{ acao: 'baixa', contaId: conta.id, data, valorBaixa: principal, juros, acrescimo: multa, desconto: b.desconto, atraso, historico,
    detalhe: (atraso ? 'PAGO COM ' + atraso + (atraso === 1 ? ' DIA' : ' DIAS') + ' DE ATRASO — ' : '') + 'Baixa de R$ ' + principal.toFixed(2) + (juros ? ' + juros R$ ' + juros.toFixed(2) : '') + (multa ? ' + multa R$ ' + multa.toFixed(2) : '') + (b.desconto ? ' − desconto R$ ' + b.desconto.toFixed(2) : '') +
      ' na conta ' + conta.id + (conta.numero ? ' (' + (conta.origemTipo === 'notafiscal' ? 'NF ' : 'pedido ') + conta.numero + ')' : '') + ', data ' + brData(data) + ', conta Sicoob' + (parcial ? ' — PARCIAL' : '') }];
  if (b.tarifa > 0) acoes.push({ acao: 'tarifa', data, valor: b.tarifa,
    detalhe: 'Tarifa R$ ' + b.tarifa.toFixed(2) + ' do boleto ' + b.nossoNumero + ': entra sozinha em "Tarifa bancária" (Contas a Pagar) pelo extrato Sicoob, às 13h/18h.' });
  return { data, principal, parcial, acoes };
}

// ---- leitura de um dia de movimentação (máquina de estados: solicitar → aguardar → baixar → tratar) ----
// job = {dia, cod, pedidoEm, tentativas, etapa, itens, idx, msg}
async function passoDia(env, job) {
  const nc = SICOOB_NUM_CLIENTE;
  if (job.etapa === 'novo') {
    try {
      const j = await sicoobCob(env, 'POST', '/boletos/movimentacoes', { numeroCliente: nc, tipoMovimento: 5, dataInicial: job.dia, dataFinal: job.dia });
      job.cod = acharCampo(j, ['codigoSolicitacao']);
      if (!job.cod) { job.etapa = 'vazio'; job.msg = 'Sicoob não devolveu código de solicitação.'; return job; }
      job.etapa = 'aguardando'; job.pedidoEm = Date.now(); job.tentativas = 0;
    } catch (e) {
      if (/nenhum|n[aã]o (foram )?encontrad|sem movimenta/i.test(e.msg || e.message)) { job.etapa = 'vazio'; job.msg = 'Sem liquidações neste dia.'; }
      // o Sicoob só aceita um pedido de movimentação por vez: espera e tenta de novo na próxima rodada
      else if (/solicita[cç][aã]o em processamento/i.test(e.msg || e.message)) { job.etapa = 'novo'; job.msg = 'Na fila: o Sicoob ainda está preparando outro dia.'; }
      else { job.etapa = 'erro'; job.msg = String(e.message || e).slice(0, 200); }
    }
    return job;
  }
  if (job.etapa === 'aguardando') {
    job.tentativas = (job.tentativas || 0) + 1;
    let j;
    try { j = await sicoobCob(env, 'GET', '/boletos/movimentacoes?numeroCliente=' + nc + '&codigoSolicitacao=' + encodeURIComponent(job.cod)); }
    catch (e) {
      if (/nenhum|n[aã]o (foram )?encontrad/i.test(e.msg || e.message) && e.status !== 500) { job.etapa = 'vazio'; job.msg = 'Sem liquidações neste dia.'; return job; }
      job.msg = 'Aguardando o Sicoob preparar o arquivo (' + String(e.msg || e.message).slice(0, 120) + ')';
      if (job.tentativas > 12) { job.etapa = 'erro'; }
      return job;
    }
    const qtd = acharCampo(j, ['quantidadeTotalRegistros', 'quantidadeRegistros']);
    let ids = acharCampo(j, ['idArquivos', 'idsArquivos', 'arquivos']);
    if (ids != null && !Array.isArray(ids)) ids = [ids];
    if (Number(qtd) === 0) { job.etapa = 'vazio'; job.msg = 'Sem liquidações neste dia.'; return job; }
    if (!ids || !ids.length) { job.msg = 'Aguardando o Sicoob preparar o arquivo.'; if (job.tentativas > 12) { job.etapa = 'erro'; job.msg = 'Sicoob não liberou o arquivo: ' + JSON.stringify(j).slice(0, 160); } return job; }
    job.arquivos = ids.map(x => (x && typeof x === 'object') ? (x.idArquivo || x.id) : x); job.etapa = 'baixar';
    return job;
  }
  if (job.etapa === 'baixar') {
    const itens = [];
    for (const id of job.arquivos) {
      const j = await sicoobCob(env, 'GET', '/boletos/movimentacoes/download?numeroCliente=' + nc + '&codigoSolicitacao=' + encodeURIComponent(job.cod) + '&idArquivo=' + encodeURIComponent(id));
      let b64 = acharCampo(j, ['arquivo', 'conteudo', 'arquivoBase64']);
      if (!b64 && typeof j._texto === 'string') b64 = j._texto;
      if (!b64) throw new Error('Download da movimentação sem arquivo: ' + JSON.stringify(j).slice(0, 160));
      let bytes;
      const s = String(b64).trim();
      if (s[0] === '{' || s[0] === '[') bytes = new TextEncoder().encode(s);
      else bytes = Uint8Array.from(atob(s.replace(/\s/g, '')), ch => ch.charCodeAt(0));
      for (const txt of await deszipar(bytes)) {
        let o; try { o = JSON.parse(txt); } catch (e) { continue; }
        const l = acharLista(o) || [];
        l.forEach(x => itens.push(normalizarLiquidacao(x)));
      }
    }
    job.itens = itens.filter(x => x.nossoNumero || x.seuNumero); job.idx = 0; job.etapa = job.itens.length ? 'tratar' : 'vazio';
    if (!job.itens.length) job.msg = 'Arquivo sem boletos liquidados.';
    return job;
  }
  return job;
}

// ---- simulação com boletos antigos (não grava nada no log real nem no Bling) ----
async function simularIniciar(env, b) {
  const de = soData(b.de) || '2026-07-01', ate = soData(b.ate) || '2026-08-31';
  if (ate < de) return { ok: false, erro: 'Período inválido.' };
  const dias = [];
  for (let d = de; d <= ate && dias.length < 200; d = somaDias(d, 1)) if (!fimDeSemana(d)) dias.push(d);
  const sim = { de, ate, dias, i: 0, job: null, iniciado: Date.now(), por: String(b.usuario || '').slice(0, 60), fim: false, resumo: { boletos: 0, auto: 0, sem: 0, jaRecebidas: 0, valor: 0, tarifas: 0, erros: 0 } };
  await env.BLING_KV.put('bolsim:estado', JSON.stringify(sim));
  await env.BLING_KV.put('bolsim:rel', '[]');
  return { ok: true, dias: dias.length };
}

async function simularPasso(env) {
  const sim = await env.BLING_KV.get('bolsim:estado', 'json');
  if (!sim) return { ok: false, erro: 'Nenhuma simulação iniciada.' };
  if (sim.fim) return { ok: true, fim: true, sim };
  const rel = (await env.BLING_KV.get('bolsim:rel', 'json')) || [];
  const ctx = { historico: true };
  if (!sim.job) sim.job = { dia: sim.dias[sim.i], etapa: 'novo' };
  const job = sim.job;
  if (job.etapa === 'aguardando' && job.pedidoEm && Date.now() - (job.ultimaConsulta || 0) < 4000) {
    return { ok: true, esperar: 4, sim: resumoSim(sim) };
  }
  if (job.etapa === 'tratar') {
    const fatia = job.itens.slice(job.idx, job.idx + BOL_POR_PASSO);
    for (const x0 of fatia) {
      const x0b = !x0.nossoNumero && x0.seuNumero ? Object.assign({}, x0, { nossoNumero: 'S' + x0.seuNumero.replace(/\W/g, '') + '-' + Math.round(x0.valorTitulo * 100) }) : x0;
      const x = await completarBoleto(env, x0b);
      const m = await casarBoleto(env, x, ctx, true);
      await guardarLiq(env, x, m.tipo === 'auto' ? m.conta : null).catch(() => {});
      const linha = { dia: job.dia, nossoNumero: x.nossoNumero, seuNumero: x.seuNumero, pagador: x.pagadorNome, doc: x.pagadorDoc,
        vencimento: x.dataVencimento, liquidacao: x.dataLiquidacao, credito: x.dataCredito, valorTitulo: x.valorTitulo, mora: x.mora, desconto: x.desconto,
        pago: x.pago, tarifa: x.tarifa, liquido: x.valorLiquido, tipo: m.tipo, motivo: m.motivo, bruto: x.bruto };
      sim.resumo.boletos++; sim.resumo.valor = r2(sim.resumo.valor + x.pago); sim.resumo.tarifas = r2(sim.resumo.tarifas + x.tarifa);
      if (m.tipo === 'auto' && ehBlingConta(m.conta)) { linha.tipo = 'bling'; linha.motivo = 'Conta de boleto da Bling Conta (NF ' + m.conta.numero + ') — a Bling dá a baixa sozinha, o app não mexe.'; linha.contaId = m.conta.id; sim.resumo.blingConta = (sim.resumo.blingConta || 0) + 1; }
      else if (m.tipo === 'auto') {
        const pl = planoBoleto(x, m.conta);
        Object.assign(linha, { contaId: m.conta.id, nf: m.conta.numero, origemTipo: m.conta.origemTipo, cliente: m.conta.cliente, valorConta: m.conta.valor,
          situacaoBling: SIT_CONTA[m.conta.situacao] || m.conta.situacao, dataBaixa: pl.data, valorBaixa: pl.principal, parcial: pl.parcial, acoes: pl.acoes.map(a => a.detalhe) });
        sim.resumo.auto++; if (m.conta.situacao === 2) sim.resumo.jaRecebidas++;
      } else { linha.sugestoes = m.candidatos; sim.resumo.sem++; }
      rel.push(linha);
    }
    job.idx += fatia.length;
    if (job.idx >= job.itens.length) { job.etapa = 'feito'; job.itens = []; }
  } else {
    try { await passoDia(env, job); } catch (e) { job.etapa = 'erro'; job.msg = String(e.message || e).slice(0, 200); }
    job.ultimaConsulta = Date.now();
  }
  if (job.etapa === 'erro') { sim.resumo.erros++; rel.push({ dia: job.dia, tipo: 'erro', motivo: job.msg }); }
  if (['feito', 'vazio', 'erro'].includes(job.etapa)) {
    sim.i++; sim.job = null;
    if (sim.i >= sim.dias.length) { sim.fim = true; sim.terminado = Date.now(); }
  }
  await env.BLING_KV.put('bolsim:estado', JSON.stringify(sim));
  await env.BLING_KV.put('bolsim:rel', JSON.stringify(rel));
  return { ok: true, fim: sim.fim, sim: resumoSim(sim), esperar: job.etapa === 'aguardando' ? 4 : 0 };
}

function resumoSim(sim) {
  const j = sim.job || {};
  return { de: sim.de, ate: sim.ate, totalDias: sim.dias.length, diaAtual: j.dia || sim.dias[Math.min(sim.i, sim.dias.length - 1)], feitos: sim.i,
    etapa: j.etapa || '', msg: j.msg || '', fim: sim.fim, resumo: sim.resumo, iniciado: sim.iniciado, terminado: sim.terminado || 0 };
}

// ---- leitura diária (cron) — mesmo log de ações dos PIX ----
// RETORNO DE BOLETOS: UMA vez por dia útil, a partir das 9h (Raul, 13/12/2026 — não mais de 30 em 30 min).
// Às 9h pede ao Sicoob os boletos pagos de hoje e dos 3 dias úteis anteriores; as rodadas seguintes do cron (5 em 5 min) só
// terminam esse mesmo retorno (o Sicoob gera o arquivo e o app baixa no Bling). Terminou → não lê de novo até o dia útil seguinte.
async function verificarBoletos(env, forcar) {
  if ((!env.SICOOB_MTLS && !env.SICOOB_PONTE_URL) || !env.SICOOB_CLIENT_ID) return { aviso: 'Sicoob não ativado' };
  const hoje = hojeLocal();
  if (!forcar) {
    if (fimDeSemana(hoje) || horaLocalAgora() < 9) return { pulou: 'retorno só às 9h dos dias úteis' };
    if ((await env.BLING_KV.get('bol:retorno:dia')) === hoje) return { pulou: 'retorno de hoje já feito' };
  }
  const st = (await env.BLING_KV.get('bol:estado', 'json')) || { jobs: {}, ultimo: 0 };
  if (st.diaRetorno !== hoje) { st.jobs = {}; st.diaRetorno = hoje; }   // novo dia: começa o retorno do zero
  // hoje, ontem e anteontem: liquidações entram no dia e às vezes só aparecem no dia seguinte
  const dias = [hoje, somaDias(hoje, -1), somaDias(hoje, -2), somaDias(hoje, -3)].filter(d => !fimDeSemana(d));
  for (const k of Object.keys(st.jobs)) if (!dias.includes(k)) delete st.jobs[k];
  const ctx = {};
  let novos = 0, pendentes = 0, passos = 0;
  for (const dia of dias) {
    let job = st.jobs[dia];
    // dia ainda "vivo": pede de novo a cada leitura (hora em hora) para pegar liquidações novas
    // dia com erro: tenta de novo depois de 30 min (qualquer dia da janela)
    if (!job || (job.etapa === 'erro' && Date.now() - (job.pedidoEm || 0) > 30 * 60e3))
      job = st.jobs[dia] = { dia, etapa: 'novo', pedidoEm: Date.now() };
    if (passos >= 2) break;
    // o Sicoob só processa um pedido por vez: não abre outro dia enquanto um está aguardando o arquivo
    if (job.etapa === 'novo' && Object.values(st.jobs).some(j => j !== job && j.etapa === 'aguardando')) continue;
    if (job.etapa === 'tratar') {
      const fatia = job.itens.slice(job.idx, job.idx + BOL_POR_PASSO);
      for (const x0 of fatia) {
        const r = await tratarBoletoReal(env, x0, ctx);
        if (r === 'auto') novos++; else if (r === 'pendente') pendentes++;
      }
      job.idx += fatia.length;
      if (job.idx >= job.itens.length) { job.etapa = 'feito'; job.itens = []; }
      passos++;
    } else if (!['feito', 'vazio', 'erro'].includes(job.etapa)) {
      try { await passoDia(env, job); } catch (e) { job.etapa = 'erro'; job.msg = String(e.message || e).slice(0, 200); }
      if (job.etapa === 'novo' || job.etapa === 'aguardando') job.pedidoEm = job.pedidoEm || Date.now();
      passos++;
    }
  }
  st.ultimo = Date.now();
  await env.BLING_KV.put('bol:estado', JSON.stringify(st));
  // retorno do dia concluído (todos os dias lidos) — ou passou do meio-dia: encerra até o próximo dia útil
  const js = Object.values(st.jobs);
  if (!forcar && ((js.length && js.every(j => ['feito', 'vazio'].includes(j.etapa))) || horaLocalAgora() >= 12)) {
    await env.BLING_KV.put('bol:retorno:dia', hoje, { expirationTtl: 2 * 86400 });
    const err = js.filter(j => j.etapa === 'erro' || !['feito', 'vazio'].includes(j.etapa));
    if (err.length) await registrarErro(env, 'Retorno de boletos (9h): ' + err.length + ' dia(s) não concluído(s) — ' + (err[0].msg || err[0].etapa));
  }
  if (novos) await abertosVelho(env);
  return { novos, pendentes, dias: Object.values(st.jobs).map(j => ({ dia: j.dia, etapa: j.etapa, msg: j.msg || '', qtd: (j.itens || []).length })) };
}

// conta de boleto da Bling Conta (forma "Boleto - Bling Conta" ou conta financeira Bling Conta) — a Bling baixa sozinha
function ehBlingConta(c) { return Number(c.formaId) === 11272919 || Number(c.portador) === 14893994469; }
// cada boleto Sicoob liquidado fica guardado pelo dia em que o dinheiro entrou (o extrato só mostra a soma do dia)
async function guardarLiq(env, x, conta) {
  const dia = x.dataCredito || x.dataLiquidacao; if (!dia || !x.nossoNumero) return;
  const k = 'bolliq:' + dia, l = (await env.BLING_KV.get(k, 'json')) || [];
  const i = l.findIndex(y => y.nn === x.nossoNumero);
  const reg = { nn: x.nossoNumero, seu: x.seuNumero, venc: x.dataVencimento, liq: x.dataLiquidacao, credito: dia, titulo: x.valorTitulo, pago: x.pago, juros: x.juros || 0, multa: x.multa || 0,
    desconto: x.desconto || 0, tarifa: x.tarifa || 0, nome: x.pagadorNome || '', doc: x.pagadorDoc || '', contaId: (conta && conta.id) || (i >= 0 ? l[i].contaId : 0), numero: (conta && conta.numero) || (i >= 0 ? l[i].numero : '') };
  if (i >= 0) { if (JSON.stringify(l[i]) === JSON.stringify(reg)) return; l[i] = reg; } else l.push(reg);
  await env.BLING_KV.put(k, JSON.stringify(l), { expirationTtl: 400 * 86400 });
}
async function tratarBoletoReal(env, x0, ctx) {
  if (!x0.nossoNumero && x0.seuNumero) x0 = Object.assign({}, x0, { nossoNumero: 'S' + x0.seuNumero.replace(/\W/g, '') + '-' + Math.round(x0.valorTitulo * 100) });
  if (!x0.nossoNumero) return 'ignorado';
  // 'bling-conta' é reavaliado: a versão de 13/11 à tarde confundia boleto Sicoob emitido pelo Bling com Bling Conta
  const marca = await env.BLING_KV.get('bolpago:' + x0.nossoNumero);
  if (marca && marca !== 'bling-conta') return 'ja';
  const x = await completarBoleto(env, x0);
  await remapiPago(env, x).catch(() => {});
  const m = await casarBoleto(env, x, ctx, true);
  await guardarLiq(env, x, m.tipo === 'auto' ? m.conta : null).catch(() => {});
  // conta de boleto da Bling Conta: a própria Bling dá a baixa — o app não mexe (decisão do Raul, 13/11/2026)
  if (m.tipo === 'auto' && ehBlingConta(m.conta)) {
    await env.BLING_KV.put('bolpago:' + x.nossoNumero, 'bling-conta', { expirationTtl: 400 * 86400 });
    await retornoRegistrar(env, x, m, 'bling-conta', { resultado: 'Boleto da Bling Conta: a própria Bling dá a baixa (o app não mexe).' }).catch(() => {});
    return 'ja';
  }
  if (m.tipo === 'auto' && m.conta.situacao === 2) {
    // já estava recebida no Bling (baixa manual): só registra, nada a fazer
    await env.BLING_KV.put('bolpago:' + x.nossoNumero, 'ja-recebida', { expirationTtl: 400 * 86400 });
    await logAcao(env, { modo: 'real', origem: 'boleto', acao: 'boleto_pago', tipo: 'nota', numero: m.conta.numero, cliente: m.conta.cliente, valor: x.pago,
      detalhe: 'Boleto ' + x.nossoNumero + ' de R$ ' + x.pago.toFixed(2) + ' liquidado em ' + brData(x.dataLiquidacao) + ' — a conta já estava Recebida no Bling (nada a fazer).' });
    await retornoRegistrar(env, x, m, 'ja-recebida', { resultado: 'A conta já estava Recebida no Bling (baixa feita antes, à mão ou por outro processo) — nada feito.' }).catch(() => {});
    return 'ja';
  }
  if (m.tipo === 'auto') {
    const ex = await executarPlanoBoleto(env, x, m);
    await retornoRegistrar(env, x, m, ex.status, { resultado: ex.resultado, juros: ex.juros, principal: ex.principal, dataBaixa: ex.data, historico: ex.historico }).catch(() => {});
    return 'auto';
  }
  const pend = { nossoNumero: x.nossoNumero, seuNumero: x.seuNumero, pagador: x.pagadorNome, doc: x.pagadorDoc, vencimento: x.dataVencimento,
    liquidacao: x.dataLiquidacao, credito: x.dataCredito, valorTitulo: x.valorTitulo, pago: x.pago, mora: x.mora, desconto: x.desconto, tarifa: x.tarifa,
    motivo: m.motivo, sugestoes: m.candidatos, criado: Date.now(), dados: x };
  await env.BLING_KV.put('bolpend:' + x.nossoNumero, JSON.stringify(pend), { expirationTtl: 180 * 86400 });
  await env.BLING_KV.put('bolpago:' + x.nossoNumero, 'pendente', { expirationTtl: 400 * 86400 });
  await retornoRegistrar(env, x, m, 'pendente', { resultado: 'NÃO BATEU com nenhuma conta do Bling: ' + (m.motivo || 'sem conta correspondente') + ' — ficou em "Boletos sem vínculo" para alguém vincular.',
    sugestoes: (m.candidatos || []).slice(0, 3).map(c => ({ id: c.id, numero: c.numero, cliente: c.cliente, valor: c.valor, venc: c.venc })) }).catch(() => {});
  const ids = (await env.BLING_KV.get('bolpendentes', 'json')) || [];
  if (!ids.includes(x.nossoNumero)) { ids.push(x.nossoNumero); await env.BLING_KV.put('bolpendentes', JSON.stringify(ids.slice(-300))); }
  return 'pendente';
}

async function executarPlanoBoleto(env, x, m, como) {
  const modo = 'real';
  const conta = m.conta;
  const pl = planoBoleto(x, conta);
  const base = { modo, origem: 'boleto', tipo: conta.origemTipo === 'venda' ? 'pedido' : 'nota', id: conta.origemId, numero: conta.numero, cliente: conta.cliente,
    nossoNumero: x.nossoNumero, valor: x.pago, pagador: x.pagadorNome };
  await env.BLING_KV.put('bolpago:' + x.nossoNumero, String(conta.id), { expirationTtl: 400 * 86400 });
  await logAcao(env, Object.assign({}, base, { acao: 'boleto_pago',
    detalhe: 'Boleto Sicoob ' + x.nossoNumero + (x.seuNumero ? ' (seu nº ' + x.seuNumero + ')' : '') + ' de R$ ' + x.pago.toFixed(2) + ' liquidado em ' + brData(x.dataLiquidacao) +
      (x.dataCredito && x.dataCredito !== x.dataLiquidacao ? ', crédito em ' + brData(x.dataCredito) : '') + (x.pagadorNome ? ' — ' + x.pagadorNome : '') + ' · ' + (como || m.motivo) }));
  let resBaixa = '';
  for (const a of pl.acoes) {
    const reg = Object.assign({}, a);
    if (modo === 'real') {
      if (a.acao === 'baixa') reg.resultado = await executarBaixa(env, a.contaId, a.valorBaixa, a.data, { historico: a.historico, historicoConta: true, conferir: true, juros: a.juros, acrescimo: a.acrescimo, desconto: a.desconto }).catch(e => 'ERRO: ' + (e.message || e));
      else if (a.acao === 'tarifa') reg.resultado = 'fica com a automação de tarifas do extrato';
    }
    if (a.acao === 'baixa') resBaixa = reg.resultado || '';
    await logAcao(env, Object.assign({}, base, reg));
  }
  if (base.id && base.numero && !(await env.BLING_KV.get('docmeta:' + base.tipo + ':' + base.id))) await env.BLING_KV.put('docmeta:' + base.tipo + ':' + base.id, JSON.stringify({ numero: String(base.numero), cliente: base.cliente || '', doc: '', total: Number(conta.valor || 0), aReceber: Number(conta.valor || 0), data: '' }), { expirationTtl: 400 * 86400 }).catch(() => {});
  const kd = 'pagosdoc:' + base.tipo + ':' + base.id;
  const pd = (await env.BLING_KV.get(kd, 'json')) || [];
  pd.push({ boleto: x.nossoNumero, valor: x.pago, horario: x.dataCredito || x.dataLiquidacao, pagador: x.pagadorNome, origem: 'boleto' });
  await env.BLING_KV.put(kd, JSON.stringify(pd), { expirationTtl: 365 * 86400 });
  const b0 = pl.acoes.find(a => a.acao === 'baixa') || {};
  const status = modo !== 'real' ? 'simulado' : (/^ERRO/i.test(resBaixa) ? 'erro' : (/^ok/i.test(resBaixa) ? 'baixado' : 'ja-recebida'));
  return { status, resultado: modo !== 'real' ? 'SIMULAÇÃO: a baixa NÃO foi feita no Bling. ' + (b0.detalhe || '') : (resBaixa || '') + (b0.detalhe ? ' — ' + b0.detalhe : ''),
    juros: r2(Number(b0.juros || 0) + Number(b0.acrescimo || 0)), principal: pl.principal, data: pl.data, historico: b0.historico || '' };
}

async function boletosVincular(env, b) {
  const nn = String(b.nossoNumero || '');
  const p = await env.BLING_KV.get('bolpend:' + nn, 'json');
  if (!p) return { ok: false, erro: 'Boleto não encontrado.' };
  if (p.resolvido) return { ok: false, erro: 'Este boleto já foi tratado.' };
  const cands = p.vencimento ? await contasPorVencimento(env, p.vencimento, {}, true) : [];
  let conta = cands.find(c => String(c.id) === String(b.contaId));
  if (!conta) {
    const j = await bling(env, '/contas/receber/' + encodeURIComponent(b.contaId));
    const x = (j && j.data) || {};
    if (!x.id) return { ok: false, erro: 'Conta a receber não encontrada no Bling.' };
    conta = { id: x.id, valor: r2(x.valor), venc: x.vencimento, situacao: Number(x.situacao), cliente: (x.contato && x.contato.nome) || '', doc: dig(x.contato && x.contato.numeroDocumento),
      origemTipo: (x.origem && x.origem.tipoOrigem) || '', origemId: (x.origem && x.origem.id) || 0, numero: String((x.origem && x.origem.numero) || '') };
  }
  if (conta.situacao === 2) return { ok: false, erro: 'Essa conta já está Recebida no Bling.' };
  const por = String(b.usuario || '').slice(0, 60);
  await env.BLING_KV.put('bolvinc:' + nn, JSON.stringify({ contaId: conta.id, conta, por, em: Date.now() }), { expirationTtl: 400 * 86400 });
  await executarPlanoBoleto(env, p.dados, { conta, motivo: 'vinculado manualmente' }, 'vinculado manualmente por ' + por);
  p.resolvido = 'vinculado'; p.vinculo = { contaId: conta.id, numero: conta.numero }; p.por = por;
  await env.BLING_KV.put('bolpend:' + nn, JSON.stringify(p), { expirationTtl: 180 * 86400 });
  return { ok: true };
}

async function boletosPainel(env) {
  const ids = (await env.BLING_KV.get('bolpendentes', 'json')) || [];
  const pendentes = [];
  for (const nn of ids.slice(-60).reverse()) { const x = await env.BLING_KV.get('bolpend:' + nn, 'json'); if (x && !x.resolvido) { delete x.dados; pendentes.push(x); } }
  const acoes = ((await env.BLING_KV.get('acoes', 'json')) || []).filter(a => a.origem === 'boleto').slice(-150).reverse();
  const st = (await env.BLING_KV.get('bol:estado', 'json')) || { jobs: {} };
  const modo = 'real';
  return { ok: true, modo, ultimo: st.ultimo || 0, dias: Object.values(st.jobs || {}).map(j => ({ dia: j.dia, etapa: j.etapa, msg: j.msg || '' })), pendentes, acoes };
}

// ======================================================================================================
// ---------------- ECONF automático: o servidor assina e envia o evento à Sefaz (SVRS) ----------------
// O certificado A1 é guardado uma vez pelo script CONFIGURAR-ECONF-AUTOMATICO (no PC do Raul): a chave privada
// fica no KV CRIPTOGRAFADA (AES-GCM) com uma chave derivada de um segredo do Worker (BLING_CLIENT_SECRET) —
// quem lê o KV não consegue usar o certificado. A conexão com a Sefaz usa o mesmo certificado do binding SICOOB_MTLS.
// Rodadas automáticas: 13h e 18h (horário de Brasília), em produção, só itens "pronto" de /econf/pendentes.
const ECONF_URL = { producao: 'https://nfe.svrs.rs.gov.br/ws/recepcaoevento/recepcaoevento4.asmx', teste: 'https://nfe-homologacao.svrs.rs.gov.br/ws/recepcaoevento/recepcaoevento4.asmx' };
const ECONF_WSDL = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4';
const ECONF_NS = 'http://www.portalfiscal.inf.br/nfe';
const ECONF_DS = 'http://www.w3.org/2000/09/xmldsig#';
const ECONF_C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ECONF_HORAS = [13, 18];
const ECONF_DESDE = '2026-11-01';   // pagamentos antes disso não entram no TEF automático
const ECONF_SETUP_HASH = 'c01677557bd0bf979d52c8382407c8731637f628c9dcdd10b52082c508c4a2d8'; // sha256 do código do script de configuração
const ECONF_CNPJ = '35017646000166', ECONF_UF = 'GO';

const b64de = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64em = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const pemsDer = (pem, tipo) => [...String(pem || '').matchAll(new RegExp('-----BEGIN ' + tipo + '-----([\\s\\S]*?)-----END ' + tipo + '-----', 'g'))].map(m => b64de(m[1].replace(/\s+/g, '')));
function derLen(n) { if (n < 128) return [n]; const b = []; while (n > 0) { b.unshift(n & 255); n >>= 8; } return [0x80 + b.length, ...b]; }
function derTLV(tag, conteudo) { return Uint8Array.from([tag, ...derLen(conteudo.length), ...conteudo]); }
// RSA PKCS#1 → PKCS#8 (WebCrypto só importa PKCS#8)
function pkcs1para8(p1) {
  const alg = Uint8Array.from([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  return derTLV(0x30, [0x02, 0x01, 0x00, ...alg, ...derTLV(0x04, p1)]);
}
// leitura mínima de DER: devolve os filhos de um SEQUENCE
function derFilhos(u, ini, fim) {
  const out = []; let i = ini;
  while (i < fim) {
    const tag = u[i]; let len = u[i + 1], h = 2;
    if (len & 0x80) { const nb = len & 0x7f; len = 0; for (let k = 0; k < nb; k++) len = len * 256 + u[i + 2 + k]; h = 2 + nb; }
    out.push({ tag, ini: i, cIni: i + h, fim: i + h + len }); i = i + h + len;
  }
  return out;
}
// certificado X.509 → { spki (DER), validade (Date), subjectTexto }
function lerCertificado(der) {
  const cert = derFilhos(der, 0, der.length)[0];
  const tbs = derFilhos(der, cert.cIni, cert.fim)[0];
  let f = derFilhos(der, tbs.cIni, tbs.fim); if (f[0].tag === 0xa0) f = f.slice(1);
  const validade = derFilhos(der, f[3].cIni, f[3].fim)[1];
  const t = new TextDecoder().decode(der.subarray(validade.cIni, validade.fim));
  const ano = validade.tag === 0x17 ? 2000 + Number(t.slice(0, 2)) : Number(t.slice(0, 4)), r = validade.tag === 0x17 ? t.slice(2) : t.slice(4);
  const vence = new Date(Date.UTC(ano, Number(r.slice(0, 2)) - 1, Number(r.slice(2, 4)), Number(r.slice(4, 6)), Number(r.slice(6, 8)), Number(r.slice(8, 10) || 0)));
  const subj = Array.from(der.subarray(f[4].cIni, f[4].fim), c => (c >= 32 && c < 127) ? String.fromCharCode(c) : '|').join('').replace(/\|+/g, ' | ');
  return { spki: der.slice(f[5].ini, f[5].fim), validade: vence, subject: subj };
}
async function econfKek(env) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.BLING_CLIENT_SECRET), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('econf-a1-jdfer'), info: new TextEncoder().encode('chave-certificado') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function sha256hex(s) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join(''); }

async function econfGuardarCertificado(env, b) {
  if (!b || (await sha256hex(String(b.codigo || ''))) !== ECONF_SETUP_HASH) return { ok: false, erro: 'Código de configuração inválido.' };
  const p1 = pemsDer(b.chave, 'RSA PRIVATE KEY')[0], certs = pemsDer(b.cert, 'CERTIFICATE');
  if (!p1 || !certs.length) return { ok: false, erro: 'Faltou a chave ou o certificado.' };
  const info = lerCertificado(certs[0]);
  if (info.subject.indexOf(ECONF_CNPJ) < 0) return { ok: false, erro: 'O certificado não é da JDFER (CNPJ ' + ECONF_CNPJ + ').' };
  if (info.validade < new Date()) return { ok: false, erro: 'Certificado vencido.' };
  const p8 = pkcs1para8(p1);
  // confere se a chave é do certificado: assina um teste e verifica com a chave pública do certificado
  const priv = await crypto.subtle.importKey('pkcs8', p8, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' }, false, ['sign']);
  const pub = await crypto.subtle.importKey('spki', info.spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' }, false, ['verify']);
  const teste = new TextEncoder().encode('econf-teste-' + Date.now());
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pub, await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, teste), teste)))
    return { ok: false, erro: 'A chave não corresponde ao certificado.' };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await econfKek(env), p8);
  await env.BLING_KV.put('econf:a1', JSON.stringify({ iv: b64em(iv), ct: b64em(ct), cert: b64em(certs[0]), validade: info.validade.toISOString(), quando: Date.now() }));
  ECONF_A1 = null;
  await logAcao(env, { acao: 'econf', modo: 'real', detalhe: 'Certificado A1 configurado para o ECONF automático (válido até ' + info.validade.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ')' });
  return { ok: true, validade: info.validade.toISOString() };
}
let ECONF_A1 = null;
async function econfCarregarA1(env) {
  if (ECONF_A1) return ECONF_A1;
  const g = await env.BLING_KV.get('econf:a1', 'json');
  if (!g) return null;
  const p8 = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64de(g.iv) }, await econfKek(env), b64de(g.ct));
  const key = await crypto.subtle.importKey('pkcs8', p8, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' }, false, ['sign']);
  ECONF_A1 = { key, cert: g.cert, validade: g.validade };
  return ECONF_A1;
}

function econfSignedInfo(id, digest, comNs) {
  return '<SignedInfo' + (comNs ? ' xmlns="' + ECONF_DS + '"' : '') + '><CanonicalizationMethod Algorithm="' + ECONF_C14N + '"></CanonicalizationMethod>' +
    '<SignatureMethod Algorithm="' + ECONF_DS + 'rsa-sha1"></SignatureMethod><Reference URI="#' + id + '"><Transforms>' +
    '<Transform Algorithm="' + ECONF_DS + 'enveloped-signature"></Transform><Transform Algorithm="' + ECONF_C14N + '"></Transform></Transforms>' +
    '<DigestMethod Algorithm="' + ECONF_DS + 'sha1"></DigestMethod><DigestValue>' + digest + '</DigestValue></Reference></SignedInfo>';
}
// monta e assina o evento (mesmo XML do enviar-econf.ps1; canonicalização conferida contra os XMLs aceitos pela Sefaz)
async function econfMontarAssinado(a1, o) {
  const id = 'ID110750' + o.chave + String(o.nSeq).padStart(2, '0');
  const corpo = '<cOrgao>92</cOrgao><tpAmb>' + o.tpAmb + '</tpAmb><CNPJ>' + ECONF_CNPJ + '</CNPJ><chNFe>' + o.chave + '</chNFe>' +
    '<dhEvento>' + o.dhEvento + '</dhEvento><tpEvento>110750</tpEvento><nSeqEvento>' + o.nSeq + '</nSeqEvento><verEvento>1.00</verEvento>' +
    '<detEvento versao="1.00"><descEvento>ECONF</descEvento><verAplic>MaisAcessivel-1.0</verAplic>' +
    '<detPag><indPag>' + (o.indPag || '0') + '</indPag><tPag>' + o.tPag + '</tPag><vPag>' + o.vPag + '</vPag><dPag>' + o.dPag + '</dPag>' +
    '<CNPJPag>' + ECONF_CNPJ + '</CNPJPag><UFPag>' + ECONF_UF + '</UFPag><CNPJIF>' + o.cnpjIF + '</CNPJIF>' + (o.tBand ? '<tBand>' + o.tBand + '</tBand>' : '') + '<cAut>' + o.cAut + '</cAut>' +
    '<CNPJReceb>' + ECONF_CNPJ + '</CNPJReceb><UFReceb>' + ECONF_UF + '</UFReceb></detPag></detEvento>';
  const enc = new TextEncoder();
  const digest = b64em(await crypto.subtle.digest('SHA-1', enc.encode('<infEvento xmlns="' + ECONF_NS + '" Id="' + id + '">' + corpo + '</infEvento>')));
  const sig = b64em(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', a1.key, enc.encode(econfSignedInfo(id, digest, true))));
  return '<evento xmlns="' + ECONF_NS + '" versao="1.00"><infEvento Id="' + id + '">' + corpo + '</infEvento>' +
    '<Signature xmlns="' + ECONF_DS + '">' + econfSignedInfo(id, digest, false) + '<SignatureValue>' + sig + '</SignatureValue>' +
    '<KeyInfo><X509Data><X509Certificate>' + a1.cert + '</X509Certificate></X509Data></KeyInfo></Signature></evento>';
}
function horaBrasilia(ms) { return new Date((ms || Date.now()) - 3 * 3600e3).toISOString().slice(0, 19) + '-03:00'; }
const tagXml = (x, t) => { const m = String(x).match(new RegExp('<(?:\\w+:)?' + t + '>([^<]*)<')); return m ? m[1] : ''; };

async function econfSoap(env, ambiente, envEvento) {
  const soap = '<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>' +
    '<nfeDadosMsg xmlns="' + ECONF_WSDL + '">' + envEvento + '</nfeDadosMsg></soap12:Body></soap12:Envelope>';
  const r = await env.SICOOB_MTLS.fetch(ECONF_URL[ambiente], { method: 'POST', headers: { 'Content-Type': 'application/soap+xml; charset=utf-8; action="' + ECONF_WSDL + '/nfeRecepcaoEvento"' }, body: soap });
  const t = (await r.text()).replace(/^﻿/, '').trim();
  return { status: r.status, texto: t };
}

// envia os ECONF "prontos". opt: {ambiente, origem, usuario, pular:[e2e], maxChamadas, maxEnvios}
async function econfEnviar(env, opt) {
  opt = opt || {};
  const ambiente = opt.ambiente === 'producao' ? 'producao' : 'teste';
  if (!env.SICOOB_MTLS) return { ok: false, erro: 'Sem o certificado de conexão (SICOOB_MTLS) no servidor.' };
  const a1 = await econfCarregarA1(env);
  if (!a1) return { ok: false, erro: 'O certificado para assinar o ECONF ainda não foi configurado (rode CONFIGURAR-ECONF-AUTOMATICO no PC).' };
  const trava = await env.BLING_KV.get('econf:trava');
  if (trava && Date.now() - Number(trava) < 240000) return { ok: false, ocupado: true, erro: 'Já tem um envio de ECONF rodando. Tente em 1 minuto.' };
  await env.BLING_KV.put('econf:trava', String(Date.now()), { expirationTtl: 300 });
  const res = [];
  let pend;
  try {
    pend = await econfPendentes(env, opt.maxChamadas || 25);
    const pular = opt.pular || [];
    const prontos = pend.itens.filter(i => i.status === 'pronto' && !pular.includes(i.e2e));
    const lote = prontos.slice(0, opt.maxEnvios || 15);
    for (const p of lote) {
      const item = { e2e: p.e2e, nf: p.nf.numero, chave: p.nf.chave, valor: p.valor, dia: p.dia, pagador: p.pagador, momento: p.momento, nSeq: p.nSeq || 1 };
      try {
        const evento = await econfMontarAssinado(a1, { chave: p.nf.chave, nSeq: item.nSeq, tpAmb: ambiente === 'producao' ? '1' : '2', dhEvento: horaBrasilia(Date.now() - 30000),
          tPag: p.tPag, vPag: Number(p.valor).toFixed(2), dPag: p.dia, cnpjIF: p.cartao ? CNPJ_CREDENCIADORA_SIPAG : CNPJ_SICOOB_IF, cAut: p.cartao ? p.cAut : p.e2e,
          tBand: p.cartao ? p.tBand : '', indPag: p.indPag || '0' });
        const idLote = (horaBrasilia().slice(0, 19).replace(/\D/g, '') + String(Math.floor(Math.random() * 10))).slice(0, 15);
        const envio = '<envEvento xmlns="' + ECONF_NS + '" versao="1.00"><idLote>' + idLote + '</idLote>' + evento + '</envEvento>';
        const r = await econfSoap(env, ambiente, envio);
        const ret = (r.texto.match(/<retEvento[\s\S]*?<\/retEvento>/) || [r.texto])[0];
        item.cStat = tagXml(ret, 'cStat'); item.xMotivo = tagXml(ret, 'xMotivo'); item.nProt = tagXml(ret, 'nProt');
        if (!item.cStat) { item.cStat = 'http' + r.status; item.xMotivo = r.texto.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200); }
        item.xml = 'econfxml:' + ambiente + ':' + Date.now() + ':' + p.e2e;
        await env.BLING_KV.put(item.xml, JSON.stringify({ envio, retorno: r.texto, nf: p.nf.numero, chave: p.nf.chave, valor: p.valor, cStat: item.cStat, nProt: item.nProt }),
          { expirationTtl: ambiente === 'producao' ? 5 * 365 * 86400 : 30 * 86400 });
        await econfRegistrar(env, { e2e: p.e2e, chave: p.nf.chave, nSeq: item.nSeq, ambiente, cStat: item.cStat, xMotivo: item.xMotivo, nProt: item.nProt, valor: p.valor });
      } catch (e) { item.cStat = 'erro'; item.xMotivo = String(e.message || e).slice(0, 300); }
      res.push(item);
      const recente494 = item.cStat === '494' && (() => { const t = Date.parse(String(p.nf.emissaoHora || '').replace(' ', 'T') + '-03:00'); return isNaN(t) || Date.now() - t < 24 * 3600e3; })();
      if (recente494) item.xMotivo = (item.xMotivo || '') + ' — a nota ainda não tinha chegado ao ambiente nacional; reenvia sozinho na próxima rodada';
      if (ambiente === 'producao' && !['135', '136', '573'].includes(item.cStat) && !recente494)
        await tefAlerta(env, { e2e: p.e2e, chave: item.cStat, tipo: /^\d+$/.test(item.cStat) ? 'recusado' : 'falha', nf: item.nf, valor: p.valor, pagador: p.pagador, dia: p.dia,
          motivo: (/^\d+$/.test(item.cStat) ? 'Sefaz recusou (' + item.cStat + '): ' : 'Não consegui enviar: ') + (item.xMotivo || '') });
    }
    // PIX que não dá para enviar (NF rejeitada/cancelada, sem chave, erro ao ler a NF): avisa uma vez por motivo
    if (ambiente === 'producao') for (const i of pend.itens.filter(x => ['nf_nao_autorizada', 'nf_sem_chave', 'erro'].includes(x.status)))
      await tefAlerta(env, { e2e: i.e2e, chave: i.status, tipo: 'nao_enviado', nf: (i.nf && i.nf.numero) || '', valor: i.valor, pagador: i.pagador, dia: i.dia,
        motivo: 'TEF não enviado: ' + (i.erro || (i.status === 'nf_sem_chave' ? 'a nota não tem chave de acesso' : i.status)) });
    const resumo = { quando: Date.now(), ambiente, origem: opt.origem || 'manual', usuario: opt.usuario || '',
      aceitos: res.filter(x => ['135', '136', '573'].includes(x.cStat)).length, recusados: res.filter(x => !['135', '136', '573'].includes(x.cStat)).length,
      aguardandoNF: pend.itens.filter(i => i.status === 'aguardando_nf').length, problemas: pend.itens.filter(i => !['pronto', 'aguardando_nf'].includes(i.status)).length,
      restantes: prontos.length - lote.length + (pend.faltaram || 0), resultados: res };
    const hist = (await env.BLING_KV.get('econf:execucoes', 'json')) || [];
    hist.unshift(resumo);
    await env.BLING_KV.put('econf:execucoes', JSON.stringify(hist.slice(0, 80)));
    return Object.assign({ ok: true }, resumo);
  } finally {
    await env.BLING_KV.delete('econf:trava');
  }
}

// chamada pelo cron (a cada 5 min): nas janelas das 13h e 18h roda o ECONF em produção até esvaziar a fila.
// Devolve true quando usou a rodada (aí a conferência de PIX/boletos fica para os 5 min seguintes).
async function econfAgendado(env) {
  const agora = new Date(Date.now() - 3 * 3600e3), hora = agora.getUTCHours();
  if (!ECONF_HORAS.includes(hora)) return false;
  if ((await env.BLING_KV.get('econf:auto')) === 'desligado') return false;
  if (!(await env.BLING_KV.get('econf:a1'))) return false;
  const chave = 'econfslot:' + agora.toISOString().slice(0, 10) + '-' + hora;
  const st = (await env.BLING_KV.get(chave, 'json')) || { tentados: [], rodadas: 0 };
  if (st.fim) return false;
  st.rodadas++;
  try {
    const r = await econfEnviar(env, { ambiente: 'producao', origem: 'automático ' + hora + 'h', pular: st.tentados, maxChamadas: 25, maxEnvios: 12 });
    if (!r.ok && r.ocupado) return true;
    if (!r.ok) { st.erro = r.erro; st.fim = st.rodadas >= 3; if (st.fim) await tefAlerta(env, { e2e: 'geral', chave: chave, tipo: 'falha', motivo: 'O envio automático do ECONF das ' + hora + 'h não rodou: ' + r.erro }); }
    else { st.tentados.push(...r.resultados.map(x => x.e2e)); st.fim = !r.resultados.length || !r.restantes || st.rodadas >= 8; }
  } catch (e) { st.erro = String(e.message || e); st.fim = st.rodadas >= 3; await registrarErro(env, 'ECONF automático: ' + st.erro); if (st.fim) await tefAlerta(env, { e2e: 'geral', chave: chave, tipo: 'falha', motivo: 'O envio automático do ECONF das ' + hora + 'h falhou: ' + st.erro }); }
  await env.BLING_KV.put(chave, JSON.stringify(st), { expirationTtl: 3 * 86400 });
  return true;
}

// Aviso de TEF não enviado/recusado: fica na lista "tef:alertas" (o app mostra e notifica o admin).
// Um aviso por PIX + motivo (não repete a cada rodada). Se NTFY_TOPICO estiver configurado no Worker, também manda push no celular (app ntfy).
async function tefAlerta(env, a) {
  const id = String(a.e2e || '') + '|' + String(a.chave || a.tipo || '');
  const l = (await env.BLING_KV.get('tef:alertas', 'json')) || [];
  if (l.some(x => x.id === id)) return;
  const al = { id, quando: Date.now(), tipo: a.tipo, e2e: a.e2e || '', nf: a.nf || '', valor: Number(a.valor || 0), pagador: a.pagador || '', dia: a.dia || '', motivo: String(a.motivo || '').slice(0, 300), visto: 0 };
  l.unshift(al);
  await env.BLING_KV.put('tef:alertas', JSON.stringify(l.slice(0, 200)));
  await logAcao(env, { acao: 'tef_alerta', modo: 'real', numero: al.nf, cliente: al.pagador, valor: al.valor, detalhe: '⚠️ ' + al.motivo });
  if (env.NTFY_TOPICO) {
    try {
      await fetch('https://ntfy.sh/' + encodeURIComponent(env.NTFY_TOPICO), { method: 'POST',
        headers: { Title: (a.tipo === 'recusado' ? 'TEF recusado pela Sefaz' : 'TEF nao enviado') + (al.nf ? ' - NF ' + al.nf : ''), Priority: 'high', Tags: 'warning', Click: 'https://rauldneto.github.io/mais-acessivel-app/#bling' },
        body: al.motivo + (al.valor ? ' (R$ ' + al.valor.toFixed(2) + (al.pagador ? ', ' + al.pagador : '') + ')' : '') });
    } catch (e) {}
  }
}

async function econfPainel(env) {
  const a1 = await env.BLING_KV.get('econf:a1', 'json');
  const hist = (await env.BLING_KV.get('econf:execucoes', 'json')) || [];
  return { cartao: (await env.BLING_KV.get('econf:cartao')) === 'ligado', configurado: !!a1, validade: a1 ? a1.validade : null, auto: (await env.BLING_KV.get('econf:auto')) !== 'desligado', horas: ECONF_HORAS, execucoes: hist.slice(0, 40) };
}

// ======================================================================================================
// ---------------- Conciliação contas a Pagar: débitos do extrato Sicoob × Contas a Pagar do Bling ----------------
// Lê o extrato da conta corrente Sicoob (API Conta Corrente v3, escopo cco_extrato), separa os DÉBITOS em
// PIX / Boleto / Crédito (fatura do cartão) / Taxas e tarifas / Outros e procura a conta a pagar correspondente no Bling.
// Nada é baixado nem lançado sozinho: o app mostra a sugestão e o Raul confirma (POST /pagar/baixar e /pagar/lancar).
// Configuração extra no Worker: SICOOB_CONTA = número da conta corrente (só dígitos, sem o dígito da cooperativa).
const SICOOB_CCO = 'https://api.sicoob.com.br/conta-corrente/v4';      // app novo (v4, escopo cco_consulta); v3/cco_extrato fica de reserva
const SICOOB_CCO_V3 = 'https://api.sicoob.com.br/conta-corrente/v3';
const ESCOPO_EXTRATO = 'cco_consulta';
const PAG_CAT = { tarifa: 14634451823, juros: 14634451825, taxas: 14634451828 };   // Tarifa bancária, Juros pagos, Taxas pagas
const PAG_FORMA = { pix: 3639534, boleto: 3639541, credito: 6642716, taxa: 3457303, outro: 3457303 }; // PIX Info - Sicoob, Boleto Info Sicoob, Cartão Créd. Sicoob, Transferencia
const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
function numBR(v) { // "1234.56", "-1234.56", "1.234,56"
  let s = String(v == null ? '' : v).trim(); if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  return Math.abs(Number(s.replace(/[^\d.-]/g, '')) || 0);
}
function tipoDebito(desc) {
  const d = semAcento(desc);
  // dinheiro que só muda de conta (não é despesa): saque, transferência entre contas próprias, aplicação/resgate
  if (/SAQUE|\bSAQ\b|ENTRE CONTAS|MESMA TITUL|MESMA TIT|CONTA PROPRIA|APLICACAO|APLIC\.|RESGATE|POUPANCA/.test(d)) return 'transf';
  if (/^TAR\b|^TAR\.|TARIFA|\bIOF\b|JUROS|ENCARGO|\bMORA\b|ANUIDADE|CESTA|PACOTE|MANUT|CUSTAS|\bTAXA/.test(d)) return 'taxa';
  if (/FATURA|CARTAO|CREDICARD|SIPAG|MASTERCARD|\bVISA\b|ELO\b/.test(d)) return 'credito';
  if (/\bPIX\b|PIX\.|PIX /.test(d)) return 'pix';
  if (/TIT|BOLETO|COMPE|CONV|PAGTO|PAGAMENTO|PAG\.|DARF|\bGPS\b|\bDAS\b|FGTS|TRIBUTO|GUIA|IPTU|IPVA|DETRAN/.test(d)) return 'boleto';
  return 'outro';
}
function categoriaTaxa(desc) {
  const d = semAcento(desc);
  if (/JUROS|ENCARGO|\bMORA\b/.test(d)) return PAG_CAT.juros;
  if (/\bIOF\b|SIPAG|CARTAO|CARTOES|MDR|ANTECIP|DESC/.test(d)) return PAG_CAT.taxas;   // IOF e taxa/desconto de cartão
  return PAG_CAT.tarifa;
}
async function chaveDebito(t) { return (await sha256hex([t.data, t.valor.toFixed(2), t.doc, t.desc, t.ndoc, t.seq].join('|'))).slice(0, 20); }

// ===== Extrato Sicoob: UMA leitura serve para tudo =====
// Todas as rotinas (tarifas, baixa do Contas a Pagar, baixa do Contas a Receber, telas do app) pedem o extrato por aqui.
// O servidor busca o MÊS INTEIRO uma vez, guarda por 50 min e entrega a cada rotina só os dias que ela pediu.
// Assim, num mesmo horário, o Sicoob é consultado 1 vez por mês de extrato (2 se tiver linha agrupada), não uma por rotina.
// Leitura do extrato no Sicoob (Raul, 15/12/2026): SÓ às 8h, 12h, 14h e 18h (ou no botão "Atualizar do banco" das telas).
// Todas as rotinas e telas usam a cópia guardada; nenhuma outra lê o banco. Cada leitura = 1 login + as consultas do mês.
const EXTR_HORAS = [8, 12, 14, 18], EXTR_GUARDA_S = 45 * 86400, EXTR_BOTAO_MIN = 10, EXTR_MEM = {};
let EXTR_FORCAR = false;   // ligado só dentro de extratoAtualizar()
async function sicoobExtrato(env, mes, ano, d1, d2, semAgrupar) {
  const chave = 'extr:' + ano + '-' + String(mes).padStart(2, '0') + ':' + (semAgrupar ? 's' : 'a');
  const hoje = hojeLocal(), mesAtual = hoje.slice(0, 7) === ano + '-' + String(mes).padStart(2, '0');
  const dFim = mesAtual ? +hoje.slice(8) : new Date(Date.UTC(+ano, +mes, 0)).getUTCDate();
  let c = EXTR_FORCAR ? null : EXTR_MEM[chave];
  if (!c && !EXTR_FORCAR) c = await env.BLING_KV.get(chave, 'json').catch(() => null);
  if (!c) {   // só lê o banco quando: horário marcado/botão (EXTR_FORCAR) ou o mês nunca foi lido (ex.: mês anterior)
    let lista;
    try { lista = await sicoobExtratoApi(env, mes, ano, 1, dFim, semAgrupar); }
    catch (e) {   // API do extrato fora (app inativo, limite, Sicoob fora): usa o extrato OFX importado pelo Raul, se houver
      const o = await env.BLING_KV.get('extr:ofx:' + ano + '-' + String(mes).padStart(2, '0'), 'json').catch(() => null);
      if (!o || !o.lista) {   // mês sem arquivo, mas há extrato manual recente (de outro mês): segue sem esse mês em vez de travar tudo
        const inf = await env.BLING_KV.get('extr:ofx:info', 'json').catch(() => null);
        if (inf && Date.now() - inf.em < 3 * 86400e3) return [];
        throw e;
      }
      return o.lista.filter(t => { const d = soData(t.data); if (!d) return false; const n = +d.slice(8); return n >= +d1 && n <= +d2; });
    }
    c = { em: Date.now(), dFim, lista };
    await env.BLING_KV.put(chave, JSON.stringify(c), { expirationTtl: EXTR_GUARDA_S }).catch(() => {});
    if (mesAtual) await env.BLING_KV.put('extr:leitura', JSON.stringify({ em: c.em }), { expirationTtl: EXTR_GUARDA_S }).catch(() => {});
  }
  EXTR_MEM[chave] = c;
  return (c.lista || []).filter(t => { const d = soData(t.data || t.dataLote); if (!d) return true; const n = +d.slice(8); return n >= +d1 && n <= +d2; });
}
// Lê o extrato do mês atual no Sicoob (as duas formas: agrupado e sem agrupar, com o MESMO login) e guarda para todas as rotinas.
// motivo: 'horario' (8h/12h/14h/18h) ou 'botao' (tela; no máximo 1 a cada EXTR_BOTAO_MIN minutos).
async function extratoAtualizar(env, motivo) {
  const ult = (await env.BLING_KV.get('extr:leitura', 'json').catch(() => null)) || {};
  if (motivo === 'botao' && ult.em && Date.now() - ult.em < EXTR_BOTAO_MIN * 60000)
    return { ok: true, em: ult.em, recente: true, aviso: 'O extrato foi lido do banco às ' + horaBR(ult.em) + '. Para não ser bloqueado pelo Sicoob, a próxima leitura pelo botão fica liberada às ' + horaBR(ult.em + EXTR_BOTAO_MIN * 60000) + '.' };
  const h = hojeLocal(), mes = +h.slice(5, 7), ano = +h.slice(0, 4), dia = +h.slice(8);
  EXTR_FORCAR = true;
  try { await sicoobExtrato(env, mes, ano, 1, dia); await sicoobExtrato(env, mes, ano, 1, dia, true); }
  finally { EXTR_FORCAR = false; }
  const novo = (await env.BLING_KV.get('extr:leitura', 'json').catch(() => null)) || {};
  if (!novo.em || novo.em === ult.em) throw new Error('Não consegui ler o extrato no Sicoob agora (veja o aviso de erro). A tela continua com a leitura de ' + (ult.em ? horaBR(ult.em) : '—') + '.');
  await env.BLING_KV.put('extr:slot', h + '-' + horaLocalAgora() + '-' + motivo).catch(() => {});
  return { ok: true, em: novo.em };
}
function extratoProxima() {
  const hr = horaLocalAgora(), prox = EXTR_HORAS.find(x => x > hr);
  return prox != null ? prox + 'h' : 'amanhã às ' + EXTR_HORAS[0] + 'h';
}

// ===== Extrato por arquivo OFX (exportado do Internet Banking do Sicoob) =====
// Enquanto a API do extrato estiver bloqueada, o Raul importa o OFX (lembrete às 12h e 18h dos dias úteis) e TODAS as rotinas
// (baixa do Contas a Pagar 13h15/19h15, tarifas 17h, telas) usam esse arquivo no lugar da API. O OFX não traz CNPJ: menos ligação segura.
function ofxCampo(bloco, tag) { const m = bloco.match(new RegExp('<' + tag + '>([^<\\r\\n]*)', 'i')); return m ? m[1].trim() : ''; }
async function extratoOfxImportar(env, b) {
  const txt = String(b.ofx || '');
  if (!/<OFX>/i.test(txt) || !/<STMTTRN>/i.test(txt)) return { ok: false, erro: 'Arquivo não parece um extrato OFX (falta <STMTTRN>).' };
  const blocos = txt.split(/<STMTTRN>/i).slice(1).map(x => x.split(/<\/STMTTRN>/i)[0]);
  const porMes = {}; let deb = 0, cred = 0, min = '', max = '';
  for (const bl of blocos) {
    const dt = ofxCampo(bl, 'DTPOSTED'), v = Number(String(ofxCampo(bl, 'TRNAMT')).replace(',', '.'));
    if (!/^\d{8}/.test(dt) || !v) continue;
    const data = dt.slice(0, 4) + '-' + dt.slice(4, 6) + '-' + dt.slice(6, 8);
    const memo = ofxCampo(bl, 'MEMO'), nome = ofxCampo(bl, 'NAME');
    const t = { data, valor: String(v), tipo: v < 0 ? 'DEBITO' : 'CREDITO', descricao: (memo || nome).slice(0, 120),
      descInfComplementar: (nome && nome !== memo ? nome : '').slice(0, 200), numeroDocumento: ofxCampo(bl, 'CHECKNUM') || ofxCampo(bl, 'REFNUM') || ofxCampo(bl, 'FITID'), cpfCnpj: '', fonte: 'ofx' };
    (porMes[data.slice(0, 7)] = porMes[data.slice(0, 7)] || []).push(t);
    if (v < 0) deb++; else cred++;
    if (!min || data < min) min = data; if (!max || data > max) max = data;
  }
  return salvarExtratoManual(env, porMes, { por: b.usuario, debitos: deb, creditos: cred, de: min, ate: max, fonte: 'ofx' });
}
// Extrato lido da tela do Internet Banking (extensão Mais Acessível lê o texto da aba ib.sicoob.com.br com o login do Raul)
// Formato da tela: "01/12/2026 / 21717824 / DÉB.TRANSF.CONTAS ... / FAV.: BARUC ... / ... / NF 4828 - 24.554,19D"
function ibParse(txt) {
  const L = String(txt || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean), out = [];
  const reVal = /(-\s*)?([\d.]+,\d{2})\s*([CD])\*?$/, reData = /^(\d{2})\/(\d{2})\/(\d{4})$/;
  for (let i = 0; i < L.length; i++) {
    const m = L[i].match(reData); if (!m) continue;
    const doc = L[i + 1] || ''; if (/^SALDO/i.test(doc)) continue;
    const linhas = []; let val = null, j = i + 2;
    for (; j < L.length && j < i + 16; j++) {
      if (reData.test(L[j])) break;
      const v = L[j].match(reVal);
      if (v) { const antes = L[j].slice(0, v.index).trim().replace(/\s*-$/, ''); if (antes) linhas.push(antes); val = { num: v[2], cd: v[3] }; break; }
      linhas.push(L[j]);
    }
    if (!val || !linhas.length || /^SALDO/i.test(linhas[0])) continue;
    out.push({ data: m[3] + '-' + m[2] + '-' + m[1], valor: (val.cd === 'D' ? '-' : '') + val.num, tipo: val.cd === 'D' ? 'DEBITO' : 'CREDITO',
      descricao: linhas[0].slice(0, 120), descInfComplementar: linhas.slice(1).join(' | ').slice(0, 300), numeroDocumento: doc.slice(0, 40), cpfCnpj: '', fonte: 'ib' });
    i = j;
  }
  return out;
}
async function extratoIbImportar(env, b) {
  const lista = ibParse(b.texto);
  if (!lista.length) return { ok: false, erro: 'Não achei lançamentos na tela do extrato. Abra Extrato no Internet Banking (com os lançamentos aparecendo) e tente de novo.' };
  const porMes = {}; let deb = 0, cred = 0, min = '', max = '';
  for (const t of lista) { (porMes[t.data.slice(0, 7)] = porMes[t.data.slice(0, 7)] || []).push(t); if (t.tipo === 'DEBITO') deb++; else cred++; if (!min || t.data < min) min = t.data; if (!max || t.data > max) max = t.data; }
  return salvarExtratoManual(env, porMes, { por: b.usuario, debitos: deb, creditos: cred, de: min, ate: max, fonte: 'ib' });
}
async function salvarExtratoManual(env, porMes, inf) {
  const meses = Object.keys(porMes);
  if (!meses.length) return { ok: false, erro: 'Nenhum lançamento encontrado.' };
  for (const m of meses) {
    // junta com o que já havia do mês: dias fora do período lido agora continuam (a tela/arquivo pode ter só alguns dias)
    const ant = await env.BLING_KV.get('extr:ofx:' + m, 'json').catch(() => null);
    const fica = ((ant && ant.lista) || []).filter(t => t.data < inf.de || t.data > inf.ate);
    const lista = fica.concat(porMes[m]).sort((x, y) => x.data < y.data ? -1 : x.data > y.data ? 1 : 0);
    await env.BLING_KV.put('extr:ofx:' + m, JSON.stringify({ em: Date.now(), lista }), { expirationTtl: 45 * 86400 });
    await env.BLING_KV.delete('extr:' + m + ':a').catch(() => {}); await env.BLING_KV.delete('extr:' + m + ':s').catch(() => {});
  }
  const info = { em: Date.now(), por: String(inf.por || '').slice(0, 60), de: inf.de, ate: inf.ate, debitos: inf.debitos, creditos: inf.creditos, meses, fonte: inf.fonte };
  await env.BLING_KV.put('extr:ofx:info', JSON.stringify(info));
  return Object.assign({ ok: true }, info);
}
async function sicoobExtratoApi(env, mes, ano, d1, d2, semAgrupar) {
  if (!env.SICOOB_MTLS || !env.SICOOB_CLIENT_ID) throw new Error('Sicoob ainda não ativado no Worker.');
  // disjuntor: depois de 429 (limite) ou 5xx (Sicoob fora do ar), nenhuma rotina consulta o extrato até a pausa acabar
  const pausa = await env.BLING_KV.get('sicoob:pausa:extrato', 'json').catch(() => null);
  if (pausa && Date.now() < pausa.ate) throw new Error('Extrato do Sicoob em pausa (' + pausa.motivo + '). Nova tentativa sozinha depois das ' + horaBR(pausa.ate) + '.');
  const pausar = async (motivo, min) => { const ate = Date.now() + min * 60000; await env.BLING_KV.put('sicoob:pausa:extrato', JSON.stringify({ ate, motivo }), { expirationTtl: Math.max(60, min * 60) }).catch(() => {}); return ate; };
  const conta = await contaSicoob(env);
  let tok, base = SICOOB_CCO, escopo = ESCOPO_EXTRATO;
  try { tok = await sicoobToken(env, escopo); }
  catch (e) {
    if (/\b429\b|limitou|401|credencial/.test(String(e.message || e))) throw e;   // limite ou credencial recusada: não é falta de liberação
    try { escopo = 'cco_extrato'; base = SICOOB_CCO_V3; tok = await sicoobToken(env, escopo); }
    catch (e2) { throw new Error((env.SICOOB_CLIENT_ID_CCO ? 'O app "JDFER Extrato" do Sicoob ainda não está liberado (aprovação no Sicoobnet pendente?). ' : 'Falta o app do Sicoob com a API Conta Corrente (variável SICOOB_CLIENT_ID_CCO). ') + 'Detalhe: ' + (e.message || e)); }
  }
  const q = '?' + (conta ? 'numeroContaCorrente=' + encodeURIComponent(conta) + '&' : '') + 'diaInicial=' + d1 + '&diaFinal=' + d2 + '&agruparCNAB=' + (semAgrupar ? 'false' : 'true');
  let r = await sicoobFetch(env, base + '/extrato/' + mes + '/' + ano + q, {
    headers: { Authorization: 'Bearer ' + tok, client_id: clientSicoob(env, escopo), Accept: 'application/json' },
  });
  if (r.status === 429) { const ate = await pausar('Sicoob limitou as consultas', 15); await alertaSicoob(env, 'limite', 'O Sicoob limitou as consultas do extrato (429). O app pausou e tenta de novo sozinho.'); throw new Error('O Sicoob limitou as consultas do extrato (429). O app pausa e tenta sozinho depois das ' + horaBR(ate) + '.'); }
  if (r.status >= 500) { const ate = await pausar('Sicoob fora do ar (' + r.status + ')', 10); await alertaSicoob(env, 'fora', 'O extrato do Sicoob está fora do ar (' + r.status + '). As baixas automáticas tentam de novo no próximo horário.'); throw new Error('Extrato do Sicoob fora do ar (' + r.status + '). O app pausa e tenta sozinho depois das ' + horaBR(ate) + '.'); }
  if (r.status === 401) { // token guardado foi invalidado pelo Sicoob (ex.: virada do dia): pede um novo e tenta de novo
    delete TOK_MEM[chaveTokenSicoob(env, escopo)]; await env.BLING_KV.delete(chaveTokenSicoob(env, escopo));
    tok = await sicoobToken(env, escopo);
    r = await sicoobFetch(env, base + '/extrato/' + mes + '/' + ano + q, {
      headers: { Authorization: 'Bearer ' + tok, client_id: clientSicoob(env, escopo), Accept: 'application/json' },
    });
  }
  if ((r.status === 404 || r.status === 403) && base !== SICOOB_CCO_V3) r = await sicoobFetch(env, SICOOB_CCO_V3 + '/extrato/' + mes + '/' + ano + q, {
    headers: { Authorization: 'Bearer ' + tok, client_id: clientSicoob(env, escopo), Accept: 'application/json' },
  });
  if (r.status === 204) return [];
  const txt = await r.text(); let j = {}; try { j = JSON.parse(txt); } catch (e) { j = { _texto: txt.slice(0, 300) }; }
  if (!r.ok && !conta) throw new Error('Não achei o número da conta Sicoob sozinho (nenhum boleto Sicoob lido ainda) e o Sicoob exigiu o número (' + r.status + '). Crie a variável SICOOB_CONTA no Worker. Detalhe: ' + ((j.mensagens && j.mensagens.map(x => x.mensagem).join('; ')) || j.message || j._texto || '').slice(0, 160));
  if (r.status === 403 && /plan/i.test(txt)) throw new Error('O Sicoob ainda não ligou o app "JDFER Extrato" à API Conta Corrente (403 "Not registered to plan"). Isso costuma liberar algumas horas depois da aprovação; se passar de 1 dia, falar com a cooperativa/Alice.');
  if (r.status === 429) throw new Error('O Sicoob limitou as consultas por alguns minutos (muitas seguidas). Espere 1–2 minutos e clique em Conferir de novo.');
  if (!r.ok) throw new Error('Extrato Sicoob ' + r.status + ': ' + ((j.mensagens && j.mensagens.map(x => x.mensagem).join('; ')) || j.message || j.mensagem || j._texto || JSON.stringify(j).slice(0, 200)));
  const res = j.resultado || j;
  return res.transacoes || acharCampo(res, ['transacoes', 'lancamentos']) || [];
}

// Número da conta corrente: variável SICOOB_CONTA, ou descoberto sozinho num boleto Sicoob já lido
// (a API de cobrança devolve numeroContaCorrente do beneficiário). Guardado no KV "sicoob:conta".
async function contaSicoob(env) {
  if (env.SICOOB_CONTA) return dig(env.SICOOB_CONTA);
  const salvo = await env.BLING_KV.get('sicoob:conta'); if (salvo) return salvo;
  const nns = new Set();
  ((await env.BLING_KV.get('bolpendentes', 'json')) || []).slice(-10).forEach(n => nns.add(String(n)));
  ((await env.BLING_KV.get('acoes', 'json')) || []).filter(a => a.nossoNumero).slice(-10).forEach(a => nns.add(String(a.nossoNumero)));
  ((await env.BLING_KV.get('bolsim:rel', 'json')) || []).filter(a => a && a.nossoNumero).slice(-10).forEach(a => nns.add(String(a.nossoNumero)));
  // sem boleto lido ainda: os primeiros nossoNumero emitidos pela empresa (numeração sequencial do Sicoob)
  if (nns.size < 4) for (let i = 1; i <= 6; i++) nns.add(String(i));
  let tent = 0;
  for (const nn of nns) {
    if (!nn || ++tent > 8) break;
    const j = await sicoobCob(env, 'GET', '/boletos?numeroCliente=' + SICOOB_NUM_CLIENTE + '&codigoModalidade=1&nossoNumero=' + encodeURIComponent(nn)).catch(() => null);
    const c = dig(acharCampo(j, ['numeroContaCorrente', 'contaCorrente']));
    if (c) { await env.BLING_KV.put('sicoob:conta', c); return c; }
  }
  return ''; // sem conta: tenta o extrato assim mesmo (o Sicoob pode usar a conta ligada ao certificado)
}

// lista contas a pagar do Bling por um filtro de datas (todas as situações)
async function pagarListar(env, filtro, de, ate, maxPag) {
  return paginas(env, '/contas/pagar?' + filtro + 'Inicial=' + de + '&' + filtro + 'Final=' + ate, maxPag || 4).catch(e => { throw new Error('Contas a pagar do Bling: ' + e.message + ' (o app do Bling precisa da permissão "Contas a pagar").'); });
}
// nome e CPF/CNPJ dos fornecedores (cache no KV; busca no máx. N por chamada para não estourar o limite de chamadas do Worker)
async function contatosInfo(env, ids, max) {
  const cache = (await env.BLING_KV.get('cache:contatos', 'json')) || {};
  const falta = [...new Set(ids.map(String))].filter(id => id && id !== '0' && !cache[id]);
  let novos = 0;
  for (const id of falta.slice(0, max || 12)) {
    const c = ((await bling(env, '/contatos/' + id).catch(() => null)) || {}).data;
    if (c) { cache[id] = { n: c.nome || c.fantasia || '', d: dig(c.numeroDocumento) }; novos++; }
  }
  if (novos) await env.BLING_KV.put('cache:contatos', JSON.stringify(cache));
  return { cache, faltam: Math.max(0, falta.length - novos) };
}

// Débitos do extrato Sicoob no período, já com chave estável, tipo e marcas (ignorado/vínculo/lançado)
async function lerDebitos(env, de, ate) {
  const transacoes = [];
  let cur = de;
  while (cur <= ate) {
    const [a, m] = cur.split('-');
    const fimMes = new Date(Date.UTC(+a, +m, 0)).toISOString().slice(0, 10);
    const fim = fimMes < ate ? fimMes : ate;
    let lista = await sicoobExtrato(env, +m, +a, +cur.slice(8), +fim.slice(8));
    // Linhas agrupadas pelo Sicoob ("@2 registro(s)" / Doc. AGRUPADO) escondem para quem foi cada PIX/pagamento:
    // busca o extrato sem agrupar e troca cada grupo pelos lançamentos dele (mesmo dia e mesma descrição, soma igual).
    // Tarifas continuam agrupadas como sempre (é assim que já foram lançadas no Bling).
    const ehGrupo = t => /registro\(s\)/i.test(String(t.descInfComplementar || '')) || /AGRUPADO/i.test(String(t.numeroDocumento || ''));
    const grupos = lista.filter(t => ehGrupo(t) && tipoDebito(String(t.descricao || '') + ' ' + String(t.descInfComplementar || '')) !== 'taxa');
    if (grupos.length) {
      const det = await sicoobExtrato(env, +m, +a, +cur.slice(8), +fim.slice(8), true).catch(() => null);
      if (det && det.length) {
        const usados = new Set();
        const trocas = new Map();
        for (const g of grupos) {
          const dia = soData(g.data || g.dataLote), desc = String(g.descricao || '').trim(), alvo = r2(numBR(g.valor));
          const filhos = det.filter((d, i) => !usados.has(i) && !ehGrupo(d) && soData(d.data || d.dataLote) === dia && String(d.descricao || '').trim() === desc && String(d.tipo || '') === String(g.tipo || ''))
            .map(d => ({ d, i: det.indexOf(d) }));
          const soma = r2(filhos.reduce((a2, f) => a2 + numBR(f.d.valor), 0));
          if (filhos.length > 1 && Math.abs(soma - alvo) < 0.01) { filhos.forEach(f => usados.add(f.i)); trocas.set(g, filhos.map(f => f.d)); }
        }
        if (trocas.size) lista = lista.flatMap(t => trocas.get(t) || [t]);
      }
    }
    lista.forEach(t => transacoes.push(t));
    cur = somaDias(fimMes, 1);
  }
  const marcas = (await env.BLING_KV.get('pagar:marcas', 'json')) || {};
  const debitos = [], vistos = {};
  for (const t of transacoes) {
    const ehDeb = /DEB/i.test(String(t.tipo || '')) || Number(String(t.valor).replace(',', '.')) < 0;
    if (!ehDeb) continue;
    const x = { data: soData(t.data || t.dataLote), valor: r2(numBR(t.valor)), desc: String(t.descricao || '').trim(), compl: String(t.descInfComplementar || '').trim(),
      doc: dig(t.cpfCnpj), ndoc: String(t.numeroDocumento || '').trim() };
    if (!x.data || x.data < de || x.data > ate || !x.valor) continue;
    const base = [x.data, x.valor, x.desc, x.ndoc].join('|'); x.seq = vistos[base] = (vistos[base] || 0) + 1;
    x.chave = await chaveDebito(x);
    // O Sicoob costuma mandar o CPF/CNPJ e o favorecido dentro do texto complementar ("Pagamento Pix|@11.146.393 0001-62|@ped 5422",
    // "FAV.: BARUC INDUSTRIAL LTDA|@...|@JDFER...|@35.017.646 0001-66"): lê de lá (ignora o próprio CNPJ, que é o pagador). Depois da chave, para ela não mudar.
    if (!x.doc) {
      const docs = (x.compl.match(/\d{2}\.?\d{3}\.?\d{3}[\s\/]?\d{4}-?\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2}/g) || []).map(dig).filter(d => (d.length === 14 || d.length === 11) && d !== ECONF_CNPJ);
      if (docs.length) x.doc = docs[0];
    }
    const fav = x.compl.match(/FAV\.?:\s*([^|@]+)/i);
    if (fav) x.nome = fav[1].trim();
    x.tipoAuto = x.doc === ECONF_CNPJ ? 'transf' : tipoDebito(x.desc + ' ' + x.compl);   // PIX/TED para o próprio CNPJ = transferência
    const mk = marcas[x.chave] || {};
    x.tipo = mk.tipo || x.tipoAuto;
    if (mk.ign) x.ignorado = { por: mk.por || '', em: mk.em };
    if (mk.contaId) x.vinculo = mk.contaId;
    if (mk.lancado) x.lancado = mk.lancado;
    if (mk.auto) x.auto = 1;
    debitos.push(x);
  }
  return { debitos, marcas };
}

async function pagarConciliar(env, de, ate, mes) {
  const hoje = hojeLocal();
  // Visão por mês: contas do Bling que vencem no mês; o extrato vai de 10 dias antes a 10 dias depois (pagamento adiantado/atrasado)
  let mesIni = '', mesFim = '';
  if (/^\d{4}-\d{2}$/.test(String(mes || ''))) {
    mesIni = mes + '-01'; mesFim = new Date(Date.UTC(+mes.slice(0, 4), +mes.slice(5, 7), 0)).toISOString().slice(0, 10);
    if (mesIni > hoje) return { ok: false, erro: 'Esse mês ainda não começou.' };
    de = somaDias(mesIni, -10); ate = somaDias(mesFim, 10);
  }
  de = soData(de) || hoje.slice(0, 8) + '01'; ate = soData(ate) || hoje;
  if (ate > hoje) ate = hoje;
  if (de > ate) return { ok: false, erro: 'Período inválido.' };
  if ((Date.parse(ate) - Date.parse(de)) / 864e5 > 62) return { ok: false, erro: 'Escolha no máximo 2 meses por vez.' };
  // 1) extrato Sicoob, mês a mês
  const { debitos, marcas } = await lerDebitos(env, de, ate);
  // 2) contas a pagar do Bling: por vencimento (janela larga) + pagas dentro do período
  const porVenc = await pagarListar(env, 'dataVencimento', somaDias(de, -40), somaDias(ate, 20), 8);
  const porPag = await pagarListar(env, 'dataPagamento', somaDias(de, -3), somaDias(ate, 3), 3).catch(() => []);
  // Contas lançadas SEM vencimento (o app grava vencimento = emissão): o pagamento vale de 0 a 20 dias depois da emissão,
  // com mesmo valor e mesmo fornecedor (Raul, 17/12/2026). A lista do Bling não traz a emissão; buscamos por data de emissão.
  const porEm = await pagarListar(env, 'dataEmissao', somaDias(de, -20), ate, 4).catch(() => []);
  const emissaoDe = {}; porEm.forEach(c => { emissaoDe[c.id] = 1; });
  const fp = await formas(env);
  const contas = {}, pagasNoPeriodo = new Set(porPag.map(c => String(c.id)));
  porVenc.concat(porPag, porEm).forEach(c => {
    const f = fp[c.formaPagamento && c.formaPagamento.id] || null;
    contas[c.id] = { id: c.id, valor: r2(c.valor), venc: soData(c.vencimento), situacao: Number(c.situacao), contatoId: String((c.contato && c.contato.id) || ''),
      forma: f ? f.nome : '', formaId: (c.formaPagamento && c.formaPagamento.id) || 0, tipoForma: tipoForma(f) || (/sicoob.*d[eé]bito|debito/i.test(f && f.nome || '') ? 'outro' : ''),
      pagaNoPeriodo: pagasNoPeriodo.has(String(c.id)) };
  });
  // emissão exata só das contas com valor igual a algum débito (poucas chamadas; guardada no KV)
  {
    const valores = new Set(debitos.map(x => r2(x.valor).toFixed(2)));
    const emCache = (await env.BLING_KV.get('cache:pagar:emissao', 'json')) || {};
    let busc = 0;
    for (const id of Object.keys(emissaoDe)) {
      const c = contas[id]; if (!c || !valores.has(c.valor.toFixed(2))) continue;
      if (!emCache[id] && busc < 12) { const o = ((await bling(env, '/contas/pagar/' + id).catch(() => null)) || {}).data; busc++; if (o && o.dataEmissao) emCache[id] = soData(o.dataEmissao); }
      if (emCache[id]) { c.emissao = emCache[id]; c.semVenc = !!(c.venc && c.venc <= c.emissao); }
    }
    if (busc) await env.BLING_KV.put('cache:pagar:emissao', JSON.stringify(emCache), { expirationTtl: 120 * 86400 }).catch(() => {});
  }
  const lc = Object.values(contas).filter(c => c.situacao !== 5 && c.situacao !== 4);
  const info = await contatosInfo(env, (mesIni ? lc.filter(c => [1, 3].includes(c.situacao) && c.venc >= mesIni && c.venc <= mesFim) : lc).map(c => c.contatoId).concat(lc.map(c => c.contatoId)), 18);
  lc.forEach(c => { const k = info.cache[c.contatoId] || {}; c.fornecedor = k.n || (c.contatoId ? 'Fornecedor #' + c.contatoId : '(sem fornecedor)'); c.doc = k.d || ''; });
  const usadas = new Set();
  Object.values(marcas).forEach(m => { if (m.contaId) usadas.add(String(m.contaId)); if (m.lancado) usadas.add(String(m.lancado)); });
  // fornecedores já ligados antes (CPF/CNPJ do extrato → contato do Bling), aprendidos quando alguém confirma uma baixa
  const ligados = (await env.BLING_KV.get('pagar:ligados', 'json')) || {};
  const tokNome = s => semAcento(s).replace(/\b(LTDA|ME|EPP|EIRELI|S\/?A|SA|COMERCIO|INDUSTRIA|SERVICOS|DE|DA|DO|DOS|DAS|E)\b/g, ' ').split(/\W+/).filter(t => t.length >= 3);
  const nomesIguais = (a, b) => { if (!a || !b) return 0; const A = new Set(tokNome(a)); return [...new Set(tokNome(b))].filter(t => A.has(t)).length; };

  // 2b) Boleto pago sem nome/CNPJ no extrato ("DÉB.TIT.COMPE…"): completa com o DDA lido (beneficiário e CNPJ do boleto
  //     de mesmo valor que venceu no dia do pagamento ou até 5 dias antes). Só se houver UM boleto assim no DDA.
  try {
    const hist = (await env.BLING_KV.get('dda:ib:hist', 'json')) || {};
    const atual = ((await env.BLING_KV.get('dda:ib', 'json').catch(() => null)) || {}).lista || [];
    const todos = Object.values(hist).concat(atual.map(b => ({ doc: b.doc, nome: b.nome, valor: b.valor, venc: b.venc, cb: b.cb })));
    const porCb = {}; todos.forEach(b => { if (b && b.cb) porCb[b.cb] = b; });
    const dda = Object.values(porCb);
    for (const x of debitos) {
      if (x.doc || x.tipo !== 'boleto' || x.ignorado) continue;
      const ok = dda.filter(b => Math.abs(Number(b.valor) - x.valor) <= 0.01 && b.venc && b.venc <= x.data && (Date.parse(x.data) - Date.parse(b.venc)) / 864e5 <= 5);
      if (ok.length === 1) { x.doc = dig(ok[0].doc); x.nome = x.nome || ok[0].nome; x.ddaVenc = ok[0].venc; x.compl = (x.compl ? x.compl + ' | ' : '') + 'DDA: ' + ok[0].nome + ' (venc. ' + ok[0].venc.split('-').reverse().join('/') + ')'; }
    }
  } catch (e) {}
  // 2c) Boleto unido (POST /pagar/grupo): um débito do banco com o valor TOTAL das contas do grupo vira um débito por conta, já
  //     ligado a ela, SEM baixa automática (o Raul baixa agrupado no Bling). Só se as contas ainda existirem no período e ninguém já tiver ligado/ignorado esse débito.
  try {
    const grupos = (await env.BLING_KV.get('pagar:grupos', 'json')) || [];
    for (const g of grupos) {
      if (!g || !Array.isArray(g.ids) || g.ids.length < 2 || !g.ids.every(i => contas[String(i)])) continue;
      const total = r2(g.ids.reduce((a, i) => a + contas[String(i)].valor, 0));
      if (Math.abs(total - g.valor) > 0.02) continue;
      const perto = x => !g.venc || !x.data || Math.abs(Date.parse(x.data) - Date.parse(g.venc)) / 864e5 <= 10;   // pago até 10 dias do vencimento
      const alvos = debitos.filter(x => !x.ignorado && !x.vinculo && !x.lancado && x.tipo !== 'credito' && x.tipo !== 'transf' && Math.abs(r2(x.valor) - total) <= 0.01 && perto(x));
      if (alvos.length !== 1) continue;   // 0 = banco ainda não debitou; 2+ = ambíguo, o Raul decide na tela
      const x = alvos[0], pos = debitos.indexOf(x);
      const filhos = g.ids.map((i, k) => Object.assign({}, x, { valor: contas[String(i)].valor, vinculo: String(i), forte: false, agrupar: true, chave: x.chave + '#g' + (k + 1),
        grupoBoleto: { total, partes: g.ids.length, parte: k + 1 }, compl: (x.compl ? x.compl + ' | ' : '') + 'Boleto unido R$ ' + total.toFixed(2).replace('.', ',') + ' (' + (k + 1) + '/' + g.ids.length + ') - baixar as ' + g.ids.length + ' contas JUNTAS no Bling (Baixar selecionados > Lançamento agrupado, sem categoria)' }));
      debitos.splice(pos, 1, ...filhos);
    }
  } catch (e) {}
  // 3) casamento débito → conta (um para um). Crédito (fatura) é tratado em grupo mais abaixo.
  const pontuar = (x, c) => {
    const dv = x.valor - c.valor;
    const exato = Math.abs(dv) <= 0.01, comJuros = dv > 0.01 && dv <= c.valor * 0.15;
    if (!exato && !comJuros) return null;
    let p = exato ? 50 : 15;
    const docOk = !!(x.doc && c.doc && (x.doc === c.doc || (x.doc.length === 14 && c.doc.slice(0, 8) === x.doc.slice(0, 8))));
    const lig = !!(x.doc && ligados[x.doc] && String(ligados[x.doc]) === String(c.contatoId));
    const nomes = nomesIguais(x.nome, c.fornecedor);
    if (docOk || lig) p += 40; else if (nomes >= 2) p += 30; else if (nomes === 1) p += 8;
    if (!exato && !docOk && !lig) return null;                        // juros só com mesmo CNPJ/CPF (ou fornecedor já ligado)
    let dias = Math.abs((Date.parse(x.data) - Date.parse(c.venc || x.data)) / 864e5);
    if (c.semVenc) {   // sem vencimento lançado: pago de 0 a 20 dias após a emissão, mesmo valor e mesmo fornecedor
      const dE = (Date.parse(x.data) - Date.parse(c.emissao)) / 864e5;
      if (dE < 0 || dE > 20 || !exato || !(docOk || lig || nomes >= 2)) return null;
      dias = 0;
    }
    p += dias < 0.5 ? 25 : dias <= 1 ? 15 : dias <= 3 ? 10 : dias <= 5 ? 6 : dias <= 15 ? 2 : -10;   // vence no dia do pagamento = a conta certa
    if (c.tipoForma && c.tipoForma === x.tipo) p += 10;
    if (c.situacao === 2 && c.pagaNoPeriodo) p += 5;
    if (c.situacao === 2 && !c.pagaNoPeriodo) p -= 30;         // paga em outra data: provavelmente outra conta
    return { p, exato, docOk, lig, nomes, juro: exato ? 0 : r2(dv), dias };
  };
  debitos.filter(x => !x.ignorado && x.tipo === 'transf').forEach(x => { x.status = 'transf'; x.motivo = 'saque/transferência entre contas próprias (não é despesa)'; });
  const ordem = debitos.filter(x => !x.ignorado && x.tipo !== 'credito' && x.tipo !== 'transf').sort((a, b) => (b.doc ? 1 : 0) - (a.doc ? 1 : 0));
  for (const x of ordem) {
    if (x.vinculo) {
      const c = contas[x.vinculo]; usadas.add(String(x.vinculo));
      x.conta = c || { id: x.vinculo, fornecedor: 'Conta ' + x.vinculo, situacao: 0 };
      x.status = c && c.situacao === 2 ? 'ok' : c && [1, 3].includes(c.situacao) ? 'baixar' : 'ok';
      x.motivo = x.grupoBoleto ? 'BOLETO UNIDO R$ ' + x.grupoBoleto.total.toFixed(2).replace('.', ',') + ' (' + x.grupoBoleto.partes + ' contas): o app não baixa sozinho. No Bling, selecione as ' + x.grupoBoleto.partes + ' contas e baixe com Lançamento agrupado, sem categoria' : x.auto ? 'baixado automático pelo app (ligação segura)' : 'vinculado no app'; continue;
    }
    if (x.lancado) { x.status = 'ok'; x.motivo = 'lançado pelo app (conta ' + x.lancado + ')'; continue; }
    const cands = lc.filter(c => !usadas.has(String(c.id))).map(c => ({ c, s: pontuar(x, c) })).filter(o => o.s && o.s.p >= 40).sort((a, b) => b.s.p - a.s.p);
    x.cands = cands.slice(0, 5).map(o => Object.assign({}, o.c, { pontos: o.s.p, juro: o.s.juro, docOk: o.s.docOk || o.s.lig }));
    const m = cands[0];
    const unico = m && (cands.length === 1 || m.s.p - cands[1].s.p >= 15);
    if (m && unico && (m.s.docOk || m.s.lig || m.s.p >= 65)) {
      usadas.add(String(m.c.id)); x.conta = x.cands[0];
      x.status = m.c.situacao === 2 ? 'ok' : 'baixar';
      x.motivo = (m.s.exato ? 'mesmo valor' : 'valor + juros R$ ' + m.s.juro.toFixed(2).replace('.', ',')) + (m.s.docOk ? ' e mesmo CNPJ/CPF' : m.s.lig ? ' e fornecedor já ligado antes a este CNPJ/CPF' : m.s.nomes >= 2 ? ' e nome do favorecido igual ao do fornecedor' : '') + (m.s.dias <= 5 ? ', vencimento próximo' : '');
      // Ligação SEGURA (sai sozinha no cruzamento automático): mesmo valor exato + (mesmo CNPJ/CPF, fornecedor já ligado ou 2 nomes iguais),
      // uma única conta possível e pago até 10 dias do vencimento. Fatura de cartão nunca.
      x.forte = x.status === 'baixar' && m.s.exato && (m.s.docOk || m.s.lig || m.s.nomes >= 2) && m.s.dias <= 10 && x.tipo !== 'credito';
      // Boleto sem nome no extrato ("DÉB. PAGAMENTO DE BOLETO…", "DÉB.TIT.COMPE…"): também é seguro quando só existe UMA conta
      // em aberto com o mesmo valor exato, forma boleto e vencimento no dia do pagamento (até 1 dia). Raul, 17/12/2026.
      if (!x.forte && x.status === 'baixar' && cands.filter(o => o.s.dias <= 1).length === 1 && [1, 3].includes(Number(m.c.situacao)) && m.s.exato && m.s.dias <= 1 && x.tipo === 'boleto' && m.c.tipoForma === 'boleto') {
        x.forte = true; x.motivo = 'mesmo valor, boleto e vencimento no dia do pagamento (única conta possível)';
      }
    } else if (cands.length) { x.status = 'escolher'; x.motivo = cands.length + ' contas possíveis'; }
    else { x.status = x.tipo === 'taxa' ? 'lancar' : 'sem_conta'; x.motivo = x.tipo === 'taxa' ? 'tarifa/taxa sem lançamento no Bling' : 'nenhuma conta a pagar com esse valor'; x.catSug = x.tipo === 'taxa' ? categoriaTaxa(x.desc + ' ' + x.compl) : 0; }
  }
  // 3b) Baixa com data que não bate com o banco (Raul, 18/12/2026): débito do extrato sem conta, e UMA única conta de
  //     mesmo valor já paga no Bling em outra data, sem nenhum débito desse valor no extrato naquela data → a baixa foi
  //     feita com data errada (ex.: "Dar baixa" no Lançamento de frete com a data do vencimento). O cruzamento automático corrige.
  {
    const valorDia = new Set(debitos.filter(d => !d.ignorado).map(d => d.data + '|' + r2(d.valor).toFixed(2)));
    const pagCache = (await env.BLING_KV.get('cache:pagar:pagto', 'json')) || {};
    let busc = 0, mudou = false;
    for (const x of debitos) {
      if (x.ignorado || !['escolher', 'sem_conta'].includes(x.status) || x.tipo === 'credito' || x.tipo === 'transf') continue;
      const pagas = (x.cands || []).filter(c => Number(c.situacao) === 2 && Math.abs(c.valor - x.valor) <= 0.01 && !usadas.has(String(c.id)));
      if (pagas.length !== 1 || (x.cands || []).length !== 1) continue;
      const c = pagas[0];
      let pg = pagCache[c.id];
      if (!pg && busc < 4) {
        busc++;
        const o = ((await bling(env, '/contas/pagar/' + c.id).catch(() => null)) || {}).data || {};
        const bs = (o.borderos || []).map(b => (b && b.id) || b).filter(Boolean);
        if (bs.length === 1) { const bd = ((await bling(env, '/borderos/' + bs[0]).catch(() => null)) || {}).data; if (bd && bd.data) { pg = { data: soData(bd.data), bordero: bs[0] }; pagCache[c.id] = pg; mudou = true; } }
      }
      if (!pg || !pg.data) continue;
      const dif = Math.abs((Date.parse(pg.data) - Date.parse(x.data)) / 864e5);
      if (dif <= 1 || valorDia.has(pg.data + '|' + r2(x.valor).toFixed(2))) continue;
      x.status = 'escolher'; x.dataErrada = { contaId: c.id, bordero: pg.bordero, dataBling: pg.data };
      x.motivo = 'Baixa no Bling com data errada: ' + (c.fornecedor || 'conta ' + c.id) + ' está paga em ' + brData(pg.data) + ', mas o banco pagou em ' + brData(x.data) + ' (corrigido no próximo cruzamento automático)';
    }
    if (mudou) await env.BLING_KV.put('cache:pagar:pagto', JSON.stringify(pagCache), { expirationTtl: 30 * 86400 }).catch(() => {});
  }
  // 4) Crédito: cada débito de fatura × contas do cartão com vencimento perto da data da fatura
  const faturas = debitos.filter(x => !x.ignorado && x.tipo === 'credito');
  for (const x of faturas) {
    const doCartao = lc.filter(c => c.tipoForma === 'credito' && !usadas.has(String(c.id)) && c.venc && Math.abs((Date.parse(c.venc) - Date.parse(x.data)) / 864e5) <= 6);
    doCartao.forEach(c => usadas.add(String(c.id)));
    const soma = r2(doCartao.reduce((s, c) => s + c.valor, 0));
    const abertas = doCartao.filter(c => [1, 3].includes(c.situacao));
    x.cartao = { contas: doCartao.sort((a, b) => String(a.venc).localeCompare(String(b.venc))), soma, dif: r2(x.valor - soma), abertas: abertas.length };
    x.status = x.lancado ? 'ok' : !doCartao.length ? 'sem_conta' : Math.abs(x.cartao.dif) > 0.01 ? 'diferenca' : abertas.length ? 'baixar' : 'ok';
    x.motivo = !doCartao.length ? 'nenhuma compra no cartão com vencimento perto desta data' : Math.abs(x.cartao.dif) > 0.01 ? 'fatura ≠ soma das contas do cartão (diferença R$ ' + x.cartao.dif.toFixed(2).replace('.', ',') + ')' : 'fatura = soma das contas do cartão';
  }
  // 5) contas do Bling vencidas no período, em aberto, que nenhum débito explicou
  const emAberto = lc.filter(c => [1, 3].includes(c.situacao) && !usadas.has(String(c.id)) && c.venc >= de && c.venc <= ate)
    .sort((a, b) => String(a.venc).localeCompare(String(b.venc)));
  const resumo = {};
  debitos.forEach(x => { const t = x.tipo; resumo[t] = resumo[t] || { qtd: 0, total: 0, pend: 0 }; resumo[t].qtd++; resumo[t].total = r2(resumo[t].total + x.valor); if (!x.ignorado && x.status !== 'ok' && x.status !== 'transf') resumo[t].pend++; });
  // 6) Visão por mês (Bling → Sicoob): toda conta em aberto que vence no mês, com a sugestão do extrato ao lado
  let contasMes = null;
  if (mesIni) {
    const forte = {}, possiveis = {};
    const resumoDeb = x => ({ chave: x.chave, data: x.data, valor: x.valor, desc: x.desc, compl: x.compl, doc: x.doc, tipo: x.tipo, motivo: x.motivo });
    debitos.filter(x => !x.ignorado).forEach(x => {
      if (x.conta && x.conta.id && (x.status === 'baixar' || x.status === 'ok')) forte[x.conta.id] = Object.assign(resumoDeb(x), { juro: x.conta.juro || 0, como: 'debito' });
      if (x.status === 'escolher') (x.cands || []).forEach(c => (possiveis[c.id] = possiveis[c.id] || []).push(Object.assign(resumoDeb(x), { juro: c.juro || 0, pontos: c.pontos })));
      if (x.cartao) x.cartao.contas.forEach(c => { forte[c.id] = Object.assign(resumoDeb(x), { juro: 0, como: 'fatura', fatTotal: x.valor, fatSoma: x.cartao.soma, fatDif: x.cartao.dif }); });
    });
    contasMes = lc.filter(c => [1, 3].includes(c.situacao) && c.venc >= mesIni && c.venc <= mesFim)
      .sort((a, b) => String(a.venc).localeCompare(String(b.venc)) || b.valor - a.valor)
      .map(c => Object.assign({}, c, { sug: forte[c.id] || null, possiveis: forte[c.id] ? [] : (possiveis[c.id] || []).sort((a, b) => b.pontos - a.pontos).slice(0, 3), aVencer: c.venc > hoje }));
  }
  return { ok: true, de, ate, mes: mesIni ? mesIni.slice(0, 7) : '', mesIni, mesFim, contasMes, debitos: debitos.sort((a, b) => b.data.localeCompare(a.data)), emAberto, resumo, faltamNomes: info.faltam,
    totalDebitos: r2(debitos.reduce((s, x) => s + x.valor, 0)) };
}

async function pagarContaPorId(env, id) {
  const c = ((await bling(env, '/contas/pagar/' + encodeURIComponent(id || '')).catch(() => null)) || {}).data;
  if (!c || !c.id) return { ok: false, erro: 'Conta a pagar não encontrada no Bling.' };
  const info = await contatosInfo(env, [String((c.contato && c.contato.id) || '')], 1);
  const k = info.cache[String((c.contato && c.contato.id) || '')] || {};
  return { ok: true, conta: { id: c.id, valor: r2(c.valor), venc: soData(c.vencimento), situacao: Number(c.situacao), fornecedor: k.n || '', doc: k.d || '', historico: c.historico || '',
    contatoId: (c.contato && c.contato.id) || '', formaId: (c.formaPagamento && c.formaPagamento.id) || '', contaId: (c.portador && c.portador.id) || '', categoria: (c.categoria && c.categoria.id) || '', emissao: soData(c.dataEmissao), competencia: soData(c.competencia), numero: c.numeroDocumento || '' } };
}

async function blingPost(env, caminho, corpo) {
  const tok = await tokenValido(env);
  const r = await fetch(API + caminho, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(corpo || {}) });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) {
    const det = j.error && (j.error.fields ? j.error.fields.map(f => f.msg || f.message).join('; ') : (j.error.description || j.error.message));
    throw new Error('Bling ' + r.status + ': ' + (det || t.slice(0, 200)));
  }
  return j;
}
async function baixarContaPagar(env, contaId, valor, data, historico, juro) {
  const atual = ((await bling(env, '/contas/pagar/' + contaId).catch(() => null)) || {}).data;
  if (atual && ![1, 3].includes(Number(atual.situacao))) return 'já estava paga no Bling (nada feito)';
  await blingPost(env, '/contas/pagar/' + contaId + '/baixar', { data, usarDataVencimento: false, portador: { id: PORTADOR_SICOOB }, historico: historico || 'Pago pelo Sicoob - conciliado no app',
    valorPago: r2(valor), juro: r2(juro || 0), desconto: 0, acrescimo: 0, taxa: 0 });
  return 'ok';
}
async function salvarMarca(env, chave, dados) {
  const m = (await env.BLING_KV.get('pagar:marcas', 'json')) || {};
  m[chave] = Object.assign({}, m[chave] || {}, dados, { em: Date.now() });
  const ks = Object.keys(m); if (ks.length > 3000) ks.sort((a, b) => (m[a].em || 0) - (m[b].em || 0)).slice(0, ks.length - 3000).forEach(k => delete m[k]);
  await env.BLING_KV.put('pagar:marcas', JSON.stringify(m));
}

// POST /pagar/baixar {itens:[{chave?, contaId, valor, data, juro?, historico?}], usuario}
async function pagarBaixar(env, b) {
  const itens = (b.itens || []).slice(0, 20), out = [];
  let ligados = null;
  for (const it of itens) {
    try {
      const res = await baixarContaPagar(env, it.contaId, Number(it.valor), soData(it.data), (it.historico || '').slice(0, 200), Number(it.juro || 0));
      if (it.chave) await salvarMarca(env, it.chave, { contaId: String(it.contaId), por: String(b.usuario || '').slice(0, 60), auto: b.auto ? 1 : undefined });
      // confirmou na mão: lembra que este CPF/CNPJ do extrato é deste fornecedor do Bling → próximos pagamentos saem automáticos
      if (it.dda && /^m/.test(String(it.dda))) await ddaManualSalvar(env, { pago: String(it.dda) }).catch(() => {});
      if (!b.auto && dig(it.doc) && it.contatoId) { ligados = ligados || (await env.BLING_KV.get('pagar:ligados', 'json')) || {}; ligados[dig(it.doc)] = String(it.contatoId); }
      out.push({ contaId: it.contaId, ok: true, res });
      await logAcao(env, { origem: 'pagar', acao: 'baixa_pagar', contaId: it.contaId, valor: it.valor, data: it.data, resultado: res, por: b.usuario || '' });
    } catch (e) { out.push({ contaId: it.contaId, ok: false, erro: String(e.message || e) }); }
  }
  if (ligados) await env.BLING_KV.put('pagar:ligados', JSON.stringify(ligados));
  return { ok: out.every(x => x.ok), itens: out };
}

// ---------------- Cruzamento automático do Contas a Pagar: UMA leitura por horário (13h e 19h) ----------------
// Regra do Raul (11/12/2026): exclusivamente 2 horários, puxa tudo de uma vez e atualiza o Bling.
// 13h15/19h15: lê o extrato Sicoob dos últimos 20 dias × contas a pagar do Bling UMA vez e monta a fila do que é ligação segura
// (x.forte em pagarConciliar). Já baixa as primeiras; as rodadas seguintes (xx:20 e xx:25) só esvaziam a fila no Bling, SEM ler o
// Sicoob de novo (o Worker grátis tem limite de chamadas por rodada). Se a leitura falhar, não insiste: fica para o próximo horário.
const PAG_CRUZ_DIAS = 20, PAG_CRUZ_1A = 3, PAG_CRUZ_LOTE = 10;
function horaLocalAgora() { return new Date(Date.now() - 3 * 3600e3).getUTCHours(); }
async function pagarAutoCruzar(env, opt) {
  opt = opt || {};
  const hoje = hojeLocal(), slot = hoje + '-' + horaLocalAgora();
  const st = (await env.BLING_KV.get('pagar:cruz', 'json')) || {};
  let fila, leu = false, fortesN = st.fortes || 0, rConc = null;
  const errosData = [];
  if (!opt.forcar && st.slot === slot) {
    fila = st.fila || [];
    if (!fila.length) return { ok: true, pulado: 'já feito neste horário' };
  } else {
    let r;
    try { r = await pagarConciliar(env, somaDias(hoje, -PAG_CRUZ_DIAS), hoje); if (!r.ok) throw new Error(r.erro || 'conciliação falhou'); }
    catch (e) {   // não insiste no mesmo horário: grava o horário como feito, com o erro
      await env.BLING_KV.put('pagar:cruz', JSON.stringify(Object.assign({}, st, { slot, ts: Date.now(), dia: hoje, fila: [], feitas: 0, restantes: 0, erros: [String(e.message || e).slice(0, 200)] })));
      throw e;
    }
    leu = true; rConc = r;
    const tipoTxt = { pix: 'PIX', boleto: 'Boleto', taxa: 'Tarifa', outro: 'Débito' };
    const fortes = (r.debitos || []).filter(x => x.forte && x.status === 'baixar' && x.conta && x.conta.id);
    fortesN = fortes.length;
    fila = fortes.map(x => ({ chave: x.chave, contaId: x.conta.id, valor: x.valor, data: x.data, juro: 0, fornecedor: x.conta.fornecedor || '', motivo: x.motivo || '',
      historico: ('Pago no Sicoob em ' + brData(x.data) + ' (' + (tipoTxt[x.tipo] || 'Débito') + (x.nome ? ' para ' + x.nome : '') + ') - baixa automática pelo cruzamento Sicoob x Bling (app Mais Acessível): ' + x.motivo) }));
  }
  const lote = fila.slice(0, leu ? PAG_CRUZ_1A : PAG_CRUZ_LOTE), resto = fila.slice(lote.length);
  // corrige baixas com data errada (exclui o pagamento do Bling e baixa de novo com a data do extrato); erro → avisa
  if (rConc && rConc.debitos) {
    const r = rConc;
    for (const x of r.debitos.filter(d => d.dataErrada).slice(0, 3)) {
      const de = x.dataErrada;
      try {
        await blingEnviar(env, 'DELETE', '/borderos/' + de.bordero);
        const res2 = await baixarContaPagar(env, de.contaId, x.valor, x.data, ('Pago no Sicoob em ' + brData(x.data) + ' - data corrigida pelo app (antes estava ' + brData(de.dataBling) + ')').slice(0, 200), 0);
        if (x.chave) await salvarMarca(env, x.chave, { contaId: String(de.contaId), por: 'automático', auto: 1 });
        (st.hist = st.hist || []).push({ em: Date.now(), contaId: de.contaId, valor: x.valor, data: x.data, fornecedor: (x.cands && x.cands[0] && x.cands[0].fornecedor) || '', motivo: 'data da baixa corrigida de ' + brData(de.dataBling) + ' para ' + brData(x.data), res: res2 });
        await logAcao(env, { origem: 'pagar', acao: 'baixa_data_corrigida', contaId: de.contaId, valor: x.valor, data: x.data, antes: de.dataBling, resultado: res2 });
      } catch (e) {
        errosData.push('Não consegui corrigir a data da baixa (' + brData(de.dataBling) + ' → ' + brData(x.data) + '): ' + String(e.message || e).slice(0, 150));
        await logAcao(env, { origem: 'pagar', acao: 'baixa_data_erro', contaId: de.contaId, valor: x.valor, data: x.data, antes: de.dataBling, erro: String(e.message || e).slice(0, 200) });
      }
    }
    const cache = (await env.BLING_KV.get('cache:pagar:pagto', 'json')) || {};
    r.debitos.filter(d => d.dataErrada).forEach(d => delete cache[d.dataErrada.contaId]);
    await env.BLING_KV.put('cache:pagar:pagto', JSON.stringify(cache), { expirationTtl: 30 * 86400 }).catch(() => {});
  }
  const res = lote.length ? await pagarBaixar(env, { usuario: 'automático', auto: true, itens: lote.map(x => ({ chave: x.chave, contaId: x.contaId, valor: x.valor, data: x.data, juro: 0, historico: x.historico })) }) : { itens: [] };
  const ok = (res.itens || []).filter(i => i.ok), erros = errosData.concat((res.itens || []).filter(i => !i.ok).map(i => i.erro));
  const hist = (st.hist || []).concat(ok.map(i => { const x = lote.find(l => String(l.contaId) === String(i.contaId)) || {};
    return { em: Date.now(), contaId: i.contaId, valor: x.valor, data: x.data, fornecedor: x.fornecedor || '', motivo: x.motivo || '', res: i.res }; })).slice(-60);
  await env.BLING_KV.put('pagar:cruz', JSON.stringify({ slot, ts: Date.now(), leitura: leu ? Date.now() : st.leitura, dia: hoje, fortes: fortesN,
    feitas: (leu ? 0 : st.feitas || 0) + ok.length, restantes: resto.length, fila: resto, erros: erros.slice(0, 5), hist }));
  if (erros.length) await registrarErro(env, 'Cruzamento automático (pagar): ' + erros[0]);
  // Avisa Raul e Renata (notificação do app): pagamentos do banco que ficaram SEM baixa no Bling e erros da baixa
  // automática. Cada pagamento é avisado uma vez só (Raul, 22/12/2026).
  try {
    const para = String(env.AVISO_PAGAR || 'raul,renatasimao').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
    const avisados = (await env.BLING_KV.get('pagar:avisados', 'json')) || {};
    const ontem = somaDias(hoje, -1), feitosAgora = new Set(ok.map(i => String(i.contaId)));
    const sem = rConc ? (rConc.debitos || []).filter(x => !x.ignorado && ['lancar', 'sem_conta', 'escolher', 'diferenca', 'baixar'].includes(x.status)
      && !(x.status === 'baixar' && (x.forte || (x.conta && feitosAgora.has(String(x.conta.id)))))
      && !(x.tipo === 'taxa' && x.data >= ontem) && x.tipo !== 'transf' && !avisados[x.chave]) : [];
    const linhas = sem.map(x => '• ' + brData(x.data) + ' R$ ' + r2(x.valor).toFixed(2).replace('.', ',') + ' ' + String(x.nome || x.desc || '').slice(0, 40) + ' — ' + String(x.motivo || x.status).slice(0, 90));
    if (linhas.length) {
      await pushAvisar(env, { titulo: '⚠️ ' + linhas.length + ' pagamento(s) sem baixa no Bling', uso: true,
        cliente: linhas.slice(0, 6).join('\n') + (linhas.length > 6 ? '\n… e mais ' + (linhas.length - 6) + '. Veja em Financeiro › Conciliação contas a pagar.' : '\nVeja em Financeiro › Conciliação contas a pagar.') }, para);
      sem.forEach(x => { avisados[x.chave] = Date.now(); });
    }
    const novosErros = erros.filter(e => !avisados['erro:' + e]);
    if (novosErros.length) {
      await pushAvisar(env, { titulo: '❌ Erro na baixa automática do Contas a Pagar', uso: true, cliente: novosErros.slice(0, 3).join('\n').slice(0, 600) }, para);
      novosErros.forEach(e => { avisados['erro:' + e] = Date.now(); });
    }
    if (linhas.length || novosErros.length) {
      const lim = Date.now() - 90 * 864e5; Object.keys(avisados).forEach(k => { if (avisados[k] < lim) delete avisados[k]; });
      await env.BLING_KV.put('pagar:avisados', JSON.stringify(avisados));
    }
  } catch (e) {}
  return { ok: !erros.length, feitas: ok.length, restantes: resto.length, erros };
}

// fornecedor pelo CPF/CNPJ; sem documento (tarifas) usa o contato do próprio banco
async function contatoPorDoc(env, doc) {
  doc = dig(doc); if (!doc) return 0;
  const k = 'cache:contatodoc:' + doc, c = await env.BLING_KV.get(k);
  if (c) return Number(c);
  const l = ((await bling(env, '/contatos?numeroDocumento=' + doc).catch(() => null)) || {}).data || [];
  const id = l.length ? l[0].id : 0;
  if (id) await env.BLING_KV.put(k, String(id), { expirationTtl: 90 * 86400 });
  return id;
}
async function contatoBanco(env) {
  const c = await env.BLING_KV.get('cache:contatobanco'); if (c) return Number(c);
  let id = await contatoPorDoc(env, '02038232000164');  // Bancoob / Banco Sicoob
  if (!id) { const l = ((await bling(env, '/contatos?pesquisa=SICOOB').catch(() => null)) || {}).data || []; id = l.length ? l[0].id : 0; }
  if (id) await env.BLING_KV.put('cache:contatobanco', String(id), { expirationTtl: 180 * 86400 });
  return id;
}

// Cadastra o fornecedor no Bling pelo CPF/CNPJ do extrato (só quando a busca pelo documento não achou: nunca duplica)
async function criarFornecedor(env, doc, nome) {
  doc = dig(doc); if (!doc) return 0;
  const ja = await contatoPorDoc(env, doc); if (ja) return ja;
  const n = String(nome || '').replace(/\s+/g, ' ').trim().slice(0, 120) || ('Fornecedor ' + doc);
  const j = await blingPost(env, '/contatos', { nome: n, tipo: doc.length === 14 ? 'J' : 'F', numeroDocumento: doc, situacao: 'A' });
  const id = (j.data && j.data.id) || j.id || 0;
  if (id) await env.BLING_KV.put('cache:contatodoc:' + doc, String(id), { expirationTtl: 90 * 86400 });
  await logAcao(env, { origem: 'pagar', acao: 'fornecedor_criado', contato: id, doc, nome: n });
  return id;
}

// POST /pagar/lancar {itens:[{chave, data, valor, categoriaId, formaId?, historico, doc?, contatoId?, tipo}], usuario}
// Cria a conta a pagar (emissão e vencimento = dia do débito) e já baixa como paga no Sicoob.
async function pagarLancar(env, b) {
  const itens = (b.itens || []).slice(0, 8), out = [];
  for (const it of itens) {
    try {
      if (!it.categoriaId) throw new Error('Escolha a categoria.');
      const m = ((await env.BLING_KV.get('pagar:marcas', 'json')) || {})[it.chave] || {};
      if (m.lancado) { out.push({ chave: it.chave, ok: true, contaId: m.lancado, res: 'já lançado antes' }); continue; }
      let contato = Number(it.contatoId || 0) || await contatoPorDoc(env, it.doc);
      if (!contato && (it.tipo === 'taxa' || !dig(it.doc))) contato = await contatoBanco(env);
      if (!contato && it.criarContato && dig(it.doc)) contato = await criarFornecedor(env, it.doc, it.nome);
      if (!contato) throw new Error(dig(it.doc) ? 'Fornecedor ' + it.doc + ' não está cadastrado no Bling. Cadastre e tente de novo (ou informe o id do contato).' : 'Informe o fornecedor (id do contato no Bling).');
      const data = soData(it.data), valor = r2(it.valor);
      const j = await blingPost(env, '/contas/pagar', { vencimento: data, dataEmissao: data, competencia: data, valor, contato: { id: contato },
        formaPagamento: { id: Number(it.formaId || PAG_FORMA[it.tipo] || PAG_FORMA.outro) }, categoria: { id: Number(it.categoriaId) }, portador: { id: PORTADOR_SICOOB },
        historico: String(it.historico || 'Débito Sicoob').slice(0, 200), ocorrencia: { tipo: '1' } });
      const id = (j.data && j.data.id) || j.id;
      if (!id) throw new Error('Bling não devolveu o id da conta criada.');
      await salvarMarca(env, it.chave, { lancado: String(id), por: String(b.usuario || '').slice(0, 60) });
      let res = 'lançada';
      try { res += ' e ' + ((await baixarContaPagar(env, id, valor, data, 'Débito Sicoob - lançado pelo app')) === 'ok' ? 'baixada' : 'já paga'); }
      catch (e) { res += ', mas a BAIXA falhou: ' + (e.message || e); }
      out.push({ chave: it.chave, ok: true, contaId: id, res });
      await logAcao(env, { origem: 'pagar', acao: 'lancar_pagar', contaId: id, valor, data, categoria: it.categoriaId, resultado: res, por: b.usuario || '' });
    } catch (e) { out.push({ chave: it.chave, ok: false, erro: String(e.message || e) }); }
  }
  return { ok: out.every(x => x.ok), itens: out };
}

// ---------------- Tarifas e taxas automáticas (todo dia) ----------------
// Tarifas de boleto (débito tipo "taxa" com valor múltiplo de R$ 1,60) dos últimos 35 dias que não existem
// no Contas a Pagar do Bling são lançados SOZINHOS (contato = Sicoob, categoria sugerida, conta Sicoob) e baixados na data do extrato.
// Decisão do Raul (10/11/2026): não depende de autorização. Nunca lança duas vezes: marca a chave do débito e confere no Bling
// se já existe conta com o mesmo vencimento e o mesmo valor (lançada à mão).
const PAG_AUTO_MAX = 6;
const PAG_AUTO_HORAS = [17];   // tarifas: UMA vez por dia às 17h — lê o extrato uma vez, lança e baixa tudo (Raul, 11/12/2026)
const PAG_CRUZ_HORAS = [8, 12, 18];   // baixa automática do Contas a Pagar (Raul, 15/12/2026): usa a leitura do extrato da mesma hora, sem ler o banco de novo
const CRUZ_HORAS = [13, 19];   // cruzamentos Sicoob × Bling (receber e pagar): só nessas horas (Raul, 03/12/2026)   // horário de Brasília (Raul, 11/11/2026)
const PAG_AUTO_DIAS = 35;   // olha o extrato dos últimos 35 dias (pega o que ficou para trás)
// Regra do Raul (11/11/2026): automático SÓ para tarifa de valor múltiplo de R$ 1,60 (tarifa de boleto) → categoria Tarifa bancária.
// IOF, juros e taxa de cartão ficam para lançar à mão (em lote).
function tarifaBoleto(x) { const n = Math.round(x.valor / 1.6); return n >= 1 && Math.abs(n * 1.6 - x.valor) < 0.005; }   // por rodada (limite de chamadas do Worker); o cron continua na rodada seguinte
async function pagarTaxasAuto(env, opt) {
  opt = opt || {};
  const hoje = hojeLocal(), de = somaDias(hoje, -PAG_AUTO_DIAS);
  const st = (await env.BLING_KV.get('pagar:auto', 'json')) || {};
  const slot = hoje + '-' + horaLocalAgora();
  if (!opt.forcar && st.slot === slot && st.fim) return { ok: true, pulado: 'já feito neste horário' };
  let itens, leu = false;
  if (!opt.forcar && st.slot === slot && Array.isArray(st.fila)) itens = st.fila;   // continuação: só lança o que ficou na fila, sem ler o Sicoob de novo
  else {
    let debitos;
    try { ({ debitos } = await lerDebitos(env, de, hoje)); }
    catch (e) {   // Sicoob fora/limitado: não insiste hoje (as tarifas ficam para amanhã — a janela é de 35 dias)
      await env.BLING_KV.put('pagar:auto', JSON.stringify({ dia: hoje, slot, fim: true, ultimo: Date.now(), feitos: st.dia === hoje ? st.feitos || 0 : 0, erros: [String(e.message || e).slice(0, 200)] }));
      throw e;
    }
    leu = true;
    const pend = debitos.filter(x => x.tipo === 'taxa' && tarifaBoleto(x) && !x.ignorado && !x.lancado && !x.vinculo);
    let existentes = [];
    if (pend.length) existentes = await pagarListar(env, 'dataVencimento', de, hoje, 2);
    itens = [];
    for (const x of pend) {
      const igual = existentes.find(c => soData(c.vencimento) === x.data && Math.abs(r2(c.valor) - x.valor) < 0.01);
      if (igual) { await salvarMarca(env, x.chave, { contaId: String(igual.id), por: 'automático (já existia no Bling)' }); continue; }
      itens.push({ chave: x.chave, data: x.data, valor: x.valor, categoriaId: PAG_CAT.tarifa, tipo: 'taxa',
        historico: 'Sicoob ' + brData(x.data) + ' - ' + x.desc + (x.compl ? ' - ' + x.compl : '') + ' (automático)' });
    }
  }
  const lote = itens.slice(0, PAG_AUTO_MAX), resto = itens.slice(lote.length);
  const r = lote.length ? await pagarLancar(env, { itens: lote, usuario: 'automático' }) : { ok: true, itens: [] };
  const erros = (r.itens || []).filter(x => !x.ok);
  await env.BLING_KV.put('pagar:auto', JSON.stringify({ dia: hoje, slot, fim: !resto.length, fila: resto, leitura: leu ? Date.now() : st.leitura, ultimo: Date.now(),
    feitos: (st.dia === hoje ? st.feitos || 0 : 0) + (r.itens || []).filter(x => x.ok).length, erros: erros.map(e => e.erro).slice(0, 5) }));
  if (erros.length) await registrarErro(env, 'Tarifas automáticas: ' + erros[0].erro);
  return { ok: !erros.length, lancados: (r.itens || []).filter(x => x.ok).length, restantes: resto.length, erros: erros.map(e => e.erro) };
}

// POST /pagar/marcar {chave, ignorar?:bool, tipo?:'pix'|'boleto'|'credito'|'taxa'|'outro'|'', contaId?:id|null, usuario}
// Boleto unido (Raul, 18/12/2026): o app lançou UMA fatura em 2+ contas no Bling (ex.: frete de venda + frete de compra) porque o
// boleto é um só. O banco debita o TOTAL; o cruzamento troca esse débito pelas contas do grupo e baixa cada uma pelo seu valor.
// POST /pagar/grupo {ids:[contaId,...], valor, vencimento?, doc?, faturaId?, usuario}
async function pagarGrupo(env, b) {
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(x => String(x || '').replace(/\D/g, '')).filter(Boolean);
  if (ids.length < 2 || new Set(ids).size !== ids.length) return { ok: false, erro: 'Informe 2 ou mais contas diferentes do Bling.' };
  const valor = r2(Number(b.valor) || 0);
  if (!(valor > 0)) return { ok: false, erro: 'Falta o valor total do boleto.' };
  let lista = (await env.BLING_KV.get('pagar:grupos', 'json')) || [];
  const limite = Date.now() - 90 * 864e5;
  lista = lista.filter(g => g && g.em > limite && g.ids.join(',') !== ids.join(','));
  lista.push({ ids, valor, venc: String(b.vencimento || '').slice(0, 10), doc: String(b.doc || '').replace(/\D/g, ''), faturaId: String(b.faturaId || '').slice(0, 60), por: String(b.usuario || '').slice(0, 60), em: Date.now() });
  await env.BLING_KV.put('pagar:grupos', JSON.stringify(lista.slice(-100)));
  return { ok: true, grupos: lista.length };
}
async function pagarMarcar(env, b) {
  if (!b.chave) return { ok: false, erro: 'Falta a chave do débito.' };
  const d = { por: String(b.usuario || '').slice(0, 60) };
  if ('ignorar' in b) d.ign = !!b.ignorar;
  if ('tipo' in b) d.tipo = b.tipo || undefined;
  if ('contaId' in b) d.contaId = b.contaId ? String(b.contaId) : undefined;
  await salvarMarca(env, b.chave, d);
  return { ok: true };
}


// ======================================================================================================
// ---------------- Conciliação DDA: boletos do DDA (Sicoob) × Contas a Pagar do Bling ----------------
// API Cobrança Bancária Pagamentos v3 (app "JDFER Extrato", SICOOB_CLIENT_ID_CCO): escopos pagamentos_consulta e pagamentos_inclusao.
//  GET  /pagamentos/v3/boletos                         → boletos DDA do pagador (JDFER)
//  GET  /pagamentos/v3/boletos/{codigoBarras}?numeroConta=&dataPagamento=  → consulta para pagar (valor com juros/desconto, identificadorConsulta)
//  POST /pagamentos/v3/boletos/pagamentos/{codigoBarras} (header x-idempotency-key)  → PAGA (movimenta dinheiro)
//  GET  /pagamentos/v3/boletos/pagamentos/{chave}/idempotency/comprovantes?numeroConta= → acha pagamento já feito com a mesma chave
// Travas do pagamento: variável DDA_PAGAR = "sim" e segredo DDA_PIN (o Raul digita o PIN no app); só paga boleto que está no DDA da JDFER;
// limite diário DDA_LIMITE_DIA (padrão R$ 30.000); nunca paga duas vezes o mesmo boleto (chave de idempotência + registro no KV).
const SICOOB_PAG = 'https://api.sicoob.com.br/pagamentos/v3';
const SICOOB_COOP = 3054;
const DDA_RAZAO = 'JDFER COMERCIO E SERVICOS LTDA';
async function sicoobPag(env, escopo, metodo, caminho, corpo, extra) {
  if ((!env.SICOOB_MTLS && !env.SICOOB_PONTE_URL) || !(env.SICOOB_CLIENT_ID_PAG || env.SICOOB_CLIENT_ID_CCO)) throw new Error('Falta o app do Sicoob com a API "Cobrança Bancária Pagamentos" (variável SICOOB_CLIENT_ID_PAG ou SICOOB_CLIENT_ID_CCO).');
  let tok;
  try { tok = await sicoobToken(env, escopo); }
  catch (e) { if (/\b429\b|limitou|401|credencial/.test(String(e.message || e))) throw e; throw new Error('O app do Sicoob ainda não tem a API "Cobrança Bancária Pagamentos" (' + escopo + '). Detalhe: ' + (e.message || e)); }
  const fazer = t => sicoobFetch(env, SICOOB_PAG + caminho, { method: metodo,
    headers: Object.assign({ Authorization: 'Bearer ' + t, client_id: clientSicoob(env, escopo), Accept: 'application/json' }, corpo ? { 'Content-Type': 'application/json' } : {}, extra || {}),
    body: corpo ? JSON.stringify(corpo) : undefined });
  let r = await fazer(tok);
  if (r.status === 401) { delete TOK_MEM[chaveTokenSicoob(env, escopo)]; await env.BLING_KV.delete(chaveTokenSicoob(env, escopo)); r = await fazer(await sicoobToken(env, escopo)); }
  if (r.status === 429) { await new Promise(x => setTimeout(x, 2500)); r = await fazer(tok); }
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) { j = { _texto: txt.slice(0, 300) }; }
  if (!r.ok) {
    const cod = j && Array.isArray(j.mensagens) ? j.mensagens.map(m => (m.codigo ? m.codigo + ' ' : '') + (m.mensagem || '')).join('; ') : '';
    const e = new Error('Sicoob ' + r.status + ': ' + (cod || (j && (j.message || j.mensagem || j.moreInformation || j._texto)) || '').slice(0, 220)); e.status = r.status; e.txt = txt.slice(0, 400); throw e;
  }
  return j && j.resultado !== undefined ? j.resultado : j;
}
function ddaLista(o) { // primeira lista de boletos (objetos com código de barras) em qualquer nível da resposta
  if (Array.isArray(o)) { if (o.length && o[0] && typeof o[0] === 'object' && ('numeroCodigoBarras' in o[0] || 'codigoBarras' in o[0] || 'valorBoleto' in o[0])) return o; for (const x of o) { const l = ddaLista(x); if (l) return l; } return o.length ? null : o; }
  if (o && typeof o === 'object') for (const k of Object.keys(o)) { const l = ddaLista(o[k]); if (l) return l; }
  return null;
}
function ddaNorm(b) {
  const pago = !!(b.dataPagamento || Number(b.valorPagamento || 0) > 0) || /pag|liquid|baix/i.test(String(b.descricaoSituacaoBoleto || ''));
  return { cb: String(b.numeroCodigoBarras || b.codigoBarras || '').replace(/\D/g, ''), linha: String(b.linhaDigitavel || ''),
    doc: dig(b.numeroCpfCnpjBeneficiario), nome: String(b.nomeRazaoSocialBeneficiario || b.nomeFantasiaBeneficiario || '').trim(),
    valor: r2(numBR(b.valorBoleto)), venc: soData(b.dataVencimentoBoleto), limite: soData(b.dataLimitePagamento), emissao: soData(b.dataEmissao),
    ndoc: String(b.numeroDocumento || '').trim(), situacao: String(b.descricaoSituacaoBoleto || b.codigoTipoSituacaoBoleto || ''), pagoNoBanco: pago,
    juros: !!Number(b.codigoTipoJuros || 0) };
}
// GET /boletos (documentação oficial): numeroConta*, dataInicial*, dataFinal*, situacao* (1 em aberto, 2 agendado, 3 liquidado, 4 baixado),
// tipoData* (1 vencimento, 2 emissão, 3 inclusão). Resposta: lista de BoletoDDA.
async function ddaListar(env, de, ate, situacao) {
  const conta = await contaSicoob(env);
  const p = { numeroConta: Number(conta), dataInicial: de, dataFinal: ate, situacao: situacao || 1, tipoData: 1 };
  let r;
  try { r = await sicoobPag(env, 'pagamentos_consulta', 'GET', '/boletos?' + new URLSearchParams(p)); }
  catch (e) { if (e.status === 404 || /10275|nenhum|n[aã]o encontrad/i.test(e.message)) return []; throw e; }
  return (ddaLista(r) || []).map(b => Object.assign(ddaNorm(b), { sit: Number(situacao || 1) })).filter(b => b.cb && b.valor);
}
async function ddaDiag(env) {
  const hoje = hojeLocal(), out = [];
  for (const sit of [1, 2, 3]) {
    try { const l = await ddaListar(env, somaDias(hoje, -10), somaDias(hoje, 10), sit); out.push({ situacao: sit, ok: true, qtd: l.length, exemplo: l[0] ? { nome: l[0].nome, valor: l[0].valor, venc: l[0].venc } : null }); }
    catch (e) { out.push({ situacao: sit, ok: false, erro: String(e.message).slice(0, 200) }); if (/429|limitou|ativo para pagamento/.test(String(e.message))) break; }   // mesmo erro nas outras: não insiste
  }
  return { ok: true, testes: out };
}

// Painel do dia: DDA (vencidos não pagos dos últimos 10 dias até o dia escolhido) × contas a pagar em aberto do Bling (até o dia)
async function ddaPainel(env, dia, ateP) {
  const hoje = hojeLocal(); dia = soData(dia) || hoje;
  let ate = soData(ateP) || dia; if (ate < dia) ate = dia; if (ate > somaDias(dia, 31)) ate = somaDias(dia, 31);   // período: do dia até "ate" (máx. 31 dias)
  const de = somaDias(dia, -10);
  // API do DDA bloqueada (ex.: 10039 "cliente não está ativo para pagamento") → usa a lista lida dos prints do app Sicoob
  let abertos, agendados = [], liquidados = [], fonte = 'api', apiErro = '';
  const pausaDda = await env.BLING_KV.get('dda:api:pausa', 'json').catch(() => null);
  if (pausaDda && Date.now() < pausaDda.ate) { abertos = null; apiErro = pausaDda.erro || 'API do DDA recusada — nova tentativa em 24h'; }
  else {
    try { abertos = await ddaListar(env, de, ate, 1); }
    catch (e) { abertos = null; apiErro = String(e.message || e).slice(0, 200);
      await env.BLING_KV.put('dda:api:pausa', JSON.stringify({ ate: Date.now() + 86400e3, erro: apiErro }), { expirationTtl: 86400 }).catch(() => {}); }
  }
  if (abertos) {
    agendados = await ddaListar(env, de, somaDias(ate, 5), 2).catch(() => []);
    liquidados = await ddaListar(env, de, ate < hoje ? ate : hoje, 3).catch(() => []);
  } else if (await ddaIbRecente(env)) {
    // DDA lido do Internet Banking pela extensão (consulta do próprio banco, com o login do usuário) — é atualizado a cada leitura
    const ib = await ddaIbRecente(env); fonte = 'ib';
    const L = ib.lista.filter(b => b.venc && b.venc >= de && (b.venc <= ate || b.sit === 2));
    abertos = L.filter(b => b.sit === 1).map(b => Object.assign({}, b, { lidoEm: ib.em }));
    agendados = L.filter(b => b.sit === 2).map(b => Object.assign({}, b, { lidoEm: ib.em }));
    liquidados = L.filter(b => b.sit === 3).map(b => Object.assign({}, b, { lidoEm: ib.em }));
  } else {
    fonte = 'print';
    const man = (await env.BLING_KV.get('dda:manual', 'json')) || [];
    abertos = man.filter(m => m.venc && m.venc >= de && m.venc <= ate).map(m => ({ cb: m.k, linha: m.linha || '', doc: m.doc || '', nome: m.nome || '', valor: r2(m.valor), venc: m.venc, limite: '', emissao: '',
      ndoc: '', situacao: m.pago ? 'Pago (baixado pelo app)' : 'Lido do print', pagoNoBanco: !!m.pago, juros: false, sit: m.pago ? 3 : 1, manual: true, lidoEm: m.em }));
  }
  const dda = abertos.concat(agendados, liquidados).filter(b => b.venc && (b.venc <= ate || b.sit === 2));
  const pagos = {};
  for (const b of dda) { const k = await env.BLING_KV.get('ddapago:' + b.cb, 'json'); if (k) pagos[b.cb] = k; }
  const contasRaw = await pagarListar(env, 'dataVencimento', somaDias(dia, -30), ate, 4);
  const fp = await formas(env);
  const contas = contasRaw.filter(c => [1, 3].includes(Number(c.situacao))).map(c => {
    const f = fp[c.formaPagamento && c.formaPagamento.id] || null;
    return { id: c.id, valor: r2(c.valor), venc: soData(c.vencimento), situacao: Number(c.situacao), contatoId: String((c.contato && c.contato.id) || ''), forma: f ? f.nome : '', historico: c.historico || '' };
  });
  const info = await contatosInfo(env, contas.map(c => c.contatoId), 18);
  contas.forEach(c => { const k = info.cache[c.contatoId] || {}; c.fornecedor = k.n || ('Fornecedor #' + c.contatoId); c.doc = k.d || ''; });
  const raiz = d => String(d || '').slice(0, 8);
  const tokens = s => semAcento(s).replace(/\b(LTDA|ME|EPP|EIRELI|S\/?A|SA|COMERCIO|INDUSTRIA|SERVICOS|DE|DA|DO|E)\b/g, ' ').split(/\W+/).filter(t => t.length >= 4);
  const parecido = (a, b) => { const A = tokens(a), B = new Set(tokens(b)); return A.some(t => B.has(t)); };
  const usadas = new Set(), linhas = [];
  // 1º: mesmo CNPJ (ou mesma empresa) e mesmo valor; 2º: mesmo CNPJ e valor diferente; 3º: nome parecido e mesmo valor
  const ordemDda = dda.slice().sort((a, b) => a.venc.localeCompare(b.venc) || b.valor - a.valor);
  for (const b of ordemDda) {
    const livre = contas.filter(c => !usadas.has(c.id));
    const docOk = c => b.doc && c.doc && (b.doc === c.doc || (b.doc.length === 14 && raiz(b.doc) === raiz(c.doc)));
    const igual = c => Math.abs(c.valor - b.valor) <= 0.01;
    let c = livre.filter(c => docOk(c) && igual(c)).sort((x, y) => Math.abs(Date.parse(x.venc) - Date.parse(b.venc)) - Math.abs(Date.parse(y.venc) - Date.parse(b.venc)))[0], st = 'ok';
    if (!c) { c = livre.filter(c => !b.doc && parecido(b.nome, c.fornecedor) && igual(c))[0] || livre.filter(c => !c.doc && parecido(b.nome, c.fornecedor) && igual(c))[0]; st = c ? 'provavel' : st; }
    if (!c) { c = livre.filter(docOk).sort((x, y) => Math.abs(x.valor - b.valor) - Math.abs(y.valor - b.valor))[0]; st = c ? 'divergente' : 'sem_bling'; }
    if (c) usadas.add(c.id);
    // agendado/liquidado no banco (pelo app do Sicoob ou por aqui): não paga de novo; se tiver conta no Bling em aberto, sugere só a baixa
    const pagoBanco = b.sit === 2 || b.sit === 3;
    const pg = pagos[b.cb] || (pagoBanco ? { situacao: b.sit === 2 ? 'Agendado no banco' : 'Pago no banco', data: b.venc, banco: true } : null);
    linhas.push({ st: pg ? 'pago' : st, dda: b, conta: c || null, pago: pg, dif: c ? r2(b.valor - c.valor) : 0 });
  }
  contas.filter(c => !usadas.has(c.id)).sort((a, b) => a.venc.localeCompare(b.venc)).forEach(c => linhas.push({ st: 'sem_dda', dda: null, conta: c }));
  const pend = (await env.BLING_KV.get('dda:pendentes', 'json')) || [];
  return { ok: true, dia, ate, hoje, fonte, apiErro, linhas, pendentes: pend.filter(p => !p.resolvido).slice(-50).reverse(), faltamNomes: info.faltam,
    pagarLigado: env.DDA_PAGAR === 'sim' && !!env.DDA_PIN, limiteDia: Number(env.DDA_LIMITE_DIA || 30000),
    pagoHoje: Number(((await env.BLING_KV.get('dda:dia:' + hoje, 'json')) || {}).total || 0) };
}

// DDA lido do Internet Banking (extensão chama a mesma consulta GET que a tela "Consulta de boletos a pagar" usa).
// KV dda:ib = { em, por, de, ate, lista:[ddaNorm] } — substituído inteiro a cada leitura (sempre o retrato mais novo do banco).
async function ddaIbRecente(env) {
  const ib = await env.BLING_KV.get('dda:ib', 'json').catch(() => null);
  return ib && ib.lista && Date.now() - ib.em < 3 * 86400e3 ? ib : null;
}
async function ddaIbSalvar(env, b) {
  const raw = Array.isArray(b.boletos) ? b.boletos.slice(0, 500) : null;
  if (!raw) return { ok: false, erro: 'Nenhum boleto recebido.' };
  const lista = raw.map(x => {
    const desc = String(x.descTipoSituacaoBoleto || ''), cod = Number(x.codTipoSituacaoBoleto || 0);
    const sit = /liquid|pag|baix/i.test(desc) ? 3 : (/agend/i.test(desc) || cod === 99 || cod === 2) ? 2 : 1;
    return { cb: String(x.numCodigoBarras || '').replace(/\D/g, ''), linha: '', doc: dig(x.numCpfCnpjBeneficiario), nome: String(x.nomeBeneficiario || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      valor: r2(numBR(x.valorBoleto)), venc: soData(String(x.dataVencimentoBoleto || '').slice(0, 10)), limite: '', emissao: '', ndoc: String(x.numDocumento || '').trim().slice(0, 40),
      situacao: desc || 'Em Aberto', pagoNoBanco: sit === 3, juros: false, sit, ib: true };
  }).filter(x => x.cb && x.valor && x.venc);
  const reg = { em: Date.now(), por: String(b.usuario || '').slice(0, 60), de: soData(b.de) || '', ate: soData(b.ate) || '', lista };
  await env.BLING_KV.put('dda:ib', JSON.stringify(reg), { expirationTtl: 15 * 86400 });
  try {
    const hist = (await env.BLING_KV.get('dda:ib:hist', 'json')) || {}, lim = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    for (const b of lista) hist[b.cb] = { doc: b.doc, nome: b.nome, valor: b.valor, venc: b.venc, cb: b.cb };
    for (const k of Object.keys(hist)) if (!hist[k].venc || hist[k].venc < lim) delete hist[k];
    await env.BLING_KV.put('dda:ib:hist', JSON.stringify(hist), { expirationTtl: 70 * 86400 });
  } catch (e) {}
  const tot = r2(lista.filter(x => x.sit === 1).reduce((s, x) => s + x.valor, 0));
  return { ok: true, qtd: lista.length, abertos: lista.filter(x => x.sit === 1).length, agendados: lista.filter(x => x.sit === 2).length, totalAberto: tot, de: reg.de, ate: reg.ate, em: reg.em };
}

// Lista do DDA lida dos prints do app Sicoob (enquanto a API do DDA está bloqueada). KV dda:manual = [{k,nome,doc,valor,venc,linha,em,por,pago}]
// POST /dda/manual {itens:[{nome,doc,valor,venc,linha}], usuario} junta (sem duplicar: mesmo nome+valor+vencimento); {pago:k} marca pago; {remover:k} apaga
async function ddaManualSalvar(env, b) {
  let L = (await env.BLING_KV.get('dda:manual', 'json')) || [];
  const hoje = hojeLocal();
  if (b.pago) L.forEach(m => { if (m.k === b.pago) m.pago = hoje; });
  if (b.remover) L = L.filter(m => m.k !== b.remover);
  let novos = 0;
  for (const it of (b.itens || []).slice(0, 80)) {
    const valor = r2(numBR(it.valor)), venc = soData(it.venc), nome = String(it.nome || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!valor || !venc || !nome) continue;
    const k = 'm' + (await sha256hex(semAcento(nome).replace(/\W/g, '') + '|' + valor.toFixed(2) + '|' + venc)).slice(0, 16);
    const ja = L.find(m => m.k === k);
    if (ja) { if (dig(it.doc) && !ja.doc) ja.doc = dig(it.doc); if (it.linha && !ja.linha) ja.linha = String(it.linha); continue; }
    L.push({ k, nome, doc: dig(it.doc), valor, venc, linha: String(it.linha || '').slice(0, 60), em: Date.now(), por: String(b.usuario || '').slice(0, 60) }); novos++;
  }
  L = L.filter(m => m.venc >= somaDias(hoje, -60)).slice(-400);
  await env.BLING_KV.put('dda:manual', JSON.stringify(L));
  return { ok: true, novos, total: L.length };
}

async function ddaChave(cb, tentativa, conta) {
  const h = await sha256hex(cb + ':' + tentativa);
  const v = ((parseInt(h[16], 16) & 3) | 8).toString(16);
  return SICOOB_COOP + '-' + Number(conta) + '-' + h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-' + v + h.slice(17, 20) + '-' + h.slice(20, 32);
}
// chave para pagar este boleto, ou o pagamento já feito com ela (resposta perdida não vira pagamento em dobro)
async function ddaAcharChave(env, cb, conta) {
  for (let t = 0; t < 10; t++) {
    const k = await ddaChave(cb, t, conta);
    let ant;
    try { ant = await sicoobPag(env, 'pagamentos_consulta', 'GET', '/boletos/pagamentos/' + k + '/idempotency/comprovantes?numeroConta=' + Number(conta)); }
    catch (e) { if (/10275/.test(e.message) || e.status === 404) return { k }; throw e; }
    if (!ant) return { k };
    if (!['Cancelado', 'Rejeitado'].includes(ant.situacaoPagamento)) return { anterior: ant };
  }
  throw new Error('Este boleto já tem pagamentos demais cancelados/rejeitados.');
}

// POST /dda/pagar {cb, valor, contaId?, pin, usuario, avulso?}
async function ddaPagar(env, b) {
  if (env.DDA_PAGAR !== 'sim' || !env.DDA_PIN) return { ok: false, erro: 'Pagamento pelo app ainda desligado. No Cloudflare: variável DDA_PAGAR = sim e segredo DDA_PIN (o seu PIN).' };
  const tentKey = 'dda:pin:erros:' + hojeLocal(); const tent = Number(await env.BLING_KV.get(tentKey) || 0);
  if (tent >= 5) return { ok: false, erro: 'PIN errado 5 vezes hoje: pagamento bloqueado até amanhã.' };
  if ((await sha256hex(String(b.pin || ''))) !== (await sha256hex(String(env.DDA_PIN)))) { await env.BLING_KV.put(tentKey, String(tent + 1), { expirationTtl: 86400 }); return { ok: false, erro: 'PIN errado.', pin: true }; }
  const cb = dig(b.cb); if (cb.length !== 44) return { ok: false, erro: 'Código de barras inválido.' };
  const ja = await env.BLING_KV.get('ddapago:' + cb, 'json'); if (ja) return { ok: false, erro: 'Este boleto já foi pago pelo app em ' + brData(ja.data) + '.' };
  const trava = 'dda:trava:' + cb; if (await env.BLING_KV.get(trava)) return { ok: false, erro: 'Este boleto já está sendo pago.' };
  await env.BLING_KV.put(trava, '1', { expirationTtl: 120 });
  try {
    const hoje = hojeLocal(), conta = await contaSicoob(env);
    // 1) só boleto que está no DDA da JDFER
    const lista = await ddaListar(env, somaDias(hoje, -30), somaDias(hoje, 60), 1);
    const doDda = lista.find(x => x.cb === cb);
    if (!doDda) return { ok: false, erro: 'Esse boleto não está no DDA da JDFER: por segurança o app só paga boletos do DDA.' };
    // 2) consulta para pagar (valor do dia, juros/desconto, beneficiário)
    const q = await sicoobPag(env, 'pagamentos_consulta', 'GET', '/boletos/' + cb + '?numeroConta=' + Number(conta) + '&dataPagamento=' + hoje);
    if (q.bloquearPagamento === true) return { ok: false, erro: 'O Sicoob bloqueou o pagamento deste boleto.' };
    const valorPagar = r2(numBR(q.valorPagamento != null ? q.valorPagamento : q.valorBoleto));
    if (Math.abs(valorPagar - Number(b.valor || 0)) > 0.01) return { ok: false, erro: 'O valor a pagar hoje é ' + valorPagar.toFixed(2).replace('.', ',') + ' (com juros/desconto), diferente do que estava na tela. Confira e tente de novo.', valorNovo: valorPagar };
    // 3) limite do dia
    const limite = Number(env.DDA_LIMITE_DIA || 30000), kd = 'dda:dia:' + hoje, dd = (await env.BLING_KV.get(kd, 'json')) || { total: 0, qtd: 0 };
    if (dd.total + valorPagar > limite) return { ok: false, erro: 'Passaria do limite diário de pagamentos pelo app (R$ ' + limite.toFixed(2).replace('.', ',') + '). Já pago hoje: R$ ' + dd.total.toFixed(2).replace('.', ',') + '.' };
    // 4) chave (não paga duas vezes) e PAGAMENTO
    const kk = await ddaAcharChave(env, cb, conta);
    let pg = kk.anterior;
    if (!pg) {
      pg = await sicoobPag(env, 'pagamentos_inclusao', 'POST', '/boletos/pagamentos/' + cb, {
        identificadorConsulta: q.identificadorConsulta, valorBoleto: r2(numBR(q.valorBoleto)), valorDescontoAbatimento: r2(numBR(q.valorAbatimentoDesconto)),
        valorMultaMora: r2(numBR(q.valorMultaMora)), aceitaValorDivergente: false, numeroCpfCnpjPortador: ECONF_CNPJ, nomePortador: DDA_RAZAO,
        amount: valorPagar, date: soData(q.dataPagamento) || hoje,
        debtorAccount: { issuer: SICOOB_COOP, number: Number(conta), accountType: 0, personType: 1 },
      }, { 'x-idempotency-key': kk.k });
    }
    const sit = String((pg && pg.situacaoPagamento) || '');
    if (!['Efetivado', 'Agendado'].includes(sit)) return { ok: false, erro: 'O Sicoob não confirmou o pagamento (situação: ' + (sit || '?') + '). Confira no app do banco antes de tentar de novo.' };
    const dataPg = soData(pg.dataPagamento) || hoje;
    const reg = { data: dataPg, valor: valorPagar, situacao: sit, id: pg.idPagamento, por: String(b.usuario || '').slice(0, 60), em: Date.now(), nome: doDda.nome, doc: doDda.doc, contaId: b.contaId || null };
    await env.BLING_KV.put('ddapago:' + cb, JSON.stringify(reg), { expirationTtl: 400 * 86400 });
    dd.total = r2(dd.total + valorPagar); dd.qtd++; await env.BLING_KV.put(kd, JSON.stringify(dd), { expirationTtl: 3 * 86400 });
    await logAcao(env, { origem: 'dda', acao: 'dda_pago', cb, valor: valorPagar, situacao: sit, fornecedor: doDda.nome, por: reg.por });
    // 5) baixa no Bling (ou pendência de lançamento)
    let baixa = null;
    if (b.contaId) {
      baixa = await baixarContaPagar(env, b.contaId, valorPagar, dataPg, 'DDA Sicoob pago pelo app (' + sit + ') - ' + doDda.nome, Math.max(0, r2(valorPagar - Number(b.valorConta || valorPagar)))).catch(e => 'ERRO: ' + (e.message || e));
    } else {
      const pend = (await env.BLING_KV.get('dda:pendentes', 'json')) || [];
      pend.push({ cb, nome: doDda.nome, doc: doDda.doc, valor: valorPagar, venc: doDda.venc, data: dataPg, ndoc: doDda.ndoc, por: reg.por, em: Date.now() });
      await env.BLING_KV.put('dda:pendentes', JSON.stringify(pend.slice(-200)));
    }
    return { ok: true, situacao: sit, data: dataPg, valor: valorPagar, baixa, pendente: !b.contaId };
  } finally { await env.BLING_KV.delete(trava); }
}
async function ddaPendenteResolver(env, b) {
  const pend = (await env.BLING_KV.get('dda:pendentes', 'json')) || [];
  const p = pend.find(x => x.cb === dig(b.cb)); if (!p) return { ok: false, erro: 'Pendência não encontrada.' };
  p.resolvido = { por: String(b.usuario || '').slice(0, 60), em: Date.now(), contaId: b.contaId || null };
  await env.BLING_KV.put('dda:pendentes', JSON.stringify(pend));
  return { ok: true };
}


// ======================================================================================================
// ---------------- Cruzamento do dia: entradas do extrato Sicoob × recebimentos no Contas a Receber do Bling ----------------
// Um lado: cada crédito do extrato Sicoob do dia (PIX recebido, boleto Sicoob liquidado, cartão, transferências).
// Outro lado: cada conta a receber do Bling recebida nesse dia na conta financeira Sicoob.
// Liga um ao outro por valor (ou valor + juros) e CPF/CNPJ; pagamento adiantado ou atrasado é normal (o vencimento não precisa bater).
// O que entrou no Sicoob e não tem baixa no Bling: procura a conta em aberto e sugere a baixa (o Raul confirma).
// O que foi baixado no Bling (conta Sicoob) e não aparece no extrato: aparece para corrigir.
const CONTA_SICOOB_BLING = 14890739452;
const RECDIA_VER = 12;   // muda quando a regra do cruzamento muda: os dias guardados são refeitos
function tipoCredito(desc, doc) {
  const d = semAcento(desc);
  if (doc && doc === ECONF_CNPJ) return 'transf';
  if (/RESGATE|APLICACAO|APLIC\.|ENTRE CONTAS|MESMA TIT|CONTA PROPRIA|POUPANCA|ESTORNO|DEVOL|CANCEL/.test(d)) return 'transf';
  if (/CIELO|STONE|\bREDE\b|GETNET|SIPAG|CARTAO|CARTOES|\bVISA\b|MASTERCARD|\bELO\b|PAGSEGURO|MERCADO ?PAGO|SUMUP|SAFRAPAY|ANTECIP/.test(d)) return 'cartao';
  if (/\bPIX\b|PIX\./.test(d)) return 'pix';
  if (/COBRAN|LIQ|BOLETO|\bTIT\b|TITULO|COMPE|CNAB/.test(d)) return 'boleto';
  if (/\bTED\b|\bDOC\b|TRANSF|DEPOSITO|DEP\./.test(d)) return 'ted';
  return 'outro';
}
async function lerCreditos(env, de, ate) {
  const out = [];
  let cur = de;
  while (cur <= ate) {
    const [a, m] = cur.split('-');
    const fimMes = new Date(Date.UTC(+a, +m, 0)).toISOString().slice(0, 10);
    const fim = fimMes < ate ? fimMes : ate;
    // sem agrupar: cada boleto liquidado / PIX aparece numa linha
    let lista = await sicoobExtrato(env, +m, +a, +cur.slice(8), +fim.slice(8), true).catch(() => null);
    if (!lista) lista = await sicoobExtrato(env, +m, +a, +cur.slice(8), +fim.slice(8));
    const vistos = {};
    for (const t of lista) {
      const ehDeb = /DEB/i.test(String(t.tipo || '')) || Number(String(t.valor).replace(',', '.')) < 0;
      if (ehDeb) continue;
      const x = { data: soData(t.data || t.dataLote), valor: r2(numBR(t.valor)), desc: String(t.descricao || '').trim(), compl: String(t.descInfComplementar || '').trim(),
        doc: dig(t.cpfCnpj), ndoc: String(t.numeroDocumento || '').trim() };
      if (!x.data || x.data < de || x.data > ate || !x.valor) continue;
      if (/SALDO/i.test(x.desc)) continue;
      const base = [x.data, x.valor, x.desc, x.ndoc, x.compl].join('|'); x.seq = vistos[base] = (vistos[base] || 0) + 1;
      x.chave = (await sha256hex(base + '|' + x.seq)).slice(0, 20);
      if (!x.doc) {
        const docs = (x.compl.match(/\d{2}\.?\d{3}\.?\d{3}[\s\/]?\d{4}-?\d{2}|\d{3}\.?\d{3}\.?\d{3}-?\d{2}/g) || []).map(dig).filter(d => (d.length === 14 || d.length === 11) && d !== ECONF_CNPJ);
        if (docs.length) x.doc = docs[0];
      }
      // nome de quem pagou: pula "Recebimento Pix", "Transferência Pix", CPF mascarado etc.
      const partes = x.compl.split('|').map(z => z.replace(/^@/, '').replace(/^(REM\.?|DE|PAGADOR|FAV\.?)\s*:?\s*/i, '').trim())
        .filter(z => z && !/^[\d.*\/\s-]+$/.test(z) && !/^(recebimento|transfer[eê]ncia|pagamento|pix|cr[eé]dito)\b/i.test(z));
      x.nome = (partes[0] || '').slice(0, 80);
      x.tipo = tipoCredito(x.desc + ' ' + x.compl, x.doc);
      out.push(x);
    }
    cur = somaDias(fimMes, 1);
  }
  return out;
}
async function receberBlingDia(env, dia) {
  const l = await paginas(env, '/contas/receber?situacoes[]=2&situacoes[]=3&tipoFiltroData=R&dataInicial=' + dia + '&dataFinal=' + dia, 4);
  return l.map(c => ({ id: c.id, valor: r2(c.valor), venc: soData(c.vencimento), situacao: Number(c.situacao), cliente: (c.contato && c.contato.nome) || '',
    doc: dig(c.contato && c.contato.numeroDocumento), numero: String((c.origem && c.origem.numero) || ''), origemTipo: (c.origem && c.origem.tipoOrigem) || '',
    formaId: (c.formaPagamento && c.formaPagamento.id) || 0, forma: Number(c.formaPagamento && c.formaPagamento.codigoFiscal) || 0,
    portador: (c.contaContabil && c.contaContabil.id) || 0, portadorNome: (c.contaContabil && c.contaContabil.descricao) || '' }));
}
const NOME_COMUM = new Set(['LTDA', 'EIRELI', 'EPP', 'ME', 'MEI', 'SA', 'S/A', 'DE', 'DA', 'DO', 'DOS', 'DAS', 'E', 'EM', 'ENGENHARIA', 'CONSTRUTORA', 'CONSTRUCOES', 'CONSTRUCAO', 'SERVICOS', 'COMERCIO', 'EMPRESARIAL',
  'INCORPORACOES', 'INCORPORADORA', 'INSTALACOES', 'CONSULTORIA', 'EMPREENDIMENTOS', 'PARTICIPACOES', 'INDUSTRIA', 'ARQUITETURA', 'TECNICA', 'SOLUCOES', 'GRUPO', 'CIA', 'UNIPESSOAL', 'NEGOCIOS', 'MATERIAIS']);
function tokensNome(n) { return [...new Set(semAcento(n).replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(t => t.length >= 3 && !NOME_COMUM.has(t)))]; }
function nomesComuns(a, b) { const tb = new Set(tokensNome(b)); return tokensNome(a).filter(t => tb.has(t)).length; }
function chaveNome(n) { return tokensNome(n).join(' ').slice(0, 80); }
const mesmoDoc = (a, b) => !!(a && b && (a === b || (a.length === 14 && b.length === 14 && a.slice(0, 8) === b.slice(0, 8))));

async function receberDia(env, dia, forcar) {
  dia = soData(dia) || hojeLocal();
  if (dia > hojeLocal()) return { ok: false, erro: 'Dia no futuro.' };
  const ck = 'recdia:' + dia;
  if (!forcar) { const c = await env.BLING_KV.get(ck, 'json'); if (c && c.ver === RECDIA_VER && (dia < somaDias(hojeLocal(), -2) || Date.now() - c.ts < 10 * 60e3)) return Object.assign({ ok: true, cache: true }, c); }
  const [creditos, blingTodos] = await Promise.all([lerCreditos(env, dia, dia), receberBlingDia(env, dia)]);
  // Bling Conta tem baixa própria: fica fora do cruzamento (só aparece no resumo)
  // cartão (crédito/débito) fica à parte até a regra do cartão; Bling Conta entra no cruzamento (pode ter sido paga por PIX no Sicoob) e, se não casar, vai para a lista dela
  const ehCartao = c => c.forma === 3 || c.forma === 4;
  let blingConta = [];
  const bling = blingTodos.filter(c => !ehCartao(c) && (ehBlingConta(c) || !c.portador || Number(c.portador) === CONTA_SICOOB_BLING));
  const outrasContas = blingTodos.filter(c => !ehBlingConta(c) && (ehCartao(c) || (c.portador && Number(c.portador) !== CONTA_SICOOB_BLING)));
  // baixas automáticas feitas pelo app neste dia (data da baixa = dia)
  const log = (await env.BLING_KV.get('acoes', 'json')) || [];
  const autos = log.filter(a => a.modo === 'real' && ['baixa', 'contas_pedido'].includes(a.acao) && a.data === dia && /^ok/.test(String(a.resultado || '')));
  const autoContas = new Set(autos.map(a => String(a.contaId || '')).filter(Boolean));

  // crédito de cobrança do extrato = soma dos boletos Sicoob do dia: troca pela lista de boletos (arquivo de movimentação)
  const liqs = (await env.BLING_KV.get('bolliq:' + dia, 'json')) || [];
  const usadosL = new Set();
  const expandidos = [];
  for (const x of creditos) {
    if (x.tipo !== 'boleto' || !liqs.length) { expandidos.push(x); continue; }
    const livres = liqs.filter(l => !usadosL.has(l.nn));
    let filhos = livres.filter(l => Math.abs(l.pago - x.valor) <= 0.01).slice(0, 1);
    if (!filhos.length && Math.abs(r2(livres.reduce((t, l) => t + l.pago, 0)) - x.valor) <= 0.01) filhos = livres;
    if (!filhos.length) { x.liqAviso = 'O valor não bate com os boletos lidos do Sicoob para este dia.'; expandidos.push(x); continue; }
    filhos.forEach((l, i) => { usadosL.add(l.nn); expandidos.push({ chave: x.chave + '-' + i, data: x.data, valor: l.pago, desc: 'Boleto Sicoob nº ' + l.nn + (l.seu ? ' · seu nº ' + l.seu : ''),
      compl: (filhos.length > 1 ? 'parte do crédito de cobrança de R$ ' + x.valor.toFixed(2).replace('.', ',') + ' · ' : '') + 'pago em ' + brData(l.liq) + (l.venc ? ' · venc. ' + brData(l.venc) : ''),
      doc: l.doc, nome: l.nome, tipo: 'boleto', bol: l }); });
  }
  creditos.length = 0; creditos.push(...expandidos);
  const S = creditos.filter(x => x.tipo !== 'transf');
  const transf = creditos.filter(x => x.tipo === 'transf');
  const usadosB = new Set(), pares = [];
  const ligar = (x, cs, como) => { cs.forEach(c => usadosB.add(String(c.id))); x.par = cs.map(c => c.id); x.como = como;
    const soma = r2(cs.reduce((t, c) => t + c.valor, 0)); x.juros = r2(Math.max(0, x.valor - soma)); x.desconto = r2(Math.max(0, soma - x.valor));
    x.auto = cs.some(c => autoContas.has(String(c.id))); pares.push(x); };
  const livresB = () => bling.filter(c => !usadosB.has(String(c.id)));
  // pagamento parcial de cliente com acordo, já abatido pelo app: fica cruzado (não baixa de novo)
  const acFeitos = (await env.BLING_KV.get('recacfeitos', 'json')) || {};
  for (const x of S) {
    const f = acFeitos[x.chave]; if (!f || !Array.isArray(f.partes) || !f.partes.length) continue;
    f.partes.forEach(p => usadosB.add(String(p.contaId)));
    x.par = f.partes.map(p => p.contaId); x.auto = !!f.auto; x.juros = 0; x.desconto = 0; x.acordo = true;
    x.como = 'pagamento parcial (cliente que paga aos poucos) — abatido em ' + f.partes.map(p => crzRefSrv(p) + ' R$ ' + p.valor.toFixed(2).replace('.', ',')).join(' + ');
    x.blingInfo = { id: f.partes[0].contaId, cliente: f.cliente || '', numero: f.partes[0].numero || '', origemTipo: f.partes[0].origemTipo || '', valor: x.valor, venc: f.partes[0].venc };
    pares.push(x);
  }
  // 0) boleto Sicoob: mesma conta (lida no arquivo) ou mesma NF/parcela + valor do título
  const nfDe = seu => { const m = String(seu || '').match(/^\s*0*(\d{1,9})\s*(?:[\/-]\s*0*(\d{1,3}))?/); return m ? String(Number(m[1])) : ''; };
  for (const x of S.filter(x => x.bol && !x.par)) {
    const l = x.bol;
    const c = livresB().find(c => String(c.id) === String(l.contaId)) || livresB().find(c => nfDe(l.seu) && String(Number(c.numero)) === nfDe(l.seu) && Math.abs(c.valor - l.titulo) <= 0.01);
    if (c) { ligar(x, [c], 'boleto Sicoob da NF ' + (c.numero || nfDe(l.seu)) + ' (arquivo do Sicoob)'); x.juros = r2(l.juros + l.multa); x.desconto = r2(l.desconto); }
  }
  // 1) mesmo valor + mesmo CPF/CNPJ  2) valor + juros (até 15%) com mesmo CPF/CNPJ  3) mesmo valor, único no dia
  for (const x of S.filter(x => !x.par)) { const c = livresB().find(c => Math.abs(c.valor - x.valor) <= 0.01 && mesmoDoc(x.doc, c.doc)); if (c) ligar(x, [c], 'mesmo valor e CPF/CNPJ'); }
  for (const x of S.filter(x => !x.par)) { const c = livresB().find(c => mesmoDoc(x.doc, c.doc) && x.valor > c.valor && x.valor - c.valor <= c.valor * 0.15); if (c) ligar(x, [c], 'valor + juros/multa, mesmo CPF/CNPJ'); }
  for (const x of S.filter(x => !x.par)) {
    const cs = livresB().filter(c => Math.abs(c.valor - x.valor) <= 0.01);
    const outrosS = S.filter(y => !y.par && y !== x && Math.abs(y.valor - x.valor) <= 0.01);
    if (cs.length === 1 && !outrosS.length) ligar(x, cs, 'mesmo valor (único no dia)');
  }
  // 4) um crédito pagando várias parcelas do mesmo cliente (soma)
  for (const x of S.filter(x => !x.par && x.doc)) {
    const cs = livresB().filter(c => mesmoDoc(x.doc, c.doc));
    if (cs.length > 1 && Math.abs(r2(cs.reduce((t, c) => t + c.valor, 0)) - x.valor) <= 0.01) ligar(x, cs, 'soma de ' + cs.length + ' parcelas do mesmo cliente');
  }
  // 5) crédito de cobrança agrupado (vários boletos numa linha): soma dos recebimentos de boleto do dia
  for (const x of S.filter(x => !x.par && x.tipo === 'boleto')) {
    const cs = livresB().filter(c => c.forma === 15);
    if (cs.length > 1 && Math.abs(r2(cs.reduce((t, c) => t + c.valor, 0)) - x.valor) <= 0.01) { ligar(x, cs, 'crédito de cobrança agrupado = soma de ' + cs.length + ' boletos'); continue; }
    // nem todos os boletos baixados no dia estão nesse crédito: procura o grupo de boletos cuja soma bate exatamente
    const sub = somaExata(cs, x.valor);
    if (sub && sub.length > 1) ligar(x, sub, 'crédito de cobrança agrupado = soma de ' + sub.length + ' boletos Sicoob baixados no Bling neste dia');
  }
  // 6) diferença de centavos (até R$ 1,00) com o mesmo cliente no mesmo dia: é o mesmo pagamento
  for (const x of S.filter(x => !x.par && x.tipo !== 'boleto')) {
    const c = livresB().find(c => Math.abs(c.valor - x.valor) <= 1.0 && (mesmoDoc(x.doc, c.doc) || nomesComuns(x.nome, c.cliente) >= 1));
    if (c) ligar(x, [c], 'mesmo cliente, diferença de R$ ' + Math.abs(r2(c.valor - x.valor)).toFixed(2).replace('.', ',') + ' (centavos)');
  }
  // o que sobrou do Sicoob: procura a conta em aberto no Bling (pode ter sido paga adiantada ou atrasada)
  const sobraS = S.filter(x => !x.par);
  let abertas = [];
  // conta de boleto Bling Conta só fica de fora para crédito de boleto; se o cliente pagou por PIX no Sicoob, ela entra (mesmo CNPJ e valor)
  if (sobraS.length) abertas = await contasAbertasJanela(env).catch(() => []);
  const reservadas = new Set();
  const abertasSicoob = abertas.filter(c => !ehBlingConta(c));
  // boleto do arquivo cuja conta já não está em aberto: foi baixado no Bling em outra data (à mão) — conta como cruzado
  if (sobraS.some(x => x.bol && x.bol.contaId) && abertas.length) {
    const abertasIds = new Set(abertas.map(c => String(c.id)));
    for (const x of sobraS.filter(x => x.bol && x.bol.contaId && !abertasIds.has(String(x.bol.contaId)))) {
      x.par = [x.bol.contaId]; x.como = 'boleto Sicoob da NF ' + (x.bol.numero || nfDe(x.bol.seu)) + ' — baixado no Bling em outra data';
      x.outraData = true; x.blingInfo = { id: x.bol.contaId, cliente: x.bol.nome || x.nome || '', numero: x.bol.numero || nfDe(x.bol.seu), origemTipo: 'notafiscal', valor: x.bol.titulo, venc: x.bol.venc };
      x.juros = r2((x.bol.juros || 0) + (x.bol.multa || 0));
    }
  }
  for (const x of sobraS.filter(x => x.bol)) {
    const l = x.bol, nf = nfDe(l.seu);
    const c = abertasSicoob.find(c => String(c.id) === String(l.contaId)) || abertasSicoob.find(c => nf && String(Number(c.numero)) === nf && Math.abs(c.valor - l.titulo) <= 0.01);
    if (!c) continue;
    reservadas.add(String(c.id));
    const venc = l.venc || c.venc, atraso = diasAtraso(l.liq, venc);
    x.baixar = { contaId: c.id, valor: Math.min(c.valor, r2(l.pago - l.juros - l.multa + l.desconto)), juros: r2(l.juros + l.multa), desconto: r2(l.desconto), data: dia, venc, atraso, cliente: c.cliente, numero: c.numero, origemTipo: c.origemTipo,
      forte: true, motivo: 'boleto Sicoob nº ' + l.nn + ' da NF ' + c.numero + ' (arquivo do Sicoob)' + (l.juros + l.multa ? ' · juros R$ ' + l.juros.toFixed(2).replace('.', ',') + ' + multa R$ ' + l.multa.toFixed(2).replace('.', ',') : '') };
  }
  // cliente que paga aos poucos (acordo): quem pagou foi ligado por você a um cliente — abate na conta mais antiga em aberto dele
  const acordos = sobraS.some(x => !x.baixar) ? ((await env.BLING_KV.get('recacordos', 'json')) || {}) : {};
  for (const x of sobraS.filter(x => !x.baixar && !x.outraData && x.tipo !== 'boleto' && x.tipo !== 'cartao')) {
    const a = acordoDe(acordos, x); if (!a) continue;
    const contas = await contasDoCliente(env, a.contatoId).catch(() => []);
    let resto = x.valor; const partes = [];
    for (const c of contas) {
      if (resto <= 0.009 || partes.length >= 6) break;
      if (reservadas.has(String(c.id))) continue;
      const v = r2(Math.min(resto, c.saldo)); if (v <= 0) continue;
      partes.push({ contaId: c.id, valor: v, saldo: c.saldo, venc: c.venc, numero: c.numero, origemTipo: c.origemTipo, quita: Math.abs(v - c.saldo) <= 0.009 });
      reservadas.add(String(c.id)); resto = r2(resto - v);
    }
    if (!partes.length) { x.acordoAviso = 'Cliente com acordo (' + a.cliente + '), mas não achei conta em aberto dele no Bling.'; continue; }
    const p0 = partes[0];
    x.baixar = { acordo: true, partes, contatoId: a.contatoId, docCliente: a.doc || '', contaId: p0.contaId, valor: p0.valor, juros: 0, desconto: 0, data: dia, venc: p0.venc, atraso: diasAtraso(dia, p0.venc), cliente: a.cliente, numero: p0.numero, origemTipo: p0.origemTipo,
      forte: false,   // valor diferente da conta: só com a sua confirmação
      motivo: 'cliente que paga aos poucos: abate na conta mais antiga em aberto (' + partes.map(p => crzRefSrv(p) + ' venc. ' + brData(p.venc) + ': R$ ' + p.valor.toFixed(2).replace('.', ',') + (p.quita ? ' quita' : ' de saldo R$ ' + p.saldo.toFixed(2).replace('.', ','))).join('; ') + ')' +
        (resto > 0.009 ? ' · sobram R$ ' + resto.toFixed(2).replace('.', ',') + ' sem conta' : '') };
  }
  const apelidos = sobraS.length ? ((await env.BLING_KV.get('recapelidos', 'json')) || {}) : {};
  for (const x of sobraS.filter(x => !x.baixar)) {
    const ap = x.nome ? apelidos[chaveNome(x.nome)] : null;   // quem pagou já foi ligado a este cliente antes (confirmado por você)
    const cand = abertas.filter(c => !reservadas.has(String(c.id)) && (!ehBlingConta(c) || (x.tipo !== 'boleto' && mesmoDoc(x.doc, c.doc)))).map(c => {
      const exato = Math.abs(c.valor - x.valor) <= 0.01, doc = mesmoDoc(x.doc, c.doc) || !!(ap && mesmoDoc(ap, c.doc)), nomes = nomesComuns(x.nome, c.cliente);
      const juros = x.valor > c.valor && x.valor - c.valor <= c.valor * 0.15;
      const descP = !exato && !juros && (doc || nomes >= 2) ? descontoRedondo(x.valor, c.valor) : 0;
      if (!exato && !(juros && (doc || nomes >= 2)) && !descP) return null;
      const dias = c.venc ? Math.round((Date.parse(x.data) - Date.parse(c.venc)) / 864e5) : 0;
      return { c, p: (exato ? 50 : descP ? 25 : 20) + (doc ? 40 : nomes >= 2 ? 35 : nomes ? 10 : 0) - Math.min(30, Math.abs(dias)), doc, nomes, exato, dias, descP, ap: !!(ap && mesmoDoc(ap, c.doc)) };
    }).filter(Boolean).sort((a, b) => b.p - a.p);
    x.sugestoes = cand.slice(0, 5).map(o => ({ docCliente: o.c.doc, nomes: o.nomes, contaId: o.c.id, valor: o.c.valor, venc: o.c.venc, cliente: o.c.cliente, numero: o.c.numero, origemTipo: o.c.origemTipo, doc: o.doc, dias: o.dias }));
    const m = cand[0];
    if (m && (m.doc || cand.length === 1) && (cand.length === 1 || m.p - cand[1].p >= 15)) {
      reservadas.add(String(m.c.id));
      // juros/multa só valem quando o pagamento veio pelo BOLETO (o arquivo do Sicoob traz o valor certo). PIX com valor diferente da conta nunca baixa sozinho: fica pendente
      const forte = m.exato && (m.doc || m.nomes >= 2) && (cand.length === 1 || m.p - cand[1].p >= 25) && m.dias >= -60 && m.dias <= 120;
      x.baixar = { docOk: !!m.doc, docCliente: m.c.doc, contaId: m.c.id, valor: m.descP ? x.valor : m.c.valor, juros: m.descP ? 0 : r2(Math.max(0, x.valor - m.c.valor)), desconto: 0, data: dia, venc: m.c.venc, atraso: diasAtraso(dia, m.c.venc), cliente: m.c.cliente, numero: m.c.numero, origemTipo: m.c.origemTipo, forte,
        motivo: (m.exato ? 'mesmo valor' : m.descP ? 'pago ' + String(100 - m.descP).replace('.', ',') + '% da conta (retenção de ' + String(m.descP).replace('.', ',') + '%: baixa parcial, R$ ' + r2(m.c.valor - x.valor).toFixed(2).replace('.', ',') + ' fica em aberto)' : (x.tipo !== 'boleto' ? 'PIX com valor diferente da conta (R$ ' + r2(x.valor - m.c.valor).toFixed(2).replace('.', ',') + ' a mais): não baixa sozinho, confira' : 'valor + juros/multa')) + (m.ap ? ' e pagador já ligado a este cliente' : m.doc ? ' e mesmo CPF/CNPJ' : m.nomes >= 2 ? ' e nome do pagador parecido com o do cliente' : m.nomes ? ' (nome do pagador parecido)' : ' (única conta em aberto com esse valor)') };
    }
  }
  // ficou sem conta: pode ser um pedido de venda ainda sem contas lançadas (mesmo valor) — lança as contas do pedido e baixa
  const semConta = sobraS.filter(x => !x.baixar && !x.outraData && x.tipo !== 'cartao' && x.tipo !== 'boleto');
  if (semConta.length) {
    let ab = ABERTOS_MEM; if (!ab) ab = await env.BLING_KV.get('cache:abertos', 'json');
    const peds = ((ab && ab.itens) || []).filter(p => p.tipo === 'pedido' && !(p.contas || []).length && Number(p.aReceber || p.total) > 0);
    const usadosP = new Set();
    for (const x of semConta) {
      const cs = peds.filter(p => !usadosP.has(p.id)).map(p => { const v = Number(p.aReceber || p.total), doc = mesmoDoc(x.doc, dig(p.doc)), nomes = nomesComuns(x.nome, p.cliente);
          const parcs = p.parcelas || [];
          // o cliente pode pagar uma das parcelas do pedido: compara com cada parcela (e com o total)
          const parc = parcs.length > 1 ? parcs.find(q => Math.abs(Number(q.valor) - x.valor) <= 0.01) : null;
          const exato = Math.abs(v - x.valor) <= 0.01 || !!parc, descP = !exato && (doc || nomes >= 2) && parcs.length <= 1 ? descontoRedondo(x.valor, v) : 0;
          return exato || descP ? { p, doc, nomes, descP, v, parc: Math.abs(v - x.valor) > 0.01 && parc ? parc : null } : null; }).filter(Boolean)
        .sort((a, b) => (b.doc - a.doc) || (b.nomes - a.nomes) || (a.descP - b.descP));
      if (!cs.length) continue;
      const m = cs[0], unico = cs.length === 1 || (m.doc && !cs[1].doc) || (m.nomes > cs[1].nomes);
      if (!m.doc && !m.nomes && !unico) continue;
      usadosP.add(m.p.id);
      const venc = (m.parc && m.parc.venc) || (m.p.parcelas && m.p.parcelas[0] && m.p.parcelas[0].venc) || m.p.venc || dia;
      const nP = (m.p.parcelas || []).length, iP = m.parc ? m.p.parcelas.indexOf(m.parc) + 1 : 0;
      x.baixar = { pedidoId: m.p.id, parcela: m.parc ? { venc: m.parc.venc, valor: r2(m.parc.valor) } : null, contaId: 'p' + m.p.id, valor: x.valor, juros: 0, desconto: 0, data: dia, venc, atraso: diasAtraso(dia, venc), cliente: m.p.cliente, docCliente: dig(m.p.doc), numero: m.p.numero, origemTipo: 'venda',
        forte: (m.doc || m.nomes >= 1) && unico,
        motivo: 'pedido de venda ' + m.p.numero + ' (sem conta lançada) ' + (m.parc ? 'parcela ' + iP + ' de ' + nP + ' (R$ ' + r2(m.parc.valor).toFixed(2).replace('.', ',') + ', venc. ' + brData(m.parc.venc) + ')' : m.descP ? 'pago ' + String(100 - m.descP).replace('.', ',') + '% (retenção de ' + String(m.descP).replace('.', ',') + '%: R$ ' + r2(m.v - x.valor).toFixed(2).replace('.', ',') + ' fica em aberto)' : 'com o mesmo valor') +
          (m.doc ? ' e mesmo CPF/CNPJ' : m.nomes ? ' e nome parecido' : ' (único com esse valor)') + (m.parc ? ' — o app lança as contas do pedido e baixa só esta parcela; as outras ficam em aberto' : ' — o app lança as contas do pedido e dá baixa') };
    }
  }
  // ficou sem conta: opções entre as contas em atraso (até 5 anos) — você escolhe de qual cliente é
  const semOp = sobraS.filter(x => !x.baixar && !x.outraData && !(x.sugestoes || []).length && x.tipo !== 'cartao' && x.tipo !== 'boleto');
  if (semOp.length) {
    const grupos = await gruposAtrasados(env).catch(() => []);
    for (const x of semOp) x.atrasos = opcoesAtraso(grupos, x, apelidos).slice(0, 6);
  }
  // boletos Bling Conta que não casaram com entrada do Sicoob: a Bling baixou sozinha (fica na lista dela)
  blingConta = livresB().filter(ehBlingConta);
  blingConta.forEach(c => usadosB.add(String(c.id)));
  // recebido no Bling sem entrada neste dia: procura o boleto Sicoob pago em outro dia (arquivo de cobrança, 25 dias para trás e 5 à frente)
  const semDia = livresB();
  if (semDia.length) {
    const liqs = [];
    for (let i = -25; i <= 5; i++) { const d = somaDias(dia, i); if (d === dia || fimDeSemana(d)) continue; const l = await env.BLING_KV.get('bolliq:' + d, 'json'); if (l) l.forEach(x => liqs.push(x)); }
    for (const c of semDia) {
      const l = liqs.find(x => String(x.contaId) === String(c.id)) || liqs.find(x => nfDe(x.seu) && nfDe(x.seu) === String(Number(c.numero)) && Math.abs(x.titulo - c.valor) <= 0.01);
      if (l) { usadosB.add(String(c.id)); c.outroDia = l.credito; c.nota = 'boleto Sicoob nº ' + l.nn + ' pago em ' + brData(l.liq) + ' (entrada no banco em ' + brData(l.credito) + ')'; }
    }
  }
  const sobraB = livresB();
  const resumo = {
    entradas: S.length, valorEntradas: r2(S.reduce((t, x) => t + x.valor, 0)),
    recebidosBling: bling.length - blingConta.length, valorBling: r2(bling.filter(c => !blingConta.includes(c)).reduce((t, c) => t + c.valor, 0)),
    cruzados: pares.length + sobraS.filter(x => x.outraData).length, autos: autos.length, aBaixar: sobraS.filter(x => !x.outraData && x.baixar).length, semConta: sobraS.filter(x => !x.outraData && !x.baixar).length,
    blingSemBanco: sobraB.length, blingConta: blingConta.length, valorBlingConta: r2(blingConta.reduce((t, c) => t + c.valor, 0)), transferencias: transf.length,
  };
  const limpa = x => ({ outraData: x.outraData, blingInfo: x.blingInfo, chave: x.chave, data: x.data, valor: x.valor, desc: x.desc, compl: x.compl, doc: x.doc, nome: x.nome, tipo: x.tipo, bol: x.bol, liqAviso: x.liqAviso,
    par: x.par, como: x.como, juros: x.juros, desconto: x.desconto, auto: x.auto, baixar: x.baixar, sugestoes: x.sugestoes, acordo: x.acordo, acordoAviso: x.acordoAviso, atrasos: x.atrasos });
  const out = { ver: RECDIA_VER, ts: Date.now(), dia, resumo, sicoob: S.map(limpa), bling: bling.filter(c => !ehBlingConta(c) || !blingConta.includes(c)).map(c => Object.assign({}, c, { auto: autoContas.has(String(c.id)), ligado: usadosB.has(String(c.id)) })),
    blingConta: blingConta.map(c => ({ id: c.id, valor: c.valor, cliente: c.cliente, numero: c.numero })), outrasContas: outrasContas.map(c => ({ id: c.id, valor: c.valor, cliente: c.cliente, numero: c.numero, portadorNome: c.portadorNome })),
    transferencias: transf.map(limpa) };
  await env.BLING_KV.put(ck, JSON.stringify(out), { expirationTtl: 120 * 86400 });
  // resumo do mês (para o calendário)
  const km = 'recmes:' + dia.slice(0, 7), mm = (await env.BLING_KV.get(km, 'json')) || {};
  mm[dia] = Object.assign({ ts: out.ts }, resumo);
  await env.BLING_KV.put(km, JSON.stringify(mm), { expirationTtl: 400 * 86400 });
  return Object.assign({ ok: true }, out);
}
// todas as contas a receber em aberto (vencimento de 1 ano atrás a 6 meses à frente) — guardado 15 min
async function contasAbertasJanela(env) {
  const c = await env.BLING_KV.get('recAbertas', 'json');
  if (c && Date.now() - c.ts < 15 * 60e3) return c.l;
  const hoje = hojeLocal();
  // o Bling aceita no máximo 1 ano por consulta: duas buscas (passado e futuro)
  const lista = (await paginas(env, '/contas/receber?situacoes[]=1&situacoes[]=3&tipoFiltroData=V&dataInicial=' + somaDias(hoje, -360) + '&dataFinal=' + hoje, 12))
    .concat(await paginas(env, '/contas/receber?situacoes[]=1&situacoes[]=3&tipoFiltroData=V&dataInicial=' + somaDias(hoje, 1) + '&dataFinal=' + somaDias(hoje, 180), 8));
  const l = lista.map(x => ({ id: x.id, valor: r2(x.valor), venc: soData(x.vencimento), situacao: Number(x.situacao), cliente: (x.contato && x.contato.nome) || '', doc: dig(x.contato && x.contato.numeroDocumento),
    origemTipo: (x.origem && x.origem.tipoOrigem) || '', numero: String((x.origem && x.origem.numero) || ''), forma: Number(x.formaPagamento && x.formaPagamento.codigoFiscal) || 0,
    formaId: (x.formaPagamento && x.formaPagamento.id) || 0, portador: (x.contaContabil && x.contaContabil.id) || 0 }));
  await env.BLING_KV.put('recAbertas', JSON.stringify({ ts: Date.now(), l }), { expirationTtl: 3600 });
  return l;
}
// ---- clientes que pagam aos poucos (acordo de dívida antiga) ----
function crzRefSrv(p) { return (p.origemTipo === 'notafiscal' ? 'NF ' : p.origemTipo === 'venda' ? 'Pedido ' : 'Conta ') + (p.numero || p.contaId || ''); }
// pago a menos com desconto "redondo" (ex.: 5% de 675,00 = 641,25): % inteiro ou meio por cento, até 10%
// subconjunto de contas cuja soma é exatamente o valor (até 24 contas; soma em centavos)
function somaExata(cs, alvo) {
  const L = cs.slice(0, 24), A = Math.round(alvo * 100), mapa = new Map([[0, []]]);
  for (let i = 0; i < L.length; i++) {
    const v = Math.round(L[i].valor * 100);
    for (const [soma, idx] of [...mapa]) { const n = soma + v; if (n > A || mapa.has(n)) continue; mapa.set(n, idx.concat(i)); if (n === A) return mapa.get(n).map(j => L[j]); if (mapa.size > 200000) return null; }
  }
  return null;
}
function descontoRedondo(pago, conta) { return 0; /* desligado: o app compara só valor de parcela (ou total) + cliente */ if (!(pago < conta) || conta - pago > conta * 0.10 + 0.005) return 0; const pct = (conta - pago) / conta * 100, r = Math.round(pct * 2) / 2; return r > 0 && Math.abs(r2(conta * (1 - r / 100)) - pago) <= 0.011 ? r : 0; }
function acordoDe(acordos, x) { return (x.doc && acordos['d:' + dig(x.doc)]) || (x.nome && acordos['n:' + chaveNome(x.nome)]) || null; }
// contas em aberto do cliente (todas as datas, mais antiga primeiro), com o saldo que falta receber
async function contasDoCliente(env, contatoId) {
  const ck = 'recacli:' + contatoId, c = await env.BLING_KV.get(ck, 'json');
  if (c && Date.now() - c.ts < 10 * 60e3) return c.l;
  const hoje = hojeLocal(), lista = [];
  for (let fim = somaDias(hoje, 180), i = 0; i < 9 && fim >= '2019-01-01'; i++) {
    const ini = somaDias(fim, -364);
    lista.push(...await paginas(env, '/contas/receber?situacoes[]=1&situacoes[]=3&tipoFiltroData=V&idContato=' + Number(contatoId) + '&dataInicial=' + ini + '&dataFinal=' + fim, 3));
    fim = somaDias(ini, -1);
  }
  const l = [];
  for (const x of lista.sort((a, b) => String(a.vencimento).localeCompare(String(b.vencimento)) || a.id - b.id)) {
    let saldo = r2(x.valor);
    if (Number(x.situacao) === 3 && l.length < 8) { const d = ((await bling(env, '/contas/receber/' + x.id).catch(() => null)) || {}).data || {}; if (Number(d.saldo) > 0) saldo = r2(d.saldo); }
    l.push({ id: x.id, valor: r2(x.valor), saldo, venc: soData(x.vencimento), situacao: Number(x.situacao), numero: String((x.origem && x.origem.numero) || ''), origemTipo: (x.origem && x.origem.tipoOrigem) || '' });
  }
  await env.BLING_KV.put(ck, JSON.stringify({ ts: Date.now(), l }), { expirationTtl: 3600 });
  return l;
}
// POST /receber/acordo {pagadorNome, pagadorDoc, contatoId, cliente, doc, dia, usuario} — ou {chave, remover:true}
async function receberAcordo(env, b) {
  const ac = (await env.BLING_KV.get('recacordos', 'json')) || {};
  if (b.remover) { delete ac[String(b.chave || '')]; await env.BLING_KV.put('recacordos', JSON.stringify(ac)); return { ok: true, acordos: ac }; }
  if (!Number(b.contatoId)) return { ok: false, erro: 'Escolha o cliente.' };
  const chaves = [];
  if (dig(b.pagadorDoc).length >= 11) chaves.push('d:' + dig(b.pagadorDoc));
  if (chaveNome(b.pagadorNome)) chaves.push('n:' + chaveNome(b.pagadorNome));
  if (!chaves.length) return { ok: false, erro: 'Sem nome ou CPF/CNPJ de quem pagou.' };
  const reg = { contatoId: Number(b.contatoId), cliente: String(b.cliente || '').slice(0, 120), doc: dig(b.doc), pagador: String(b.pagadorNome || '').slice(0, 80), criado: Date.now(), por: String(b.usuario || '').slice(0, 40) };
  chaves.forEach(k => { ac[k] = reg; });
  await env.BLING_KV.put('recacordos', JSON.stringify(ac));
  await env.BLING_KV.delete('recacli:' + reg.contatoId).catch(() => {});
  if (b.dia) await env.BLING_KV.delete('recdia:' + soData(b.dia)).catch(() => {});
  const contas = await contasDoCliente(env, reg.contatoId).catch(() => []);
  return { ok: true, contas: contas.length, devido: r2(contas.reduce((t, c) => t + c.saldo, 0)) };
}
// ---- contas em atraso de até 5 anos, agrupadas por cliente (guardado 60 min) ----
async function gruposAtrasados(env) {
  const c = await env.BLING_KV.get('recAtraso5', 'json');
  if (c && Date.now() - c.ts < 60 * 60e3) return c.g;
  const hoje = hojeLocal(), lista = [];
  for (let fim = somaDias(hoje, -1), i = 0; i < 5; i++) {
    const ini = somaDias(fim, -364);
    lista.push(...await paginas(env, '/contas/receber?situacoes[]=1&situacoes[]=3&tipoFiltroData=V&dataInicial=' + ini + '&dataFinal=' + fim, 6));
    fim = somaDias(ini, -1);
  }
  const G = {};
  for (const x of lista) {
    const ct = x.contato || {}, k = String(ct.id || dig(ct.numeroDocumento) || ct.nome || '');
    if (!k) continue;
    const g = G[k] || (G[k] = { contatoId: ct.id || 0, cliente: ct.nome || '', doc: dig(ct.numeroDocumento), n: 0, total: 0, parcial: 0, maisAntiga: null, valores: [] });
    const venc = soData(x.vencimento);
    g.n++; g.total = r2(g.total + Number(x.valor || 0)); if (Number(x.situacao) === 3) g.parcial++;
    if (g.valores.length < 40) g.valores.push(r2(x.valor));
    if (!g.maisAntiga || venc < g.maisAntiga.venc) g.maisAntiga = { id: x.id, venc, numero: String((x.origem && x.origem.numero) || ''), origemTipo: (x.origem && x.origem.tipoOrigem) || '', valor: r2(x.valor) };
  }
  const g = Object.values(G).filter(g => g.contatoId);
  await env.BLING_KV.put('recAtraso5', JSON.stringify({ ts: Date.now(), g }), { expirationTtl: 3 * 3600 });
  return g;
}
// clientes em atraso que podem ser donos deste pagamento (nome/CPF parecido, valor de alguma parcela, já pagou aos poucos)
function opcoesAtraso(grupos, x, apelidos) {
  const ap = x.nome ? (apelidos || {})[chaveNome(x.nome)] : null;
  return grupos.map(g => {
    const doc = mesmoDoc(x.doc, g.doc) || !!(ap && mesmoDoc(ap, g.doc)), nomes = nomesComuns(x.nome, g.cliente), exato = g.valores.some(v => Math.abs(v - x.valor) <= 0.01);
    const p = (doc ? 60 : 0) + (nomes >= 2 ? 40 : nomes ? 15 : 0) + (exato ? 25 : 0) + (g.parcial ? 15 : 0) + (g.total >= x.valor ? 3 : -10);
    const por = [doc ? 'mesmo CPF/CNPJ' : '', nomes ? 'nome parecido' : '', exato ? 'tem parcela de mesmo valor' : '', g.parcial ? 'já pagou parte antes' : ''].filter(Boolean).join(' · ');
    return { p, contatoId: g.contatoId, cliente: g.cliente, doc: g.doc, n: g.n, total: g.total, maisAntiga: g.maisAntiga, por };
  }).filter(o => o.p > 3).sort((a, b) => b.p - a.p || String(a.maisAntiga.venc).localeCompare(String(b.maisAntiga.venc)));
}
async function buscarAtrasados(env, q, valor) {
  const grupos = await gruposAtrasados(env).catch(() => []);
  const so = dig(q), tk = tokensNome(q);
  const l = grupos.filter(g => (so.length >= 5 && g.doc.includes(so)) || (tk.length && tk.every(t => tokensNome(g.cliente).some(u => u.startsWith(t)))))
    .sort((a, b) => b.total - a.total).slice(0, 15).map(g => ({ contatoId: g.contatoId, cliente: g.cliente, doc: g.doc, n: g.n, total: g.total, maisAntiga: g.maisAntiga, por: g.parcial ? 'já pagou parte antes' : '' }));
  return { ok: true, itens: l };
}
// POST /receber/abater {dia, chave, contatoId, cliente, doc, usuario} — abate o pagamento nas contas mais antigas do cliente escolhido
async function receberAbater(env, b) {
  const dia = soData(b.dia);
  if (!dia || !b.chave || !Number(b.contatoId)) return { ok: false, erro: 'Dados incompletos.' };
  const d = await receberDia(env, dia, true);
  const x = (d.sicoob || []).find(q => q.chave === b.chave);
  if (!x) return { ok: false, erro: 'Pagamento não encontrado neste dia.' };
  if (x.par) return { ok: true, resultado: 'já estava baixado' };
  // liga quem pagou a este cliente (próximos pagamentos dele saem automáticos)
  await receberAcordo(env, { pagadorNome: x.nome, pagadorDoc: x.doc, contatoId: b.contatoId, cliente: b.cliente, doc: b.doc, usuario: b.usuario });
  const contas = await contasDoCliente(env, b.contatoId);
  let resto = x.valor; const partes = [];
  for (const c of contas) {
    if (resto <= 0.009 || partes.length >= 6) break;
    const v = r2(Math.min(resto, c.saldo)); if (v <= 0) continue;
    partes.push({ contaId: c.id, valor: v, saldo: c.saldo, venc: c.venc, numero: c.numero, origemTipo: c.origemTipo, quita: Math.abs(v - c.saldo) <= 0.009 }); resto = r2(resto - v);
  }
  if (!partes.length) return { ok: false, erro: 'Esse cliente não tem conta em aberto no Bling.' };
  const r = await baixarAcordo(env, { partes, chave: x.chave, contatoId: b.contatoId, cliente: b.cliente, contaId: partes[0].contaId, desc: (x.tipo === 'pix' ? 'PIX' : 'Crédito') + (x.nome ? ' de ' + x.nome : '') }, x.data, b);
  await env.BLING_KV.delete('recdia:' + dia).catch(() => {});
  await env.BLING_KV.delete('recAtraso5').catch(() => {});
  await env.BLING_KV.delete('recAbertas').catch(() => {});
  return { ok: r.ok, resultado: r.resultado, partes, sobra: resto };
}
// ---- Relatório diário (dias úteis, depois do retorno e da conferência das 9h): contas que venceram no dia útil anterior e não foram pagas ----
// Vencimento em fim de semana/feriado vale até o próximo dia útil, então o "dia anterior" inclui os vencimentos
// que caíram entre o penúltimo e o último dia útil. Cartão fica de fora (quem paga é a maquininha).
async function relatorioAtraso(env, dia) {
  dia = dia || hojeLocal();
  let ref = somaDias(dia, -1); while (!diaUtil(ref)) ref = somaDias(ref, -1);
  const lista = await paginas(env, '/contas/receber?situacoes[]=1&situacoes[]=3&tipoFiltroData=V&dataInicial=' + somaDias(ref, -6) + '&dataFinal=' + ref, 5);
  const itens = lista.map(x => ({ id: x.id, valor: r2(x.valor), venc: soData(x.vencimento), situacao: Number(x.situacao), cliente: (x.contato && x.contato.nome) || '', doc: dig(x.contato && x.contato.numeroDocumento),
      origemTipo: (x.origem && x.origem.tipoOrigem) || '', numero: String((x.origem && x.origem.numero) || ''), forma: Number(x.formaPagamento && x.formaPagamento.codigoFiscal) || 0,
      formaId: (x.formaPagamento && x.formaPagamento.id) || 0, portador: (x.contaContabil && x.contaContabil.id) || 0 }))
    .filter(c => c.venc && vencUtil(c.venc) === ref && c.forma !== 3 && c.forma !== 4)
    .map(c => Object.assign(c, { tipo: ehBlingConta(c) ? 'Boleto Bling Conta' : c.forma === 15 ? 'Boleto Sicoob' : c.forma === 17 ? 'PIX' : 'Outra forma', parcial: c.situacao === 3 }))
    .sort((a, b) => b.valor - a.valor);
  const rel = { dia, ref, ts: Date.now(), itens, total: r2(itens.reduce((t, c) => t + c.valor, 0)) };
  await env.BLING_KV.put('relatraso:' + dia, JSON.stringify(rel), { expirationTtl: 90 * 86400 });
  return rel;
}
async function receberMes(env, mes) {
  if (!/^\d{4}-\d{2}$/.test(String(mes || ''))) mes = hojeLocal().slice(0, 7);
  return { ok: true, mes, dias: (await env.BLING_KV.get('recmes:' + mes, 'json')) || {} };
}
// POST /receber/baixar {dia, itens:[{contaId, valor, juros, desconto, data, atraso, venc, desc}], usuario}
async function receberBaixar(env, b) {
  const itens = Array.isArray(b.itens) ? b.itens.slice(0, 12) : [];
  if (!itens.length) return { ok: false, erro: 'Nada para baixar.' };
  const out = [];
  const apelidos = (await env.BLING_KV.get('recapelidos', 'json')) || {};
  let novosAp = 0;
  for (const it of itens) {
    const data = soData(it.data);
    if (it.pagador && it.docCliente && !it.auto) { const k = chaveNome(it.pagador); if (k && apelidos[k] !== it.docCliente) { apelidos[k] = it.docCliente; novosAp++; } }
    if (!it.contaId || !data) { out.push({ contaId: it.contaId, ok: false, erro: 'Dados incompletos.' }); continue; }
    if (Array.isArray(it.partes) && it.partes.length && it.chave) { out.push(await baixarAcordo(env, it, data, b)); continue; }
    if (it.pedidoId && data) {
      const hist = 'Recebido no Sicoob em ' + brData(data) + (it.desc ? ' (' + String(it.desc).slice(0, 60) + ')' : '') + ' - contas do pedido lançadas e baixadas pelo cruzamento Sicoob × Bling (app Mais Acessível' + (b.usuario ? ', ' + String(b.usuario).slice(0, 40) : '') + ')';
      try {
        // confere o pedido como está agora: se alguém dividiu as parcelas e uma delas é o valor pago, baixa só ela (sem desconto)
        const pago = r2(Number(it.valor) - Number(it.desconto || 0) + Number(it.juros || 0));
        const pedAt = ((await bling(env, '/pedidos/vendas/' + Number(it.pedidoId)).catch(() => null)) || {}).data || {};
        const parcs = pedAt.parcelas || [], igual = parcs.find(q => Math.abs(Number(q.valor) - pago) <= 0.01);
        let valorB = r2(it.valor), desc = r2(it.desconto || 0), parcela = it.parcela && it.parcela.valor ? { venc: soData(it.parcela.venc), valor: r2(it.parcela.valor) } : null;
        if (parcs.length > 1 && igual) { valorB = pago; desc = 0; parcela = { venc: soData(igual.dataVencimento), valor: r2(igual.valor) }; }
        else if (parcs.length > 1 && desc) { out.push({ contaId: it.contaId, ok: false, erro: 'O pedido agora tem ' + parcs.length + ' parcelas e nenhuma é de R$ ' + pago.toFixed(2) + ': confira e baixe à mão.' }); continue; }
        const r = await executarContasPedido(env, { id: Number(it.pedidoId), parcela, historico: hist + (desc ? ' - desconto R$ ' + desc.toFixed(2).replace('.', ',') : ''), desconto: desc }, valorB, data);
        await logAcao(env, { modo: 'real', origem: it.auto ? 'cruzamento-auto' : 'cruzamento', acao: 'contas_pedido', cliente: it.cliente || '', numero: it.numero || '', contaId: 0, valorBaixa: r2(it.valor), valor: r2(it.valor), data, resultado: r, por: b.usuario || '',
          detalhe: 'Pedido ' + (it.numero || it.pedidoId) + ' sem conta: contas lançadas e baixadas, R$ ' + r2(it.valor).toFixed(2) + ', data ' + brData(data) });
        out.push({ contaId: it.contaId, ok: /^ok/.test(r), resultado: r });
      } catch (e) { out.push({ contaId: it.contaId, ok: false, erro: String(e.message || e).slice(0, 200) }); }
      continue;
    }
    const atraso = Number(it.atraso || 0);
    let pixB = null;
    if (it.tipo === 'pix' || /^PIX/i.test(String(it.desc || ''))) pixB = await pixEmContaBoleto(env, it.contaId, Object.assign({}, it, { usuario: b.usuario })).catch(() => null);
    const viaPix = pixB && (pixB.trocou || pixB.nn !== undefined);
    const historico = (viaPix ? 'Pago via PIX em ' + brData(data) + (pixB.nn ? ' (boleto Sicoob nº ' + pixB.nn + ' não utilizado' + (pixB.baixouBoleto ? ', baixado no banco' : '') + ')' : ' (conta lançada como boleto)') +
        (atraso > 0 && !Number(it.juros) ? ' - pago o valor original com ' + atraso + (atraso === 1 ? ' dia' : ' dias') + ' de atraso, sem juros/multa' : '') + ' - ' : '') +
      'Recebido no Sicoob em ' + brData(data) + (it.desc ? ' (' + String(it.desc).slice(0, 60) + ')' : '') + (atraso > 0 ? ' com ' + atraso + (atraso === 1 ? ' dia' : ' dias') + ' de atraso (venc. ' + brData(it.venc) + ')' : atraso < 0 ? ' adiantado' : '') +
      (Number(it.juros) ? ' - juros/multa R$ ' + Number(it.juros).toFixed(2).replace('.', ',') : '') + (Number(it.desconto) ? ' - desconto R$ ' + Number(it.desconto).toFixed(2).replace('.', ',') : '') + ' - baixa pelo cruzamento Sicoob × Bling (app Mais Acessível' + (b.usuario ? ', ' + String(b.usuario).slice(0, 40) : '') + ')';
    try {
      const r = await executarBaixa(env, it.contaId, r2(it.valor), data, { historico, historicoConta: true, conferir: true, juros: r2(it.juros || 0), desconto: r2(it.desconto || 0) });
      await logAcao(env, { modo: 'real', origem: it.auto ? 'cruzamento-auto' : 'cruzamento', acao: 'baixa', cliente: it.cliente || '', numero: it.numero || '', contaId: it.contaId, valorBaixa: r2(it.valor), valor: r2(Number(it.valor) + Number(it.juros || 0)), data, resultado: r, por: b.usuario || '',
        detalhe: 'Baixa pelo cruzamento Sicoob × Bling: R$ ' + r2(it.valor).toFixed(2) + (Number(it.juros) ? ' + juros/multa R$ ' + Number(it.juros).toFixed(2) : '') + ', data ' + brData(data) + ' (conta ' + it.contaId + ')' });
      out.push({ contaId: it.contaId, ok: /^ok/.test(r), resultado: r + (pixB && (pixB.trocou || pixB.boleto) ? ' · ' + (pixB.trocou ? 'forma trocada para PIX' : pixB.aviso || '') + (pixB.boleto ? ' · ' + pixB.boleto : '') : '') });
    } catch (e) { out.push({ contaId: it.contaId, ok: false, erro: String(e.message || e).slice(0, 200) }); }
  }
  if (novosAp) await env.BLING_KV.put('recapelidos', JSON.stringify(apelidos));
  if (b.dia) await env.BLING_KV.delete('recdia:' + soData(b.dia)).catch(() => {});
  await env.BLING_KV.delete('recAbertas').catch(() => {});
  await abertosVelho(env);
  return { ok: out.every(x => x.ok), itens: out };
}

// ---- PIX pago numa conta lançada como BOLETO ----
// 1) troca a forma da conta para "PIX - Venda"; 2) o histórico diz que foi PIX (e se veio o valor original mesmo em atraso);
// 3) só com certeza total (mesmo CNPJ + valor idêntico ao da conta + boleto Sicoob ainda em aberto) pede ao Sicoob a baixa do boleto,
//    para ele não ser pago de novo nem ir a protesto. Boleto da Bling Conta não é do Sicoob: fica só o aviso.
async function pixEmContaBoleto(env, contaId, it) {
  const out = { trocou: false, boleto: '', aviso: '' };
  const c = ((await bling(env, '/contas/receber/' + contaId).catch(() => null)) || {}).data || {};
  const fiscal = Number(c.formaPagamento && c.formaPagamento.codigoFiscal) || 0;
  if (fiscal !== 15) return out;                                 // não é boleto: nada a fazer
  const blingConta = Number(c.formaPagamento && c.formaPagamento.id) === 11272919 || Number((c.portador || c.contaContabil || {}).id) === 14893994469;
  // nosso número do boleto desta conta (antes de trocar a forma)
  let nn = '';
  const origemId = c.origem && c.origem.id;
  if (origemId) { const bb = ((await bling(env, '/contas/receber/boletos?idOrigem=' + origemId).catch(() => null)) || {}).data || {}; const bc = (bb.contas || []).find(x => String(x.id) === String(contaId)); nn = bc ? String(Number(bc.numeroExterno || 0) || '') : ''; }
  if (!nn && !blingConta && Number(c.numeroBanco || 0)) nn = String(Number(c.numeroBanco));   // o Bling também guarda o nosso número em "Nº no banco"
  out.nn = nn;
  // 1) forma de pagamento → PIX
  try {
    const corpo = { vencimento: soData(c.vencimento), valor: r2(c.valor), contato: { id: c.contato && c.contato.id }, formaPagamento: { id: FORMA_PIX_VENDA },
      dataEmissao: soData(c.dataEmissao) || undefined, competencia: soData(c.competencia) || undefined, historico: c.historico || undefined,
      categoria: c.categoria && c.categoria.id ? { id: c.categoria.id } : undefined, portador: { id: PORTADOR_SICOOB }, vendedor: c.vendedor && c.vendedor.id ? { id: c.vendedor.id } : undefined };
    const tok = await tokenValido(env);
    const r = await fetch(API + '/contas/receber/' + contaId, { method: 'PUT', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(corpo) });
    if (r.ok) { const dep = ((await bling(env, '/contas/receber/' + contaId).catch(() => null)) || {}).data || {}; out.trocou = Number(dep.formaPagamento && dep.formaPagamento.id) === FORMA_PIX_VENDA; if (!out.trocou) out.aviso = 'o Bling não trocou a forma (conta já recebida?)'; }
    else out.aviso = 'não consegui trocar a forma para PIX (Bling ' + r.status + ': ' + (await r.text()).slice(0, 120) + ')';
  } catch (e) { out.aviso = 'não consegui trocar a forma para PIX (' + String(e.message || e).slice(0, 100) + ')'; }
  // 3) baixa do boleto no Sicoob, só com certeza total
  const certeza = it.docOk && Math.abs(Number(it.valor) - Number(c.valor)) <= 0.01 && !Number(it.juros) && !Number(it.desconto);
  if (blingConta) out.boleto = 'boleto da Bling Conta: cancele na Bling Conta se ainda estiver em aberto';
  else if (!nn) out.boleto = 'boleto Sicoob sem nosso número no Bling: confira no Sicoob';
  else if (!certeza) out.boleto = 'boleto Sicoob nº ' + nn + ' NÃO foi baixado no banco (CNPJ ou valor não bateram 100%): confira';
  else {
    try {
      const j = await sicoobCob(env, 'GET', '/boletos?numeroCliente=' + SICOOB_NUM_CLIENTE + '&codigoModalidade=1&nossoNumero=' + nn);
      const bo = (j && j.resultado) || j || {};
      if (!/aberto/i.test(semAcento(String(bo.situacaoBoleto || '')))) out.boleto = 'boleto Sicoob nº ' + nn + ' já não está em aberto no banco (' + (bo.situacaoBoleto || '?') + ')';
      else {
        await sicoobCob(env, 'POST', '/boletos/' + nn + '/baixar', { numeroCliente: SICOOB_NUM_CLIENTE, codigoModalidade: 1 }, ESCOPO_BOLETOS_ALT);
        out.boleto = 'boleto Sicoob nº ' + nn + ' baixado no banco (pago por PIX)'; out.baixouBoleto = true;
      }
    } catch (e) { out.boleto = 'boleto Sicoob nº ' + nn + ': o pedido de baixa no banco falhou (' + String(e.msg || e.message || e).slice(0, 120) + ') — baixe no Sicoob'; }
  }
  await logAcao(env, { modo: 'real', origem: 'pix-em-boleto', acao: 'pix_boleto', cliente: it.cliente || '', numero: it.numero || '', contaId, data: hojeLocal(), resultado: (out.trocou ? 'forma → PIX' : 'forma não trocada') + ' · ' + (out.boleto || '-'), por: it.usuario || '',
    detalhe: 'Pago por PIX numa conta lançada como boleto' + (out.aviso ? ' · ' + out.aviso : '') });
  return out;
}

// pagamento parcial de cliente com acordo: uma baixa parcial (ou total) em cada conta, da mais antiga para a mais nova
async function baixarAcordo(env, it, data, b) {
  const feitos = (await env.BLING_KV.get('recacfeitos', 'json')) || {};
  if (feitos[it.chave]) return { contaId: it.contaId, ok: true, resultado: 'já abatido antes (nada feito)' };
  const partes = it.partes.slice(0, 6), ok = [], res = [];
  for (const p of partes) {
    const historico = 'Pagamento parcial recebido no Sicoob em ' + brData(data) + (it.desc ? ' (' + String(it.desc).slice(0, 60) + ')' : '') + ': R$ ' + r2(p.valor).toFixed(2).replace('.', ',') +
      (p.quita ? ' quita esta parcela' : ' abatido (saldo antes R$ ' + r2(p.saldo).toFixed(2).replace('.', ',') + ')') + ' - cliente que paga aos poucos - app Mais Acessível' + (b.usuario ? ', ' + String(b.usuario).slice(0, 40) : '');
    try {
      const r = await executarBaixa(env, p.contaId, r2(p.valor), data, { historico, historicoConta: true, conferir: true, juros: 0, desconto: 0 });
      res.push(r); if (/^ok/.test(r)) ok.push(p);
      await logAcao(env, { modo: 'real', origem: it.auto ? 'cruzamento-auto' : 'cruzamento', acao: 'baixa', cliente: it.cliente || '', numero: p.numero || '', contaId: p.contaId, valorBaixa: r2(p.valor), valor: r2(p.valor), data, resultado: r, por: b.usuario || '',
        detalhe: 'Pagamento parcial (cliente que paga aos poucos): R$ ' + r2(p.valor).toFixed(2) + ' abatido na conta ' + p.contaId + ', data ' + brData(data) });
    } catch (e) { res.push('erro: ' + String(e.message || e).slice(0, 160)); }
  }
  if (ok.length) {
    feitos[it.chave] = { partes: ok, cliente: it.cliente || '', auto: !!it.auto, quando: Date.now() };
    await env.BLING_KV.put('recacfeitos', JSON.stringify(feitos));
    if (it.contatoId) await env.BLING_KV.delete('recacli:' + it.contatoId).catch(() => {});
  }
  return { contaId: it.contaId, ok: ok.length === partes.length, resultado: res.join(' | ') };
}

// ======================================================================================================
// ---------------- Despesas pelo celular: operações do Bling sem a extensão (API oficial v3) ----------------
// Mesmo contrato da extensão (content.js finBling): buscarContato, verificarDuplicado, criarContato, lancar, baixar, atualizar, listas.
async function finBlingOp(env, op, d) {
  try {
    if (op === 'buscarContato') return await finSrvBuscarContato(env, d);
    if (op === 'verificarDuplicado') return await finSrvDuplicado(env, d);
    if (op === 'criarContato') return await finSrvCriarContato(env, d);
    if (op === 'lancar') return await finSrvLancar(env, d);
    if (op === 'baixar') return await finSrvBaixar(env, d);
    if (op === 'atualizar') return await finSrvAtualizar(env, d);
    if (op === 'excluir') return await finSrvExcluir(env, d);
    if (op === 'listas') return await finSrvListas(env);
    return { ok: false, erro: 'Operação desconhecida' };
  } catch (e) { return { ok: false, erro: String(e.message || e) }; }
}
async function blingEnviar(env, metodo, caminho, corpo) {
  const tok = await tokenValido(env);
  const r = await fetch(API + caminho, { method: metodo, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Accept: 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
  if (!r.ok) {
    const f = j && j.error && j.error.fields;
    throw new Error('Bling ' + r.status + ': ' + ((f && f.length ? f.map(x => x.msg || x.message).join('; ') : (j && j.error && (j.error.description || j.error.message))) || t.slice(0, 200)));
  }
  return j;
}
async function finSrvBuscarContato(env, d) {
  const doc = dig(d.doc), nome = String(d.nome || '').trim();
  const mapa = j => ((j && j.data) || []).map(c => ({ id: c.id, nome: c.nome, doc: dig(c.numeroDocumento) }));
  if (doc) {
    let L = mapa(await bling(env, '/contatos?limite=5&numeroDocumento=' + doc).catch(() => null));
    if (!L.length) L = mapa(await bling(env, '/contatos?limite=5&pesquisa=' + doc).catch(() => null));
    if (L.length) return { ok: true, itens: L, porDoc: L.length === 1 };
  }
  if (nome) return { ok: true, itens: mapa(await bling(env, '/contatos?limite=8&pesquisa=' + encodeURIComponent(nome.slice(0, 40)))), porDoc: false };
  return { ok: true, itens: [], porDoc: false };
}
async function finSrvDuplicado(env, d) {
  const v = r2(d.valor); if (!(v > 0)) return { ok: true, itens: [] };
  const achados = {};
  const datas = [...new Set([d.emissao, d.vencimento].filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x || '')))];
  for (const k of datas) for (const filtro of ['dataEmissao', 'dataVencimento']) {
    const L = await pagarListar(env, filtro, somaDias(k, -2), somaDias(k, 2), 3).catch(() => []);
    L.forEach(x => { const s = Number(x.situacao); if ([1, 2, 3].includes(s) && Math.abs(r2(x.valor) - v) < 0.005) achados[x.id] = { id: x.id, valor: r2(x.valor), vencimento: soData(x.vencimento), situacao: s, contatoId: x.contato && x.contato.id }; });
  }
  const itens = Object.values(achados).slice(0, 6);
  const info = await contatosInfo(env, itens.map(i => String(i.contatoId || '')), 6);
  for (const i of itens) {
    i.contatoNome = (info.cache[String(i.contatoId)] || {}).n || '';
    const o = ((await bling(env, '/contas/pagar/' + i.id).catch(() => null)) || {}).data;
    if (o) { i.historico = o.historico || ''; i.numeroDocumento = o.numeroDocumento || ''; i.dataEmissao = soData(o.dataEmissao); }
  }
  return { ok: true, itens };
}
async function finSrvCriarContato(env, d) {
  const nome = String(d.nome || '').trim().slice(0, 120); if (!nome) return { ok: false, erro: 'Fornecedor sem nome' };
  const doc = dig(d.doc);
  if (doc) { const ja = await contatoPorDoc(env, doc); if (ja) return { ok: true, id: ja, jaExistia: true }; }
  const base = { nome, tipo: doc.length === 11 ? 'F' : 'J', situacao: 'A' };
  if (doc.length === 14 || doc.length === 11) base.numeroDocumento = doc;
  const completo = Object.assign({}, base);
  if (d.fantasia) completo.fantasia = String(d.fantasia).slice(0, 60);
  if (d.email) completo.email = String(d.email).slice(0, 120);
  if (d.fone) completo.telefone = dig(d.fone).slice(0, 15);
  if (d.cep || d.cidade || d.endereco) completo.endereco = { geral: { endereco: d.endereco || '', numero: d.numero || '', complemento: d.complemento || '', bairro: d.bairro || '', cep: dig(d.cep), municipio: d.cidade || '', uf: String(d.uf || '').toUpperCase().slice(0, 2) } };
  let j;
  try { j = await blingEnviar(env, 'POST', '/contatos', completo); }
  // Se o endereço der problema, tenta só nome + CPF/CNPJ. NUNCA cadastra sem o CPF/CNPJ quando ele foi informado
  // (antes caía para "só o nome" e ficava cadastro raso/duplicado no Bling — Raul, 17/12/2026).
  catch (e) { if (!/ 400:/.test(e.message)) throw e; try { j = await blingEnviar(env, 'POST', '/contatos', base); } catch (e2) { return { ok: false, erro: 'O Bling não aceitou o cadastro do fornecedor: ' + String(e2.message || e2).replace(/^Bling \d+:\s*/, '') }; } }
  const id = (j && j.data && j.data.id) || 0;
  if (!id) return { ok: false, erro: 'O Bling não devolveu o id do fornecedor.' };
  if (base.numeroDocumento) {   // confere se o CPF/CNPJ ficou gravado
    const g = ((await bling(env, '/contatos/' + id).catch(() => null)) || {}).data;
    if (g && !dig(g.numeroDocumento)) await logAcao(env, { origem: 'despesa', acao: 'fornecedor_sem_doc', contato: id, doc, nome });
  }
  if (doc) await env.BLING_KV.put('cache:contatodoc:' + doc, String(id), { expirationTtl: 90 * 86400 });
  await logAcao(env, { origem: 'despesa', acao: 'fornecedor_criado', contato: id, doc, nome });
  return { ok: true, id };
}
function finSrvCorpo(d) {
  const parc = parseInt(d.parcelas, 10) || 1;
  const c = { vencimento: soData(d.vencimento), valor: r2(d.valor), contato: { id: Number(d.idContato) }, dataEmissao: soData(d.emissao) || soData(d.vencimento),
    competencia: soData(d.competencia) || soData(d.emissao) || soData(d.vencimento), numeroDocumento: String(d.numeroDocumento || '').slice(0, 50), historico: String(d.historico || '').slice(0, 2000) };
  if (d.categoria) c.categoria = { id: Number(d.categoria) };
  if (d.portador) c.portador = { id: Number(d.portador) };
  if (d.forma) c.formaPagamento = { id: Number(d.forma) };
  c.ocorrencia = parc > 1 ? { tipo: '2', diaVencimento: Number(String(c.vencimento).slice(8, 10)), numeroParcelas: parc, considerarDiasUteis: false } : { tipo: '1' };
  return c;
}
async function finSrvLancar(env, d) {
  if (!d.idContato || !(Number(d.valor) > 0) || !d.vencimento) return { ok: false, erro: 'Faltam fornecedor, valor ou vencimento' };
  const j = await blingEnviar(env, 'POST', '/contas/pagar', finSrvCorpo(d));
  const id = (j && j.data && (j.data.id || (Array.isArray(j.data) && j.data[0] && j.data[0].id))) || 0;
  if (!id) return { ok: false, erro: 'O Bling não confirmou o lançamento. Confira no Contas a Pagar antes de tentar de novo.' };
  await logAcao(env, { origem: 'despesa', acao: 'lancar_celular', contaId: id, valor: d.valor });
  return { ok: true, id };
}
// Desfazer lançamento (aba Lançados): exclui do Contas a Pagar as contas lançadas pelo app.
// Confere TODAS antes de excluir qualquer uma: conta paga (ou paga em parte) não é excluída.
async function finSrvExcluir(env, d) {
  const ids = [...new Set((Array.isArray(d.ids) ? d.ids : [d.id]).map(dig).filter(Boolean))];
  if (!ids.length) return { ok: false, erro: 'Lançamento sem ID do Bling' };
  const existem = [], sumiram = [];
  for (const id of ids) {
    let c = null;
    try { c = ((await bling(env, '/contas/pagar/' + id)) || {}).data; }
    catch (e) { if (/Bling 404/.test(String(e.message))) { sumiram.push(id); continue; } throw e; }
    if (!c) { sumiram.push(id); continue; }
    const s = Number(c.situacao);
    if (s === 2 || s === 3) return { ok: false, erro: 'A conta ' + id + ' já está paga' + (s === 3 ? ' em parte' : '') + ' no Bling. Estorne a baixa no Bling (Contas a Pagar › abrir a conta › Estornar) e tente de novo.' };
    existem.push(id);
  }
  for (const id of existem) {
    try { await blingEnviar(env, 'DELETE', '/contas/pagar/' + id); }
    catch (e) { if (!/Bling 404/.test(String(e.message))) return { ok: false, erro: 'Não consegui excluir a conta ' + id + ' no Bling (' + e.message + ').' + (existem.indexOf(id) > 0 ? ' Já excluí: ' + existem.slice(0, existem.indexOf(id)).join(', ') + '.' : '') }; }
  }
  await logAcao(env, { origem: String(d.origem || 'despesa').slice(0, 20), acao: 'desfazer_lancamento', contaId: ids.join(','), por: String(d.usuario || '').slice(0, 60) });
  return { ok: true, excluidas: existem, jaNaoExistiam: sumiram };
}
async function finSrvBaixar(env, d) {
  const id = dig(d.id); if (!id) return { ok: false, erro: 'Conta sem ID do Bling' };
  const c = ((await bling(env, '/contas/pagar/' + id).catch(() => null)) || {}).data;
  if (!c) return { ok: false, erro: 'Não achei a conta ' + id + ' no Bling.' };
  if (Number(c.situacao) === 2) return { ok: true, jaPaga: true };
  const portador = Number(d.portador || (c.portador && c.portador.id) || 0);
  if (!portador) return { ok: false, erro: 'Informe a conta financeira para dar baixa.' };
  const corpo = { data: soData(d.data) || soData(c.vencimento), usarDataVencimento: false, portador: { id: portador }, historico: String(d.historico || c.historico || '').slice(0, 200),
    taxa: 0, juro: 0, desconto: 0, acrescimo: 0, valorPago: r2(Number(d.valor || c.saldo || c.valor || 0)) };
  const cat = Number(d.categoria || (c.categoria && c.categoria.id) || 0); if (cat) corpo.categoria = { id: cat };
  await blingEnviar(env, 'POST', '/contas/pagar/' + id + '/baixar', corpo);
  const dep = ((await bling(env, '/contas/pagar/' + id).catch(() => null)) || {}).data;
  const s = dep && Number(dep.situacao);
  if (s === 2 || (d.parcial && s === 3)) return { ok: true };
  return { ok: false, erro: 'O Bling aceitou o pedido mas a conta não ficou paga (situação ' + s + '). Confira no Contas a Pagar.' };
}
async function finSrvAtualizar(env, d) {
  const id = dig(d.blingId); if (!id) return { ok: false, erro: 'Lançamento sem ID do Bling' };
  const c = ((await bling(env, '/contas/pagar/' + id)) || {}).data;
  if (!c) return { ok: false, erro: 'Não achei a conta ' + id + ' no Bling.' };
  const aberto = [1, 3].includes(Number(c.situacao));
  const corpo = finSrvCorpo({ vencimento: aberto && d.vencimento ? d.vencimento : c.vencimento, valor: aberto && d.valor > 0 ? d.valor : c.valor, idContato: d.idContato || (c.contato && c.contato.id),
    emissao: d.emissao || c.dataEmissao, competencia: d.competencia || c.competencia, numeroDocumento: d.numeroDocumento || c.numeroDocumento, historico: d.historico != null && d.historico !== '' ? d.historico : c.historico,
    categoria: d.categoria || (c.categoria && c.categoria.id), portador: d.portador || (c.portador && c.portador.id), forma: d.forma || (c.formaPagamento && c.formaPagamento.id), parcelas: 1 });
  delete corpo.ocorrencia;
  await blingEnviar(env, 'PUT', '/contas/pagar/' + id, corpo);
  return { ok: true, id };
}
async function finSrvListas(env) {
  const fp = await paginas(env, '/formas-pagamentos', 3);
  const cc = await paginas(env, '/contas-contabeis', 3).catch(() => []);
  return { ok: true, formas: fp.map(f => ({ id: String(f.id), nome: f.descricao, ativa: Number(f.situacao) === 1, pagar: [1, 3].includes(Number(f.finalidade)) })), contas: cc.map(x => ({ id: String(x.id), nome: x.descricao })) };
}

// ---- Baixa automática pelo cruzamento (cron, 2x por hora, um dia por vez: hoje e o dia útil anterior) ----
// Só baixa sozinho o que é FORTE: mesmo valor e (mesmo CPF/CNPJ, ou pagador já ligado antes ao cliente, ou nome do pagador
// parecido com o do cliente — 2 nomes iguais), uma única conta possível; boleto Sicoob pela NF/parcela do arquivo do Sicoob.
// O resto fica na tela Sicoob × Bling para confirmar.
async function receberAuto(env) {
  const st = (await env.BLING_KV.get('recauto', 'json')) || {};
  const hoje = hojeLocal();
  let ontem = somaDias(hoje, -1); while (fimDeSemana(ontem)) ontem = somaDias(ontem, -1);
  const dia = st.ultimo === hoje ? ontem : hoje;
  if (fimDeSemana(dia)) { await env.BLING_KV.put('recauto', JSON.stringify(Object.assign({}, st, { ultimo: dia, ts: Date.now() }))); return { pulou: 'fim de semana' }; }
  // o cruzamento automático também obedece a chave Real/Simulação (antes baixava mesmo em simulação)
  if ('real' !== 'real') { await env.BLING_KV.put('recauto', JSON.stringify(Object.assign({}, st, { ultimo: dia, ts: Date.now(), simulacao: true }))); return { dia, simulacao: true }; }
  const r = await receberDia(env, dia, true);
  const fortes = (r.sicoob || []).filter(x => !x.par && x.baixar && x.baixar.forte && x.tipo !== 'cartao').slice(0, 5);
  let feitas = 0;
  if (fortes.length) {
    const res = await receberBaixar(env, { dia, usuario: 'automático', itens: fortes.map(x => ({ contaId: x.baixar.contaId, valor: x.baixar.valor, juros: x.baixar.juros, desconto: x.baixar.desconto || 0, data: x.data,
      atraso: x.baixar.atraso, venc: x.baixar.venc, desc: (x.tipo === 'pix' ? 'PIX' : x.tipo === 'boleto' ? 'Boleto Sicoob' : 'Crédito') + (x.nome ? ' de ' + x.nome : ''), auto: true, tipo: x.tipo, docOk: !!x.baixar.docOk, cliente: x.baixar.cliente, numero: x.baixar.numero, partes: x.baixar.partes, chave: x.chave, contatoId: x.baixar.contatoId, pedidoId: x.baixar.pedidoId, parcela: x.baixar.parcela })) });
    feitas = (res.itens || []).filter(i => i.ok).length;
  }
  await env.BLING_KV.put('recauto', JSON.stringify({ ultimo: dia, ts: Date.now(), feitas, fortes: fortes.length }));
  return { dia, feitas };
}


// ---- Todo dia às 09h: confere no Sicoob, um por um, os boletos Sicoob em aberto no Bling ----
// O nosso número vem do Bling (/contas/receber/boletos → numeroExterno). Se o Sicoob disser que foi pago,
// o app dá a baixa na hora (sem esperar o arquivo de movimentação do dia). Pagamento com atraso sem o valor pago
// informado pelo Sicoob fica para o arquivo do dia (que traz juros e multa certinhos).
const BOLAB_POR_RODADA = 12;
async function conferirBoletosAbertos(env, forcar) {
  const hoje = hojeLocal();
  let st = (await env.BLING_KV.get('bolabertos', 'json')) || {};
  if (st.dia !== hoje || (forcar && st.fim)) st = { dia: hoje, idx: 0, fim: false, pagos: [], aguardando: [], erros: [], conferidos: 0, inicio: Date.now() };
  if (st.fim && !forcar) return st;
  if (!st.lista) {
    const ab = await contasAbertasJanela(env);
    st.lista = ab.filter(c => c.forma === 15 && !ehBlingConta(c) && c.venc && c.venc <= somaDias(hoje, 7) && c.venc >= somaDias(hoje, -120))
      .map(c => ({ id: c.id, valor: c.valor, venc: c.venc, numero: c.numero, origemTipo: c.origemTipo, cliente: c.cliente, doc: c.doc }));
    st.total = st.lista.length;
    if (!forcar) { await env.BLING_KV.put('bolabertos', JSON.stringify(st), { expirationTtl: 7 * 86400 }); return { dia: st.dia, total: st.total, fim: false }; }   // rodada seguinte já consulta
  }
  const fatia = st.lista.slice(st.idx, st.idx + BOLAB_POR_RODADA);
  const nnCache = {};
  for (const c of fatia) {
    st.conferidos++;
    try {
      // nosso número do boleto desta conta (o Bling guarda como numeroExterno)
      const conta = ((await bling(env, '/contas/receber/' + c.id).catch(() => null)) || {}).data || {};
      const origemId = conta.origem && conta.origem.id;
      if (!origemId) continue;
      if (!nnCache[origemId]) nnCache[origemId] = ((await bling(env, '/contas/receber/boletos?idOrigem=' + origemId).catch(() => null)) || {}).data || {};
      const bc = (nnCache[origemId].contas || []).find(x => String(x.id) === String(c.id));
      const nn = bc && String(Number(bc.numeroExterno || 0) || '');
      if (!nn) continue;
      if (await env.BLING_KV.get('bolpago:' + nn)) continue;
      const j = await sicoobCob(env, 'GET', '/boletos?numeroCliente=' + SICOOB_NUM_CLIENTE + '&codigoModalidade=1&nossoNumero=' + encodeURIComponent(nn));
      const bo = (j && j.resultado) || j || {};
      // a consulta do boleto traz o histórico: "LIQUIDAÇÃO - ... - R$1.898,57" (data e valor pago) e "TARIFA ... - R$ 1,60".
      // valorMulta/valorJurosMora do boleto são as REGRAS (%), não o que foi pago — não usar.
      const hist = Array.isArray(bo.listaHistorico) ? bo.listaHistorico : [];
      const liq = hist.find(h => /LIQUIDA/i.test(semAcento(h.descricaoHistorico || '')) && !/BAIXA|ESTORNO|CANCEL/i.test(semAcento(h.descricaoHistorico || '')));
      if (!liq && !/LIQUID/.test(semAcento(String(bo.situacaoBoleto || '')))) continue;
      const valorDe = h => { const m = String((h && h.descricaoHistorico) || '').match(/R\$\s*([\d.]+,\d{2})/); return m ? r2(numBR(m[1])) : 0; };
      const dataLiq = soData(liq && liq.dataHistorico);
      if (!dataLiq) { st.aguardando.push({ nn, contaId: c.id, cliente: c.cliente, valor: c.valor, motivo: 'Sicoob diz pago, sem a data do pagamento' }); continue; }
      const titulo = r2(bo.valor || c.valor), pago = valorDe(liq) || titulo;
      const tarH = hist.find(h => /TARIFA/i.test(semAcento(h.descricaoHistorico || '')) && soData(h.dataHistorico) === dataLiq);
      const extra = r2(pago - titulo);
      if (extra > 0.009) { st.aguardando.push({ nn, contaId: c.id, cliente: c.cliente, valor: pago, motivo: 'pago com juros/multa (R$ ' + extra.toFixed(2).replace('.', ',') + ') — baixa sai pelo arquivo do Sicoob, que separa juros e multa' }); continue; }
      const x = { nossoNumero: nn, seuNumero: String(bo.seuNumero || '').trim(), dataLiquidacao: dataLiq, dataCredito: proxDiaUtil(dataLiq),   // o Sicoob credita no dia útil seguinte
        dataVencimento: soData(bo.dataVencimento) || c.venc, valorTitulo: titulo, juros: extra > 0 ? extra : 0, multa: 0, mora: extra > 0 ? extra : 0, desconto: extra < 0 ? -extra : 0,
        tarifa: valorDe(tarH), pago, valorLiquido: pago, pagadorDoc: dig(bo.pagador && bo.pagador.numeroCpfCnpj), pagadorNome: String((bo.pagador && bo.pagador.nome) || '').trim() };
      const contaObj = { id: c.id, valor: c.valor, numero: c.numero, origemTipo: c.origemTipo, origemId, cliente: c.cliente, situacao: 1 };
      await guardarLiq(env, x, contaObj).catch(() => {});
      const mm = { conta: contaObj, motivo: 'consulta do boleto no Sicoob (09h)' };
      const ex = await executarPlanoBoleto(env, x, mm, 'Sicoob: boleto nº ' + nn + ' pago (consulta das 09h)');
      await retornoRegistrar(env, x, mm, ex.status, { resultado: ex.resultado, juros: ex.juros, principal: ex.principal, dataBaixa: ex.data, historico: ex.historico, fonte: 'consulta das 09h' }).catch(() => {});
      st.pagos.push({ nn, contaId: c.id, cliente: c.cliente, numero: c.numero, valor: x.pago, liq: x.dataLiquidacao });
    } catch (e) { st.erros.push({ contaId: c.id, erro: String(e.message || e).slice(0, 160) }); }
  }
  st.idx += fatia.length;
  st.fim = st.idx >= st.lista.length;
  st.ultimo = Date.now();
  if (st.fim) { delete st.lista; if (st.pagos.length) { await abertosVelho(env); await env.BLING_KV.delete('recAbertas').catch(() => {}); } }
  st.erros = st.erros.slice(-20);
  await env.BLING_KV.put('bolabertos', JSON.stringify(st), { expirationTtl: 7 * 86400 });
  return { dia: st.dia, conferidos: st.conferidos, total: st.total, fim: st.fim, pagos: st.pagos, aguardando: st.aguardando, erros: st.erros };
}


// ======================================================================================================
// ---------------- Vendas no cartão (maquininha / link Sipag) → vínculo com a NF e TEF (ECONF) ----------------
// O app lê o CSV exportado no Portal do Lojista (Minhas Vendas › Realizadas › Exportar) e manda as vendas para cá.
// Cada venda (nº da transação) vira um pagamento do pedido/nota — igual a um PIX — e entra na fila do TEF com
// tPag 03 (crédito) / 04 (débito), bandeira e código de autorização. Não dá baixa no Bling (o cartão liquida depois).
const CNPJ_CREDENCIADORA_SIPAG = '02038232000164';   // Sipag = adquirência do Sicoob (Banco Cooperativo Sicoob S.A.) — confirmar com o Sicoob
const BANDEIRA_TBAND = { visa: '01', mastercard: '02', master: '02', 'american express': '03', amex: '03', sorocred: '04', diners: '05', elo: '06', hipercard: '07', hiper: '07', aura: '08', cabal: '09' };
function tBandDe(nome) { const n = String(nome || '').toLowerCase().trim(); for (const k of Object.keys(BANDEIRA_TBAND)) if (n.indexOf(k) === 0) return BANDEIRA_TBAND[k]; return '99'; }

// contas a receber (qualquer situação) pagas no cartão, agrupadas por pedido/nota, num período
async function cartaoCandidatos(env, ctx, de, ate) {
  const ck = de + ':' + ate;
  if (ctx[ck]) return ctx[ck];
  const fp = ctx.fp || (ctx.fp = await formas(env));
  const contas = await paginas(env, '/contas/receber?tipoFiltroData=E&dataInicial=' + de + '&dataFinal=' + ate, 6);
  const por = {};
  for (const c of contas) {
    const o = c.origem || {};
    if (o.tipoOrigem !== 'notafiscal' && o.tipoOrigem !== 'venda') continue;
    const cod = Number(c.formaPagamento && c.formaPagamento.codigoFiscal);
    const f = fp[c.formaPagamento && c.formaPagamento.id] || {};
    if (!(cod === 3 || cod === 4 || /cart|cr[eé]dito|d[eé]bito/i.test(f.nome || ''))) continue;
    const k = (o.tipoOrigem === 'venda' ? 'pedido' : 'nota') + ':' + o.id;
    const x = por[k] || (por[k] = { tipo: o.tipoOrigem === 'venda' ? 'pedido' : 'nota', id: o.id, numero: String(o.numero || ''), data: o.dataEmissao || c.dataEmissao || '',
      cliente: (c.contato && c.contato.nome) || '', valorCartao: 0, totalDoc: Number(o.valor || 0), contas: [] });
    x.valorCartao = Math.round((x.valorCartao + Number(c.valor || 0)) * 100) / 100;
    x.contas.push(Number(c.valor || 0));
  }
  return (ctx[ck] = Object.values(por));
}

async function cartaoRegistrar(env, v, doc, como) {
  const key = 'CARD-' + v.nsu;
  const kd = 'pagosdoc:' + doc.tipo + ':' + doc.id;
  const pd = (await env.BLING_KV.get(kd, 'json')) || [];
  if (!pd.some(x => x.e2e === key)) {
    pd.push({ e2e: key, cartao: true, valor: v.total, horario: v.iso, pagador: 'Cartão ' + v.bandeira + (v.parcelas > 1 ? ' ' + v.parcelas + 'x' : ''), origem: 'cartao',
      cAut: v.aut, tBand: tBandDe(v.bandeira), bandeira: v.bandeira, credDeb: v.credDeb, parcelas: v.parcelas, ec: v.ec });
    await env.BLING_KV.put(kd, JSON.stringify(pd), { expirationTtl: 400 * 86400 });
  }
  await env.BLING_KV.put('docmeta:' + doc.tipo + ':' + doc.id, JSON.stringify({ numero: doc.numero || '', cliente: doc.cliente || '', doc: '', total: Number(doc.totalDoc || v.total), aReceber: Number(doc.totalDoc || v.total), data: doc.data || '' }), { expirationTtl: 400 * 86400 });
  v.vinculo = { tipo: doc.tipo, id: doc.id, numero: doc.numero, cliente: doc.cliente, como };
  await env.BLING_KV.put('cartao:' + v.nsu, JSON.stringify(v), { expirationTtl: 400 * 86400 });
  await logAcao(env, { acao: 'cartao', modo: 'real', tipo: doc.tipo, id: doc.id, numero: doc.numero, cliente: doc.cliente, valor: v.total,
    detalhe: 'Venda no cartão ' + v.bandeira + ' (' + (v.credDeb === 'D' ? 'débito' : 'crédito') + (v.parcelas > 1 ? ' ' + v.parcelas + 'x' : '') + ', aut. ' + v.aut + ') de R$ ' + v.total.toFixed(2) + ' em ' + v.dataBr + ' vinculada (' + como + ')' });
  await env.BLING_KV.delete('cache:abertos');
}

function soDia(iso) { return String(iso || '').slice(0, 10); }
async function cartaoJaPago(env, c, nsu) {
  const pd = (await env.BLING_KV.get('pagosdoc:' + c.tipo + ':' + c.id, 'json')) || [];
  return Math.round(pd.filter(x => x.cartao && x.e2e !== 'CARD-' + nsu).reduce((t, x) => t + Number(x.valor || 0), 0) * 100) / 100;
}
async function cartaoTentarCasar(env, v, ctx) {
  const de = somaDias(v.dia, -10), ate = [somaDias(v.dia, 20), hojeLocal()].sort()[0];
  const todos = await cartaoCandidatos(env, ctx, de, ate);
  // mesmo valor do total no cartão do pedido/nota, ou de uma das parcelas/contas (cliente que pagou em mais de um cartão)
  const cands = todos.filter(c => Math.abs(c.valorCartao - v.total) <= 0.10 || c.contas.some(x => Math.abs(x - v.total) <= 0.10));
  const livres = [];
  for (const c of cands) if ((await cartaoJaPago(env, c, v.nsu)) + v.total <= c.valorCartao + 0.10) livres.push(c);
  const notas = livres.filter(c => c.tipo === 'nota');
  const unico = notas.length === 1 ? notas[0] : (!notas.length && livres.length === 1 ? livres[0] : null);
  v.sugestoes = livres.slice(0, 6).map(c => ({ tipo: c.tipo, id: c.id, numero: c.numero, cliente: c.cliente, data: soDia(c.data), valor: c.valorCartao }));
  if (unico) { await cartaoRegistrar(env, v, unico, 'automático: mesmo valor no cartão'); return true; }
  return false;
}
// cliente que dividiu o pagamento em 2 ou 3 cartões no mesmo dia: a soma bate com o total no cartão de um pedido/nota
async function cartaoCasarDivididas(env, pend, ctx) {
  let n = 0;
  const porDia = {};
  for (const v of pend) (porDia[v.dia] = porDia[v.dia] || []).push(v);
  for (const dia of Object.keys(porDia)) {
    const L = porDia[dia].filter(v => !v.vinculo);
    if (L.length < 2) continue;
    const todos = await cartaoCandidatos(env, ctx, somaDias(dia, -10), [somaDias(dia, 20), hojeLocal()].sort()[0]);
    const combos = [];
    for (let a = 0; a < L.length; a++) for (let b = a + 1; b < L.length; b++) { combos.push([L[a], L[b]]); for (let c = b + 1; c < L.length; c++) combos.push([L[a], L[b], L[c]]); }
    for (const grupo of combos) {
      if (grupo.some(v => v.vinculo)) continue;
      const soma = Math.round(grupo.reduce((t, v) => t + v.total, 0) * 100) / 100;
      const cands = [];
      for (const c of todos) if (Math.abs(c.valorCartao - soma) <= 0.10 && (await cartaoJaPago(env, c, '')) < 0.01) cands.push(c);
      const notas = cands.filter(c => c.tipo === 'nota');
      const unico = notas.length === 1 ? notas[0] : (!notas.length && cands.length === 1 ? cands[0] : null);
      if (!unico) continue;
      for (const v of grupo) { await cartaoRegistrar(env, v, unico, 'automático: pago em ' + grupo.length + ' cartões, soma R$ ' + soma.toFixed(2)); n++; }
    }
  }
  return n;
}

async function cartaoImportar(env, b) {
  const lista = Array.isArray(b.vendas) ? b.vendas.slice(0, 400) : [];
  const ctx = {}; const out = { ok: true, recebidas: lista.length, novas: 0, jaImportadas: 0, vinculadas: 0, pendentes: 0, ignoradas: 0, canceladas: 0 };
  for (const x of lista) {
    const nsu = String(x.nsu || '').replace(/[^\w-]/g, '').slice(0, 40);
    if (!nsu) continue;
    if (/cancel|negad|desfeit/i.test(String(x.status || '')) || (x.cancel && x.cancel !== '000' && x.cancel !== '-')) { out.canceladas++; continue; }
    const ant = await env.BLING_KV.get('cartao:' + nsu, 'json');
    if (ant && (ant.vinculo || ant.ignorado)) { out.jaImportadas++; continue; }
    const m = String(x.dataHora || '').match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) continue;
    const v = { nsu, ec: String(x.ec || ''), dia: m[3] + '-' + m[2] + '-' + m[1], dataBr: m[1] + '/' + m[2] + '/' + m[3] + ' ' + m[4] + ':' + m[5],
      iso: new Date(Date.parse(m[3] + '-' + m[2] + '-' + m[1] + 'T' + m[4] + ':' + m[5] + ':' + (m[6] || '00') + '-03:00')).toISOString(),
      bandeira: String(x.bandeira || '').trim(), credDeb: String(x.credDeb || 'C').trim().toUpperCase().slice(0, 1) === 'D' ? 'D' : 'C',
      parcelas: Math.max(1, Number(x.parcelas || 1)), aut: String(x.aut || '').trim().slice(0, 20), total: Math.round(Number(x.total || 0) * 100) / 100,
      captura: String(x.captura || ''), importadoEm: Date.now(), por: String(b.usuario || '').slice(0, 60) };
    if (!v.total || !v.aut) continue;
    if (!ant) out.novas++;
    try {
      if (await cartaoTentarCasar(env, v, ctx)) out.vinculadas++;
      else { await env.BLING_KV.put('cartao:' + nsu, JSON.stringify(v), { expirationTtl: 400 * 86400 }); out.pendentes++; }
    } catch (e) { v.erro = String(e.message || e).slice(0, 200); await env.BLING_KV.put('cartao:' + nsu, JSON.stringify(v), { expirationTtl: 400 * 86400 }); out.pendentes++; }
  }
  // segunda passada: vendas divididas em mais de um cartão
  try {
    const pend = (await cartaoPendentes(env)).pendentes;
    const n = await cartaoCasarDivididas(env, pend, ctx);
    out.vinculadas += n; out.pendentes = Math.max(0, out.pendentes - n);
  } catch (e) {}
  await env.BLING_KV.put('cartao:ultimaImportacao', JSON.stringify({ quando: Date.now(), por: String(b.usuario || '').slice(0, 60), resumo: out }));
  return out;
}

async function cartaoPendentes(env) {
  const out = []; let cur;
  do {
    const l = await env.BLING_KV.list({ prefix: 'cartao:', cursor: cur });
    for (const k of l.keys) {
      if (k.name === 'cartao:ultimaImportacao') continue;
      const v = await env.BLING_KV.get(k.name, 'json');
      if (v && !v.vinculo && !v.ignorado) out.push(v);
    }
    cur = l.list_complete ? null : l.cursor;
  } while (cur);
  out.sort((a, b) => String(b.iso).localeCompare(String(a.iso)));
  return { ok: true, pendentes: out, ultima: await env.BLING_KV.get('cartao:ultimaImportacao', 'json') };
}

async function cartaoVincular(env, b) {
  const v = await env.BLING_KV.get('cartao:' + String(b.nsu || ''), 'json');
  if (!v) return { ok: false, erro: 'Venda não encontrada.' };
  if (b.ignorar) { v.ignorado = { por: String(b.usuario || '').slice(0, 60), quando: Date.now() }; await env.BLING_KV.put('cartao:' + v.nsu, JSON.stringify(v), { expirationTtl: 400 * 86400 }); return { ok: true }; }
  if (!b.tipo || !b.id) return { ok: false, erro: 'Escolha o pedido/nota.' };
  await cartaoRegistrar(env, v, { tipo: b.tipo, id: b.id, numero: String(b.numero || ''), cliente: String(b.cliente || ''), totalDoc: Number(b.total || 0), data: String(b.data || '') }, 'manual' + (b.usuario ? ' — ' + String(b.usuario).slice(0, 60) : ''));
  return { ok: true };
}


// ===================== BAIXA CARTÃO DE CRÉDITO (Raul, 16/12/2026) =====================
// App: Financeiro › Contas a pagar › Baixa Cartão de crédito. O Raul sobe o PDF da fatura (qualquer cartão); o app lê os
// lançamentos e compara com as contas a pagar do Bling daquele cartão (forma de pagamento) e daquele vencimento.
// Nada aqui usa Sicoob/DDA. Só Bling. Baixa: só depois de tudo conciliado, todas com a mesma data, conta financeira e histórico.
// Limite de chamadas do Worker: detalhes e nomes vão em lotes (o app chama /cartao/detalhes até completar); baixa em lotes de 8.
async function cartaoContas(env, venc, forma, dias) {
  venc = soData(venc); if (!venc) return { ok: false, erro: 'Informe o vencimento da fatura.' };
  const d = Math.min(Math.max(Number(dias || 7), 0), 20);
  const formasSel = String(forma || '').split(',').map(dig).filter(Boolean);
  const L = await pagarListar(env, 'dataVencimento', somaDias(venc, -d), somaDias(venc, d), 6);
  const fp = await formas(env);
  const det = (await env.BLING_KV.get('cache:cpdet', 'json')) || {};
  const contas = L.filter(c => [1, 2, 3].includes(Number(c.situacao))).map(c => {
    const fid = String((c.formaPagamento && c.formaPagamento.id) || '');
    const x = det[c.id] || {};
    return { id: String(c.id), valor: r2(c.valor), venc: soData(c.vencimento), situacao: Number(c.situacao), contatoId: String((c.contato && c.contato.id) || ''),
      formaId: fid, forma: (fp[fid] && fp[fid].nome) || '', emissao: x.e || soData(c.dataEmissao) || '', historico: x.h || '', documento: x.n || '', saldo: x.s != null ? x.s : null, temDet: !!det[c.id] };
  });
  const doCartao = formasSel.length ? contas.filter(c => formasSel.includes(c.formaId)) : contas;
  // outras contas com crédito no nome da forma (lançadas com o cartão errado) — só para mostrar como "outra forma"
  const outras = formasSel.length ? contas.filter(c => !formasSel.includes(c.formaId) && /cr[eé]dito|cart[aã]o/i.test(c.forma)) : [];
  const info = await contatosInfo(env, doCartao.concat(outras).map(c => c.contatoId), 15);
  doCartao.concat(outras).forEach(c => { const k = info.cache[c.contatoId] || {}; c.fornecedor = k.n || (c.contatoId ? 'Fornecedor #' + c.contatoId : '(sem fornecedor)'); c.doc = k.d || ''; });
  return { ok: true, venc, dias: d, contas: doCartao, outras, faltamNomes: info.faltam, faltamDetalhes: doCartao.filter(c => !c.temDet).map(c => c.id) };
}
async function cartaoDetalhes(env, ids) {
  ids = [...new Set((ids || []).map(dig).filter(Boolean))].slice(0, 14);
  const det = (await env.BLING_KV.get('cache:cpdet', 'json')) || {};
  const out = {}; let novos = 0; const contatos = [];
  for (const id of ids) {
    const c = ((await bling(env, '/contas/pagar/' + id).catch(() => null)) || {}).data;
    if (!c) continue;
    det[id] = { h: String(c.historico || '').slice(0, 160), n: String(c.numeroDocumento || '').slice(0, 40), e: soData(c.dataEmissao) || '', s: r2(Number(c.saldo != null ? c.saldo : c.valor)) };
    out[id] = det[id]; novos++;
    if (c.contato && c.contato.id) contatos.push(String(c.contato.id));
  }
  if (novos) {
    const chaves = Object.keys(det); if (chaves.length > 3000) chaves.slice(0, chaves.length - 3000).forEach(k => delete det[k]);
    await env.BLING_KV.put('cache:cpdet', JSON.stringify(det));
  }
  const info = await contatosInfo(env, contatos, 16);
  const nomes = {}; contatos.forEach(cid => { const k = info.cache[cid]; if (k) nomes[cid] = { n: k.n, d: k.d }; });
  return { ok: true, det: out, nomes };
}
function cartaoChave(ch) { const m = String(ch || '').match(/^[0-9,]{1,40}_\d{4}-\d{2}-\d{2}$/); return m ? 'cartao:conc:' + m[0] : ''; }
async function cartaoEstadoLer(env, chave) {
  const k = cartaoChave(chave); if (!k) return { ok: false, erro: 'Chave inválida.' };
  return { ok: true, estado: (await env.BLING_KV.get(k, 'json')) || null };
}
async function cartaoEstadoSalvar(env, b, quem) {
  const k = cartaoChave(b.chave); if (!k) return { ok: false, erro: 'Chave inválida.' };
  const e = b.estado || {}; const txt = JSON.stringify(Object.assign({}, e, { salvoEm: Date.now(), salvoPor: String(quem || b.usuario || '').slice(0, 60) }));
  if (txt.length > 400000) return { ok: false, erro: 'Fatura grande demais para guardar.' };
  await env.BLING_KV.put(k, txt, { expirationTtl: 400 * 86400 });
  return { ok: true };
}
// Baixa das contas ligadas à fatura: mesma data, mesma conta financeira (portador) e o mesmo histórico em todas.
// A API pública do Bling só baixa uma conta por vez (um borderô por conta); por isso todas levam o mesmo histórico
// "Fatura <cartão> venc. dd/mm/aaaa — pagamento agrupado", para aparecerem juntas no Caixas e Bancos.
async function cartaoBaixar(env, b, quem) {
  const ids = [...new Set((b.ids || []).map(dig).filter(Boolean))];
  if (!ids.length) return { ok: false, erro: 'Nenhuma conta para baixar.' };
  if (ids.length > 8) return { ok: false, erro: 'Mande no máximo 8 contas por vez.' };
  const data = soData(b.data); if (!data) return { ok: false, erro: 'Informe a data do pagamento da fatura.' };
  const portador = Number(dig(b.portador)); if (!portador) return { ok: false, erro: 'Escolha a conta financeira que pagou a fatura.' };
  const historico = String(b.historico || '').slice(0, 200);
  const itens = [];
  for (const id of ids) {
    try {
      const c = ((await bling(env, '/contas/pagar/' + id).catch(() => null)) || {}).data;
      if (!c) { itens.push({ id, ok: false, erro: 'Não achei a conta no Bling.' }); continue; }
      if (Number(c.situacao) === 2) { itens.push({ id, ok: true, jaPaga: true }); continue; }
      if (![1, 3].includes(Number(c.situacao))) { itens.push({ id, ok: false, erro: 'Conta não está em aberto (situação ' + c.situacao + ').' }); continue; }
      const valor = r2(Number(c.saldo != null && Number(c.saldo) > 0 ? c.saldo : c.valor));
      const corpo = { data, usarDataVencimento: false, portador: { id: portador }, historico: historico || String(c.historico || '').slice(0, 200), taxa: 0, juro: 0, desconto: 0, acrescimo: 0, valorPago: valor };
      if (c.categoria && c.categoria.id) corpo.categoria = { id: Number(c.categoria.id) };
      await blingEnviar(env, 'POST', '/contas/pagar/' + id + '/baixar', corpo);
      itens.push({ id, ok: true, valor });
    } catch (e) { itens.push({ id, ok: false, erro: String(e.message || e).slice(0, 200) }); }
  }
  const okIds = itens.filter(i => i.ok && !i.jaPaga).map(i => i.id);
  if (okIds.length) await logAcao(env, { origem: 'cartao', acao: 'baixa_fatura_cartao', contaId: okIds.join(','), valor: r2(itens.reduce((t, i) => t + (i.valor || 0), 0)), por: String(quem || b.usuario || '').slice(0, 60), chave: String(b.chave || '').slice(0, 60) });
  return { ok: true, itens };
}

// ======================================================================================================
// ---------------- Notas contra o nosso CNPJ (Compras › Entrada de NF, mod36) — Raul, 23/12/2026 ----------------
// Uma vez por dia, às 17h35, pergunta à SEFAZ (NFeDistribuicaoDFe, Ambiente Nacional) o que saiu contra o CNPJ da JDFER
// e guarda. A SEFAZ entrega por número de sequência (NSU): o Worker guarda o último e só pede o que veio depois.
// A busca é SÓ LEITURA. A única coisa que registra algo na SEFAZ é o botão Lançar (ciência da operação, nfentPreparar), nota por nota.
// Nada aqui grava no Bling. Nota sem manifestação vem só como resumo
// (fornecedor, valor, data, chave); o XML completo é guardado quando a SEFAZ já o entrega.
// KV: nfent:estado {ultNSU, maxNSU, ...} · nfent:m:AAAA-MM {chave: item} (mês tirado da própria chave) · nfent:xml:<chave>
// Conexão: mesmo certificado do ECONF (binding SICOOB_MTLS).
const NFENT_URL = 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx';
const NFENT_WSDL = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe';
const NFENT_HORA = 17, NFENT_ESPERA = 62 * 60e3;   // a SEFAZ bloqueia quem repete a consulta em menos de 1 hora
const NFENT_LOTES = 4, NFENT_DETALHES = 8;         // por rodada (plano grátis: 50 chamadas externas por execução, divididas com as outras rotinas)

const nfentMes = (chave) => '20' + chave.slice(2, 4) + '-' + chave.slice(4, 6);
const nfentChaveOk = (c) => {
  if (!/^\d{44}$/.test(c) || Number(c.slice(4, 6)) < 1 || Number(c.slice(4, 6)) > 12) return false;
  let s = 0, p = 2; for (let i = 42; i >= 0; i--) { s += Number(c[i]) * p; p = p === 9 ? 2 : p + 1; }
  const r = s % 11; return Number(c[43]) === (r < 2 ? 0 : 11 - r);
};
const nfentTexto = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');
const nfentBloco = (x, t) => { const m = String(x).match(new RegExp('<(?:\\w+:)?' + t + '(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?' + t + '>')); return m ? m[1] : ''; };
async function nfentGunzip(b64) {
  return await new Response(new Blob([b64de(b64)]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

// Um documento da SEFAZ → { chave, campos } | { chave, evento } | null
function nfentLer(xml) {
  if (/<(?:\w+:)?resNFe[\s>]/.test(xml)) {
    const chave = tagXml(xml, 'chNFe'); if (!nfentChaveOk(chave)) return null;
    return { chave, campos: { cnpj: tagXml(xml, 'CNPJ') || tagXml(xml, 'CPF'), nome: nfentTexto(tagXml(xml, 'xNome')), em: tagXml(xml, 'dhEmi').slice(0, 10), total: Number(tagXml(xml, 'vNF')) || 0,
      tp: tagXml(xml, 'tpNF'), cancelada: tagXml(xml, 'cSitNFe') === '3' } };
  }
  if (/<(?:\w+:)?(?:procEventoNFe|resEvento)[\s>]/.test(xml)) {
    const chave = tagXml(xml, 'chNFe'); if (!nfentChaveOk(chave)) return null;
    return { chave, evento: tagXml(xml, 'tpEvento'), quando: (tagXml(xml, 'dhEvento') || '').slice(0, 10) };
  }
  if (/<(?:\w+:)?nfeProc[\s>]/.test(xml)) {
    const chave = tagXml(nfentBloco(xml, 'protNFe'), 'chNFe') || ((xml.match(/Id="NFe(\d{44})"/) || [])[1] || ''); if (!nfentChaveOk(chave)) return null;
    const emit = nfentBloco(xml, 'emit'), dest = nfentBloco(xml, 'dest');
    if (tagXml(dest, 'CNPJ') !== ECONF_CNPJ) return null;   // somos só transportador ou terceiro autorizado: não é nota de entrada nossa
    return { chave, xml, campos: { cnpj: tagXml(emit, 'CNPJ') || tagXml(emit, 'CPF'), nome: nfentTexto(tagXml(emit, 'xNome')), em: tagXml(nfentBloco(xml, 'ide'), 'dhEmi').slice(0, 10),
      total: Number(tagXml(nfentBloco(xml, 'ICMSTot'), 'vNF')) || 0, tp: tagXml(nfentBloco(xml, 'ide'), 'tpNF'), temXml: true } };
  }
  return null;
}

async function nfentConsultar(env, miolo) {
  const soap = '<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>' +
    '<nfeDistDFeInteresse xmlns="' + NFENT_WSDL + '"><nfeDadosMsg><distDFeInt xmlns="' + ECONF_NS + '" versao="1.01"><tpAmb>1</tpAmb><cUFAutor>52</cUFAutor><CNPJ>' + ECONF_CNPJ + '</CNPJ>' + miolo +
    '</distDFeInt></nfeDadosMsg></nfeDistDFeInteresse></soap12:Body></soap12:Envelope>';
  const r = await env.SICOOB_MTLS.fetch(NFENT_URL, { method: 'POST', headers: { 'Content-Type': 'application/soap+xml; charset=utf-8; action="' + NFENT_WSDL + '/nfeDistDFeInteresse"' }, body: soap });
  const t = await r.text(), ret = nfentBloco(t, 'retDistDFeInt');
  if (!ret) throw new Error('A SEFAZ não respondeu como esperado (HTTP ' + r.status + ').');
  const docs = [];
  for (const m of ret.matchAll(/<(?:\w+:)?docZip\s[^>]*>([^<]+)</g)) docs.push(await nfentGunzip(m[1].replace(/\s+/g, '')));
  return { cStat: tagXml(ret, 'cStat'), motivo: nfentTexto(tagXml(ret, 'xMotivo')), ultNSU: tagXml(ret, 'ultNSU'), maxNSU: tagXml(ret, 'maxNSU'), docs };
}

// Junta documentos nos meses guardados. Devolve as chaves mexidas.
async function nfentGuardar(env, meses, docs) {
  const mexidas = [];
  for (const x of docs) {
    const d = nfentLer(x); if (!d || d.chave.slice(6, 20) === ECONF_CNPJ) continue;   // a nossa própria emissão não entra
    const it = await nfentItem(env, meses, d.chave);
    if (d.evento) { if (d.evento === '110111' || d.evento === '110112') it.cancelada = true; else if (d.evento === '110110') it.cce = d.quando || true; }
    else { const canc = it.cancelada || d.campos.cancelada; Object.assign(it, d.campos); it.cancelada = !!canc; it.sefaz = true; }
    if (d.xml) await env.BLING_KV.put('nfent:xml:' + d.chave, d.xml);
    mexidas.push(d.chave);
  }
  return mexidas;
}
async function nfentItem(env, meses, chave) {
  const m = nfentMes(chave);
  if (!meses[m]) meses[m] = { d: (await env.BLING_KV.get('nfent:m:' + m, 'json')) || {} };
  meses[m].mexeu = true;
  return meses[m].d[chave] || (meses[m].d[chave] = { n: String(Number(chave.slice(25, 34))), serie: String(Number(chave.slice(22, 25))), cnpj: chave.slice(6, 20), visto: Date.now() });
}
async function nfentSalvar(env, meses, st) {
  for (const m of Object.keys(meses)) if (meses[m].mexeu) { await env.BLING_KV.put('nfent:m:' + m, JSON.stringify(meses[m].d)); meses[m].mexeu = false; if (!st.meses.includes(m)) st.meses.push(m); }
  st.meses.sort();
  await env.BLING_KV.put('nfent:estado', JSON.stringify(st));
}

// Quais já têm entrada no Bling (nota de entrada com a mesma chave). A data da entrada e o valor vêm do detalhe, alguns por rodada.
async function nfentCruzar(env, meses, st) {
  const desde = st.bling ? somaDias(hojeLocal(), -100) : somaDias(hojeLocal(), -180);
  const lista = await paginas(env, '/nfe?tipo=0&dataEmissaoInicial=' + encodeURIComponent(desde + ' 00:00:00') + '&dataEmissaoFinal=' + encodeURIComponent(hojeLocal() + ' 23:59:59'), 6);
  const achadas = new Set();
  for (const n of lista) {
    const c = String(n.chaveAcesso || '').replace(/\D/g, '');
    if (!nfentChaveOk(c) || c.slice(6, 20) === ECONF_CNPJ) continue;
    achadas.add(c);
    const m = nfentMes(c); if (!meses[m]) meses[m] = { d: (await env.BLING_KV.get('nfent:m:' + m, 'json')) || {} };
    const ja = meses[m].d[c]; if (ja && ja.bling === n.id) continue;
    const it = await nfentItem(env, meses, c);
    it.bling = n.id; delete it.entrada;
    if (!it.nome) it.nome = String((n.contato && n.contato.nome) || ''); if (!it.em) it.em = String(n.dataEmissao || '').slice(0, 10);
  }
  // sumiu do Bling (nota excluída lá): volta para "sem entrada"
  for (const m of st.meses) if (m > desde.slice(0, 7)) {
    if (!meses[m]) meses[m] = { d: (await env.BLING_KV.get('nfent:m:' + m, 'json')) || {} };
    for (const c of Object.keys(meses[m].d)) { const it = meses[m].d[c]; if (it.bling && (it.em || '') > desde && !achadas.has(c)) { delete it.bling; delete it.entrada; meses[m].mexeu = true; } }
  }
  st.bling = Date.now();
}
async function nfentDetalhar(env, meses, st) {
  let n = 0, falta = 0;
  for (const m of [...new Set(st.meses.concat(Object.keys(meses)))].sort().reverse()) {
    if (!meses[m]) meses[m] = { d: (await env.BLING_KV.get('nfent:m:' + m, 'json')) || {} };
    for (const it of Object.values(meses[m].d)) {
      if (!it.bling || it.entrada !== undefined) continue;
      if (n >= NFENT_DETALHES) { falta++; continue; }
      n++;
      const d = ((await bling(env, '/nfe/' + it.bling).catch(() => null)) || {}).data; if (!d) { falta++; continue; }
      const e = String(d.dataOperacao || '').slice(0, 10); it.entrada = /^20\d\d-/.test(e) ? e : '';
      if (!it.total) it.total = Number(d.valorNota) || 0;
      meses[m].mexeu = true;
    }
  }
  st.falta = falta;
}

// A rodada completa. A SEFAZ e o Bling são independentes: se um falhar, o outro continua.
async function nfentAtualizar(env, origem, forcarSefaz) {
  const trava = await env.BLING_KV.get('nfent:trava');
  if (trava && Date.now() - Number(trava) < 180000) return { ok: false, ocupado: true, erro: 'Já tem uma atualização rodando. Tente em 3 minutos.' };
  await env.BLING_KV.put('nfent:trava', String(Date.now()), { expirationTtl: 180 });
  try {
    const st = Object.assign({ ultNSU: '0', maxNSU: '0', meses: [] }, (await env.BLING_KV.get('nfent:estado', 'json')) || {}), meses = {};
    const esperar = Number(st.liberaEm || 0) - Date.now();
    if (forcarSefaz && esperar <= 0) {
      st.erroSefaz = '';
      try {
        if (!env.SICOOB_MTLS) throw new Error('Sem o certificado de conexão no servidor.');
        for (let i = 0; i < NFENT_LOTES; i++) {
          const r = await nfentConsultar(env, '<distNSU><ultNSU>' + String(st.ultNSU).padStart(15, '0') + '</ultNSU></distNSU>');
          st.consulta = Date.now(); st.cStat = r.cStat; st.motivo = r.motivo;
          if (r.cStat === '138') { await nfentGuardar(env, meses, r.docs); st.ultNSU = r.ultNSU; st.maxNSU = r.maxNSU; await nfentSalvar(env, meses, st); }
          else if (r.cStat === '137') { if (Number(r.ultNSU)) st.ultNSU = r.ultNSU; if (Number(r.maxNSU)) st.maxNSU = r.maxNSU; }
          else { if (r.cStat === '656' && Number(r.ultNSU) > Number(st.ultNSU)) st.ultNSU = r.ultNSU; st.erroSefaz = 'SEFAZ ' + r.cStat + ': ' + r.motivo; }
          if (r.cStat !== '138' || Number(st.ultNSU) >= Number(st.maxNSU)) { st.liberaEm = Date.now() + NFENT_ESPERA; st.emDia = !st.erroSefaz; break; }
          st.emDia = false;
        }
      } catch (e) { st.erroSefaz = String(e.message || e).slice(0, 200); st.emDia = false; st.liberaEm = Date.now() + 10 * 60e3; }
    }
    st.erroBling = '';
    try { await nfentCruzar(env, meses, st); await nfentDetalhar(env, meses, st); } catch (e) { st.erroBling = String(e.message || e).slice(0, 200); }
    st.rodou = Date.now(); st.origem = origem;
    await nfentSalvar(env, meses, st);
    return { ok: true, esperar: forcarSefaz && esperar > 0 ? Math.ceil(esperar / 60000) : 0, estado: st };
  } finally { await env.BLING_KV.delete('nfent:trava').catch(() => {}); }
}

// Rodadas das 17h35 às 17h59: a 1ª busca tudo; as outras só terminam o que faltou (muitas notas, SEFAZ fora do ar, detalhes do Bling).
// Não começa antes porque às 17h rodam o registro de boletos e as tarifas, que gastam as 50 chamadas da execução.
async function nfentAgendado(env) {
  const h = new Date(Date.now() - 3 * 3600e3), min = h.getUTCMinutes();
  if (h.getUTCHours() !== NFENT_HORA || min < 35) return;
  if (min < 50 && !fimDeSemana(hojeLocal())) { const j = await env.BLING_KV.get('remapi:job', 'json'); if (j && j.dia === hojeLocal() && !j.fim) return; }   // boletos ainda na fila: espera
  const k = 'nfent:dia:' + hojeLocal(), d = (await env.BLING_KV.get(k, 'json')) || { n: 0 };
  if (d.fim || d.n >= 5) return;
  const r = await nfentAtualizar(env, 'automático 17h', !d.sefaz);
  if (r.ocupado) return;
  const st = r.estado; d.n++; d.sefaz = d.sefaz || !!st.emDia || st.cStat === '656'; d.fim = d.sefaz && !st.erroBling && !st.falta;
  await env.BLING_KV.put(k, JSON.stringify(d), { expirationTtl: 3 * 86400 });
  if (d.n >= 5 && !d.fim && (st.erroSefaz || st.erroBling)) await registrarErro(env, 'Notas contra o CNPJ (17h): ' + (st.erroSefaz || st.erroBling));
}

async function nfentLista(env) {
  const st = (await env.BLING_KV.get('nfent:estado', 'json')) || { meses: [] };
  const ms = (st.meses || []).slice().sort().reverse().slice(0, 24), itens = [];
  const vs = await Promise.all(ms.map(m => env.BLING_KV.get('nfent:m:' + m, 'json')));
  vs.forEach(v => { for (const c of Object.keys(v || {})) itens.push(Object.assign({ chave: c }, v[c])); });
  itens.sort((a, b) => String(b.em || '').localeCompare(String(a.em || '')) || Number(b.n) - Number(a.n));
  return { ok: true, itens, estado: { rodou: st.rodou || 0, consulta: st.consulta || 0, erroSefaz: st.erroSefaz || '', erroBling: st.erroBling || '', emDia: !!st.emDia, falta: st.falta || 0, liberaEm: st.liberaEm || 0 } };
}

// Limite da SEFAZ: 20 consultas por chave a cada hora. Paramos em 16 para sobrar para o Bling.
const NFENT_SEM_COTA = 'Muitas notas consultadas nesta hora (limite da SEFAZ). Tente de novo na próxima hora.';
async function nfentCota(env) {
  const k = 'nfent:hora:' + new Date().toISOString().slice(0, 13), usadas = Number(await env.BLING_KV.get(k)) || 0;
  if (usadas >= 16) return false;
  await env.BLING_KV.put(k, String(usadas + 1), { expirationTtl: 7200 });
  return true;
}
// A nota já está no Bling AGORA? (consulta ao vivo, para nunca lançar duas vezes). Erro do Bling sobe: sem certeza, não lança.
async function nfentNoBling(env, chave) {
  const m = nfentMes(chave), fim = somaDias(somaDias(m + '-28', 5).slice(0, 7) + '-01', 1);
  const l = ((await bling(env, '/nfe?tipo=0&limite=100&chaveAcesso=' + chave + '&dataEmissaoInicial=' + encodeURIComponent(somaDias(m + '-01', -1) + ' 00:00:00') + '&dataEmissaoFinal=' + encodeURIComponent(fim + ' 23:59:59'))) || {}).data || [];
  return l.find(x => String(x.chaveAcesso || '').replace(/\D/g, '') === chave) || null;
}
// Ciência da Operação (evento 210210) no Ambiente Nacional: diz à SEFAZ que sabemos da nota (não confirma a compra) e libera o XML.
const NFENT_EVT_URL = 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx';
async function nfentCiencia(env, chave) {
  const a1 = await econfCarregarA1(env); if (!a1) throw new Error('O certificado de assinatura não está no servidor.');
  const id = 'ID210210' + chave + '01', enc = new TextEncoder();
  const corpo = '<cOrgao>91</cOrgao><tpAmb>1</tpAmb><CNPJ>' + ECONF_CNPJ + '</CNPJ><chNFe>' + chave + '</chNFe><dhEvento>' + horaBrasilia(Date.now() - 30000) + '</dhEvento><tpEvento>210210</tpEvento>' +
    '<nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>Ciencia da Operacao</descEvento></detEvento>';
  const digest = b64em(await crypto.subtle.digest('SHA-1', enc.encode('<infEvento xmlns="' + ECONF_NS + '" Id="' + id + '">' + corpo + '</infEvento>')));
  const sig = b64em(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', a1.key, enc.encode(econfSignedInfo(id, digest, true))));
  const evento = '<evento xmlns="' + ECONF_NS + '" versao="1.00"><infEvento Id="' + id + '">' + corpo + '</infEvento><Signature xmlns="' + ECONF_DS + '">' + econfSignedInfo(id, digest, false) +
    '<SignatureValue>' + sig + '</SignatureValue><KeyInfo><X509Data><X509Certificate>' + a1.cert + '</X509Certificate></X509Data></KeyInfo></Signature></evento>';
  const soap = '<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>' +
    '<nfeDadosMsg xmlns="' + ECONF_WSDL + '"><envEvento xmlns="' + ECONF_NS + '" versao="1.00"><idLote>' + horaBrasilia().slice(0, 19).replace(/\D/g, '') + '</idLote>' + evento + '</envEvento></nfeDadosMsg></soap12:Body></soap12:Envelope>';
  const r = await env.SICOOB_MTLS.fetch(NFENT_EVT_URL, { method: 'POST', headers: { 'Content-Type': 'application/soap+xml; charset=utf-8; action="' + ECONF_WSDL + '/nfeRecepcaoEvento"' }, body: soap });
  const t = await r.text(), ret = nfentBloco(t, 'retEvento') || nfentBloco(t, 'retEnvEvento');
  if (!ret) throw new Error('A SEFAZ não respondeu ao registro da ciência (HTTP ' + r.status + ').');
  return { cStat: tagXml(ret, 'cStat'), motivo: nfentTexto(tagXml(ret, 'xMotivo')), nProt: tagXml(ret, 'nProt') };
}
// Botão Lançar: confere no Bling, registra a ciência (se precisar) e devolve o XML completo. Quem importa no Bling é a pessoa, na tela do Bling.
async function nfentPreparar(env, chave, quem) {
  chave = String(chave || '').replace(/\D/g, '');
  if (!nfentChaveOk(chave) || chave.slice(6, 20) === ECONF_CNPJ) return { ok: false, erro: 'Chave inválida.' };
  const st = Object.assign({ ultNSU: '0', maxNSU: '0', meses: [] }, (await env.BLING_KV.get('nfent:estado', 'json')) || {}), m = nfentMes(chave);
  const meses = { [m]: { d: (await env.BLING_KV.get('nfent:m:' + m, 'json')) || {} } }, it = meses[m].d[chave];
  if (!it) return { ok: false, erro: 'Esta nota não está na lista. Bipe a nota primeiro.' };
  const nb = await nfentNoBling(env, chave);
  if (nb) { if (it.bling !== nb.id) { it.bling = nb.id; delete it.entrada; meses[m].mexeu = true; await nfentSalvar(env, meses, st); } return { ok: true, jaLancada: true, item: Object.assign({ chave }, it) }; }
  if (it.cancelada) return { ok: false, erro: 'Esta nota foi cancelada pelo fornecedor.' };
  return nfentObterXml(env, chave, st, meses, it, quem);
}
// XML guardado; se a SEFAZ ainda não liberou, registra a ciência e busca
async function nfentObterXml(env, chave, st, meses, it, quem) {
  let xml = await env.BLING_KV.get('nfent:xml:' + chave);
  if (!xml) {
    if (!it.ciencia) {
      const c = await nfentCiencia(env, chave);
      if (!['135', '136', '573'].includes(c.cStat)) return { ok: false, semXml: true, erro: 'A SEFAZ não aceitou a ciência: ' + c.motivo + ' (' + c.cStat + ').' };
      it.ciencia = Date.now(); meses[nfentMes(chave)].mexeu = true; await nfentSalvar(env, meses, st);
      await logAcao(env, { origem: 'nfe-entrada', acao: 'ciencia_nfe', detalhe: 'Ciência da NF ' + it.n + ' (' + (it.nome || '') + ') registrada na SEFAZ', por: quem || '' }).catch(() => {});
    }
    for (let i = 0; i < 3 && !xml; i++) {
      if (i || Date.now() - it.ciencia < 5000) await new Promise(r => setTimeout(r, 2500));
      if (!(await nfentCota(env))) return { ok: false, semXml: true, erro: NFENT_SEM_COTA };
      const r = await nfentConsultar(env, '<consChNFe><chNFe>' + chave + '</chNFe></consChNFe>');
      if (r.cStat !== '138') return { ok: false, semXml: true, erro: 'SEFAZ: ' + r.motivo + ' (' + r.cStat + ')' };
      await nfentGuardar(env, meses, r.docs); xml = it.temXml ? r.docs.find(x => /<(?:\w+:)?nfeProc[\s>]/.test(x)) : null;
    }
    await nfentSalvar(env, meses, st);
    if (!xml) return { ok: false, semXml: true, erro: 'A ciência foi registrada, mas a SEFAZ ainda não liberou o XML. Tente de novo em alguns minutos.' };
  }
  return { ok: true, xml, item: Object.assign({ chave }, it) };
}

// Nota bipada que ainda não está na lista: pergunta só por ela (limite da SEFAZ: 20 por hora).
async function nfentChave(env, chave) {
  chave = String(chave || '').replace(/\D/g, '');
  if (!nfentChaveOk(chave)) return { ok: false, erro: 'Chave inválida. Bipe de novo o código de barras da nota.' };
  if (chave.slice(6, 20) === ECONF_CNPJ) return { ok: false, erro: 'Esta nota foi emitida por nós, não é de fornecedor.' };
  const m = nfentMes(chave), guardado = ((await env.BLING_KV.get('nfent:m:' + m, 'json')) || {})[chave];
  if (guardado && guardado.nome) return { ok: true, item: Object.assign({ chave }, guardado) };
  if (!(await nfentCota(env))) return { ok: false, erro: NFENT_SEM_COTA };
  const r = await nfentConsultar(env, '<consChNFe><chNFe>' + chave + '</chNFe></consChNFe>');
  if (r.cStat !== '138') return { ok: false, erro: 'SEFAZ: ' + r.motivo + ' (' + r.cStat + ')' };
  const st = Object.assign({ ultNSU: '0', maxNSU: '0', meses: [] }, (await env.BLING_KV.get('nfent:estado', 'json')) || {}), meses = {};
  await nfentGuardar(env, meses, r.docs);
  const it = meses[m] && meses[m].d[chave]; if (!it) return { ok: false, erro: 'A SEFAZ não entregou esta nota para o nosso CNPJ.' };
  const nb = await nfentNoBling(env, chave).catch(() => null); if (nb) it.bling = nb.id;
  await nfentSalvar(env, meses, st);
  return { ok: true, item: Object.assign({ chave }, it) };
}
// Ver nota: XML guardado → PDF do próprio Bling (nota já lançada) → ciência na SEFAZ
async function nfentVer(env, chave, quem) {
  chave = String(chave || '').replace(/\D/g, '');
  if (!nfentChaveOk(chave) || chave.slice(6, 20) === ECONF_CNPJ) return { ok: false, erro: 'Chave inválida.' };
  const st = Object.assign({ ultNSU: '0', maxNSU: '0', meses: [] }, (await env.BLING_KV.get('nfent:estado', 'json')) || {}), m = nfentMes(chave);
  const meses = { [m]: { d: (await env.BLING_KV.get('nfent:m:' + m, 'json')) || {} } }, it = meses[m].d[chave];
  if (!it) return { ok: false, erro: 'Esta nota não está na lista. Bipe a nota primeiro.' };
  const xml = await env.BLING_KV.get('nfent:xml:' + chave); if (xml) return { ok: true, xml };
  if (it.bling) {
    const d = ((await bling(env, '/nfe/' + it.bling).catch(() => null)) || {}).data, l = d && (d.linkPDF || d.linkDanfe);
    if (/^https:\/\/www\.bling\.com\.br\//.test(l || '')) return { ok: true, link: l };
  }
  if (it.cancelada) return { ok: false, erro: 'Esta nota foi cancelada e a SEFAZ não liberou o XML dela.' };
  return nfentObterXml(env, chave, st, meses, it, quem);
}
// Contas a pagar do Bling (em aberto, pagas e parciais) dos fornecedores que têm nota sem entrada: o app cruza e mostra as que já viraram despesa
const NFENT_CONTAS_DIAS = 120, NFENT_CONTAS_DET = 28;
async function nfentContas(env) {
  const raizes = new Set(), l = await nfentLista(env);
  for (const x of l.itens) if (!x.bling && !x.cancelada) raizes.add(String(x.cnpj || '').slice(0, 8));
  const lista = (await pagarListar(env, 'dataEmissao', somaDias(hojeLocal(), -NFENT_CONTAS_DIAS), somaDias(hojeLocal(), 1), 9)).filter(c => [1, 2, 3].includes(Number(c.situacao)));
  // CNPJ dos contatos: 100 por chamada (a lista de contas só traz o id)
  const cache = (await env.BLING_KV.get('nfent:contatos', 'json')) || {}, dia = 86400e3;
  const ids = [...new Set(lista.map(c => String((c.contato && c.contato.id) || '')))].filter(id => id && id !== '0' && !(cache[id] && (cache[id].d || Date.now() - cache[id].t < dia)));
  for (let i = 0; i < ids.length && i < 600; i += 100) {
    const g = ids.slice(i, i + 100), j = await bling(env, '/contatos?limite=100&criterio=1&' + g.map(x => 'idsContatos[]=' + x).join('&'));
    g.forEach(x => { cache[x] = { d: '', t: Date.now() }; });
    ((j && j.data) || []).forEach(c => { if (cache[String(c.id)]) cache[String(c.id)].d = dig(c.numeroDocumento); });
  }
  if (ids.length) await env.BLING_KV.put('nfent:contatos', JSON.stringify(cache));
  // número do documento e histórico só saem no detalhe: guarda e completa aos poucos
  const det = (await env.BLING_KV.get('nfent:contas', 'json')) || {}, novo = {}, itens = [];
  let n = 0, falta = 0;
  for (const c of lista) {
    const doc = (cache[String((c.contato && c.contato.id) || '')] || {}).d || ''; if (!doc || !raizes.has(doc.slice(0, 8))) continue;
    let d = det[c.id]; const velho = d && !d.nd && Date.now() - d.t > dia;
    if (!d || velho) {
      if (n < NFENT_CONTAS_DET) {
        n++; const o = ((await bling(env, '/contas/pagar/' + c.id).catch(() => null)) || {}).data;
        if (o) d = { nd: String(o.numeroDocumento || '').slice(0, 40), h: String(o.historico || '').slice(0, 160), em: soData(o.dataEmissao), t: Date.now() };
      } else if (!d) falta++;
    }
    if (d) novo[c.id] = d;
    itens.push({ id: c.id, doc, valor: r2(c.valor), venc: soData(c.vencimento), sit: Number(c.situacao), nd: d ? d.nd : '', h: d ? d.h : '', em: d ? d.em : '', det: !!d });
  }
  if (n) await env.BLING_KV.put('nfent:contas', JSON.stringify(novo));
  return { ok: true, contas: itens, falta, hoje: hojeLocal() };
}
