# Attandance Pro - ShivTrix Enterprises (v10.1)

Website / PWA / Android APK source + Apps Script backend (`backend/Code.gs`).
Follow `SECURITY-SETUP.md` first, then `UPDATE-v10.1.md` if you are upgrading from v10.

## Folders
- `site/` - the web app (GitHub Pages, PWA, APK, EXE all use this folder)
- `backend/Code.gs` - Google Apps Script server (keep this repo PRIVATE)
- `scripts/patch-android-manifest.js` - adds Camera/Location permissions to the Android build
- `.github/workflows/` - one-click builds (see below)

## Workflows (GitHub > Actions)
| Workflow | Output |
|---|---|
| 1. Deploy Web & PWA | Live site on GitHub Pages |
| 2. Build Android APK | `Attandance-Pro-Android-APK` artifact (`Attandance-Pro.apk`) |
| Build Dual Android APKs | Separate Staff + Admin APKs (run manually) |
| 3. Build iOS App Bundle | Unsigned IPA (run manually) |
| 4. Build Windows EXE | Portable EXE |
