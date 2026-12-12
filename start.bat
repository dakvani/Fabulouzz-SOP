@echo off
title SOP - a Fabulouzz Product
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js was not found on this computer.
  echo   Install the LTS version ^(22 or newer^) from https://nodejs.org then run this file again.
  echo.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing components for the first time...
  call npm install --omit=dev --no-fund --no-audit
)
echo Starting SOP...
start "" http://localhost:4100
node server.js
echo.
echo The server has stopped.
pause
