# Build from a local release ZIP, never from the host working tree. PowerShell 5.1, ASCII only.
param(
    [Parameter(Mandatory)][string]$ZipPath,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}\z')][string]$Sha256,
    [Parameter(Mandatory)][ValidatePattern('^v(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}\z')][string]$Tag,
    [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'
$version = $Tag.Substring(1)
if ([version]$version -le [version]'0.2.2') { throw 'A release with in-app updates is required.' }
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$project = Join-Path $root 'apps\bootstrap'
$zip = (Get-Item -LiteralPath $ZipPath).FullName
if (-not $OutDir) { $OutDir = Join-Path $root 'out' }
$absoluteOut = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir)
$out = [IO.Directory]::CreateDirectory($absoluteOut).FullName
$target = Join-Path $out "avtryon-bootstrap-$Tag-win-x64.exe"
if (Test-Path -LiteralPath $target) { throw "Output exists: $target" }

$work = Join-Path $out ('.bootstrap-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    # Offline: use installed targeting packs and the local NuGet cache only.
    $config = Join-Path $work 'NuGet.Config'
    '<configuration><packageSources><clear /></packageSources></configuration>' | Set-Content -LiteralPath $config -Encoding ASCII
    $build = @('-c', 'Release', '--artifacts-path', "$work\artifacts", "-p:RestoreConfigFile=$config", '-p:UseSharedCompilation=false')
    dotnet build "$project\pack\Pack.csproj" @build -o "$work\pack"
    if ($LASTEXITCODE) { throw 'Could not build the ZIP verifier.' }
    dotnet "$work\pack\Pack.dll" $zip $Sha256 $version $work
    if ($LASTEXITCODE) { throw 'Release ZIP did not pass verification.' }

    $payload = Join-Path $work 'payload.zip'
    $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $payload).Hash
    dotnet publish "$project\Avtryon.Bootstrap.csproj" @build -f net10.0-windows -r win-x64 `
        --self-contained false -p:PublishSingleFile=true "-p:Version=$version" `
        "-p:PayloadPath=$payload" "-p:PayloadSha256=$digest" -o "$work\publish"
    if ($LASTEXITCODE) { throw 'Bootstrap publish failed.' }
    [IO.File]::Move("$work\publish\Avtryon.Bootstrap.exe", $target)
    "Built $target"
    "SHA256 $((Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash)"
}
finally {
    $actual = (Resolve-Path -LiteralPath $work).ProviderPath
    if ($actual -eq $work -and (Split-Path -Parent $actual) -eq (Get-Item -LiteralPath $out).FullName) {
        Remove-Item -LiteralPath $actual -Force -Recurse
    }
}
