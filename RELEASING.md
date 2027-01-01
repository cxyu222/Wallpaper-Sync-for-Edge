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
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
```

4. Install the helper and manually test the new tab if the native code changed.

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
git commit -m "Release v0.1.0"
git tag v0.1.0
git remote add origin https://github.com/<owner>/wallpaper-sync-edge.git
git push -u origin main
git push origin v0.1.0
```

If Git is not available, create the repository on GitHub first, then upload the files from a clean checkout or extract the source ZIP and upload its contents through the GitHub web interface. The runtime ZIP belongs in the Release assets, not as the repository source.

Do not upload `keys/`, `test-output/`, or `.test-profile*`.

## Publish the GitHub release

Using GitHub CLI:

```powershell
gh release create v0.1.0 dist\wallpaper-sync-edge-v0.1.0.zip dist\SHA256SUMS.txt --title "Wallpaper Sync for Edge v0.1.0" --notes-file RELEASE_NOTES.md
```

Using the GitHub web interface:

1. Open the repository's **Releases** page.
2. Choose **Draft a new release**.
3. Set the tag to `v0.1.0`.
4. Set the title to `Wallpaper Sync for Edge v0.1.0`.
5. Paste the contents of `RELEASE_NOTES.md` into the description.
6. Attach `dist/wallpaper-sync-edge-v0.1.0.zip` and `dist/SHA256SUMS.txt`.
7. Publish the release.

GitHub automatically provides source code archives for the tag. The source ZIP is only needed when uploading or archiving the repository manually.

## Manual publishing checklist

- [ ] Extension version, README version, changelog, and release notes agree.
- [ ] The release ZIP contains `extension/`, `install.cmd`, and `native/WallpaperSyncHost.exe`.
- [ ] The release ZIP does not contain `keys/`, `test-output/`, or `.test-profile*`.
- [ ] `SHA256SUMS.txt` matches the uploaded ZIP.
- [ ] The release tag is `v0.1.0`.
- [ ] The release is marked as latest if appropriate.
