@echo off
chcp 65001 >nul
rem Copia fisica do backup do app no Google Drive (Mais Acessivel > backup): 12h30, 19h30, ao entrar no Windows,
rem ao acordar o PC (se perdeu o horario) e de hora em hora so baixa se faltar algum backup.
set D=C:\MaisAcessivel\Backups
if not exist "%D%" mkdir "%D%"
copy /Y "%~dp0baixar-backup.ps1" "%D%\baixar-backup.ps1" >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%D%\baixar-backup.ps1" -Configurar
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"C:\MaisAcessivel\Backups\baixar-backup.ps1\"';" ^
 "$t = @((New-ScheduledTaskTrigger -Daily -At 12:30), (New-ScheduledTaskTrigger -Daily -At 19:30), (New-ScheduledTaskTrigger -AtLogOn), (New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Hours 1)));" ^
 "$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30);" ^
 "Register-ScheduledTask -TaskName 'Backup do app' -TaskPath '\MaisAcessivel\' -Action $a -Trigger $t -Settings $s -Force | Out-Null"
schtasks /Delete /F /TN "MaisAcessivel\Backup 12h30" >nul 2>&1
schtasks /Delete /F /TN "MaisAcessivel\Backup 19h30" >nul 2>&1
schtasks /Delete /F /TN "MaisAcessivel\Backup ao entrar" >nul 2>&1
echo.
echo Pronto. Os 2 backups mais novos ficam no Google Drive: Mais Acessivel ^> backup
echo Se o PC estava desligado no horario, ele baixa assim que voce entrar no Windows.
echo Registro: %D%\registro.txt
pause
