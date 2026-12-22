# Instruções para quem mexe neste repositório (Claude e pessoas)

App Mais Acessível / JDFER (CNPJ 35.017.646/0001-66). Produção: https://rauldneto.github.io/mais-acessivel-app/
(também https://maisacessivelapp.pages.dev). Fale com o Raul em português, direto e passo a passo.

## "Alterar todos ou só o seu?" — PERGUNTE SEMPRE (Raul, 16/12/2026)

Antes de mudar o app (`index.html`) ou a extensão (`extensao-vendas/`), pergunte ao Raul:
**"Alterar todos ou só o seu?"** — ele escolhe a cada mudança (mudanças atrapalham quem está trabalhando).

- **Só o seu** (versão pendente, MESMO endereço, sem tela de teste):
  1. `git fetch --depth=400 origin main` e `python3 testes/canal.py iniciar` (cria ou sincroniza `index-teste.html`,
     `extensao-vendas-teste/` e `canal-teste.json`).
  2. Faça a mudança em **`index-teste.html`** e/ou **`extensao-vendas-teste/`** (suba a versão do manifest dela).
     NÃO mexa em `index.html`/`extensao-vendas/` nesse caso.
  3. `python3 testes/empacotar-extensao.py`, commit e push.
  O carregador no topo do `index.html` abre o `index-teste.html` no navegador do **admin** (localStorage `ma_canal=teste`,
  ligado sozinho no login de admin; selo roxo "🧪 Versão só sua" no canto, clique = voltar à normal). Os colaboradores
  continuam no `index.html` e na extensão `extensao-vendas/` (o aviso da extensão no GitHub lê só essa).
- **Alterar todos** (ou "pode publicar"): `python3 testes/canal.py publicar` (junta a pendente com o que mudou no app de
  todos e apaga a pendente), `python3 testes/empacotar-extensao.py`, commit e push. Sem pendente: mude `index.html` direto.
- Mudança direto em `index.html` com pendente aberta (rotinas, "publica já"): o workflow `empacotar-extensao.yml` roda
  `canal.py sincronizar` e leva a mudança para a versão do Raul. Conflito = aviso no Actions; resolver à mão.
- `python3 testes/canal.py status` mostra se há pendente; `descartar` joga fora.
- Os **dados** (Firebase/Worker) são os mesmos nas duas versões: mudança que grava/lê diferente afeta todos — avise antes.
  Workers (`worker-*.js`), `ponte-sicoob/`, `ponto/`, `pagar/` e `site/` não têm versão "só do Raul".
- Rotinas automáticas (Google Ads, orgânico, chamados) não perguntam: seguem como estão.

## Liberou a aba = a pessoa vê e USA o conteúdo (Raul, 17/12/2026)

Quando o Raul marca uma aba para alguém (Configurações › Cadastrar Usuários › Acesso às abas), a pessoa tem que ver
o conteúdo e conseguir usar. Uma aba passa por **4 camadas** — todas seguem a marcação, nunca "só admin":
1. **Menu**: `ACESSO_ABAS` + `renderModuloNav` (abas `exAdmin` só aparecem se estiverem marcadas).
2. **Tela**: no roteador (`main.appendChild(render...)`) e dentro da aba use `podeAba('modX')`, nunca `roleLogado==='admin'`
   para travar o conteúdo (admin só para botões de configuração/exclusão, se fizer sentido).
3. **Banco**: o nó da aba em `firebase-regras.json` libera `aclAbas/{uid}/modX` (ex.: `financeiro` = mod14/16/19/23/27/35).
   Mudou as regras? **Publicar no console do Firebase** (Realtime Database › Regras) — não vale só com push.
4. **Servidor**: rota de admin que a aba usa vai em `ROTA_ABA` (worker-bling) / `exigirLogin(..., 'modX')` (outros Workers),
   e o Worker precisa ser **publicado no painel da Cloudflare**.
Aba nova: inclua nas 4 camadas e no teste `testes/smoke.mjs` (bloco "Abas que antes eram só do admin").
Prefixos de nomes globais são únicos por aba (ex.: `CC` = Cotação compra, `CRT` = Baixa Cartão, `CCO` = Concorrente):
nome repetido no mesmo script apaga o outro e a aba abre vazia.

## Integração Sicoob — LEIA ANTES DE MEXER (mudou em 13/12/2026)

Todo o tráfego com o Sicoob (PIX, cobrança/retorno de boletos, extrato, pagamentos/DDA) sai por um
**servidor com IP fixo**. O Sicoob exige IP cadastrado; Cloudflare e Vercel não têm IP fixo.

```
App → Worker "bling" (Cloudflare, worker-bling.js) ──HMAC──▶ VPS AWS Lightsail São Paulo
                                                              Caddy HTTPS → ponte-sicoob/vps/servidor.js
                                                              └─ mTLS com o A1 da JDFER ──▶ api.sicoob.com.br
```

| O quê | Onde |
|---|---|
| IP fixo (cadastrado/a cadastrar no Sicoob) | **52.67.210.255** |
| Endereço da ponte | `https://52-67-210-255.sslip.io/api/fwd` (GET `/saude` = situação) |
| Máquina | Lightsail `ponte-sicoob-sp`, conta AWS "Mais Acessivel" (518554294790), US$ 5/mês |
| Worker → ponte | variáveis `SICOOB_PONTE_URL` e segredo `SICOOB_PONTE_CHAVE` no Worker `bling` |
| Código da ponte | `ponte-sicoob/api/fwd.js` (regras: assinatura, rotas liberadas) + `ponte-sicoob/vps/` (servidor, instalador) |
| Roteiro completo | doc do projeto `claude/vps-ponte-sicoob-ip-fixo.md` e `SEGURANCA.md` |

Regras:
1. **A VPS NÃO se atualiza com push.** Ela roda um commit fixo. Mudou algo em `ponte-sicoob/`
   (ex.: liberar uma rota nova do Sicoob na lista `PERMITIDO` do `fwd.js`)? Depois do push, alguém precisa rodar na VPS
   (console do Lightsail › Connect › SSH no navegador): `sudo bash instalar.sh <commit novo>`
   (baixar o instalador do commit novo antes). Avise o Raul disso na resposta.
2. **Rota nova do Sicoob no Worker** = conferir se o caminho está na lista `PERMITIDO` do `ponte-sicoob/api/fwd.js`; senão a ponte recusa.
3. **Nunca** chame o Sicoob direto do Worker (sem a ponte): sai por IP da Cloudflare e o Sicoob bloqueia/inativa o app.
4. **Não** recrie ponte no Vercel. A antiga (`mais-acessivel-app-ponte-sicoob-mocha.vercel.app`) está desligada e será apagada.
5. Certificado A1 da JDFER vence **12/01/2027**. Troca: `pc/exportar-a1-ponte.ps1` não serve (a chave no Windows
   não é exportável) — usar o **.pfx da certificadora** e o caminho scp + `sudo ponte-cert` descrito no doc do projeto.
6. Segredos (A1, senhas, chave da ponte) nunca em código, commit, log ou chat.

Apps no Portal Sicoob Developers (coop 3054, conta 39.630-3):

| App | Client ID | Variável no Worker | Uso |
|---|---|---|---|
| JDFER Integração Bling | 2e3ad77c-f25d-427b-b868-26cc5e24a29d | `SICOOB_CLIENT_ID` | PIX recebimentos, cobrança (consulta/retorno de boletos) |
| JDFER Baixa Contas a Pagar | 072eaf06-6e63-4a26-8a1f-de3af928944a | `SICOOB_CLIENT_ID_CCO` (e `SICOOB_CLIENT_ID_PAG` quando separar) | extrato, pagamentos, DDA |

Situação em 14/12/2026: PIX e retorno de boletos funcionando pela VPS. Extrato, tarifas/baixas automáticas e DDA
parados até o Sicoob cadastrar o IP e reativar o app 072eaf06 (DDA também depende do erro 10039).
Enquanto isso: extrato e DDA vêm do **Internet Banking aberto** no Chrome do Raul — a extensão (background.js,
`ib_extrato_ler`) lê o texto da tela de Extrato e chama a consulta GET do próprio IB `/sicoobnet/api/dda/listar-boleto`
(últimos 10 + próximos 10 dias), só leitura. Worker: `POST /extrato/ib` (KV `extr:ofx:AAAA-MM`) e `POST /dda/ib`
(KV `dda:ib`, usado no `/dda/painel` quando a API falha). Nunca clicar/pagar nada no IB.

Acessos ao Sicoob (Raul, 15/12/2026 — para não ser bloqueado; NÃO aumentar sem ele pedir):
- Extrato: lido no banco SÓ às 8h, 12h, 14h e 18h (`EXTR_HORAS`, função `extratoAtualizar`) ou pelo botão "Atualizar do banco agora"
  das telas (máx. 1 a cada 10 min). Todas as rotinas e telas usam a cópia guardada (KV `extr:AAAA-MM:a|s`).
- Baixa automática do Contas a Pagar: 8h15, 12h15 e 18h15 (`PAG_CRUZ_HORAS`), usando a leitura da mesma hora. Tarifas: 17h (usa a leitura das 14h).
- PIX recebidos: de 30 em 30 min (hh:00 e hh:30) + botão "Verificar agora". Tokens do Sicoob ficam guardados no KV enquanto valem (1 login serve várias consultas).
- PIX gerado no app: a tela confere o status a cada 15 s por no máximo 10 min (até 40 consultas por PIX).
- DDA pela API: depois de uma recusa, pausa 24h (`dda:api:pausa`) e usa o DDA lido do Internet Banking.

Ponte (VPS) também faz, desde 15/12/2026:
- **Contador e freio** (`ponte-sicoob/vps/contador.js`): conta logins/consultas por app e por dia; freia (429 "freio_ponte") acima de
  30 logins/h, 8 logins/5 min ou 900 consultas/h por app, pausando o app 15 min. Números em GET /saude (`acessos`) → Worker `/sicoob/acessos` → tela Situação dos pagamentos.
- **Backup do app** (`vps/backup.js`, timer 12h e 19h): KV BLING_KV lido pelo Worker em `GET /backup/kv` (pedido assinado com a chave da ponte;
  sem chave da Cloudflare) + Firebase opcional → `.json.gz.enc`
  (openssl AES-256-CBC PBKDF2 200k, senha só do Raul) em /var/backups/mais-acessivel, guarda os 2 mais novos. Configuração: `sudo ponte-backup-config`.
  O PC baixa a mesma dupla (pc/INSTALAR-BACKUP-PC.bat → Google Drive › Mais Acessivel › backup; 12h30, 19h30, ao entrar, ao acordar e de hora em hora se faltar). Worker avisa se falhar ou atrasar >14 h.

Boletos: são **criados no Bling** (conta a receber com forma Boleto, carteira Sicoob) e registrados no Sicoob pela **remessa** gerada no Bling (Raul, 22/12/2026); a "Bling Conta" não existe mais. **Não importar o retorno no Bling** (gera baixa em dobro). O app só **consulta** boletos (retorno →
baixa no Bling, sempre REAL — a simulação foi removida em 13/12/2026; nunca religar). A "Cobrança extra" por boleto (`cobrancaExtra` no worker) ainda usa a
forma "Boleto - Bling Conta" e precisa ser refeita.

## Publicar o Worker

O Cloudflare NÃO publica sozinho a partir do GitHub. Depois de mudar `worker-bling.js`, confira qual versão está no ar
(o código vivo pode ser lido pela API do painel) antes de dizer que algo "já está funcionando".
