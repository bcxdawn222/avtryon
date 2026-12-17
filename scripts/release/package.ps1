# Package the Windows release zip from build.ps1 outputs into out/avtryon-<Tag>-win-x64.zip.
# ASCII only: Windows PowerShell 5.1 misreads UTF-8 files without a BOM.
param(
    [string]$Tag = 'local',
    [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$out = if ($OutDir) { $OutDir } else { Join-Path $root 'out' }

$hostDir = Join-Path $root 'out\host'
$vcamDir = Join-Path $root 'out\vcam\Release'
$vcamDll = Join-Path $vcamDir 'avtryon_vcam.dll'
$vcamCtl = Join-Path $vcamDir 'vcamctl.exe'
# The release install script: only administrators may write the DLL folder (the dev one opens it to the developer).
$vcamInstall = Join-Path $root 'scripts\release\vcam-install-release.ps1'
$registerCmd = Join-Path $root 'scripts\release\register-camera.cmd'
$unregisterCmd = Join-Path $root 'scripts\release\unregister-camera.cmd'

foreach ($required in @(
    (Join-Path $hostDir 'avtryon.exe'),
    $vcamDll,
    $vcamCtl,
    $vcamInstall,
    $registerCmd,
    $unregisterCmd
)) {
    if (-not (Test-Path $required)) {
        throw "Missing required file: $required (run build.ps1 first)"
    }
}

$stage = Join-Path $out "stage-avtryon-$Tag-win-x64"
$archive = Join-Path $out "avtryon-$Tag-win-x64.zip"

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
if (Test-Path $archive) { Remove-Item -Force $archive }

New-Item -ItemType Directory -Force -Path (Join-Path $stage 'app') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'vcam') | Out-Null

Copy-Item -Recurse -Force -Path (Join-Path $hostDir '*') -Destination (Join-Path $stage 'app')
Copy-Item -Force -Path $vcamDll -Destination (Join-Path $stage 'vcam\avtryon_vcam.dll')
Copy-Item -Force -Path $vcamCtl -Destination (Join-Path $stage 'vcam\vcamctl.exe')
Copy-Item -Force -Path $vcamInstall -Destination (Join-Path $stage 'vcam-install.ps1')
Copy-Item -Force -Path $registerCmd -Destination (Join-Path $stage 'register-camera.cmd')
Copy-Item -Force -Path $unregisterCmd -Destination (Join-Path $stage 'unregister-camera.cmd')

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -CompressionLevel Optimal
Remove-Item -Recurse -Force $stage

"packaged $archive"
