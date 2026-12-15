#!/usr/bin/env bash
# Configura o backup do app (pergunta as chaves na tela — nada passa por chat, nada fica em histórico).
# Uso: sudo ponte-backup-config
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Rode com sudo."; exit 1; }
D=/etc/mais-backup; ARQ=$D/backup.env
install -d -m 700 -o root -g root "$D"
# lê sem mostrar na tela; tira os códigos que o terminal do Lightsail põe ao colar (ESC[200~ … ESC[201~) e espaços/quebras das pontas
ler() { local v; read -r -s -p "$1: " v; echo >&2; v=$(printf '%s' "$v" | sed -e 's/\x1b\[20[01]~//g' -e 's/\^\[\[20[01]~//g' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'); printf '%s' "$v"; }
# o terminal do navegador cola em "modo colagem": desliga para a leitura da chave
bind 'set enable-bracketed-paste off' 2>/dev/null || true; printf '\e[?2004l'
echo "== Backup do app Mais Acessível =="
CONTA=b1227592690312fc1ee86c5994980366
# a chave aceita fica guardada (só o root lê): se a conexão cair, não precisa colar de novo
if [[ -s $D/.cf-token ]]; then TOKEN=$(cat "$D/.cf-token"); echo "1) Chave da Cloudflare: já guardada ✓"
else
  TOKEN=$(ler "1) Cole a chave (API Token) da Cloudflare com permissão 'Workers KV Storage: Read'" | tr -d '[:space:]')
  [[ "$TOKEN" =~ ^[A-Za-z0-9_-]{30,}$ ]] || { echo "   ✗ A chave colada veio vazia ou com caracteres estranhos. Rode de novo: sudo ponte-backup-config"; exit 1; }
fi
echo "   Procurando a memória do servidor 'bling' na Cloudflare…"
NS=$(curl -4 -fsS -H "Authorization: Bearer $TOKEN" "https://api.cloudflare.com/client/v4/accounts/$CONTA/storage/kv/namespaces?per_page=100" || true)
[[ -n "$NS" ]] || { echo "   ✗ A Cloudflare recusou a chave. Confira a permissão e rode de novo."; exit 1; }
echo "$NS" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);(j.result||[]).forEach((n,i)=>console.log("   "+(i+1)+") "+n.title+"  ["+n.id+"]"))})'
KVID=$(echo "$NS" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=(JSON.parse(s).result||[]).filter(n=>/bling/i.test(n.title));if(r.length===1)console.log(r[0].id)})')
if [[ -z "$KVID" ]]; then read -r -p "   Qual o número da memória do app (a do servidor bling)? " N
  KVID=$(echo "$NS" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s).result||[];console.log((r['"$((N-1))"']||{}).id||"")})'); fi
[[ -n "$KVID" ]] || { echo "   ✗ Memória não escolhida."; exit 1; }
echo "   ✓ Memória: $KVID"
( umask 077; printf '%s' "$TOKEN" > "$D/.cf-token" )
FB=https://maisacessivel-1d0ad-default-rtdb.firebaseio.com
FBS="${FIREBASE_SECRET:-}"   # Firebase fica para depois (opcional): sudo FIREBASE_SECRET=... ponte-backup-config
echo "2) Firebase: pulado por enquanto (o backup leva a memória do servidor do app)"
while :; do S1=$(ler "3) Crie a SENHA DO BACKUP (mín. 12 caracteres; guarde num lugar seguro — sem ela o backup não abre)"); S2=$(ler "   Repita a senha")
  [[ ${#S1} -ge 12 && "$S1" == "$S2" ]] && break; echo "   ✗ Senhas diferentes ou curtas. De novo."; done
while :; do P1=$(ler "4) Crie a senha de DOWNLOAD do PC (mín. 12 caracteres, diferente da do backup)"); P2=$(ler "   Repita"); [[ ${#P1} -ge 12 && "$P1" == "$P2" && "$P1" != "$S1" ]] && break; echo "   ✗ Senhas diferentes, curtas ou iguais à do backup. De novo."; done
( umask 077; cat > "$ARQ" <<EOV
CF_API_TOKEN=$TOKEN
CF_ACCOUNT_ID=$CONTA
CF_KV_ID=$KVID
FIREBASE_URL=$FB
FIREBASE_SECRET=$FBS
BACKUP_SENHA=$S1
EOV
)
install -d -m 751 -o root -g caddy /var/backups/mais-acessivel   # 751: a ponte lê só o status.json; os backups são 640 root:caddy
HASH=$(caddy hash-password --plaintext "$P1")
rm -f "$D/.cf-token"   # já está no backup.env
install -d -m 755 /etc/caddy/backup.d
( umask 027; cat > /etc/caddy/backup.d/backup.caddy <<EOC
@backup path /backup/*
handle @backup {
	basic_auth {
		pc $HASH
	}
	uri strip_prefix /backup
	root * /var/backups/mais-acessivel
	file_server
}
EOC
)
chgrp caddy /etc/caddy/backup.d/backup.caddy
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null; chown -R caddy:caddy /var/log/caddy; systemctl reload caddy
systemctl enable --now ponte-backup.timer >/dev/null
echo "   Fazendo o primeiro backup agora (pode levar alguns minutos)…"
if systemctl start ponte-backup.service; then cat /var/backups/mais-acessivel/status.json; echo; echo "✔ Backup configurado: todo dia às 12h e 19h, ficam os 2 mais novos."
else echo "✗ O primeiro backup falhou:"; journalctl -u ponte-backup -n 5 --no-pager -o cat; fi
IP=$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')
echo; echo "No PC: rode pc\\INSTALAR-BACKUP-PC.bat — endereço: https://${IP//./-}.sslip.io/backup/  ·  usuário: pc  ·  senha: a de DOWNLOAD"
