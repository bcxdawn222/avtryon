# Package the Windows release zip from build.ps1 outputs into out/avtryon-<Tag>-win-x64.zip.
# ASCII only: Windows PowerShell 5.1 misreads UTF-8 files without a BOM.
param(
    [ValidatePattern('^(local|v(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2})$')]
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

# Only ship the Win-x64 runtime and generated UI assets, not the whole developer output directory.
$appFiles = @(
    'avtryon.exe', 'avtryon.dll', 'avtryon.deps.json', 'avtryon.runtimeconfig.json',
    'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll',
    'runtimes\win-x64\native\WebView2Loader.dll', 'drivers\vbcable\VBCABLE_Driver_Pack45.zip',
    'ui\index.html', 'ui\build-info.json', 'ui\license.json', 'ui\decoy.bin'
)
$assets = Get-ChildItem -LiteralPath (Join-Path $hostDir 'ui\assets') -File |
    Where-Object { $_.Name -cmatch '^[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(js|css|svg|png)$' }
$entry = @($assets | Where-Object { $_.Name -cmatch '^index-[A-Za-z0-9_-]{8}\.js$' })
if ($entry.Count -ne 1) { throw 'Missing or ambiguous UI entry; rebuild first' }
if ($Tag -ne 'local') {
    $version = (Get-Content -Raw -LiteralPath (Join-Path $root 'apps\ui\package.json') | ConvertFrom-Json).version
    $hostVersion = (Get-Item -LiteralPath (Join-Path $hostDir 'avtryon.exe')).VersionInfo.ProductVersion.Split('+')[0]
    $info = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $hostDir 'ui\build-info.json') | ConvertFrom-Json
    if ($Tag -cne "v$version" -or $hostVersion -ne $version -or $info.version -ne $version) {
        throw 'Release tag, UI and host versions must match'
    }
    if ($info.apiBase -ne 'https://47.116.6.0/avtryon/api') { throw 'Rebuild with the production AVTRYON_API_BASE' }
}

$stage = Join-Path $out "stage-avtryon-$Tag-win-x64"
$archive = Join-Path $out "avtryon-$Tag-win-x64.zip"

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
if (Test-Path $archive) { Remove-Item -Force $archive }

New-Item -ItemType Directory -Force -Path (Join-Path $stage 'app') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'vcam') | Out-Null

foreach ($file in $appFiles + @($assets | ForEach-Object { 'ui\assets\' + $_.Name })) {
    $dest = Join-Path $stage "app\$file"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
    Copy-Item -LiteralPath (Join-Path $hostDir $file) -Destination $dest
}
foreach ($dir in @('decoys', 'traps', 'honeypot-src')) {
    Copy-Item -Recurse -Force -LiteralPath (Join-Path $hostDir "ui\$dir") -Destination (Join-Path $stage "app\ui\$dir")
}
Copy-Item -LiteralPath (Join-Path $root 'docs\desktop-guide.txt') -Destination (Join-Path $stage 'README.txt')
Copy-Item -Force -Path $vcamDll -Destination (Join-Path $stage 'vcam\avtryon_vcam.dll')
Copy-Item -Force -Path $vcamCtl -Destination (Join-Path $stage 'vcam\vcamctl.exe')
Copy-Item -Force -Path $vcamInstall -Destination (Join-Path $stage 'vcam-install.ps1')
Copy-Item -Force -Path $registerCmd -Destination (Join-Path $stage 'register-camera.cmd')
Copy-Item -Force -Path $unregisterCmd -Destination (Join-Path $stage 'unregister-camera.cmd')

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -CompressionLevel Optimal
Remove-Item -Recurse -Force $stage

"packaged $archive"
"SHA256 $((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash)"
