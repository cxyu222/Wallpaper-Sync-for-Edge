# Changelog

All notable changes to Wallpaper Sync for Edge are documented here.

## [0.9.1] - 2027-01-01

### Added

- Experimental Bing search-page transparent theme, included in v0.9.1 with a known Bing International issue.
- Bing page theme setting and content script.
- Background fallback for re-injecting the Bing content script after navigation (not yet verified).

### Changed

- Added `scripting` and `tabs` permissions and a background service worker for the Bing page experiment.

### Known Issues

- Bing International (`ensearch=1`) background may not display; see [KNOWN_ISSUES.md](KNOWN_ISSUES.md).
- The background fallback has not been verified in tests.
- Edge native tab strip, address bar, and browser menus cannot be made transparent by an extension.
- The Bing page top-right button collision with modules such as related searches has not received final visual confirmation.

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
