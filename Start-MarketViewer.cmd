@echo off
setlocal EnableExtensions

rem MarketViewer one-click launcher
rem Double-click this file from Windows Explorer.

cd /d "%~dp0"
set "ROOT=%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found on PATH.
  echo Install Node.js 18 or newer, then run this file again.
  pause
  exit /b 1
)

set "MAIN_UP="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "try { if ((Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:5173/' -TimeoutSec 1).StatusCode -eq 200) { 'yes' } } catch {}"`) do set "MAIN_UP=%%A"

if /i not "%MAIN_UP%"=="yes" (
  echo Starting MarketViewer server...
  start "MarketViewer Server" /D "%ROOT%" cmd /k node server.mjs
) else (
  echo MarketViewer server is already running.
)

set "ISM_UP="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "try { if ((Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/' -TimeoutSec 1).StatusCode -eq 200) { 'yes' } } catch {}"`) do set "ISM_UP=%%A"

if /i not "%ISM_UP%"=="yes" (
  if exist "indian-stock-api\run-local.mjs" (
    echo Starting optional ISM data adapter...
    start "MarketViewer ISM Adapter" /D "%ROOT%" cmd /k node indian-stock-api/run-local.mjs
  )
) else (
  echo ISM data adapter is already running.
)

echo.
echo MarketViewer is ready at http://localhost:5173/
echo Close the separate server windows to stop the services.
exit /b 0
