@echo off
REM ============================================================
REM WeCom group-create script launcher (Windows)
REM - Forces Python 3.12 (uiautomation 2.0.29 is not yet stable on 3.14)
REM - Electron sidecar can call this .bat directly
REM - All args are forwarded to wecom_group_create.py
REM ============================================================

setlocal
set "SCRIPT_DIR=%~dp0"
set "PY_SCRIPT=%SCRIPT_DIR%wecom_group_create.py"

where py >nul 2>nul
if %ERRORLEVEL% EQU 0 (
    py -3.12 "%PY_SCRIPT%" %*
) else (
    "C:\Users\EDY\AppData\Local\Programs\Python\Python312\python.exe" "%PY_SCRIPT%" %*
)
exit /b %ERRORLEVEL%
