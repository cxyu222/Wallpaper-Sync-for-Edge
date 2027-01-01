# Releasing

This checklist is for maintainers. The current release version is defined by `extension/manifest.json`.

## Before releasing

1. Update the version in:
   - `extension/manifest.json`
   - `README.md` (version section)
   - `CHANGELOG.md`
   - `RELEASE_NOTES.md`
2. Make sure `keys/`, `test-output/`, `.test-profile*`, and other local files are not committed.
3. Run a quick syntax check for the extension and build the native helper:

```powershell
node --check extension\newtab.js
node --check extension\bing.js
node --check extension\background.js
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
```

4. Install the helper and manually test the new tab if the native code changed.
5. Review [KNOWN_ISSUES.md](KNOWN_ISSUES.md). Do not describe the Bing page theme as fully supported while the Bing International issue is open.

> Bing 国际版页面背景问题仍未修复。`v0.9.1` 已包含实验性的 Bing 页面主题；发布说明和 README 必须继续保留该已知问题。

## Build the release package

Run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\make-release.ps1
```

Outputs are written to `dist/`:

- `wallpaper-sync-edge-<version>.zip` - complete release package.
- `wallpaper-sync-edge-<version>-source.zip` - source snapshot without the compiled helper.
- `SHA256SUMS.txt` - checksums for both ZIP files.
- `RELEASE_NOTES.md` - copy of the release notes.

The packages contain no private signing key, test profiles, screenshots, or local user paths.

## Create the GitHub repository

With Git installed:

```powershell
git init -b main
git add .
git commit -m "Release v0.9.1"
git tag v0.9.1
git remote add origin https://github.com/<owner>/wallpaper-sync-edge.git
git push -u origin main
git push origin v0.9.1
```

If Git is not available, create the repository on GitHub first, then upload the files from a clean checkout or extract the source ZIP and upload its contents through the GitHub web interface. The runtime ZIP belongs in the Release assets, not as the repository source.

Do not upload `keys/`, `test-output/`, or `.test-profile*`.

## Publish the GitHub release

Using GitHub CLI:

```powershell
gh release create v0.9.1 dist\wallpaper-sync-edge-v0.9.1.zip dist\SHA256SUMS.txt --title "Wallpaper Sync for Edge v0.9.1" --notes-file RELEASE_NOTES.md
```

Using the GitHub web interface:

1. Open the repository's **Releases** page.
2. Choose **Draft a new release**.
3. Set the tag to `v0.9.1`.
4. Set the title to `Wallpaper Sync for Edge v0.9.1`.
5. Paste the contents of `RELEASE_NOTES.md` into the description.
6. Attach `dist/wallpaper-sync-edge-v0.9.1.zip` and `dist/SHA256SUMS.txt`.
7. Publish the release.

GitHub automatically provides source code archives for the tag. The source ZIP is only needed when uploading or archiving the repository manually.

## Manual publishing checklist

- [ ] Extension version, README version, changelog, and release notes agree.
- [ ] Known issues are documented; the Bing International background issue is not described as fixed.
- [ ] The release ZIP contains `extension/`, `install.cmd`, `KNOWN_ISSUES.md`, and `native/WallpaperSyncHost.exe`.
- [ ] The release ZIP does not contain `keys/`, `test-output/`, or `.test-profile*`.
- [ ] `SHA256SUMS.txt` matches the uploaded ZIP.
- [ ] The release tag is `v0.9.1`.
- [ ] The release is marked as latest if appropriate.
