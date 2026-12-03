@echo off
chcp 65001 >nul
where node >nul 2>nul || (echo Node.js required: https://nodejs.org & pause & exit /b 1)
start "" http://localhost:8787
node tools\serve.js
pause
