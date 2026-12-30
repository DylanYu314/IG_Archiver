@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

set "ROOT_DIR=%~dp0"
set "MISSING_PY=0"
set "MISSING_YTDLP=0"
set "MISSING_FFMPEG=0"

echo ==================================================
echo   IG Manifest Archiver - Environment Check (M1)
echo ==================================================
echo.

:: 1. Check Python
python --version >nul 2>&1
if %errorlevel%==0 (
    for /f "delims=" %%v in ('python --version 2^>^&1') do echo [OK]      %%v
) else (
    echo [MISSING] Python 3.10+ not found.
    set "MISSING_PY=1"
)

:: 2. Check yt-dlp
yt-dlp --version >nul 2>&1
if %errorlevel%==0 (
    for /f "delims=" %%v in ('yt-dlp --version 2^>^&1') do echo [OK]      yt-dlp %%v
) else (
    echo [OPTIONAL] yt-dlp not found ^(needed for 1080p Reels / embed-blocked videos^).
    set "MISSING_YTDLP=1"
)

:: 3. Check ffmpeg
ffmpeg -version >nul 2>&1
if %errorlevel%==0 (
    echo [OK]      ffmpeg found
) else (
    echo [OPTIONAL] ffmpeg not found ^(needed to merge 1080p DASH audio/video^).
    set "MISSING_FFMPEG=1"
)

echo.
if %MISSING_PY%==1 (
    echo --- Action Required ---
    echo Install Python:
    echo   winget install Python.Python.3.12
    echo.
)
if %MISSING_YTDLP%==1 (
    echo Install yt-dlp:
    echo   pip install -U yt-dlp
)
if %MISSING_FFMPEG%==1 (
    echo Install ffmpeg ^(restart terminal afterwards^):
    echo   winget install Gyan.FFmpeg
)

echo.
echo ==================================================
echo   [1] Open Visual Picker ^(picker/index.html^)
echo   [2] Open Terminal in downloader/ folder
echo   [3] Both
echo   [0] Exit
echo ==================================================
set /p "CHOICE=Choose an option (default 1): "
if "%CHOICE%"=="" set "CHOICE=1"

if "%CHOICE%"=="1" (
    start "" "%ROOT_DIR%picker\index.html"
) else if "%CHOICE%"=="2" (
    start powershell -NoExit -Command "Set-Location '%ROOT_DIR%downloader'; Write-Host 'Run: python ig_download.py <path_to_manifest.json>' -ForegroundColor Cyan"
) else if "%CHOICE%"=="3" (
    start "" "%ROOT_DIR%picker\index.html"
    start powershell -NoExit -Command "Set-Location '%ROOT_DIR%downloader'; Write-Host 'Run: python ig_download.py <path_to_manifest.json>' -ForegroundColor Cyan"
)

endlocal