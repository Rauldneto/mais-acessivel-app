# Segurança do app — regras para quem mexer no código

Última revisão: 07/12/2026.

## Como o acesso é controlado

- **Workers (Cloudflare)**: `bling`, `corrigir-chamado`, `email-contabilidade` e `soft-limit-b3a1` (IA)
  só atendem quem manda `Authorization: Bearer <token do Firebase>` de um usuário da lista `acl`.
  O cabeçalho `Origin` **não** protege nada (qualquer script forja).
  - Variável `MODO_AUTH = obrigatorio` em cada Worker. Sem ela o Worker só *registra* e deixa passar.
  - Exceções públicas, de propósito: `/p/*` (página de pagamento do cliente) e `/lido` (confirmação de leitura do e-mail).
  - `/push/ultimos` usa a chave do navegador (`x-push-chave`), criada em `/push/inscrever` (com login).
  - Rotas só de administrador: lista `ROTAS_ADMIN` no `worker-bling.js`.
  - Tentativas sem acesso: `GET /seguranca/log` (admin).
- **App** (`index.html`): o `fetch` do app já acrescenta o token para `*.rauldias.workers.dev` (função `ehWorker`).
  Código novo que chama um Worker não precisa fazer nada além de usar `fetch`.
- **Ponte Sicoob (Vercel)**: pedido assinado (HMAC com `PONTE_CHAVE` = `SICOOB_PONTE_CHAVE` do Worker),
  vale 2 minutos, não repete, e só para as rotas da lista `PERMITIDO` em `ponte-sicoob/api/fwd.js`.
  `PONTE_SO_ASSINADO = sim` no Vercel recusa o modo antigo. Só o branch `main` publica (sem Preview).
- **Ponte Sicoob (VPS com IP fixo, dez/2026)**: AWS Lightsail São Paulo, código em `ponte-sicoob/vps/`.
  Mesmo `fwd.js` (assinatura, rotas fechadas), atrás do Caddy (HTTPS), escutando só em 127.0.0.1.
  Instalada num **commit fixo** (`sudo bash instalar.sh <commit>`) — um push no GitHub NÃO muda a VPS sozinho.
  A1, senha e chave ficam em `/etc/ponte-sicoob` (só root) e chegam ao serviço por `LoadCredential`.
  Firewall: 22/80/443. SSH só com chave. Atualizações de segurança automáticas. Vigia local a cada 2 min
  e vigia do Worker (`/saude`) que avisa no celular se a ponte cair ou o A1 estiver a ≤ 20 dias de vencer.

## Ao publicar um Worker pelo painel da Cloudflare

1. **Recarregue a página do editor antes de colar o código.** Um editor aberto há tempo publica com a
   configuração antiga e **apaga variáveis novas** (aconteceu em 07/12/2026 com o `MODO_AUTH`).
2. Depois de publicar, confira em Configurações › Variáveis que `MODO_AUTH = obrigatorio` continua lá.
3. Teste rápido: abrir `https://bling.rauldias.workers.dev/erros` numa aba anônima deve dar **401**.

## Nunca

- Tirar `conferirLogin`/`exigirLogin` de um Worker, ou responder dados antes dessa checagem.
- Aceitar segredo na URL (`?chave=`, `?token=`): vai parar em logs.
- Colar certificado, chave privada, senha de PFX ou chave da ponte em chat, e-mail ou arquivo do repositório
  (o repositório é **público**).
- Liberar nova rota do Sicoob na ponte sem necessidade (principalmente POST de pagamento/transferência).

## Troca de segredos (rotação)

A chave da ponte e a senha do PFX precisam ser trocadas **juntas** no Vercel e no Cloudflare.
Trocar a cada 90 dias ou sempre que vazar (ex.: colada num chat).
