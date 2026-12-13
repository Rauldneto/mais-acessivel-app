# Exporta o certificado A1 da JDFER (CNPJ 35.017.646/0001-66) do Windows para a Ponte Sicoob (VPS Lightsail).
# Uso (PowerShell, sem administrador):
#   powershell -ExecutionPolicy Bypass -c "iwr -useb https://raw.githubusercontent.com/Rauldneto/mais-acessivel-app/main/pc/exportar-a1-ponte.ps1 | iex"
# O terminal do Lightsail no navegador não envia arquivos, então o certificado vai pela ÁREA DE TRANSFERÊNCIA,
# em duas colagens ("Paste into terminal"): 1ª o arquivo (em base64), 2ª a senha.
# No fim o script APAGA o arquivo e LIMPA a área de transferência.
$ErrorActionPreference = 'Stop'
$cnpj = '35017646000166'
$cert = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.HasPrivateKey -and $_.Subject -match $cnpj -and $_.NotAfter -gt (Get-Date) } |
  Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) { Write-Host "Nao achei certificado A1 valido da JDFER ($cnpj) com chave privada neste usuario do Windows." -ForegroundColor Red; Read-Host 'Enter para sair'; return }
Write-Host ("Certificado: " + $cert.Subject)
Write-Host ("Valido ate : " + $cert.NotAfter.ToString('dd/MM/yyyy'))

$chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
$bytes = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$senhaTxt = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
$senha = ConvertTo-SecureString $senhaTxt -AsPlainText -Force

$arq = Join-Path $env:TEMP ('a1-ponte-' + [guid]::NewGuid().ToString('N') + '.pfx')
try {
  Export-PfxCertificate -Cert $cert -FilePath $arq -Password $senha -CryptoAlgorithmOption AES256_SHA256 -ChainOption BuildChain | Out-Null
} catch {
  Write-Host "Nao foi possivel exportar: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "Se diz que a chave nao e exportavel, use o .pfx original da certificadora." -ForegroundColor Yellow
  Read-Host 'Enter para sair'; return
}
try {
  $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($arq), 'InsertLineBreaks')
  Set-Clipboard -Value ($b64 + "`n")
  Write-Host ""
  Write-Host "1) O CERTIFICADO esta na area de transferencia." -ForegroundColor Green
  Write-Host "   No terminal do Lightsail clique em 'Paste into terminal'."
  Read-Host  "   Depois de colar, volte aqui e aperte Enter"
  Set-Clipboard -Value $senhaTxt
  Write-Host ""
  Write-Host "2) A SENHA esta na area de transferencia." -ForegroundColor Green
  Write-Host "   Quando o terminal pedir 'Senha do arquivo .pfx', clique em 'Paste into terminal' e Enter."
  Read-Host  "   Depois volte aqui e aperte Enter para apagar tudo"
} finally {
  Set-Clipboard -Value ' '
  if (Test-Path $arq) { $n = (Get-Item $arq).Length; [IO.File]::WriteAllBytes($arq, (New-Object byte[] $n)); Remove-Item $arq -Force }
  $senhaTxt = $null; $b64 = $null
  Write-Host "Arquivo apagado e area de transferencia limpa." -ForegroundColor Green
}
