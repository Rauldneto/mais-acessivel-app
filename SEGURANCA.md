# Segurança do app — regras para quem mexer no código

Última revisão: 14/12/2026.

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

## Banco (Firebase) — acesso por aba (dez/2026)

- Regras em `firebase-regras.json`. **Só valem depois de coladas e publicadas** no console do Firebase
  (Realtime Database › Regras). Em 14/12/2026 o banco estava aberto sem login: as regras do repositório não estavam publicadas.
- `acl/{uid}` = `'admin'` ou `'user'` (pode entrar). `aclAbas/{uid}` = `{mod2:true, ...}` (abas liberadas).
  O app grava `aclAbas` ao salvar um usuário em Configurações e refaz a lista toda sempre que o admin abre o app.
- Nó sem regra própria (`$no`): qualquer usuário logado (Frete, Cotações, Chat, Chamados, extensão...).
- Desde 17/12/2026, os nós abaixo também abrem para quem tem a aba marcada (aclAbas): `financeiro` (mod14/16/19/23/27/35), `rh` (mod33), `formacaoPreco` (mod13), `controle` (mod15), `energiaSolar*` (mod11), `leilao_sites` (mod12), gravar em `firewall` (mod28).
- Só admin: `rh`, `financeiro` (exceto gravar `fretes/{id}`, ler só `status` e `pendencias` de cada frete — o pop-up "Lançar financeiro" confere se já foi lançado — e `emailLidos`), `formacaoPreco`, `controle` (exceto o registro de uso da IA),
  `energiaSolar*`, `leilao_sites`, `bling_token`, `tabela_precos`, `acessos` (leitura).
- Por aba: crédito (mod2), normas (mod7), cotação avulsa (mod4), cotação compra (mod20), frete compra (mod24),
  impostos (mod31), Google Ads/Site (mod29/mod30).
- Sem login, de propósito: `catalogos`, `apresentacoes`, `loginEmail/{u}`, `leadsOnline/site` (monitor do site),
  leitura de `leadsOnline/googleAds` (robô/Actions), `bling/config/workerUrl`, `firewall/maquinas/{pc}` (instalador dos PCs).
- Ponto pelo celular (aba Meu ponto, mod34): o colaborador só acrescenta em `rh/batidas/{seu uid}` um registro com **apenas**
  a hora do servidor (`{t}`) — não altera nem apaga. Lê só `rh/meu/{seu uid}` e os próprios registros. A câmera aparece na tela,
  mas nenhuma imagem é guardada nem enviada. O resto de `rh` é só do admin.
- Senha do ponto (1º acesso / esqueci a senha): o admin libera em RH › Funcionários (`convitesPonto/{usuario}` + `convitesEmail`).
  A pessoa cria a conta na página do ponto e só pode gravar, para o próprio login novo: `acl` = 'user', `aclAbas` = {mod34},
  `rh/meu`, `loginEmail/{usuario}` e o `uid` do convite — e só enquanto o convite existir. O app do admin conclui o resto.
  `pedidosSenha/{usuario}` aceita gravação sem login (só a hora do servidor, só se o usuário existe, um pedido por vez).
- **Aba nova com dados próprios:** criar o nó em `firebase-regras.json` com a aba (veja `testes/smoke.mjs`, que simula as regras)
  e republicar as regras. Sem isso o nó cai em `$no` (qualquer logado).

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
