@echo off
chcp 65001 >nul
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set "code=%errorlevel%"
echo.
if not "%code%"=="0" (
  echo 安装未完成，请查看上方提示。
) else (
  echo 安装完成。请完全退出并重新启动 Figma。
)
pause
exit /b %code%
