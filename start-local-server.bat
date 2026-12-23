@echo off
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (python local-server.py %*) else (py local-server.py %*)
pause
