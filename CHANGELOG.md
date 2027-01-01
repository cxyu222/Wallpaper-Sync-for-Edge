# Changelog

All notable changes to Wallpaper Sync for Edge are documented here.

## [0.1.0] - 2027-01-01

### Added

- Edge Manifest V3 extension that overrides the new tab page.
- Image, GIF, and video wallpaper rendering through an installed local companion.
- Local companion written in C# using native messaging.
- Automatic synchronization every 5 seconds.
- Video playback with silent looping and pause-on-hidden-tab behavior.
- New tab clock, date, Bing search, current wallpaper title, and wallpaper type.
- Settings for auto sync, clock, search, and video autoplay.
- Installer, uninstaller, build script, and release packaging script.
- Support for reading the current primary-monitor wallpaper from Wallpaper Engine's `config.json`, with `getWallpaper` as a fallback.
- README, release notes, release checklist, and local-only test tools.

### Known Limitations

- Scene (`scene.pkg`) and Web (`index.html`) wallpapers are not supported yet.
- Only the primary monitor is synchronized.
- Wallpaper Engine video audio is not played in the browser.
- Video support depends on the codecs available in Edge.
- The companion executable is not code-signed.
