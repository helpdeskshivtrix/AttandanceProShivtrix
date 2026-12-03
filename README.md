# Attandance Pro - Shivtrix Enterprises (v5.0 B2B SaaS)

Ultra-fast, minimal-UI, multi-tenant **B2B Workforce Attendance & Patrol Verification Platform** branded with your **Attandance Pro** logo and built for direct GitHub Pages deployment.

## Highlights
- **Your Custom Logo Embedded Everywhere:** Optimized `logo-64.png`, `icon-192.png`, and `icon-512.png` across the PWA manifest, headers, and sign-in screens.
- **Zero-Bloat Speed:** Pure CSS analytics charts (no heavy frameworks or chart libraries) for instant loading on budget Android phones.
- **Executive Analytics (`site/admin.html`):**
  - Live **On-Duty Now**, **Attendance Rate (%)**, **Absenteeism Rate (%)**, **Liveness Proof (%)**, and **Audit Alerts**.
  - **7-Day Attendance & Patrol Trend** bar chart.
  - **Checkpoint Coverage & Utilization** bars.
  - **Staff Hours Worked & Payroll Summary** table (auto-pairs Check-In → Check-Out) with 1-click **Payroll CSV Export**.
  - Built-in **A4 Monochrome QR Sticker Printer**.
- **Thumb-First Mobile Staff App (`site/client.html`):** 1-tap `SHIFT IN` / `PATROL` / `SHIFT OUT`, Static QR, 40m GPS lock, AI Blink Selfie + auto Night Flash, and offline IndexedDB sync.
- **Shivtrix Super Admin (`site/superadmin.html`):** Onboard B2B buyer companies, link each buyer's Google Sheet, copy 1-tap Admin/Staff links, and suspend/activate subscriptions.

## 3-Step GitHub Go-Live
1. Paste `backend/Code.gs` into your Master Sheet's Apps Script → run `initMasterSaaS` once → Deploy as Web App (*Execute as: Me*, *Access: Anyone*) → copy `/exec` URL.
2. Paste the `/exec` URL into `site/config.js` (`MASTER_API_URL`).
3. Upload everything inside `site/` to your GitHub repo root and enable **Settings → Pages**.
