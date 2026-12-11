@echo off
setlocal
cd /d "%~dp0"
runtime\python.exe app\selfcheck.py
set "rc=%ERRORLEVEL%"
pause
exit /b %rc%
