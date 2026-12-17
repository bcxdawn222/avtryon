@echo off
setlocal EnableDelayedExpansion

set "ROOT=%~dp0"
if "!ROOT:~-1!"=="\" set "ROOT=!ROOT:~0,-1!"

if not exist "!ROOT!\vcam\vcamctl.exe" (
    echo Failed to remove avtryon Camera ^(missing vcam\vcamctl.exe; unzip the full archive first^).
    set "CODE=1"
    goto :done
)

"!ROOT!\vcam\vcamctl.exe" remove >nul
if errorlevel 1 (
    echo Failed to remove avtryon Camera ^(vcamctl remove failed^).
    set "CODE=1"
    goto :done
)

echo avtryon Camera removed ^(DLL remains registered; vcam-install.ps1 has no DLL uninstall^).
set "CODE=0"

:done
set "CMDLINE=!cmdcmdline!"
if not "!CMDLINE:/c=!"=="!CMDLINE!" pause
exit /b !CODE!
