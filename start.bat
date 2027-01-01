@echo off
cd /d "%~dp0"
title Antigravity Telegram Bridge

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js is not installed. Download Node.js 22+ from https://nodejs.org/
  pause
  exit /b 1
)

set "AGY_EXE=%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe"
if not exist "%AGY_EXE%" (
  echo [WARN] Antigravity.exe not found at "%AGY_EXE%".
  echo Please start Antigravity manually with --remote-debugging-port=9222
) else (
  echo Stopping any running Antigravity instances so CDP port 9222 can open...
  taskkill /F /IM Antigravity.exe >nul 2>&1
  timeout /t 2 /nobreak >nul
  echo Launching Antigravity with CDP port 9222...
  start "" "%AGY_EXE%" --remote-debugging-port=9222
  timeout /t 5 /nobreak >nul
)

echo Starting Antigravity Telegram Bridge...
node bot-cdp.js
pause
