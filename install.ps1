[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$hostName = 'com.wallpapersync.we'
$extensionId = 'jmibghkjfkmbhiifcickdoobbjhmiank'
$sourceExe = Join-Path $projectRoot 'native\WallpaperSyncHost.exe'
$sourceCs = Join-Path $projectRoot 'native\WallpaperSyncHost.cs'
$buildScript = Join-Path $projectRoot 'build.ps1'

if (-not (Test-Path -LiteralPath $sourceExe) -or
    ((Test-Path -LiteralPath $sourceCs) -and
     ((Get-Item -LiteralPath $sourceCs).LastWriteTimeUtc -gt (Get-Item -LiteralPath $sourceExe).LastWriteTimeUtc))) {
    Write-Host 'Building the native helper...'
    & $buildScript
    if ($LASTEXITCODE -ne 0) {
        throw 'The native helper build failed.'
    }
}

$installDir = Join-Path $env:LOCALAPPDATA 'WallpaperSync'
$installedExe = Join-Path $installDir 'WallpaperSyncHost.exe'
$manifestPath = Join-Path $installDir "$hostName.json"

New-Item -ItemType Directory -Path $installDir -Force | Out-Null

Get-Process -Name 'WallpaperSyncHost' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 250

Copy-Item -LiteralPath $sourceExe -Destination $installedExe -Force

$manifest = [ordered]@{
    name = $hostName
    description = 'Wallpaper Sync local companion'
    path = $installedExe
    type = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
}

$json = $manifest | ConvertTo-Json -Depth 5
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($manifestPath, $json, $utf8NoBom)

$registryPath = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName"
New-Item -Path $registryPath -Force | Out-Null
Set-Item -Path $registryPath -Value $manifestPath

$registered = (Get-Item -LiteralPath $registryPath).GetValue('')
if ($registered -ne $manifestPath) {
    throw "Registry verification failed. Expected: $manifestPath"
}

$extensionDir = Join-Path $projectRoot 'extension'

Write-Host ''
Write-Host 'Wallpaper Sync native helper installed.'
Write-Host "  Helper:    $installedExe"
Write-Host "  Manifest:  $manifestPath"
Write-Host "  Registry:  HKCU\Software\Microsoft\Edge\NativeMessagingHosts\$hostName"
Write-Host "  Extension: $extensionDir"
Write-Host ''
Write-Host 'Next steps:'
Write-Host '  1. Open Edge and go to edge://extensions'
Write-Host '  2. Enable "Developer mode" in the left sidebar.'
Write-Host '  3. Click "Load unpacked" and select the extension folder above.'
Write-Host '  4. Open a new tab. The current image, GIF, or video wallpaper will sync automatically.'
Write-Host ''
Write-Host 'If the extension is already loaded, click its Reload button after updating the helper.'
Write-Host 'No administrator rights are required.'
