# Exporta o certificado A1 da JDFER (CNPJ 35.017.646/0001-66) do Windows para enviar à Ponte Sicoob (VPS).
# Uso: botão direito → "Executar com o PowerShell"  (não precisa de administrador)
# Gera na Área de Trabalho: a1-jdfer-ponte.pfx, com criptografia AES-256 e uma senha NOVA aleatória
# (a senha vai para a área de transferência e aparece UMA vez na tela).
# Depois de enviar o arquivo para a VPS, APAGUE-o e esvazie a Lixeira.
$ErrorActionPreference = 'Stop'
$cnpj = '35017646000166'
$cert = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.HasPrivateKey -and $_.Subject -match $cnpj -and $_.NotAfter -gt (Get-Date) } |
  Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) { Write-Host "Nao achei certificado A1 valido da JDFER ($cnpj) com chave privada neste usuario do Windows." -ForegroundColor Red; Read-Host 'Enter para sair'; exit 1 }
Write-Host ("Certificado: " + $cert.Subject)
Write-Host ("Valido ate : " + $cert.NotAfter.ToString('dd/MM/yyyy'))

# senha aleatória de 24 caracteres (só letras e números, fácil de colar no terminal)
$chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
$bytes = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$senhaTxt = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
$senha = ConvertTo-SecureString $senhaTxt -AsPlainText -Force

$destino = Join-Path ([Environment]::GetFolderPath('Desktop')) 'a1-jdfer-ponte.pfx'
try {
  Export-PfxCertificate -Cert $cert -FilePath $destino -Password $senha -CryptoAlgorithmOption AES256_SHA256 -ChainOption BuildChain | Out-Null
} catch {
  Write-Host "Nao foi possivel exportar: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "Se diz que a chave nao e exportavel, use o arquivo .pfx original que veio da certificadora." -ForegroundColor Yellow
  Read-Host 'Enter para sair'; exit 1
}
Set-Clipboard -Value $senhaTxt
Write-Host ""
Write-Host "Arquivo: $destino" -ForegroundColor Green
Write-Host "Senha  : $senhaTxt   (ja copiada para a area de transferencia)" -ForegroundColor Green
Write-Host ""
Write-Host "Proximo passo: envie o arquivo pela tela SSH do Lightsail e rode  sudo ponte-cert ~/a1-jdfer-ponte.pfx"
Write-Host "NAO mande este arquivo nem a senha por e-mail, WhatsApp ou chat."
Read-Host 'Enter para fechar (a senha some da tela)'
Clear-Host
