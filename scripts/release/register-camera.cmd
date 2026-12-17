@echo off
setlocal EnableDelayedExpansion

set "ROOT=%~dp0"
if "!ROOT:~-1!"=="\" set "ROOT=!ROOT:~0,-1!"

if not exist "!ROOT!\vcam-install.ps1" goto :missing
if not exist "!ROOT!\vcam\avtryon_vcam.dll" goto :missing
if not exist "!ROOT!\vcam\vcamctl.exe" goto :missing

set "AVTRYON_ROOT=!ROOT!"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$q = [char]34; $root = $env:AVTRYON_ROOT; $script = Join-Path $root 'vcam-install.ps1'; $dll = Join-Path $root 'vcam\avtryon_vcam.dll'; $log = Join-Path $env:TEMP 'avtryon-vcam-install.log'; $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name; $argsList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ($q + $script + $q), '-Dll', ($q + $dll + $q), '-User', ($q + $user + $q), '-Log', ($q + $log + $q)); try { $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList $argsList; exit $p.ExitCode } catch { exit 1 }"
if errorlevel 1 (
    echo avtryon Camera is NOT ready ^(DLL registration failed or canceled^).
    set "CODE=1"
    goto :done
)

"!ROOT!\vcam\vcamctl.exe" install >nul
if errorlevel 1 (
    echo avtryon Camera is NOT ready ^(vcamctl install failed^).
    set "CODE=1"
    goto :done
)

"!ROOT!\vcam\vcamctl.exe" status >nul
if errorlevel 1 (
    echo avtryon Camera is NOT ready ^(camera not detected after install^).
    set "CODE=1"
    goto :done
)

echo avtryon Camera is ready.
set "CODE=0"
goto :done

:missing
echo avtryon Camera is NOT ready ^(missing package files; unzip the full archive first^).
set "CODE=1"

:done
set "CMDLINE=!cmdcmdline!"
if not "!CMDLINE:/c=!"=="!CMDLINE!" pause
exit /b !CODE!
