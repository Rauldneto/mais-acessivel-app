// Ponte Sicoob (Vercel, São Paulo): repassa ao Sicoob, com o certificado A1 da JDFER (mTLS),
// as chamadas do servidor do app (Cloudflare). Só aceita quem tem a PONTE_CHAVE e só fala com o Sicoob.
// Variáveis no Vercel: SICOOB_PFX_B64 (arquivo .pfx em base64), SICOOB_PFX_SENHA, PONTE_CHAVE.
const https = require('https');
const crypto = require('crypto');
const forge = require('node-forge');   // lê qualquer .pfx (inclusive os exportados pelo Windows com criptografia antiga)
const PERMITIDOS = ['auth.sicoob.com.br', 'api.sicoob.com.br'];
let AGENTE = null;
function agente() {
  if (AGENTE) return AGENTE;
  const der = forge.util.decode64(String(process.env.SICOOB_PFX_B64 || '').replace(/\s+/g, ''));
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), String(process.env.SICOOB_PFX_SENHA || '').trim());
  const chaves = (p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []).concat(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []);
  const certs = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  if (!chaves.length || !certs.length) throw new Error('O .pfx não tem a chave ou o certificado.');
  // certificado da JDFER primeiro (o que casa com a chave), depois a cadeia
  const pub = forge.pki.setRsaPublicKey(chaves[0].key.n, chaves[0].key.e);
  const fp = k => forge.pki.getPublicKeyFingerprint(k, { encoding: 'hex' });
  const meu = certs.find(c => fp(c.cert.publicKey) === fp(pub)) || certs[0];
  const pem = [meu].concat(certs.filter(c => c !== meu)).map(c => forge.pki.certificateToPem(c.cert)).join('');
  AGENTE = new https.Agent({ key: forge.pki.privateKeyToPem(chaves[0].key), cert: pem, keepAlive: true });
  return AGENTE;
}
function chamar(url, metodo, headers, corpo) {
  return new Promise((ok, erro) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !PERMITIDOS.includes(u.hostname)) return erro(new Error('Endereço não permitido: ' + u.hostname));
    const r = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: metodo || 'GET', headers: headers || {}, agent: agente(), timeout: 25000 }, res => {
      const b = [];
      res.on('data', c => b.push(c));
      res.on('end', () => ok({ status: res.statusCode, headers: { 'content-type': res.headers['content-type'] || '', server: res.headers.server || '' }, corpo: Buffer.concat(b).toString('utf8') }));
    });
    r.on('error', erro);
    r.on('timeout', () => r.destroy(new Error('Sicoob não respondeu em 25 s')));
    if (corpo) r.write(corpo);
    r.end();
  });
}
function chaveOk(req) {
  const a = Buffer.from(String(req.headers['x-ponte-chave'] || req.query.chave || '').trim());
  const b = Buffer.from(String(process.env.PONTE_CHAVE || '').trim());
  return b.length >= 24 && a.length === b.length && crypto.timingSafeEqual(a, b);
}
module.exports = async (req, res) => {
  if (!chaveOk(req)) return res.status(401).json({ erro: 'Chave da ponte inválida.' + (String(process.env.PONTE_CHAVE || '').trim().length < 24 ? ' (PONTE_CHAVE não configurada no Vercel)' : '') });
  try {
    if (req.method === 'GET') {   // teste: login + PIX da última hora
      const cid = String(req.query.cid || '');
      const t = await chamar('https://auth.sicoob.com.br/auth/realms/cooperado/protocol/openid-connect/token', 'POST', { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        'grant_type=client_credentials&client_id=' + encodeURIComponent(cid) + '&scope=' + encodeURIComponent('cob.write cob.read pix.read'));
      let tok = ''; try { tok = JSON.parse(t.corpo).access_token || ''; } catch (e) {}
      const out = { token: tok ? 'ok' : { status: t.status, corpo: t.corpo.slice(0, 400) } };
      if (tok) {
        const fim = new Date(), ini = new Date(Date.now() - 3600e3), f = d => d.toISOString().replace(/\.\d+Z$/, 'Z');
        const p = await chamar('https://api.sicoob.com.br/pix/api/v2/pix?inicio=' + encodeURIComponent(f(ini)) + '&fim=' + encodeURIComponent(f(fim)), 'GET', { Authorization: 'Bearer ' + tok, client_id: cid, Accept: 'application/json' });
        out.pix = { status: p.status, server: p.headers.server, corpo: p.corpo.slice(0, 400) };
      }
      return res.status(200).json(Object.assign({ ok: true, regiao: process.env.VERCEL_REGION || '' }, out));
    }
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const r = await chamar(b.url, b.metodo, b.headers, b.corpo);
    return res.status(200).json(r);
  } catch (e) {
    return res.status(200).json({ erro: String((e && e.message) || e) });
  }
};
