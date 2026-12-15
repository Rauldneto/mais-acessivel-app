#!/usr/bin/env bash
# Situação da ponte: serviços, IP de saída, validade do A1, HTTPS e últimas chamadas.
IP=$(curl -fsS --max-time 5 https://checkip.amazonaws.com | tr -d '[:space:]')
HOST="${IP//./-}.sslip.io"
echo "Serviço ponte : $(systemctl is-active ponte-sicoob)   ·   Caddy: $(systemctl is-active caddy)   ·   commit: $(cat /opt/ponte-sicoob/COMMIT 2>/dev/null | cut -c1-7)"
echo "IP de saída   : $IP   (é este que o Sicoob vê)"
echo "Local /saude  : $(curl -fsS --max-time 5 http://127.0.0.1:8787/saude || echo FALHOU)"
echo "HTTPS /saude  : $(curl -fsS --max-time 8 https://$HOST/saude || echo FALHOU) ← https://$HOST"
echo "Backup        : $(cat /var/backups/mais-acessivel/status.json 2>/dev/null | cut -c1-200 || echo 'não configurado (sudo ponte-backup-config)')"
echo "Próximo backup: $(systemctl list-timers ponte-backup.timer --no-pager 2>/dev/null | sed -n 2p | cut -c1-30)"
echo "Últimas chamadas:"
journalctl -u ponte-sicoob -n 8 --no-pager -o cat 2>/dev/null | sed 's/^/   /'
