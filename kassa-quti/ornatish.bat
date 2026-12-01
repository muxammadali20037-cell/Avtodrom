@echo off
rem Avtodrom - pul qutisi dasturini o'rnatish (kassa kompyuteri)
set "DIR=%LOCALAPPDATA%\AvtodromPulQutisi"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"

if not exist "%~dp0pul-qutisi.ps1" (
  echo [XATO] pul-qutisi.ps1 topilmadi. Avval zip faylni papkaga chiqaring ^(Extract^).
  pause
  exit /b 1
)

if not exist "%DIR%" mkdir "%DIR%"
copy /Y "%~dp0pul-qutisi.ps1" "%DIR%\pul-qutisi.ps1" >nul
copy /Y "%~dp0ishga-tushir.vbs" "%DIR%\ishga-tushir.vbs" >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Unblock-File -Path '%DIR%\pul-qutisi.ps1','%DIR%\ishga-tushir.vbs'" >nul 2>&1

rem Windows yonganda o'zi ishga tushsin
copy /Y "%DIR%\ishga-tushir.vbs" "%STARTUP%\AvtodromPulQutisi.vbs" >nul

rem Hozir ishga tushirish
wscript "%DIR%\ishga-tushir.vbs"

echo.
echo  Tayyor! Pul qutisi dasturi o'rnatildi va ishga tushdi.
echo  Endi kassa panelida: ismingiz -^> Pul qutisi -^> yoqing va "Sinash" bosing.
echo.
pause
