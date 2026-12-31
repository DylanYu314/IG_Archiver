@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

set "ROOT_DIR=%~dp0"
set "MISSING_PY=0"
set "MISSING_YTDLP=0"
set "MISSING_FFMPEG=0"

echo ==================================================
echo   Media Manifest Archiver - Environment Check (v3.2)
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
echo   [1] Start Local Control Hub ^(Recommended - v3.2^)
echo   [2] Open Offline Picker ^(picker/index.html^)
echo   [3] Open Terminal in downloader/ folder
echo   [0] Exit
echo ==================================================
set /p "CHOICE=Choose an option (default 1): "
if "%CHOICE%"=="" set "CHOICE=1"

if "%CHOICE%"=="1" (
    if %MISSING_PY%==1 (
        echo [ERROR] Python is required to run Local Control Hub.
        pause
    ) else (
        python "%ROOT_DIR%downloader\serve.py"
        if not !errorlevel!==0 (
            echo.
            pause
        )
    )
) else if "%CHOICE%"=="2" (
    start "" "%ROOT_DIR%picker\index.html"
) else if "%CHOICE%"=="3" (
    start powershell -NoExit -Command "Set-Location '%ROOT_DIR%downloader'; Write-Host 'Run: python ig_download.py <path_to_manifest.json>' -ForegroundColor Cyan"
)

endlocal