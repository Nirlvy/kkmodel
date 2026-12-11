@echo off
setlocal
cd /d "%~dp0"
set "BUILD_PY=%~dp0.build\python"
if not exist "%BUILD_PY%\python.exe" (
  powershell -NoLogo -NoProfile -Command "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath 'vendor\python-win.zip' -DestinationPath '.build\python' -Force"
  if errorlevel 1 exit /b 1
)
"%BUILD_PY%\python.exe" windows\build_release.py
if errorlevel 1 exit /b 1
echo Build complete. Open the dist folder.
