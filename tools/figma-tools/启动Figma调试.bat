@echo off
setlocal EnableExtensions
title Figma Debug 9222
set "LOG=%LOCALAPPDATA%\figma-plugin-dock\figma-debug.log"

rem Figma may run elevated, so this script restarts itself with administrator rights.
net session >nul 2>&1
if errorlevel 1 (
  echo Requesting administrator permission...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

echo.
echo Save all Figma files first.
echo Figma will be closed and restarted with debug port 9222.
echo Main process log: %LOG%
echo Press any key to continue, or close this window to cancel.
pause >nul

taskkill /IM Figma.exe /F >nul 2>nul
timeout /t 3 /nobreak >nul

set "FIGMA_TEST=1"
set "ELECTRON_ENABLE_LOGGING=1"
set "FIGMA="
for /d %%D in ("C:\Program Files\Figma*EX") do if exist "%%~fD\Figma.exe" set "FIGMA=%%~fD\Figma.exe"
if not defined FIGMA (
  echo Figma.exe was not found under C:\Program Files.
  pause
  exit /b 1
)
if not exist "%LOCALAPPDATA%\figma-plugin-dock" mkdir "%LOCALAPPDATA%\figma-plugin-dock"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$log='%LOG%'; Start-Process -FilePath '%FIGMA%' -ArgumentList '--remote-debugging-address=127.0.0.1','--remote-debugging-port=9222' -RedirectStandardOutput $log -RedirectStandardError ($log + '.err') | Out-Null"
echo Started: %FIGMA%

echo Waiting for the debug port...
for /l %%I in (1,1,30) do (
  timeout /t 1 /nobreak >nul
  netstat -ano | findstr /r /c:"LISTENING.*:9222" >nul && goto ready
)
echo WARNING: port 9222 is not listening. Check %LOG% and %LOG%.err
goto end
:ready
echo Debug port 9222 is listening.
:end
echo Open a design file, then return to the chat.
pause
