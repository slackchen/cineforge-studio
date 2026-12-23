@echo off
setlocal EnableExtensions

set "APP_DIR=%~dp0"
if not "%APP_DIR:~3%"=="" if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
cd /d "%APP_DIR%"

rem Avoid inheriting Electron/Vite env vars from parent IDEs or terminals
set "ELECTRON_RUN_AS_NODE="
set "VITE_DEV_SERVER_URL="

set "ELECTRON_EXE=%APP_DIR%\node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON_EXE%" (
  echo [CineForge Studio] Electron runtime not found:
  echo   %ELECTRON_EXE%
  echo [CineForge Studio] Please run "pnpm install" in "%APP_DIR%" first.
  pause
  exit /b 1
)

set "NEED_BUILD=0"
if not exist "%APP_DIR%\dist\index.html" set "NEED_BUILD=1"
if not exist "%APP_DIR%\dist-electron\main.cjs" set "NEED_BUILD=1"
if not exist "%APP_DIR%\dist-electron\preload.cjs" set "NEED_BUILD=1"

if "%NEED_BUILD%"=="1" (
  echo [CineForge Studio] Building application bundle...
  where node >nul 2>nul
  if errorlevel 1 (
    call pnpm run build
  ) else (
    node "%APP_DIR%\scripts\build-all.mjs"
  )
  if errorlevel 1 (
    echo [CineForge Studio] Build failed. Make sure Node.js and pnpm are installed.
    pause
    exit /b 1
  )
)

start "CineForge Studio" /d "%APP_DIR%" "%ELECTRON_EXE%" . --disable-features=CalculateNativeWinOcclusion
if errorlevel 1 (
  echo [CineForge Studio] Failed to start Electron executable.
  pause
  exit /b 1
)

endlocal
exit /b 0
