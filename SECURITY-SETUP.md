# Attendance Pro v10 Security Setup

## Important limitation
This is a security-hardening bundle, not a guarantee of absolute security. Apps Script Web Apps set to **Anyone / Execute as Me** remain public API endpoints. Keep server-side authorization enabled and protect the Apps Script owner Google account with 2-Step Verification. For high-risk production use, consider a backend with managed identity, database row-level security, and an API gateway.

## Before deployment
1. Make copies of your Apps Script project, Master Registry spreadsheet, and every tenant spreadsheet.
2. Upload `backend/Code.gs` into the Apps Script project, replacing the old server file.
3. In Apps Script > Project Settings > Script Properties, add `MASTER_REGISTRY_SHEET_ID` using the exact ID from the old `MASTER_REGISTRY_SHEET_ID` constant in your original Code.gs. This keeps the registry ID out of source code.
4. Add `SUPER_ADMIN_SECRET` with a long random value (at least 24 characters). Keep it private. Do not put it in GitHub. If you leave it unset, `initializeSecuritySetup()` generates one and writes it once to the execution log; copy it immediately and store it securely.
5. Run `initializeSecuritySetup()` once from the Apps Script editor and approve permissions. This migrates existing Admin PINs from plaintext into salted, iterated HMAC-SHA256 password hashes and adds employee credential columns.
6. For every employee, Company Admin must set a unique PIN/password of at least 8 characters in the new Employee PIN field. Existing employees cannot log in until this is set.
7. In Super Admin, update each tenant's Admin PIN/password to a unique value of at least 8 characters. This stores the hash, not the clear PIN. Legacy Admin PINs shorter than 8 characters are rejected after migration until reset.
8. Upload the entire `site/` folder to GitHub Pages. Ensure all files are deployed together. On each browser/PWA/APK installation, open Home and connect the official Apps Script `/exec` URL once. The URL is intentionally not accepted from share-link query parameters, because that could redirect login credentials/session tokens to an attacker-controlled endpoint.
9. Update the service worker by visiting the site once online, then close/reopen the PWA/APKs to receive the new bundle.
10. Keep deployment as Anyone / Execute as Me only if the public web app is required. The API now requires a valid short-lived session for protected actions. Do not change access to “Only myself” unless you also redesign the frontend authentication.

## What changed
- Replaced browser-supplied Super Admin key checks with a server-issued six-hour session.
- Admin and employee logins issue six-hour sessions; protected API actions require them.
- Admin PINs and employee PINs are salted, iterated HMAC-SHA256 password hashes in Sheets (12,000 rounds). Existing legacy Admin PINs are migrated by `initializeSecuritySetup()`.
- Super Admin tenant listing no longer returns Admin PINs or hashes.
- Employee identity for punch/chat/leave is taken from the authenticated session, not caller-supplied IDs.
- Punch handler verifies employee status, checkpoint existence and recomputes distance on the server.
- Selfie and backup Drive files are no longer shared with Anyone-with-link.
- Request size and login-attempt throttles added.

## Keep the backend private
The GitHub Pages workflows publish only the `site/` folder. Do not copy `backend/Code.gs` into the `site/` folder. If your GitHub repository is public, the repository source itself is public even if a file is outside the Pages deploy folder; keep the full bundle in a private repository or keep `backend/Code.gs` out of the public repository. The backend contains no embedded master Sheet ID or passwords, but the source code can still be read if committed publicly.

## Important notes
- Apps Script CacheService sessions expire after six hours and can be evicted earlier; users may need to sign in again.
- GPS coordinates and liveness status still originate from the employee device. Browser-based GPS can be spoofed on compromised/rooted devices; this cannot be fully prevented by Apps Script.
- A static GitHub Pages frontend cannot keep API URLs or session tokens secret from scripts running in the same origin. Never embed master secrets in frontend code. Restrict Apps Script project editor access to trusted administrators only.
- Private Drive file links are not public. Admin users must have appropriate Drive access to view private backup/selfie links.
- Test using a non-production tenant before rollout. Confirm attendance, offline queue, chat, backup, and dashboard flows.
- `initializeSecuritySetup()` attempts to revoke public sharing recursively under the app's known selfie and backup folders. Verify in Drive manually, especially for files that were moved or copied outside those folders; revoke any remaining `Anyone with the link` permissions.

## v10.1 addition
`client_get_attendance` is an employee-only action. Identity (company + staff ID) comes from the server session,
so employees can read only their own attendance. See `UPDATE-v10.1.md`.
