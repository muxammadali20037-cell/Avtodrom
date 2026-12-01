@echo off
rem Avtodrom - pul qutisi dasturini o'chirish
del /Q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AvtodromPulQutisi.vbs" 2>nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*pul-qutisi.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
rmdir /S /Q "%LOCALAPPDATA%\AvtodromPulQutisi" 2>nul
echo Pul qutisi dasturi o'chirildi.
pause
