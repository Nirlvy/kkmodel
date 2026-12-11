@echo off
setlocal
cd /d "%~dp0"
set "STUDIO_ROOT=%~dp0..\.."
for %%I in ("%STUDIO_ROOT%") do set "STUDIO_ROOT=%%~fI"

if exist "%STUDIO_ROOT%\runtime\python.exe" (
    "%STUDIO_ROOT%\runtime\python.exe" -X utf8 "%~dp0bridge.py" %*
    goto finished
)
if exist "%STUDIO_ROOT%\..\runtime\python.exe" (
    "%STUDIO_ROOT%\..\runtime\python.exe" -X utf8 "%~dp0bridge.py" %*
    goto finished
)
if exist "%STUDIO_ROOT%\vendor\python-win.zip" (
    echo [Mistlight] Bootstrapping offline Python 3.12 runtime from vendor...
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem;" ^
      "function Unpack($zip,$dest){ $z=[System.IO.Compression.ZipFile]::OpenRead($zip); try{ foreach($e in $z.Entries){ if(-not $e.Name){continue}; $out=Join-Path $dest $e.FullName; $dir=Split-Path $out -Parent; if(-not (Test-Path $dir)){New-Item -ItemType Directory -Force -Path $dir|Out-Null}; [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e,$out,$true) } } finally{$z.Dispose()} };" ^
      "$root='%STUDIO_ROOT%'; $rt=Join-Path $root 'runtime'; $site=Join-Path $rt 'Lib\site-packages';" ^
      "New-Item -ItemType Directory -Force -Path $site | Out-Null;" ^
      "Unpack (Join-Path $root 'vendor\python-win.zip') $rt;" ^
      "Get-ChildItem (Join-Path $root 'vendor\wheels\*.whl') | ForEach-Object { Unpack $_.FullName $site };" ^
      "$cpp=Get-ChildItem (Join-Path $site 'numpy.libs\msvcp140-*.dll') | Select-Object -First 1;" ^
      "if($cpp){ Copy-Item $cpp.FullName (Join-Path $rt 'msvcp140.dll') -Force };" ^
      "Set-Content -Encoding Ascii (Join-Path $rt 'python312._pth') \"python312.zip`r`n.`r`nLib/site-packages`r`nimport site\""
    if exist "%STUDIO_ROOT%\runtime\python.exe" (
        "%STUDIO_ROOT%\runtime\python.exe" -X utf8 "%~dp0bridge.py" %*
        goto finished
    )
)
where py.exe >nul 2>nul
if not errorlevel 1 (
    py -3.12 -c "import numpy, PIL, msgpack" >nul 2>nul
    if not errorlevel 1 (
        py -3.12 -X utf8 "%~dp0bridge.py" %*
        goto finished
    )
)
where python.exe >nul 2>nul
if not errorlevel 1 (
    python -c "import numpy, PIL, msgpack" >nul 2>nul
    if not errorlevel 1 (
        python -X utf8 "%~dp0bridge.py" %*
        goto finished
    )
)
echo [Mistlight] No Python with NumPy, Pillow and msgpack found.
echo Use the packaged Windows runtime or a local Python with those modules.
pause
exit /b 1
:finished
if errorlevel 1 (
    echo [Mistlight] Bridge startup failed. See the error above.
    pause
    exit /b 1
)
exit /b 0
