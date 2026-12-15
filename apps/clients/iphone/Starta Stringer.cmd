@echo off
setlocal
title Stringer - Expo Go
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>&1 || goto node_missing
where npm.cmd >nul 2>&1 || goto node_missing
echo.
echo  Stringer / iPhone
echo  Dator och telefon ska vara anslutna till samma privata wifi.
echo  Skanna QR-koden med din iPhone. Avsluta med Ctrl+C.
echo.
choice /C JN /N /M " Starta Expo Go via privat wifi? [J/N] "
if errorlevel 2 goto end
if not exist "node_modules\expo\bin\cli" (
  call npm.cmd ci --no-fund --no-audit
  if errorlevel 1 goto failed
)
set EXPO_NO_TELEMETRY=1
call npm.cmd start
if errorlevel 1 goto failed
goto end

:node_missing
echo Installera Node.js 24 med npm innan du startar appen.
goto failed

:failed
echo Det gick inte att starta. Se meddelandet ovan.
pause
popd
exit /b 1

:end
popd
endlocal
