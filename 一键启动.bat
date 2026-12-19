@echo off
setlocal EnableExtensions
chcp 936 >nul
title VoiceGuard 一键启动

set "ROOT=%~dp0"
set "SERVER_DIR=%ROOT%code\server"
set "WEB_DIR=%ROOT%code\voiceguard-src\dist"
set "PY_API=%SERVER_DIR%\.venv\Scripts\python.exe"
set "PY_INF=%SERVER_DIR%\inference\.venv\Scripts\python.exe"
set "WEIGHTS=%SERVER_DIR%\models\pellav3\pellav3_detector.safetensors"

rem 本地回环请求不走系统代理（HTTP_PROXY 会拦截 127.0.0.1 的请求）
set "NO_PROXY=127.0.0.1,localhost"
set "no_proxy=127.0.0.1,localhost"
set "PYTHONUNBUFFERED=1"

echo ==================================================
echo   声纹守卫 VoiceGuard 一键启动
echo ==================================================
echo.

rem ---------- 0. 环境自检 ----------
if not exist "%PY_API%" (
  echo [错误] 找不到 API 虚拟环境: %PY_API%
  echo        请先按 README 在 code\server 下创建 .venv 并安装 requirements.txt
  goto :fail
)
if not exist "%PY_INF%" (
  echo [错误] 找不到推理虚拟环境: %PY_INF%
  echo        请先在 code\server\inference 下创建 .venv 并安装 inference\requirements.txt
  goto :fail
)
if not exist "%WEB_DIR%\index.html" (
  echo [错误] 找不到前端构建产物: %WEB_DIR%\index.html
  echo        请先在 code\voiceguard-src 下执行 npm install ^&^& npm run build
  goto :fail
)
if not exist "%WEIGHTS%" (
  echo [警告] 未找到 Pellav3 权重: %WEIGHTS%
  echo        推理服务会以未加载状态启动，检测将降级为声学规则。
  echo        可执行: inference\.venv\Scripts\python.exe models\pellav3\download_weights.py
  echo.
)

rem ---------- 1. 推理服务 :8001 ----------
netstat -ano | findstr /R /C:":8001 .*LISTENING" >nul
if not errorlevel 1 (
  echo [跳过] 8001 端口已有服务在监听，不重复启动推理服务。
) else (
  echo [1/3] 启动推理服务 :8001 ...
  start "VoiceGuard 推理服务 :8001" /D "%SERVER_DIR%" cmd /k ""%PY_INF%" -m uvicorn inference.main:app --host 127.0.0.1 --port 8001"
)

echo       等待模型权重加载完成（首次约 25 秒）...
set /a WAIT=0
:wait_infer
set /a WAIT+=1
curl -s --noproxy "*" --max-time 2 http://127.0.0.1:8001/health 2>nul | findstr /C:"\"loaded\":true" >nul
if not errorlevel 1 goto :infer_ok
if %WAIT% geq 120 goto :infer_timeout
>nul timeout /t 1 /nobreak 2>nul || ping -n 2 127.0.0.1 >nul
goto :wait_infer

:infer_ok
echo       [OK] 推理服务就绪。
goto :start_api

:infer_timeout
echo       [警告] 等待推理服务超时（120 秒）。继续启动其余服务，
echo              可在 8001 窗口查看加载日志；模型未加载时检测会降级。

:start_api
rem ---------- 2. API 服务 :8000 ----------
netstat -ano | findstr /R /C:":8000 .*LISTENING" >nul
if not errorlevel 1 (
  echo [跳过] 8000 端口已有服务在监听，不重复启动 API 服务。
) else (
  echo [2/3] 启动 API 服务 :8000 ...
  start "VoiceGuard API :8000" /D "%SERVER_DIR%" cmd /k ""%PY_API%" -m uvicorn app.main:app --host 127.0.0.1 --port 8000"
)

set /a WAIT=0
:wait_api
set /a WAIT+=1
curl -s -f --noproxy "*" --max-time 1 -o nul http://127.0.0.1:8000/docs >nul 2>nul
if not errorlevel 1 goto :api_ok
if %WAIT% geq 30 goto :api_timeout
>nul timeout /t 1 /nobreak 2>nul || ping -n 2 127.0.0.1 >nul
goto :wait_api

:api_ok
echo       [OK] API 服务就绪。
goto :start_web

:api_timeout
echo       [警告] 等待 API 服务超时，请在 8000 窗口查看报错。

:start_web
rem ---------- 3. 前端静态页 :5173 ----------
netstat -ano | findstr /R /C:":5173 .*LISTENING" >nul
if not errorlevel 1 (
  echo [跳过] 5173 端口已有服务在监听，直接使用已有前端。
) else (
  echo [3/3] 启动前端页面 :5173 ...
  start "VoiceGuard 前端 :5173" /D "%WEB_DIR%" cmd /k ""%PY_API%" -m http.server 5173 --bind 127.0.0.1"
)

set /a WAIT=0
:wait_web
set /a WAIT+=1
curl -s -f --noproxy "*" --max-time 1 -o nul http://127.0.0.1:5173/ >nul 2>nul
if not errorlevel 1 goto :web_ok
if %WAIT% geq 15 goto :web_timeout
>nul timeout /t 1 /nobreak 2>nul || ping -n 2 127.0.0.1 >nul
goto :wait_web

:web_ok
echo       [OK] 前端页面就绪。
start "" "http://127.0.0.1:5173"
goto :done

:web_timeout
echo       [警告] 前端页面未就绪，请手动打开 http://127.0.0.1:5173

:done
echo.
echo ==================================================
echo   启动完成
echo   前端页面:   http://127.0.0.1:5173
echo   API 服务:   http://127.0.0.1:8000   (接口文档 /docs)
echo   推理服务:   http://127.0.0.1:8001/health
echo.
echo   页面右上角徽章点击可切换到「实时模式」调用真实后端。
echo   停止服务: 关闭弹出的 3 个服务窗口即可。
echo ==================================================
echo.
pause
exit /b 0

:fail
echo.
pause
exit /b 1
