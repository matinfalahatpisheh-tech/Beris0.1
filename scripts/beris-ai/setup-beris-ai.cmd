@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-beris-ai.ps1" %*
echo.
pause
