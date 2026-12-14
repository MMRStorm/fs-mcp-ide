@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo [ERREUR] Node.js n'est pas installe sur ce PC.
    echo Telecharge la version LTS ici : https://nodejs.org
    echo Puis relance LANCER.bat !
    echo.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo Installation des dependances (premiere fois uniquement)...
    call npm install
    if errorlevel 1 (
        echo [ERREUR] Echec de npm install.
        pause
        exit /b 1
    )
)

node src\launch.js %*
if errorlevel 1 (
    echo.
    pause
)
