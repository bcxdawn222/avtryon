# DEV install of the avtryon virtual camera media source. Run elevated once (UAC).
# Copies the DLL to %ProgramData%\avtryon\vcam (Frame Server, running as LocalService, can read it there) and
# registers it in HKLM, the only place Frame Server looks for virtual camera sources.
# DEV ONLY: the folder is made writable for -User so later builds can replace the DLL without admin. A user who can
# replace a DLL that a system service loads can run code as that service, so the release installer (PR7) must put
# it in a folder only administrators can write.
# ASCII only (Windows PowerShell 5.1).
param(
    [Parameter(Mandatory = $true)][string]$Dll,
    [Parameter(Mandatory = $true)][string]$User,
    [Parameter(Mandatory = $true)][string]$Log
)
$ErrorActionPreference = 'Stop'
Start-Transcript -Path $Log -Force | Out-Null
try {
    $dir = Join-Path $env:ProgramData 'avtryon\vcam'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    & icacls.exe $dir /grant "${User}:(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls failed ($LASTEXITCODE)" }
    $target = Join-Path $dir 'avtryon_vcam.dll'
    Copy-Item -Force -Path $Dll -Destination $target
    $p = Start-Process -FilePath regsvr32.exe -ArgumentList @('/s', "`"$target`"") -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "regsvr32 failed ($($p.ExitCode))" }
    "OK registered $target"
} catch {
    "FAILED $_"
    exit 1
} finally {
    Stop-Transcript | Out-Null
}
