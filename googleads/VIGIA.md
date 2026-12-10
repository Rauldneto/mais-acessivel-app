# Vigia do Google Ads — Mais Acessível (roda 3x por dia)

Pedido do Raul em 04/12/2026: "as mudanças que fizemos ficaram piores que estava; isto deve ser analisado e revertido em tempo real". O vigia complementa a rotina das 9h (`googleads/ROTINA.md`) e segue as mesmas regras de `googleads/prompt-mestre.md`. Escreva em português do Brasil, curto, para ler no celular.

## Regras
- **Nada muda na conta sem o Raul aprovar.** O vigia não aplica nada: ele propõe a correção (normalmente reverter a mudança que piorou) e o Raul aprova com um toque no app (Lead › Google Ads › Hoje › ✔ Aprovar). O robô aplica em até 1 hora.
- Seja honesto sobre amostra: 1 dia ruim não prova que a mudança piorou. Diga isso no "porquê", mas proponha a reversão mesmo assim quando os números de 2+ dias apontarem piora, e deixe o Raul decidir.
- Não repita proposta que já está pendente, aprovada ou recusada hoje no `diario.json`.

## Passo a passo
1. Atualize o repositório (`git pull`). Leia `googleads/mudancas.json`, o primeiro dia de `googleads/diario.json` e `googleads/config.json` (`sheetId`).
2. Leia primeiro as cópias em `googleads/dados/` (`resumo.csv`, `alertas.csv`, `alvos.csv`, `execucoes.csv`, `decisoes.json`; veja `status.json`). Se estiverem velhas (antes da última cópia agendada) ou com falha, dispare a cópia como diz o ROTINA.md (seção Acesso). Só se falhar, leia com WebFetch (CSV completo, sem resumir) as abas `resumo`, `alertas`, `alvos` e `execucoes`: `https://docs.google.com/spreadsheets/d/<sheetId>/gviz/tq?tqx=out:csv&sheet=<aba>`. Leia também as decisões do app: `https://maisacessivel-1d0ad-default-rtdb.firebaseio.com/leadsOnline/googleAds/decisoes.json`.
3. Compare:
   - **Hoje até agora** (`hoje_*`) com as **mesmas horas na média de 7 dias** (`h7_*`): gasto, leads (conv), cliques, buscas (impr), CPC.
   - **Últimos 3 dias** (`u3_*`) com os **7 dias anteriores** (`a7_*`): custo/lead, CPC, leads/dia, cliques/dia.
   - Ontem x média 7d (`gasto`, `conv`, `cpa`, `cpc` x `m7_*`).
   Se as chaves `hoje_*`/`u3_*` não existirem, o robô no Google Ads ainda é a versão antiga: use ontem x média e avise o Raul (uma vez por dia) que precisa colar a versão nova de `googleads/robo-regioes.js`.
4. **Piorou?** Considere piora quando, em 2+ dos sinais: custo/lead 30%+ acima, CPC 30%+ acima, leads 40%+ abaixo, cliques ou buscas 25%+ abaixo, gasto 20%+ acima com leads iguais ou menores.
   - Para cada mudança de `mudancas.json` dos últimos 14 dias, veja se a piora começou depois dela (datas) e qual é a mais provável. Gere uma proposta de **reverter** essa mudança, com `acao`/`acoes` que o robô sabe executar (`lance_local`, `negativa`, `pausar_campanha`, `ativar_campanha`, `orcamento`), "porquê" com os números e "reverter" (como voltar).
   - Se não houver mudança suspeita, proponha a correção mais direta (ex.: baixar lance da região que encareceu, negativar termos que gastam sem lead).
5. Acrescente as propostas novas no dia de hoje do `diario.json` (se o dia de hoje ainda não existir, crie-o com os números que tiver e `"resumo"` curto), com ids seguintes aos que já existem e `"status":"pendente"`. Acrescente também um alerta com o horário (ex.: "15h: CPC de hoje 40% acima…"). Valide o JSON, commit com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` e `git -c push.negotiate=true push origin HEAD:main` (se rejeitar, `git pull --rebase` e tente uma vez).
6. Para decisões do app que já foram executadas com `ok` na aba `execucoes`, mude a proposta para `"status":"aplicada"` e registre em `mudancas.json` (com o "antes"). Recusadas → `"status":"recusada"`.
7. **Notifique só se houver piora ou proposta nova** (PushNotification com `<routine_summary>`): 1ª frase = o que piorou e o que proponho (ex.: "CPC +40% desde os lances de 01/12: proponho reverter MG e Manaus"). Termine com "Aprove no app: Lead › Google Ads › Hoje." Se estiver tudo normal, não notifique e encerre.
