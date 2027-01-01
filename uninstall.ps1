[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$hostName = 'com.wallpapersync.we'
$installDir = Join-Path $env:LOCALAPPDATA 'WallpaperSync'
$registryPath = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName"

Get-Process -Name 'WallpaperSyncHost' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue

if (Test-Path -LiteralPath $registryPath) {
    Remove-Item -LiteralPath $registryPath -Recurse -Force
}

if (Test-Path -LiteralPath $installDir) {
    $resolved = (Resolve-Path -LiteralPath $installDir).Path
    $expectedParent = (Resolve-Path -LiteralPath $env:LOCALAPPDATA).Path
    if (-not $resolved.StartsWith($expectedParent + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to remove an unexpected directory: $resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}

Write-Host ''
Write-Host 'Wallpaper Sync native helper removed.'
Write-Host 'The Edge extension itself was not removed. To remove it:'
Write-Host '  edge://extensions -> find "Wallpaper Sync" -> Remove.'
Write-Host 'You can also delete the extension folder from this project.'
