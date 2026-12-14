@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo [ERROR] Node.js is not installed on this PC.
    echo Download the LTS version here: https://nodejs.org
    echo Then run START.bat again!
    echo.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo Installing dependencies (first run only)...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

node src\launch.js %*
if errorlevel 1 (
    echo.
    pause
)
