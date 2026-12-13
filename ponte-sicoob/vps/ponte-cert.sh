#!/usr/bin/env bash
# Guarda o certificado A1 da JDFER na ponte, com segurança.
# Uso: sudo ponte-cert ~/arquivo.pfx      (pede a senha do .pfx sem mostrar na tela)
# O arquivo enviado é conferido (precisa ser da JDFER, CNPJ 35.017.646/0001-66), regravado com
# criptografia AES-256 e uma senha nova aleatória, e o original é APAGADO (shred).
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Rode com sudo."; exit 1; }
ARQ="${1:-}"; [[ -f "$ARQ" ]] || { echo "Uso: sudo ponte-cert ~/arquivo.pfx"; exit 1; }
CRED=/etc/ponte-sicoob; CNPJ=35017646000166
TMP=$(mktemp -d /dev/shm/ponte.XXXXXX); chmod 700 "$TMP"; trap 'shred -u "$TMP"/* 2>/dev/null; rm -rf "$TMP"' EXIT
read -rsp "Senha do arquivo .pfx: " SENHA; echo
export SENHA
# Windows costuma exportar com criptografia antiga: tenta normal e depois -legacy
if ! openssl pkcs12 -in "$ARQ" -nodes -passin env:SENHA -out "$TMP/a1.pem" 2>/dev/null; then
  openssl pkcs12 -legacy -in "$ARQ" -nodes -passin env:SENHA -out "$TMP/a1.pem" 2>/dev/null || { echo "✖ Senha errada ou arquivo inválido."; exit 1; }
fi
grep -q "PRIVATE KEY" "$TMP/a1.pem" || { echo "✖ O arquivo não tem a chave privada."; exit 1; }
SUJ=$(openssl x509 -in "$TMP/a1.pem" -noout -subject -nameopt utf8,sep_multiline 2>/dev/null || true)
FIM=$(openssl x509 -in "$TMP/a1.pem" -noout -enddate | cut -d= -f2)
echo "$SUJ" | grep -q "$CNPJ" || { echo "✖ Este certificado não é da JDFER ($CNPJ):"; echo "$SUJ"; exit 1; }
openssl x509 -in "$TMP/a1.pem" -noout -checkend 0 >/dev/null || { echo "✖ Certificado VENCIDO ($FIM)."; exit 1; }
# chave e certificado precisam casar
[[ "$(openssl x509 -in "$TMP/a1.pem" -noout -pubkey | sha256sum)" == "$(openssl pkey -in "$TMP/a1.pem" -pubout | sha256sum)" ]] || { echo "✖ A chave não corresponde ao certificado."; exit 1; }
NOVA=$(openssl rand -hex 24); export NOVA
( umask 077
  openssl pkcs12 -export -in "$TMP/a1.pem" -out "$TMP/a1.pfx" -passout env:NOVA -keypbe AES-256-CBC -certpbe AES-256-CBC -macalg sha256 -name JDFER-A1
  printf '%s' "$NOVA" > "$TMP/a1.senha" )
install -m 600 -o root -g root "$TMP/a1.pfx" "$CRED/a1.pfx"
install -m 600 -o root -g root "$TMP/a1.senha" "$CRED/a1.senha"
shred -u "$ARQ" && echo "✔ Arquivo enviado apagado com segurança: $ARQ"
unset SENHA NOVA
echo "✔ Certificado JDFER guardado. Validade até: $FIM"
systemctl restart ponte-sicoob && sleep 2 && /usr/local/sbin/ponte-status || true
