# Attandance Pro - Shivtrix Enterprises (v7.0 Production Suite)

## What's Inside This Bundle
1. **`site/` — Web & Progressive Web App (GitHub Pages + iOS Safari "Add to Home Screen"):**
   - `admin.html` / `admin.js` — Clean 3-column Attendance Dashboard (Left Indigo Sidebar, 2x2 Pastel KPI Cards with Progress Rings, Employees Lists, Interactive Calendar, Top Workers, Leave Manager, Footage, In-App Notifications & 7-Day CSV Backup).
   - `client.html` / `client.js` — Staff Partner App with **Strict Daily Shift Lock** (`OUTSIDE` -> `SHIFT IN` -> `INSIDE` -> `PATROL` / `SHIFT OUT` -> `COMPLETED`), Gate QR, 40m GPS, Blink Selfie, Leave Request, Control Room Notifications & 1-Tap Call.
   - `superadmin.html` / `superadmin.js` — Register companies & link buyer Google Sheets.
   - `config.js` — Paste your deployed Google Apps Script `/exec` URL here.
2. **`backend/Code.gs` — Google Apps Script Server:**
   - Enforces daily shift states (auto-closes forgotten shifts after 14 hours so attendance is never infinite), computes working & outside hours, manages leaves & notifications, and runs 7-day CSV backups.
3. **`.github/workflows/deploy.yml` — Automated GitHub Pages Workflow.**
4. **`mobile-wrapper/` — Capacitor Wrapper for Android `.apk` & iOS `.ipa`:**
   - Run `npm install && npx cap add android && npx cap sync && npx cap open android` in Android Studio to build a signed Android APK.
   - Run `npx cap add ios && npx cap sync && npx cap open ios` on macOS Xcode for iOS (or open your GitHub Pages URL in iPhone Safari -> Share -> **Add to Home Screen** with zero Mac needed).
5. **`desktop-wrapper/` — Electron Wrapper for Windows `.exe`:**
   - Run `npm install && npm run build-exe` to generate a standalone Windows `.exe` desktop app for your Admin Server Dashboard.
