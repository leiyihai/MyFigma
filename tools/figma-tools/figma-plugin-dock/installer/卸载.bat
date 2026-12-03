@echo off
chcp 65001 >nul
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
set "code=%errorlevel%"
echo.
if not "%code%"=="0" (
  echo 卸载未完成，请查看上方提示。
) else (
  echo 卸载完成。请重新启动 Figma。
)
pause
exit /b %code%
