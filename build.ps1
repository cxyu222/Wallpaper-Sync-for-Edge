[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

$cscCandidates = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
)
$csc = $cscCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

if (-not $csc) {
    throw 'C# compiler (csc.exe) was not found in the .NET Framework 4.x directories.'
}

$source = Join-Path $projectRoot 'native\WallpaperSyncHost.cs'
$output = Join-Path $projectRoot 'native\WallpaperSyncHost.exe'
$webExtensions = Join-Path (Split-Path -Parent $csc) 'System.Web.Extensions.dll'

foreach ($required in @($source, $webExtensions)) {
    if (-not (Test-Path -LiteralPath $required)) {
        throw "Required file not found: $required"
    }
}

Write-Host "Building $output"

& $csc /nologo /target:exe /platform:anycpu /optimize+ /utf8output `
    "/out:$output" `
    "/reference:$webExtensions" `
    /reference:System.Core.dll `
    $source

if ($LASTEXITCODE -ne 0) {
    throw "C# compilation failed with exit code $LASTEXITCODE."
}

$item = Get-Item -LiteralPath $output
Write-Host ("Build OK: {0} bytes" -f $item.Length)
