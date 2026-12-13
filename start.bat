@echo off
chcp 65001 >nul
setlocal
where node >nul 2>nul
if %errorlevel%==0 (
  node "%~dp0scripts\serve.mjs"
  exit /b %errorlevel%
)
set "CURSOR_NODE=%LOCALAPPDATA%\Programs\cursor\resources\app\resources\helpers\node.exe"
if exist "%CURSOR_NODE%" (
  "%CURSOR_NODE%" "%~dp0scripts\serve.mjs"
  exit /b %errorlevel%
)
set "AGY_EXE=%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe"
if exist "%AGY_EXE%" (
  set ELECTRON_RUN_AS_NODE=1
  "%AGY_EXE%" "%~dp0scripts\serve.mjs"
  exit /b %errorlevel%
)
set "VSCODE_EXE=%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe"
if exist "%VSCODE_EXE%" (
  set ELECTRON_RUN_AS_NODE=1
  "%VSCODE_EXE%" "%~dp0scripts\serve.mjs"
  exit /b %errorlevel%
)
echo Error: No Node.js runtime found. Please install Node.js or run scripts/serve.mjs with Node.
pause
