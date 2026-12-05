# Attandance Pro v10.2 - Performance & Robustness Update

Frontend and backend are backward compatible with each other: you can deploy either side first.

## Deploy (3 steps)
1. **Apps Script**: open your project, replace the whole script with `backend/Code.gs`, Save.
   Then *Deploy > Manage deployments > pencil icon > Version: New version > Deploy* (keeps the same /exec URL).
   Run `initializeSecuritySetup` once only if the editor asks for new permissions. No new Script Properties needed.
2. **Website**: push this folder to GitHub (`main`). `1. Deploy Web & PWA` publishes `site/`.
3. **Apps (APK/EXE/IPA)**: they load the same `site/` files, so rebuild only if you want the new build number.

## Backend (Code.gs)
- Read-only actions (`client_auth` refresh, `client_get_attendance`, `chat_poll`, `admin_get_dashboard`,
  `super_list_tenants`) no longer take the global script lock, so staff polling stops queueing behind punches.
  Every write action still takes the lock.
- Company list cached 2 min and **cleared instantly** on tenant create/edit/suspend (a suspended company is blocked at once).
- Employee "is active" check cached 60 s and **cleared instantly** when an admin edits/toggles staff.
- Sheet-schema check cached 10 min; chat clean-up runs at most every 30 min per sheet (plus your 6-hourly trigger).
- Chat poll reads only the newest 400 rows. Punch duplicate check reads only the newest 3000 rows.
- Duplicate check now runs **before** the 5-second rate limit, so a retried punch is acknowledged, never rejected.
- New `client_punch_batch` (max 4 records per call): one round trip, per-record result, same geofence/status/shift/duplicate/audit checks. Identity always comes from the session, never from the items.
- Unchanged: 6-hour sessions, hashed PINs, role checks, geofence, selfie privacy, audit flags.

## Frontend
- `config.js`: per-action timeouts (reads 15 s, punch 45 s, batch 70 s, backup 120 s); reads retry up to 3x with back-off;
  punches retry once only on a clear network failure (safe: server de-duplicates by record ID); a timed-out write is **never** auto-retried
  (the offline queue resends it safely); identical in-flight reads share one request; instant "offline" message.
- `sync-manager.js` (new): one heartbeat for queue, session, attendance, chat/dashboard. No overlapping requests, priority order,
  sleeps while the app is hidden, wakes on return/online, back-off after failures.
- `client.js`: one IndexedDB connection (auto-reconnect), queue count without loading records, batched sync with automatic fallback to
  one-by-one on an older backend, rejected punches are reported instead of blocking the queue, camera stops when the app goes to the background,
  QR library loads only when you tap Scan.
- `webrtc-chat.js`: incremental polling (only new messages), paused while hidden, 20 s when the chat panel is open and 80 s when closed.
- `admin.js`: dashboard sections re-render only when their data changed (no more wiped inputs every 40 s).
- `admin.html`: removed a duplicated chat block (duplicate element IDs and a stray closing tag).
- `sw.js`: network-first (3.5 s timeout) for the app shell, cache-first for icons/vendor, never touches the Apps Script API, cache can no longer grow unbounded, install no longer fails if one file is missing.
- Removed `.github/workflows/deploy.yml`: it duplicated `deploy-web-pwa.yml` and both deployed Pages on every push.

## Tested here
Apps Script syntax check; lock-free vs locked routing; tenant cache hit/invalidate; retry/back-off/idempotency rules with a mocked network; JS syntax of all modules; YAML of all workflows.
**Not tested here:** a live Apps Script deployment, real phones, APK/EXE/IPA builds. Test one punch and one offline-then-online sync on a phone after deploying.
