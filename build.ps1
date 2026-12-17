# Build the UI, the host and the virtual camera DLL into out/. -Run starts the host afterwards.
# ASCII only: Windows PowerShell 5.1 misreads UTF-8 files without a BOM.
param(
    [switch]$Run,
    [string]$StatusFile = ''
)
$ErrorActionPreference = 'Stop'

# MSVC, CMake and OpenCV break on non-ASCII paths; build from an ASCII junction to this repo.
if ($PSScriptRoot -match '[^\x00-\x7F]') {
    $ascii = if ($env:AVTRYON_ASCII_ROOT) { $env:AVTRYON_ASCII_ROOT } else { 'D:\dev\avtryon' }
    if (-not (Test-Path $ascii)) {
        New-Item -ItemType Directory -Force -Path (Split-Path $ascii) | Out-Null
        New-Item -ItemType Junction -Path $ascii -Target $PSScriptRoot | Out-Null
        "junction $ascii -> repo"
    }
    & (Join-Path $ascii 'build.ps1') @PSBoundParameters
    exit $LASTEXITCODE
}

$root = $PSScriptRoot
$out = Join-Path $root 'out'

# A running host locks out\host\avtryon.exe and the host build then fails after ten copy retries. Test the lock itself:
# Windows reports the process path through the junction's target, so comparing paths does not work.
$hostExe = Join-Path $out 'host\avtryon.exe'
if (Test-Path $hostExe) {
    try { [IO.File]::Open($hostExe, 'Open', 'ReadWrite', 'None').Close() }
    catch { throw "out\host\avtryon.exe is in use (running avtryon pid: $((Get-Process avtryon -ErrorAction SilentlyContinue).Id -join ', ')); close it before building" }
}
function Step($name, [scriptblock]$body) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $body
    if ($LASTEXITCODE -ne 0) { throw "$name failed (exit $LASTEXITCODE)" }
    '{0} ok in {1:N1}s' -f $name, $sw.Elapsed.TotalSeconds
}

Step 'ui install' { pnpm -C (Join-Path $root 'apps/ui') install --silent }
Step 'ui build' { pnpm -C (Join-Path $root 'apps/ui') build }

$hostOut = Join-Path $out 'host'
Step 'host build' { dotnet build (Join-Path $root 'apps/host') -c Release -o $hostOut -nologo -v q }
Step 'host test' { dotnet test (Join-Path $root 'apps/host.tests') -c Release -nologo -v q | Out-Host }
$uiOut = Join-Path $hostOut 'ui'
if (Test-Path $uiOut) { Remove-Item -Recurse -Force $uiOut }
Copy-Item -Recurse (Join-Path $root 'apps/ui/dist') $uiOut

$vcamOut = Join-Path $out 'vcam'
# wil archive: fetched with Windows TLS (CMake's curl may not trust the system store); CMake checks its SHA256.
$wilArchive = Join-Path $out 'deps\wil-1.0.260126.7.tar.gz'
if (-not (Test-Path $wilArchive)) {
    New-Item -ItemType Directory -Force -Path (Split-Path $wilArchive) | Out-Null
    Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/microsoft/wil/archive/refs/tags/v1.0.260126.7.tar.gz' -OutFile $wilArchive
}
# The Visual Studio generator: the one an existing build dir was made with (CMake refuses to switch), else the newest
# Visual Studio with C++ tools that vswhere finds (GitHub's windows-latest moves ahead of local machines), else 2022.
function VsGenerator {
    $cache = Join-Path $vcamOut 'CMakeCache.txt'
    if (Test-Path $cache) {
        $line = Select-String -Path $cache -Pattern '^CMAKE_GENERATOR:INTERNAL=(.+)$' | Select-Object -First 1
        if ($line) { return $line.Matches[0].Groups[1].Value }
    }
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $vswhere) {
        # catalog_productLineVersion is not always the year (VS 2026 reports 18), so map the major version instead.
        $years = @{ '16' = '2019'; '17' = '2022'; '18' = '2026' }
        $major = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationVersion
        if ($major) {
            $m = $major.Split('.')[0]
            if ($years.ContainsKey($m)) { return "Visual Studio $m $($years[$m])" }
        }
    }
    return 'Visual Studio 17 2022'
}
$generator = VsGenerator
Write-Host "vcam generator: $generator"
Step 'vcam configure' { cmake -S (Join-Path $root 'native/vcam') -B $vcamOut -G $generator -A x64 "-DWIL_ARCHIVE=$($wilArchive -replace '\\', '/')" | Out-Null }
Step 'vcam build' { cmake --build $vcamOut --config Release -- /nologo /v:minimal }
Step 'vcam test' { ctest --test-dir $vcamOut -C Release --output-on-failure | Out-Host }

$api = Join-Path $root 'services/api'
Step 'api install' { pnpm -C $api install --silent }
Step 'api typecheck' { pnpm -C $api typecheck | Out-Null }
Step 'api test' { pnpm -C $api test | Out-Host }

$admin = Join-Path $root 'apps/admin'
Step 'admin install' { pnpm -C $admin install --silent }
Step 'admin typecheck' { pnpm -C $admin typecheck | Out-Null }
Step 'admin test' { pnpm -C $admin test | Out-Host }
Step 'admin build' { pnpm -C $admin build }
$adminOut = Join-Path $out 'admin'
if (Test-Path $adminOut) { Remove-Item -Recurse -Force $adminOut }
Copy-Item -Recurse (Join-Path $admin 'dist') $adminOut

if ($Run) {
    $hostArgs = @()
    if ($StatusFile) { $hostArgs += @('--status-file', $StatusFile) }
    $p = Start-Process -FilePath (Join-Path $hostOut 'avtryon.exe') -ArgumentList $hostArgs -PassThru
    "host started pid $($p.Id)"
}
