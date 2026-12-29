@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [WoT Skin Studio] Creating Python virtual environment...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Python 3.10+ is required. Install Python from https://www.python.org/
        pause
        exit /b 1
    )
    echo [WoT Skin Studio] Installing dependencies...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    ".venv\Scripts\pip.exe" install -r requirements.txt
)

if not exist "tools\texconv.exe" (
    echo [WoT Skin Studio] Downloading official Microsoft DirectXTex texconv.exe...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "New-Item -ItemType Directory -Force -Path 'tools' | Out-Null; try { $rel = Invoke-RestMethod 'https://api.github.com/repos/microsoft/DirectXTex/releases/latest' -Headers @{'User-Agent'='wot-skin-studio'}; $a = $rel.assets | Where-Object { $_.name -eq 'texconv.exe' } | Select-Object -First 1; if ($a) { Invoke-WebRequest $a.browser_download_url -OutFile 'tools\texconv.exe' } } catch { Write-Host 'texconv download skipped; NumPy fallback will be used.' }"
)

".venv\Scripts\python.exe" run.py %*
pause
