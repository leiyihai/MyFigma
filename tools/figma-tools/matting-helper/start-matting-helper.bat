@echo off
rem 手动启动本机智能抠图助手（不安装系统服务、不开机自启动）。
rem 默认同时常驻系统托盘（菜单只有「退出」）；保留本控制台窗口方便排障。
rem 关闭本窗口、按 Ctrl+C 或点托盘「退出」都会退出并释放 127.0.0.1:38474。
setlocal
cd /d "%~dp0"
rem 控制台与 Python 输出统一 UTF-8，避免中文提示在部分终端乱码。
chcp 65001 >nul
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8

where python >nul 2>nul
if errorlevel 1 goto nopython

python -m myfigma_matting %*
if errorlevel 1 goto failed
goto end

:nopython
echo 未找到 python 命令。请用已安装 rembg/pymatting/onnxruntime 的 Python 运行：
echo   ^<Python 安装目录^>\python.exe -m myfigma_matting
echo 或把该 Python 加入 PATH 后重试。详见 README.md。
pause
goto end

:failed
echo.
echo 助手启动或运行失败，请查看上面的输出；常见原因是端口被占用或模型路径不对。
pause

:end
endlocal
