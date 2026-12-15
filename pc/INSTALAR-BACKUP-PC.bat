@echo off
chcp 65001 >nul
rem Cópia física do backup do app neste PC: baixa às 12h30 e 19h30 (e ao entrar no Windows) para C:\MaisAcessivel\Backups
set D=C:\MaisAcessivel\Backups
if not exist "%D%" mkdir "%D%"
copy /Y "%~dp0baixar-backup.ps1" "%D%\baixar-backup.ps1" >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%D%\baixar-backup.ps1" -Configurar
set CMD=powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%D%\baixar-backup.ps1"
schtasks /Create /F /TN "MaisAcessivel\Backup 12h30" /SC DAILY /ST 12:30 /TR "%CMD%" >nul
schtasks /Create /F /TN "MaisAcessivel\Backup 19h30" /SC DAILY /ST 19:30 /TR "%CMD%" >nul
schtasks /Create /F /TN "MaisAcessivel\Backup ao entrar" /SC ONLOGON /DELAY 0005:00 /TR "%CMD%" >nul
echo.
echo Pronto. Os 2 backups mais novos ficam em %D% e se atualizam sozinhos (12h30, 19h30 e ao ligar o PC).
echo Registro: %D%\registro.txt
pause
