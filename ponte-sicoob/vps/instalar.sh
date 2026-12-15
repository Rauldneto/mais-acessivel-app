#!/usr/bin/env bash
# Instala a Ponte Sicoob numa VPS Ubuntu 24.04 (AWS Lightsail São Paulo, IP fixo).
# Uso (na VPS, já com o IP estático ligado à máquina):
#   curl -fsSLo instalar.sh https://raw.githubusercontent.com/rauldneto/mais-acessivel-app/<COMMIT>/ponte-sicoob/vps/instalar.sh
#   sudo bash instalar.sh <COMMIT>
# Pode rodar de novo quantas vezes quiser (não apaga certificado nem chave).
set -euo pipefail
COMMIT="${1:-}"
[[ "$COMMIT" =~ ^[0-9a-f]{7,40}$ ]] || { echo "Informe o commit do repositório (ex.: sudo bash instalar.sh 1a2b3c4)"; exit 1; }
[[ $EUID -eq 0 ]] || { echo "Rode com sudo."; exit 1; }
REPO=https://github.com/rauldneto/mais-acessivel-app
APP=/opt/ponte-sicoob
CRED=/etc/ponte-sicoob
NODE_MAJ=22
passo() { echo; echo "▶ $*"; }

passo "Fuso horário e atualizações do sistema"
timedatectl set-timezone America/Sao_Paulo
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get -yq -o Dpkg::Options::=--force-confold upgrade
apt-get install -yq curl git openssl ufw fail2ban unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https gnupg xz-utils

passo "Memória de troca (1 GB) — o plano de 0,5 GB fica folgado"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

passo "Atualizações de segurança automáticas (reinicia às 04:00 se precisar)"
cat > /etc/apt/apt.conf.d/52ponte-upgrades <<'EOF'
Unattended-Upgrade::Origins-Pattern { "origin=Ubuntu,archive=${distro_codename}-security"; "origin=Ubuntu,archive=${distro_codename}-updates"; "origin=cloudsmith/caddy/stable"; };
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

passo "SSH só com chave, sem root"
cat > /etc/ssh/sshd_config.d/90-ponte.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
X11Forwarding no
MaxAuthTries 3
EOF
systemctl reload ssh || systemctl reload sshd || true
cat > /etc/fail2ban/jail.d/ponte.conf <<'EOF'
[sshd]
enabled = true
maxretry = 5
bantime = 1h
EOF
systemctl enable --now fail2ban >/dev/null

passo "Firewall: entra só 22 (SSH), 80 e 443 (HTTPS)"
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw limit 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
ufw status verbose | sed -n 1,12p

passo "Logs: guardados no disco, no máximo 200 MB"
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=persistent\nSystemMaxUse=200M\n' > /etc/systemd/journald.conf.d/ponte.conf
systemctl restart systemd-journald

passo "Node.js $NODE_MAJ (oficial, com conferência do checksum)"
if ! /usr/local/bin/node -v 2>/dev/null | grep -q "^v$NODE_MAJ\."; then
  T=$(mktemp -d)
  BASE=https://nodejs.org/dist/latest-v$NODE_MAJ.x
  curl -fsSLo "$T/SHASUMS256.txt" "$BASE/SHASUMS256.txt"
  ARQ=$(grep -oE "node-v$NODE_MAJ\.[0-9.]+-linux-x64\.tar\.xz" "$T/SHASUMS256.txt" | head -1)
  curl -fsSLo "$T/$ARQ" "$BASE/$ARQ"
  (cd "$T" && grep " $ARQ\$" SHASUMS256.txt | sha256sum -c -)
  tar -xJf "$T/$ARQ" -C /usr/local --strip-components=1 --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md
  rm -rf "$T"
fi
/usr/local/bin/node -v

passo "Caddy (HTTPS automático com Let's Encrypt)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -yq caddy
fi

