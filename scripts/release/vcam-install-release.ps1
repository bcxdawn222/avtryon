# RELEASE install of the avtryon virtual camera media source (shipped in the zip as vcam-install.ps1). Run elevated.
# Copies the DLL to %ProgramData%\avtryon\vcam and registers it in HKLM. Unlike scripts/verify/vcam-install.ps1 (dev,
# folder writable for the developer), only Administrators and SYSTEM may write the folder: Frame Server loads this DLL
# as LocalService, so a user who could replace it could run code as that service. Users and LocalService read it.
# Any earlier dev grant is removed. ASCII only (Windows PowerShell 5.1).
param(
    [Parameter(Mandatory = $true)][string]$Dll,
    [Parameter(Mandatory = $true)][string]$Log
)
$ErrorActionPreference = 'Stop'
Start-Transcript -Path $Log -Force | Out-Null
try {
    $dir = Join-Path $env:ProgramData 'avtryon\vcam'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    # Well-known SIDs, so this works on any display language.
    $admins = '*S-1-5-32-544'; $system = '*S-1-5-18'; $users = '*S-1-5-32-545'; $localService = '*S-1-5-19'
    & icacls.exe $dir /reset /T /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls reset failed ($LASTEXITCODE)" }
    & icacls.exe $dir /inheritance:r /grant:r "${admins}:(OI)(CI)F" "${system}:(OI)(CI)F" "${users}:(OI)(CI)RX" "${localService}:(OI)(CI)RX" /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls grant failed ($LASTEXITCODE)" }
    $target = Join-Path $dir 'avtryon_vcam.dll'
    Copy-Item -Force -Path $Dll -Destination $target
    & icacls.exe $target /reset /Q | Out-Null
    $p = Start-Process -FilePath regsvr32.exe -ArgumentList @('/s', "`"$target`"") -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "regsvr32 failed ($($p.ExitCode))" }
    "OK registered $target (writable by administrators only)"
} catch {
    "FAILED $_"
    exit 1
} finally {
    Stop-Transcript | Out-Null
}
