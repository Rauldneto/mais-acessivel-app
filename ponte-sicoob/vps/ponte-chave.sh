#!/usr/bin/env bash
# Mostra a chave da ponte (para colar no Cloudflare: segredo SICOOB_PONTE_CHAVE) ou gera outra.
#   sudo ponte-chave          mostra
#   sudo ponte-chave --nova   gera uma nova (a antiga para de valer: troque no Cloudflare na mesma hora)
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Rode com sudo."; exit 1; }
F=/etc/ponte-sicoob/ponte.chave
if [[ "${1:-}" == "--nova" ]]; then ( umask 077; openssl rand -hex 32 > "$F" ); systemctl restart ponte-sicoob; echo "Chave NOVA gerada."; fi
echo; cat "$F"; echo; echo
echo "Cole esse valor no Cloudflare → Worker bling → Configurações → Variáveis → SICOOB_PONTE_CHAVE (tipo Segredo)."
echo "Depois limpe a tela com: clear"
