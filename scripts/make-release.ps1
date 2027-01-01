[CmdletBinding()]
param(
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent $scriptDirectory
$manifestPath = Join-Path $projectRoot 'extension\manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
    throw "Extension manifest not found: $manifestPath"
}

$manifest = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$version = [string]$manifest.version
if ([string]::IsNullOrWhiteSpace($version)) {
    throw 'The extension manifest has no version.'
}

$releaseName = "wallpaper-sync-edge-v$version"
$distDirectory = Join-Path $projectRoot 'dist'
$stagingDirectory = Join-Path $distDirectory '_staging'
$runtimeDirectory = Join-Path $stagingDirectory (Join-Path 'runtime' $releaseName)
$sourceDirectory = Join-Path $stagingDirectory (Join-Path 'source' $releaseName)

$projectRootFull = [System.IO.Path]::GetFullPath($projectRoot).TrimEnd('\') + '\'
$distFull = [System.IO.Path]::GetFullPath($distDirectory)
if (-not $distFull.StartsWith($projectRootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to use a dist directory outside the project: $distFull"
}

if (-not $SkipBuild) {
    Write-Host 'Building the native helper...'
    & (Join-Path $projectRoot 'build.ps1')
    if ($LASTEXITCODE -ne 0) {
        throw "Native helper build failed with exit code $LASTEXITCODE."
    }
}

$helperExe = Join-Path $projectRoot 'native\WallpaperSyncHost.exe'
$helperSource = Join-Path $projectRoot 'native\WallpaperSyncHost.cs'
if (-not (Test-Path -LiteralPath $helperExe)) {
    throw "Native helper executable not found: $helperExe"
}
if (-not (Test-Path -LiteralPath $helperSource)) {
    throw "Native helper source not found: $helperSource"
}

if (Test-Path -LiteralPath $distDirectory) {
    Remove-Item -LiteralPath $distDirectory -Recurse -Force
}

New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $sourceDirectory -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $runtimeDirectory 'native') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $sourceDirectory 'native') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $runtimeDirectory 'scripts') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $sourceDirectory 'scripts') -Force | Out-Null

$rootFiles = @(
    '.gitignore',
    'README.md',
    'CHANGELOG.md',
    'RELEASE_NOTES.md',
    'RELEASING.md',
    'KNOWN_ISSUES.md',
    'build.ps1',
    'install.ps1',
    'install.cmd',
    'uninstall.ps1',
    'uninstall.cmd'
)

$scriptFiles = @(
    'test-host.mjs',
    'test-host-file.py',
    'test-extension.mjs',
    'test-bing.mjs',
    'make-release.ps1'
)

foreach ($targetDirectory in @($runtimeDirectory, $sourceDirectory)) {
    foreach ($file in $rootFiles) {
        $source = Join-Path $projectRoot $file
        if (-not (Test-Path -LiteralPath $source)) {
            throw "Required release file not found: $source"
        }
        Copy-Item -LiteralPath $source -Destination (Join-Path $targetDirectory $file) -Force
    }

    Copy-Item -LiteralPath (Join-Path $projectRoot 'extension') -Destination $targetDirectory -Recurse -Force
    Copy-Item -LiteralPath $helperSource -Destination (Join-Path $targetDirectory 'native\WallpaperSyncHost.cs') -Force

    foreach ($scriptFile in $scriptFiles) {
        $source = Join-Path (Join-Path $projectRoot 'scripts') $scriptFile
        if (-not (Test-Path -LiteralPath $source)) {
            throw "Required release script not found: $source"
        }
        Copy-Item -LiteralPath $source -Destination (Join-Path $targetDirectory ('scripts\' + $scriptFile)) -Force
    }
}

Copy-Item -LiteralPath $helperExe -Destination (Join-Path $runtimeDirectory 'native\WallpaperSyncHost.exe') -Force

$forbiddenNames = @('keys', 'test-output', '.test-profile-video', '.host-request.bin', '.host-response.bin')
foreach ($targetDirectory in @($runtimeDirectory, $sourceDirectory)) {
    foreach ($name in $forbiddenNames) {
        if (Test-Path -LiteralPath (Join-Path $targetDirectory $name)) {
            throw "Forbidden local file was staged into the release: $name"
        }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $targetDirectory 'extension\manifest.json'))) {
        throw "Extension manifest missing in staged release: $targetDirectory"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $targetDirectory 'native\WallpaperSyncHost.cs'))) {
        throw "Native source missing in staged release: $targetDirectory"
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $runtimeDirectory 'native\WallpaperSyncHost.exe'))) {
    throw 'The runtime package does not contain the compiled helper.'
}
if (Test-Path -LiteralPath (Join-Path $sourceDirectory 'native\WallpaperSyncHost.exe')) {
    throw 'The source package must not contain the compiled helper.'
}

Add-Type -AssemblyName System.IO.Compression.FileSystem

$runtimeZip = Join-Path $distDirectory ($releaseName + '.zip')
$sourceZip = Join-Path $distDirectory ($releaseName + '-source.zip')

Compress-Archive -Path $runtimeDirectory -DestinationPath $runtimeZip -CompressionLevel Optimal
Compress-Archive -Path $sourceDirectory -DestinationPath $sourceZip -CompressionLevel Optimal

foreach ($zipPath in @($runtimeZip, $sourceZip)) {
    $archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        $entryNames = @($archive.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
    }
    finally {
        $archive.Dispose()
    }

    foreach ($entryName in $entryNames) {
        if ($entryName -match '(^|/)(keys|test-output)(/|$)' -or
            $entryName -match '\.test-profile' -or
            $entryName -match 'test-real-we\.ps1$') {
            throw "Forbidden file found in archive: $entryName"
        }
    }

    if ($zipPath -eq $runtimeZip) {
        if (-not ($entryNames | Where-Object { $_ -match '/native/WallpaperSyncHost\.exe$' })) {
            throw 'The runtime archive is missing native/WallpaperSyncHost.exe.'
        }
    }
    else {
        if ($entryNames | Where-Object { $_ -match '/native/WallpaperSyncHost\.exe$' }) {
            throw 'The source archive must not contain native/WallpaperSyncHost.exe.'
        }
        if (-not ($entryNames | Where-Object { $_ -match '/native/WallpaperSyncHost\.cs$' })) {
            throw 'The source archive is missing native/WallpaperSyncHost.cs.'
        }
    }
}

$checksumLines = @()
foreach ($zipPath in @($runtimeZip, $sourceZip)) {
    $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $checksumLines += "$hash  $([System.IO.Path]::GetFileName($zipPath))"
}

$checksumPath = Join-Path $distDirectory 'SHA256SUMS.txt'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($checksumPath, ($checksumLines -join "`n") + "`n", $utf8NoBom)

Copy-Item -LiteralPath (Join-Path $projectRoot 'RELEASE_NOTES.md') -Destination (Join-Path $distDirectory 'RELEASE_NOTES.md') -Force

Remove-Item -LiteralPath $stagingDirectory -Recurse -Force

Write-Host ''
Write-Host ("Release {0} packaged." -f $version)
Write-Host "  $runtimeZip"
Write-Host "  $sourceZip"
Write-Host "  $checksumPath"
Write-Host ''
$checksumLines | ForEach-Object { Write-Host $_ }
