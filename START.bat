@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto :no_node

if exist "node_modules" goto :run
echo Installing dependencies - first run only...
call npm install
if errorlevel 1 goto :npm_error

:run
node src\launch.js %*
if errorlevel 1 goto :node_error
goto :end

:no_node
echo.
echo [ERROR] Node.js is not installed on this PC.
echo Download the LTS version here: https://nodejs.org
echo Then run START.bat again!
echo.
pause
exit /b 1

:npm_error
echo.
echo [ERROR] npm install failed.
echo.
pause
exit /b 1

:node_error
echo.
echo [ERROR] The launcher exited with an error.
echo.
pause
exit /b 1

:end
pause
