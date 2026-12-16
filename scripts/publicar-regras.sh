#!/bin/bash
# Publica firebase-regras.json no Realtime Database (rodar no Cloud Shell da conta dona do projeto).
# Faz backup das regras atuais, valida o JSON novo, publica e confere lendo de volta.
set -e
DB=https://maisacessivel-1d0ad-default-rtdb.firebaseio.com
T=$(gcloud auth print-access-token)
cd "$(mktemp -d)"
curl -sf -H "Authorization: Bearer $T" "$DB/.settings/rules.json" -o backup-regras-antigas.json
curl -sf https://raw.githubusercontent.com/Rauldneto/mais-acessivel-app/main/firebase-regras.json -o novas.json
python3 -c "import json;json.load(open('backup-regras-antigas.json'));json.load(open('novas.json'));print('1) backup e arquivo novo: JSON valido')"
cp backup-regras-antigas.json ~/backup-regras-antigas-$(date +%Y%m%d-%H%M).json
curl -sf -X PUT -H "Authorization: Bearer $T" --data @novas.json "$DB/.settings/rules.json" -o /dev/null
echo "2) regras publicadas"
curl -sf -H "Authorization: Bearer $T" "$DB/.settings/rules.json" | python3 -c "import sys,json;r=json.load(sys.stdin)['rules']['financeiro']['fretes']['\$k'];print('3) conferido no banco: status/pendencias liberados =', 'status' in r and 'pendencias' in r)"
