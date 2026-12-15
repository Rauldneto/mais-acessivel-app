# Copia FÍSICA do backup do app Mais Acessível neste PC (Raul, 15/12/2026).
# O servidor com IP fixo faz o backup às 12h e às 19h e guarda os 2 mais novos; este script baixa os mesmos 2
# para C:\MaisAcessivel\Backups (12h30 e 19h30, e ao ligar o PC). Os arquivos já vêm criptografados com a senha do backup.
#   Primeira vez:  powershell -ExecutionPolicy Bypass -File baixar-backup.ps1 -Configurar
param([switch]$Configurar)
$ErrorActionPreference = 'Stop'
$Pasta = 'C:\MaisAcessivel\Backups'
$Base  = 'https://52-67-210-255.sslip.io/backup'
$Cred  = Join-Path $Pasta '.senha-download'
$Log   = Join-Path $Pasta 'registro.txt'
New-Item -ItemType Directory -Force -Path $Pasta | Out-Null
function Anotar($t) { $l = (Get-Date -Format 'dd/MM/yyyy HH:mm') + '  ' + $t; Add-Content -Path $Log -Value $l -Encoding UTF8; Write-Host $l }

if ($Configurar -or -not (Test-Path $Cred)) {
  $s = Read-Host -AsSecureString 'Senha de DOWNLOAD do backup (a criada no servidor, item 4)'
  $s | ConvertFrom-SecureString | Set-Content -Path $Cred   # protegida pelo Windows: só este usuário, neste PC, consegue ler
}
$senha = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Get-Content $Cred | ConvertTo-SecureString)))
$h = @{ Authorization = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('pc:' + $senha)) }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

try {
  $lista = Invoke-RestMethod -Uri "$Base/lista.json" -Headers $h -TimeoutSec 60
} catch { Anotar ('ERRO: não consegui falar com o servidor (' + $_.Exception.Message + ')'); exit 1 }
$no = @($lista | ForEach-Object { $_.arquivo })
foreach ($a in $no) {
  $dest = Join-Path $Pasta $a
  if (Test-Path $dest) { continue }
  try { Invoke-WebRequest -Uri "$Base/$a" -Headers $h -OutFile "$dest.parcial" -TimeoutSec 600 -UseBasicParsing; Move-Item "$dest.parcial" $dest -Force; Anotar "baixado: $a" }
  catch { Remove-Item "$dest.parcial" -ErrorAction SilentlyContinue; Anotar ("ERRO ao baixar $a (" + $_.Exception.Message + ')') }
}
# deixa no PC só os 2 mais novos (os mesmos do servidor)
Get-ChildItem $Pasta -Filter 'mais-acessivel-*.enc' | Sort-Object Name -Descending | Select-Object -Skip 2 | ForEach-Object { Remove-Item $_.FullName; Anotar ('removido (mais antigo): ' + $_.Name) }
Anotar ('ok — no PC: ' + ((Get-ChildItem $Pasta -Filter 'mais-acessivel-*.enc' | Sort-Object Name -Descending | ForEach-Object Name) -join ', '))