passo "Código da ponte no commit $COMMIT"
id ponte >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin ponte
T=$(mktemp -d)
git clone -q --filter=blob:none --no-checkout "$REPO" "$T/r"
git -C "$T/r" sparse-checkout set --no-cone /ponte-sicoob/ >/dev/null
git -C "$T/r" checkout -q "$COMMIT"
NOVO="$APP.novo"; rm -rf "$NOVO"; mkdir -p "$NOVO"
cp -r "$T/r/ponte-sicoob" "$NOVO/"
echo "$(git -C "$T/r" rev-parse HEAD)" > "$NOVO/COMMIT"
rm -rf "$T"
(cd "$NOVO/ponte-sicoob" && /usr/local/bin/npm ci --omit=dev --ignore-scripts --no-audit --no-fund --silent)
rm -rf "$APP.antigo"; [[ -d $APP ]] && mv "$APP" "$APP.antigo"; mv "$NOVO" "$APP"
chown -R root:root "$APP"; chmod -R go-w "$APP"

passo "Pasta dos segredos ($CRED, só o root lê)"
install -d -m 700 -o root -g root "$CRED"
if [[ ! -s $CRED/ponte.chave ]]; then
  ( umask 077; openssl rand -hex 32 > "$CRED/ponte.chave" )
  echo "   Chave da ponte NOVA gerada. Veja com: sudo ponte-chave"
fi
install -m 755 "$APP/ponte-sicoob/vps/ponte-cert.sh" /usr/local/sbin/ponte-cert
install -m 755 "$APP/ponte-sicoob/vps/ponte-chave.sh" /usr/local/sbin/ponte-chave
install -m 755 "$APP/ponte-sicoob/vps/ponte-status.sh" /usr/local/sbin/ponte-status
install -m 755 "$APP/ponte-sicoob/vps/ponte-backup-config.sh" /usr/local/sbin/ponte-backup-config
install -d -m 755 /etc/caddy/backup.d

passo "Serviço da ponte (reinício automático, isolado)"
install -m 644 "$APP/ponte-sicoob/vps/ponte-sicoob.service" /etc/systemd/system/ponte-sicoob.service
install -m 644 "$APP/ponte-sicoob/vps/ponte-vigia.service" /etc/systemd/system/ponte-vigia.service
install -m 644 "$APP/ponte-sicoob/vps/ponte-vigia.timer" /etc/systemd/system/ponte-vigia.timer
install -m 644 "$APP/ponte-sicoob/vps/ponte-backup.service" /etc/systemd/system/ponte-backup.service
install -m 644 "$APP/ponte-sicoob/vps/ponte-backup.timer" /etc/systemd/system/ponte-backup.timer
systemctl daemon-reload
[[ -s /etc/mais-backup/backup.env ]] && systemctl enable --now ponte-backup.timer >/dev/null
systemctl enable ponte-sicoob ponte-vigia.timer >/dev/null
systemctl start ponte-vigia.timer

passo "Endereço HTTPS da ponte"
IP=$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')
HOST="${IP//./-}.sslip.io"
echo "   IP público (saída): $IP   ·   endereço: https://$HOST/api/fwd"
sed "s/__HOST__/$HOST/" "$APP/ponte-sicoob/vps/Caddyfile" > /etc/caddy/Caddyfile
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
mkdir -p /etc/systemd/system/caddy.service.d
printf '[Unit]\nStartLimitIntervalSec=0\n[Service]\nRestart=always\nRestartSec=5\n' > /etc/systemd/system/caddy.service.d/ponte.conf
systemctl daemon-reload
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
chown -R caddy:caddy /var/log/caddy   # o validate (como root) cria o log; o Caddy precisa escrever nele
systemctl enable caddy >/dev/null; systemctl restart caddy

if [[ -s $CRED/a1.pfx ]]; then
  systemctl restart ponte-sicoob
  sleep 2
  ponte-status || true
else
  echo
  echo "✔ Instalação pronta. Falta o certificado A1:"
  echo "   1) envie o arquivo .pfx para esta máquina (botão de upload do SSH do Lightsail)"
  echo "   2) sudo ponte-cert ~/NOME-DO-ARQUIVO.pfx"
fi
echo
echo "IP para cadastrar no Sicoob: $IP"
[[ -s /etc/mais-backup/backup.env ]] || echo "Backup do app ainda não configurado: sudo ponte-backup-config"
