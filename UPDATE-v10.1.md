# v10.1 update - "My Attendance" + camera permission fix

## What is new
1. **My Attendance card** on the Staff Dashboard (directly under "Today's Shift Status"):
   month totals (Present / Absent / On leave) + Attendance History (Date, Check-in, Status).
   - An employee only ever receives **their own** records. The server takes the identity from the
     login session, never from the request, so one employee cannot ask for another's data.
   - Admin dashboard is unchanged and still sees the complete company attendance.
2. **Camera / location permission fix for the APK.** The CI-generated Android project only declared
   INTERNET, so Android never showed the camera dialog. `scripts/patch-android-manifest.js` now adds
   CAMERA + location permissions, and the workflow fails the build if they are missing from the APK.
   iOS builds get the matching Info.plist usage descriptions.
3. QR scanner library is now bundled in `site/vendor/` (no CDN dependency inside the APK).
4. Clear on-screen messages if camera/location is blocked (tells the user where to enable it).
5. Duplicate Pages workflow (`deploy.yml`) removed - it raced with `deploy-web-pwa.yml`.

## Deploy steps (in this order)
1. **Apps Script**: open your project, replace the server file with `backend/Code.gs`.
   Then *Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy*.
   (Saving alone does not update a Web App; the /exec URL stays the same.)
2. **GitHub**: upload everything in this folder to your repo (keep the `.github` folder at the repo root).
   Pages deploys automatically. The Android APK workflow also runs on push.
3. **Install the new APK** from Actions > latest run > Artifacts. **Uninstall the old APK first**
   (an old install keeps the old permission state and cached files).
4. First scan: tap *Scan Gate QR* -> Android shows "Allow Attandance Pro to take pictures?" -> Allow.
   If you ever tapped "Don't allow": Phone Settings > Apps > Attandance Pro > Permissions > Camera.

## How "My Attendance" counts days
- **Present**: at least one punch that day.
- **On leave**: day covered by an APPROVED leave and no punches.
- **Absent**: a past day with no punch and no approved leave. Today is shown as "Not yet in" until the first punch.
- Counting starts at the employee's first record visible to the server, so days before they joined are never "Absent".
- Totals are for the current calendar month (IST). History shows up to the last 31 days.
- Weekly offs: set `WEEKLY_OFF_DAYS` at the top of `Code.gs` (e.g. `[0]` = Sundays are not counted as Absent). Default is none.

## Important: history length depends on the sheet
- Employees with a **Personal Sheet** linked: full history (personal sheets are not pruned).
- Employees **without** one: only what remains in the company sheet. The weekly backup deletes logs older than
  `RETENTION_DAYS` (7), so history/totals cover about 7 days. Link a Personal Sheet, or raise `RETENTION_DAYS`.
