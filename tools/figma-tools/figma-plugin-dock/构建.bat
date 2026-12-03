@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo 未找到 Node.js。请先安装 Node.js，或直接使用已生成的 installer\payload。
  pause
  exit /b 1
)

echo 正在构建插件启动栏...
node "scripts\build.mjs"
set "code=%errorlevel%"
echo.
if not "%code%"=="0" (
  echo 构建失败，请查看上方错误。
) else (
  echo 构建完成：installer\payload
)
pause
exit /b %code%
