import { createQuickChatController } from "./webrtc-chat.js";
import { apiCall } from "./config.js";
import { createSyncManager } from "./sync-manager.js";
import { renderQrToCanvas } from "./qr-engine.js";

const qp = new URLSearchParams(window.location.search);
const initDateParam = /^\d{4}-\d{2}-\d{2}$/.test(qp.get("date") || "") ? qp.get("date") : "";
const [initY, initM] = initDateParam ? initDateParam.split("-").map(Number) : [new Date().getFullYear(), new Date().getMonth() + 1];

const sess = {
  cid: qp.get("company") || sessionStorage.getItem("attpro_cid") || "",
  pin: "",
  cname: "",
  locationLock: true,
  supervisors: [],
  selectedDay: initDateParam,
  calYear: initY,
  calMonth: initM - 1,
  employees: [],
  topWorkers: [],
  activeDates: {},
  leaves: [],
  alerts: [],
  backups: [],
  cps: [],
  logs: [],
  isLoading: false
};

if (sess.cid) document.getElementById("inCid").value = sess.cid;

function escHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "'":"&#39;"}[c]));
}
function msg(id, type, text) {
  const el = document.getElementById(id);
  el.className = `alert ${type}`;
  el.textContent = text;
  el.classList.remove("hidden");
}

function initials(name) {
  return String(name || "ST").trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join("") || "ST";
}

function baseUrl() {
  return window.location.origin + window.location.pathname.replace(/\/[^/]*$/, "");
}

function formatBase60FromEmpOrHours(empOrHours, fallbackSeconds = null) {
  let totalSec = 0;
  if (typeof empOrHours === "object" && empOrHours !== null) {
    if (Number.isFinite(Number(empOrHours.working_seconds))) {
      totalSec = Math.max(0, Math.floor(Number(empOrHours.working_seconds)));
    } else {
      totalSec = Math.max(0, Math.floor((Number(empOrHours.working_hours) || 0) * 3600));
    }
  } else if (Number.isFinite(Number(fallbackSeconds))) {
    totalSec = Math.max(0, Math.floor(Number(fallbackSeconds)));
  } else {
    totalSec = Math.max(0, Math.floor((Number(empOrHours) || 0) * 3600));
  }
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.getAttribute("data-view");
    ["vDashboard", "vEmployees", "vSettings", "vReports", "vFootage", "vNotifications"].forEach((v) => {
      document.getElementById(v).classList.add("hidden");
    });
    document.getElementById(target).classList.remove("hidden");
    const titles = {
      vDashboard: "Attendance Dashboard",
      vEmployees: "Employees Directory",
      vSettings: "Settings & Gate QR",
      vReports: "Reports & 7-Day Backup",
      vFootage: "Selfie & Patrol Footage",
      vNotifications: "Notifications & Call Dispatch"
    };
    document.getElementById("pageTitle").textContent = titles[target] || "Attendance Dashboard";
    if (target === "vNotifications" && sess.cid && sessionStorage.getItem("attpro_auth_token")) {
      loadDash();
    }
  });
});

function setRing(circleId, pctId, pct) {
  const c = document.getElementById(circleId);
  const p = document.getElementById(pctId);
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const circumference = 157;
  c.style.strokeDashoffset = String(circumference - (circumference * clamped) / 100);
  p.textContent = `${clamped}%`;
}

function syncUrlState() {
  try {
    const url = new URL(window.location.href);
    if (sess.cid) url.searchParams.set("company", sess.cid);
    if (sess.selectedDay) url.searchParams.set("date", sess.selectedDay);
    else url.searchParams.delete("date");
    window.history.replaceState({}, "", url.toString());
  } catch (_) {}
}

function showLivePulse(text) {
  const el = document.getElementById("liveSyncBadge");
  if (el) el.textContent = text;
}

function ensureAdminLocationLockControl() {
  const settingsView = document.getElementById("vSettings");
  if (!settingsView) return;
  let bar = document.getElementById("adminLocLockCard");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "adminLocLockCard";
    bar.className = "card";
    bar.style.marginBottom = "14px";
    bar.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <div>
          <strong style="font-size:0.92rem;">GPS Location Lock &amp; Supervisor Policy</strong>
          <div class="small muted">Disable GPS lock company-wide or assign multiple Supervisors (Supervisors always have Location Optional + Team Override).</div>
        </div>
        <button id="adminToggleLocLockBtn" type="button" class="btn-sm green">Location Lock: ON</button>
      </div>
    `;
    settingsView.prepend(bar);
    bar.querySelector("#adminToggleLocLockBtn")?.addEventListener("click", async () => {
      const nextState = !sess.locationLock;
      await apiCall({ action: "admin_set_location_lock", company_id: sess.cid, location_lock: nextState });
      await loadDash();
    });
  }
  const btn = bar.querySelector("#adminToggleLocLockBtn");
  if (btn) {
    btn.textContent = sess.locationLock ? "Location Lock: ON (Click to Disable)" : "Location Lock: OFF (Click to Enable)";
    btn.className = sess.locationLock ? "btn-sm green" : "btn-sm danger";
  }
}

const renderSigs = {};
function renderIf(key, data, fn) {
  let sig;
  try { sig = JSON.stringify(data); } catch (_) { sig = String(Math.random()); }
  if (renderSigs[key] === sig) return;
  renderSigs[key] = sig;
  fn();
}

async function loadDash() {
  if (!sess.cid || !sess.pin || sess.isLoading) return;
  sess.isLoading = true;
  showLivePulse("Syncing...");
  try {
    const payload = { action: "admin_get_dashboard", company_id: sess.cid, admin_pin: sess.pin };
    if (sess.selectedDay) payload.date_key = sess.selectedDay;
    const d = await apiCall(payload);

    sess.cname = d.tenant.company_name;
    sess.locationLock = d.tenant.location_lock !== false;
    sess.supervisors = d.tenant.supervisors || [];
    sess.selectedDay = d.selected_day;
    if (/^\d{4}-\d{2}-\d{2}$/.test(sess.selectedDay)) {
      const [yy, mm] = sess.selectedDay.split("-").map(Number);
      sess.calYear = yy;
      sess.calMonth = mm - 1;
    }
    syncUrlState();
    ensureAdminLocationLockControl();
    showLivePulse(`LIVE • ${d.server_ist}`);
    sess.employees = d.employees || [];
    sess.topWorkers = d.top_workers || [];
    sess.activeDates = d.active_dates || {};
    sess.leaves = d.leaves || [];
    sess.alerts = d.alerts || [];
    sess.backups = d.backups || [];
    sess.cps = d.checkpoints || [];
    sess.logs = d.logs || [];

    document.getElementById("sbCompTag").textContent = d.tenant.company_id;
    document.getElementById("subDateLbl").textContent = `${d.tenant.company_name} • Date: ${d.selected_day} • IST: ${d.server_ist}`;

    document.getElementById("kTotal").textContent = String(d.kpis.total_employees).padStart(2, "0");
    setRing("ringTotal", "pctTotal", d.kpis.total_employees > 0 ? 100 : 0);

    document.getElementById("kInside").textContent = String(d.kpis.employees_inside).padStart(2, "0");
    setRing("ringInside", "pctInside", d.kpis.inside_pct);

    document.getElementById("kOutside").textContent = String(d.kpis.employees_outside).padStart(2, "0");
    setRing("ringOutside", "pctOutside", d.kpis.outside_pct);

    document.getElementById("kLeave").textContent = String(d.kpis.employees_on_leave).padStart(2, "0");
    setRing("ringLeave", "pctLeave", d.kpis.leave_pct);

    const dayKey = sess.selectedDay;
    renderIf("calendar", [dayKey, sess.activeDates, sess.calYear, sess.calMonth, getCalNotesMap()], () => { renderCalendar(); syncCalendarNoteUI(); });
    renderIf("employees", [dayKey, sess.employees], renderEmployeesDash);
    renderIf("top", [dayKey, sess.topWorkers], renderTopWorkers);
    renderIf("leaves", sess.leaves, renderLeaveManager);
    renderIf("manage", [sess.employees, sess.supervisors], renderManageEmployees);
    renderIf("checkpoints", sess.cps, renderCheckpoints);
    renderIf("footage", [dayKey, sess.logs], renderFootage);
    renderIf("alerts", [dayKey, sess.alerts], renderNotifications);
    renderIf("backups", sess.backups, renderBackups);
  } catch (e) {
    showLivePulse("Retry pending");
    if (/session expired|invalid session/i.test(String(e.message || ""))) {
      sessionStorage.removeItem("attpro_auth_token");
      sess.pin = "";
      document.getElementById("shellView").classList.add("hidden");
      document.getElementById("loginView").classList.remove("hidden");
      msg("loginErr", "error", "Your session expired. Please sign in again.");
    }
  } finally {
    sess.isLoading = false;
  }
}

const CAL_NOTES_KEY = "attpro_cal_notes_v1";
function getCalNotesMap() {
  try { return JSON.parse(localStorage.getItem(CAL_NOTES_KEY) || "{}"); } catch (_) { return {}; }
}
function saveCalNotesMap(m) {
  try { localStorage.setItem(CAL_NOTES_KEY, JSON.stringify(m)); } catch (_) {}
}
function syncCalendarNoteUI() {
  const day = sess.selectedDay || new Date().toISOString().slice(0, 10);
  const lbl = document.getElementById("calNoteDateLbl");
  const inp = document.getElementById("calNoteInput");
  const stEl = document.getElementById("calNoteStatus");
  if (lbl) lbl.textContent = day;
  const map = getCalNotesMap();
  if (inp) inp.value = map[day] || "";
  if (stEl) stEl.textContent = map[day] ? "Note saved" : "No note for date";
}
document.getElementById("saveCalNoteBtn")?.addEventListener("click", () => {
  const day = sess.selectedDay || new Date().toISOString().slice(0, 10);
  const inp = document.getElementById("calNoteInput");
  const stEl = document.getElementById("calNoteStatus");
  const map = getCalNotesMap();
  const val = (inp?.value || "").trim();
  if (val) map[day] = val;
  else delete map[day];
  saveCalNotesMap(map);
  if (stEl) stEl.textContent = val ? "Saved" : "Cleared";
  renderCalendar();
});

function renderCalendar() {
  const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  document.getElementById("calMonthLbl").textContent = `${months[sess.calMonth]} ${sess.calYear}`;
  const grid = document.getElementById("calGrid");
  const dows = ["Mo","Tu","We","Th","Fr","Sa","Su"];
  let html = dows.map((d) => `<div class="cal-dow">${d}</div>`).join("");

  const firstDay = new Date(sess.calYear, sess.calMonth, 1).getDay();
  const offset = (firstDay + 6) % 7;
  const daysInMonth = new Date(sess.calYear, sess.calMonth + 1, 0).getDate();

  for (let i = 0; i < offset; i++) html += `<div></div>`;
  for (let day = 1; day <= daysInMonth; day++) {
    const mm = String(sess.calMonth + 1).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    const key = `${sess.calYear}-${mm}-${dd}`;
    const notesMap = getCalNotesMap();
    const isSel = key === sess.selectedDay;
    const hasData = Boolean(sess.activeDates[key] || notesMap[key]);
    html += `<div class="cal-day ${isSel ? "selected" : ""} ${hasData ? "has-data" : ""}" data-day="${key}">${day}</div>`;
  }
  grid.innerHTML = html;
  grid.querySelectorAll("[data-day]").forEach((el) => {
    el.addEventListener("click", () => {
      sess.selectedDay = el.getAttribute("data-day");
      syncCalendarNoteUI();
      syncUrlState();
      loadDash();
    });
  });
}

document.getElementById("calPrevBtn").addEventListener("click", () => {
  sess.calMonth--;
  if (sess.calMonth < 0) { sess.calMonth = 11; sess.calYear--; }
  renderCalendar();
});
document.getElementById("calNextBtn").addEventListener("click", () => {
  sess.calMonth++;
  if (sess.calMonth > 11) { sess.calMonth = 0; sess.calYear++; }
  renderCalendar();
});

function formatDashboardStatus(emp) {
  const state = String(emp.shift_state || "").toUpperCase();
  const rawLbl = String(emp.status_label || "").trim();
  if (state === "ON_LEAVE") return "On Leave";
  if (state === "INSIDE") {
    const tMatch = rawLbl.match(/(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
    return tMatch ? `Present (${tMatch[1].toUpperCase()})` : "Present";
  }
  if (state === "COMPLETED" || emp.attendance_done) {
    const tMatch = rawLbl.match(/(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
    return tMatch ? `Attendance Done (${tMatch[1].toUpperCase()})` : "Attendance Done";
  }
  return "Inactive";
}

function isBiometricVerifiedEmp(emp) {
  return Number(emp.biometric_verified) === 1 || ["TWO_WAY_BIOMETRIC", "DIRECT_FINGER", "ESSL_TWO_FINGER"].includes(String(emp.auth_mode || "").toUpperCase());
}

function renderAuthBadge(emp) {
  const supTag = Number(emp.is_supervisor) === 1 ? ` <span class="pill amber" style="margin-top:4px;">SUPERVISOR</span>` : "";
  if (isBiometricVerifiedEmp(emp)) {
    return `<span class="pill green" style="margin-top:4px;">BIOMETRIC VERIFIED</span>${supTag}`;
  }
  return `<span class="pill blue" style="margin-top:4px;">SIMPLE BLINK</span>${supTag}`;
}

function renderEmployeesDash() {
  const box = document.getElementById("empDashList");
  const q = document.getElementById("globalSearch").value.trim().toLowerCase();
  const flt = document.getElementById("statusFilter").value;
  const authFlt = document.getElementById("authTypeFilter")?.value || "ALL";

  const list = sess.employees.filter((e) => {
    if (flt !== "ALL" && e.shift_state !== flt) return false;
    const isBio = isBiometricVerifiedEmp(e);
    if (authFlt === "BIOMETRIC_VERIFIED" && !isBio) return false;
    if (authFlt === "SIMPLE_BLINK" && isBio) return false;
    if (!q) return true;
    return `${escHtml(e.staff_id)} ${escHtml(e.full_name)} ${escHtml(e.role)} ${e.status_label} ${e.auth_mode || ""}`.toLowerCase().includes(q);
  });

  if (!list.length) {
    box.innerHTML = `<div class="card muted">No employees match the current date/filter.</div>`;
    return;
  }

  box.innerHTML = list.map((e) => `
    <div class="emp-row">
      <div class="emp-profile">
        <div class="avatar">${escHtml(initials(e.full_name))}</div>
        <div>
          <div class="emp-name">${escHtml(e.full_name)} <span class="small muted">(${escHtml(e.staff_id)})</span></div>
          <div class="emp-role">${escHtml(e.role)}</div>
          ${renderAuthBadge(e)}
        </div>
      </div>
      <div>
        <div class="metric-val">${formatDashboardStatus(e)}</div>
        <div class="metric-lbl">Status</div>
      </div>
      <div>
        <div class="metric-val">${formatBase60FromEmpOrHours(e)}</div>
        <div class="metric-lbl">Working</div>
      </div>
      <div>
        <div class="metric-val">${formatBase60FromEmpOrHours(e.outside_hours)}</div>
        <div class="metric-lbl">Outside</div>
      </div>
      <div style="display:flex; gap:6px; justify-content:flex-end;">
        ${e.phone ? `<a class="btn-sm green" href="tel:${escHtml(String(e.phone).replace(/[^0-9+]/g, ""))}" title="Call ${escHtml(e.full_name)}">&#128222; Call</a>` : ""}
        ${e.last_selfie && /^https:\/\//i.test(e.last_selfie) ? `<a class="btn-sm primary" href="${escHtml(e.last_selfie)}" target="_blank" rel="noopener">Photo</a>` : ""}
      </div>
    </div>
  `).join("");
}

function renderTopWorkers() {
  const box = document.getElementById("topWorkersList");
  if (!sess.topWorkers.length) {
    box.innerHTML = `<div class="small muted">No logged time for ${sess.selectedDay} yet.</div>`;
    return;
  }
  box.innerHTML = sess.topWorkers.map((w) => `
    <div class="worker-card">
      <div class="emp-profile">
        <div class="avatar" style="width:32px; height:32px; font-size:0.75rem;">${escHtml(initials(w.full_name))}</div>
        <div>
          <div class="emp-name" style="font-size:0.82rem;">${escHtml(w.full_name)}</div>
          <div class="emp-role" style="font-size:0.7rem;">${escHtml(w.role)}</div>
        </div>
      </div>
      <div class="small" style="font-weight:700; color:#475569;">&#128337; ${formatBase60FromEmpOrHours(w)}</div>
    </div>
  `).join("");
}

function renderLeaveManager() {
  const box = document.getElementById("leaveManagerList");
  if (!sess.leaves.length) {
    box.innerHTML = `<div class="small muted">No leave records yet.</div>`;
    return;
  }
  box.innerHTML = sess.leaves.slice(0, 6).map((lv) => `
    <div class="worker-card" style="flex-direction:column; align-items:stretch; gap:6px;">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div class="emp-profile">
          <div class="avatar" style="width:30px; height:30px; font-size:0.72rem;">${escHtml(initials(lv.staff_name))}</div>
          <div>
            <div class="emp-name" style="font-size:0.8rem;">${escHtml(lv.staff_name)}</div>
            <div class="emp-role" style="font-size:0.68rem;">${escHtml(lv.from_date)} &rarr; ${escHtml(lv.to_date)}</div>
          </div>
        </div>
        <span class="pill ${lv.status === "APPROVED" ? "green" : (lv.status === "REJECTED" ? "red" : "amber")}">${escHtml(lv.status)}</span>
      </div>
      ${lv.status === "PENDING" ? `
        <div style="display:flex; gap:6px;">
          <button class="btn-sm green" data-lv="${escHtml(lv.leave_id)}" data-sid="${escHtml(lv.staff_id)}" data-f="${escHtml(lv.from_date)}" data-t="${escHtml(lv.to_date)}" data-r="${escHtml(lv.reason)}" data-st="APPROVED">Approve</button>
          <button class="btn-sm danger" data-lv="${escHtml(lv.leave_id)}" data-sid="${escHtml(lv.staff_id)}" data-f="${escHtml(lv.from_date)}" data-t="${escHtml(lv.to_date)}" data-r="${escHtml(lv.reason)}" data-st="REJECTED">Reject</button>
        </div>
      ` : ""}
    </div>
  `).join("");

  box.querySelectorAll("[data-lv]").forEach((b) => {
    b.addEventListener("click", async () => {
      await apiCall({
        action: "admin_upsert_leave",
        company_id: sess.cid,
        admin_pin: sess.pin,
        leave_id: b.getAttribute("data-lv"),
        staff_id: b.getAttribute("data-sid"),
        from_date: b.getAttribute("data-f"),
        to_date: b.getAttribute("data-t"),
        reason: b.getAttribute("data-r"),
        status: b.getAttribute("data-st")
      });
      loadDash();
    });
  });
}

function renderManageEmployees() {
  const box = document.getElementById("empManageList");
  const base = baseUrl();
  box.innerHTML = sess.employees.map((e) => {
    const inv = `${base}/client.html?company=${encodeURIComponent(sess.cid)}&staff=${encodeURIComponent(e.staff_id)}`;
    const isSup = Number(e.is_supervisor) === 1 || sess.supervisors.includes(String(e.staff_id).toUpperCase());
    return `
      <div class="emp-row">
        <div class="emp-profile">
          <div class="avatar">${escHtml(initials(e.full_name))}</div>
          <div>
            <div class="emp-name">${escHtml(e.full_name)} (${escHtml(e.staff_id)})</div>
            <div class="emp-role">${escHtml(e.role)} &bull; ${escHtml(e.phone || "No phone")}</div>
          </div>
        </div>
        <div>
          <span class="pill green">${escHtml(e.status)}</span>
          ${e.biometric_enrolled ? `<span class="pill blue">PASSKEY</span>` : ""}
          ${isSup ? `<span class="pill amber">SUPERVISOR</span>` : ""}
        </div>
        <div></div>
        <div></div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="btn-sm ${isSup ? "amber" : "primary"}" data-sup-sid="${escHtml(e.staff_id)}" data-sup-next="${isSup ? "0" : "1"}">${isSup ? "Remove Supervisor" : "Make Supervisor"}</button>
          ${e.phone ? `<a class="btn-sm green" href="tel:${escHtml(String(e.phone).replace(/[^0-9+]/g, "")) }">Call</a>` : ""}
          <button class="btn-sm orange" data-inv="${inv}">Copy App Link</button>
          <button class="btn-sm danger" data-deact="${escHtml(e.staff_id)}">Deactivate</button>
        </div>
      </div>
    `;
  }).join("");

  box.querySelectorAll("[data-sup-sid]").forEach((b) => {
    b.addEventListener("click", async () => {
      const sid = b.getAttribute("data-sup-sid");
      const nextSup = b.getAttribute("data-sup-next") === "1";
      await apiCall({ action: "admin_toggle_supervisor", company_id: sess.cid, staff_id: sid, is_supervisor: nextSup });
      loadDash();
    });
  });

  box.querySelectorAll("[data-inv]").forEach((b) => {
    b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(b.getAttribute("data-inv")); b.textContent = "Copied!"; setTimeout(() => { b.textContent = "Copy App Link"; }, 1400); }
      catch (_) { prompt("App Link:", b.getAttribute("data-inv")); }
    });
  });
  box.querySelectorAll("[data-deact]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm("Deactivate staff?")) return;
      await apiCall({ action: "admin_toggle_staff", company_id: sess.cid, admin_pin: sess.pin, staff_id: b.getAttribute("data-deact"), status: "INACTIVE" });
      loadDash();
    });
  });
}

function renderCheckpoints() {
  const list = document.getElementById("cpList");
  const grid = document.getElementById("qrGrid");
  grid.innerHTML = "";
  list.innerHTML = sess.cps.map((c) => `
    <div class="emp-row">
      <div><strong>${escHtml(c.checkpoint_id)}</strong><div class="emp-role">${escHtml(c.checkpoint_name)}</div></div>
      <div><code>${escHtml(Number(c.lat).toFixed(5))}, ${escHtml(Number(c.lng).toFixed(5))}</code></div>
      <div>${escHtml(c.radius_m)}m radius</div>
      <div></div>
      <div><button class="btn-sm danger" data-delcp="${escHtml(c.checkpoint_id)}">Delete</button></div>
    </div>
  `).join("");

  list.querySelectorAll("[data-delcp]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm("Delete checkpoint?")) return;
      await apiCall({ action: "admin_delete_checkpoint", company_id: sess.cid, admin_pin: sess.pin, checkpoint_id: b.getAttribute("data-delcp") });
      loadDash();
    });
  });

  sess.cps.forEach((c) => {
    const card = document.createElement("div");
    card.className = "qr-card";
    card.innerHTML = `
      <div class="qh">${escHtml(sess.cname)} &bull; ${escHtml(sess.cid)}</div>
      <div style="display:flex; justify-content:center; margin:6px 0;"><canvas></canvas></div>
      <div class="qid">${escHtml(c.checkpoint_id)}</div>
      <div class="qnm">${escHtml(c.checkpoint_name)}</div>
      <div class="qft">Scan within ${escHtml(c.radius_m)}m &bull; Attandance Pro - Shivtrix Enterprises</div>
      <div class="no-print" style="margin-top:8px;"><button type="button" class="btn-sm primary" data-dlqr="${escHtml(c.checkpoint_id)}">Download QR PNG</button></div>
    `;
    grid.appendChild(card);
    const cvs = card.querySelector("canvas");
    renderQrToCanvas(cvs, c.checkpoint_id, 180);
    card.querySelector("[data-dlqr]").addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = cvs.toDataURL("image/png");
      a.download = `${escHtml(sess.cid)}_${escHtml(c.checkpoint_id)}_QR.png`;
      a.click();
    });
  });
}

function renderFootage() {
  const box = document.getElementById("footageGrid");
  const withPhotos = sess.logs.filter((l) => l.selfie_url && /^https:\/\//i.test(l.selfie_url)).slice(0, 24);
  if (!withPhotos.length) {
    box.innerHTML = `<div class="muted">No selfie footage captured yet.</div>`;
    return;
  }
  box.innerHTML = withPhotos.map((l) => `
    <div class="footage-card">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
        <strong>${escHtml(l.staff_name || l.staff_id)}</strong>
        <span class="pill blue">${escHtml(l.punch_type)}</span>
      </div>
      <div class="small muted">${escHtml(l.checkpoint_id)} (${escHtml(l.distance_m)}m) &bull; ${escHtml(l.auth_mode || "SIMPLE_BLINK")}</div>
      <div class="small muted" style="margin-bottom:8px;">${escHtml(l.server_sync_ist)}</div>
      <div style="display:flex; gap:6px;">
        <a class="btn-sm primary" href="${escHtml(l.selfie_url)}" target="_blank" rel="noopener">View Selfie &#8599;</a>
        <a class="btn-sm" href="https://www.google.com/maps?q=${encodeURIComponent(l.lat)},${encodeURIComponent(l.lng)}" target="_blank" rel="noopener">GPS Map</a>
      </div>
    </div>
  `).join("");
}

function alertBadgeClass(type) {
  const t = String(type || "").toUpperCase();
  if (t === "CHECK_IN" || t === "APPROVED" || t === "BIOMETRIC_ENROLL" || t === "SUPERVISOR") return "green";
  if (t === "CHECK_OUT" || t === "REJECTED") return "red";
  if (t === "LEAVE_REQ" || t === "PATROL" || t === "SETTINGS") return "amber";
  return "blue";
}

function renderNotifications() {
  const box = document.getElementById("notifFeed");
  if (!sess.alerts.length) {
    box.innerHTML = `<div class="muted">No live alerts or activity yet. Broadcast an alert above or wait for staff punches.</div>`;
    return;
  }
  box.innerHTML = sess.alerts.map((a) => `
    <div class="emp-row" style="grid-template-columns: auto 1fr auto;">
      <span class="pill ${alertBadgeClass(a.type)}">${escHtml(a.type)}</span>
      <div><strong>${escHtml(a.target)}</strong> — ${escHtml(a.message)}</div>
      <div class="small muted">${escHtml(a.time_ist)}</div>
    </div>
  `).join("");
}

function renderBackups() {
  const box = document.getElementById("backupList");
  if (!sess.backups.length) {
    box.innerHTML = `<div class="muted">No 7-day CSV backups generated yet.</div>`;
    return;
  }
  box.innerHTML = sess.backups.map((b) => `
    <div class="emp-row" style="grid-template-columns: 1.5fr 1fr 1fr auto;">
      <div><strong>${escHtml(b.csv_name)}</strong><div class="small muted">${escHtml(b.backup_ist)}</div></div>
      <div><span class="pill amber">${escHtml(b.deleted_count)} archived</span></div>
      <div>${escHtml(b.kept_count)} kept</div>
      ${/^https:\/\//i.test(b.csv_url || "") ? `<a class="btn-sm green" href="${escHtml(b.csv_url)}" target="_blank" rel="noopener">Download CSV &#8599;</a>` : `<span class="small muted">Private backup file</span>`}
    </div>
  `).join("");
}

async function login(cid, pin) {
  try {
    const auth = await apiCall({ action: "admin_login", company_id: cid, admin_pin: pin });
    sessionStorage.setItem("attpro_auth_token", auth.auth_token);
    sess.cid = cid.trim().toUpperCase();
    sess.pin = "SESSION";
    sessionStorage.setItem("attpro_cid", sess.cid);
    document.getElementById("loginView").classList.add("hidden");
    document.getElementById("shellView").classList.remove("hidden");
    loadDash();
  } catch (e) {
    msg("loginErr", "error", e.message);
  }
}

document.getElementById("loginBtn").addEventListener("click", () => login(document.getElementById("inCid").value, document.getElementById("inPin").value));
document.getElementById("logoutBtn").addEventListener("click", async () => { try { await apiCall({action:"auth_logout"}); } catch(_) {} sessionStorage.removeItem("attpro_auth_token"); sessionStorage.removeItem("attpro_cid"); location.reload(); });
document.getElementById("manualSyncBtn").addEventListener("click", loadDash);
document.getElementById("globalSearch").addEventListener("input", renderEmployeesDash);
document.getElementById("statusFilter").addEventListener("change", renderEmployeesDash);
document.getElementById("authTypeFilter")?.addEventListener("change", renderEmployeesDash);
document.getElementById("printQrBtn").addEventListener("click", () => window.print());

document.getElementById("toggleLeaveFormBtn").addEventListener("click", () => {
  document.getElementById("leaveFormBox").classList.toggle("hidden");
});

document.getElementById("saveLeaveBtn").addEventListener("click", async () => {
  try {
    await apiCall({
      action: "admin_upsert_leave", company_id: sess.cid, admin_pin: sess.pin,
      staff_id: document.getElementById("lvSid").value.trim(),
      from_date: document.getElementById("lvFrom").value,
      to_date: document.getElementById("lvTo").value || document.getElementById("lvFrom").value,
      reason: document.getElementById("lvReason").value.trim(),
      status: "APPROVED"
    });
    document.getElementById("leaveFormBox").classList.add("hidden");
    loadDash();
  } catch (e) { alert(e.message); }
});

document.getElementById("saveStaffBtn").addEventListener("click", async () => {
  msg("staffMsg", "info", "Saving...");
  try {
    await apiCall({
      action: "admin_upsert_staff", company_id: sess.cid, admin_pin: sess.pin,
      staff_id: document.getElementById("sId").value.trim(),
      full_name: document.getElementById("sName").value.trim(),
      role: document.getElementById("sRole").value.trim(),
      phone: document.getElementById("sPhone").value.trim(),
      email: document.getElementById("sEmail").value.trim(),
      staff_pin: document.getElementById("sPin").value,
      personal_sheet_id: document.getElementById("sSheetId").value.trim()
    });
    msg("staffMsg", "success", "Employee saved!");
    ["sId", "sName", "sRole", "sPhone", "sEmail", "sPin"].forEach((id) => { document.getElementById(id).value = ""; });
    loadDash();
  } catch (e) { msg("staffMsg", "error", e.message); }
});

document.getElementById("gpsCapBtn").addEventListener("click", () => {
  if (!navigator.geolocation) return alert("GPS unavailable.");
  msg("cpMsg", "info", "Capturing GPS...");
  navigator.geolocation.getCurrentPosition(
    (p) => {
      document.getElementById("cpLat").value = p.coords.latitude.toFixed(6);
      document.getElementById("cpLng").value = p.coords.longitude.toFixed(6);
      msg("cpMsg", "success", `Captured (±${Math.round(p.coords.accuracy)}m). Click + Save.`);
    },
    (e) => msg("cpMsg", "error", e.message),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
});

document.getElementById("saveCpBtn").addEventListener("click", async () => {
  msg("cpMsg", "info", "Saving...");
  try {
    await apiCall({
      action: "admin_upsert_checkpoint", company_id: sess.cid, admin_pin: sess.pin,
      checkpoint_id: document.getElementById("cpId").value.trim(),
      checkpoint_name: document.getElementById("cpName").value.trim(),
      lat: document.getElementById("cpLat").value,
      lng: document.getElementById("cpLng").value,
      radius_m: document.getElementById("cpRad").value
    });
    msg("cpMsg", "success", "Checkpoint saved!");
    ["cpId", "cpName", "cpLat", "cpLng"].forEach((id) => { document.getElementById(id).value = ""; });
    loadDash();
  } catch (e) { msg("cpMsg", "error", e.message); }
});

document.getElementById("sendAlertBtn").addEventListener("click", async () => {
  msg("alertSendMsg", "info", "Sending notification...");
  try {
    await apiCall({
      action: "admin_send_alert", company_id: sess.cid, admin_pin: sess.pin,
      target_staff: document.getElementById("nTarget").value.trim(),
      title: document.getElementById("nTitle").value.trim(),
      message: document.getElementById("nMsg").value.trim()
    });
    msg("alertSendMsg", "success", "In-App notification sent!");
    document.getElementById("nTitle").value = "";
    document.getElementById("nMsg").value = "";
    renderSigs.alerts = "";
    await loadDash();
  } catch (e) { msg("alertSendMsg", "error", e.message); }
});

document.getElementById("runBackupPruneBtn").addEventListener("click", async () => {
  if (!confirm("Export logs older than 7 days to CSV and prune old rows?")) return;
  msg("backupMsg", "info", "Running 7-day backup & prune...");
  try {
    const r = await apiCall({ action: "admin_backup_and_prune", company_id: sess.cid, admin_pin: sess.pin, retention_days: 7 });
    msg("backupMsg", "success", r.message);
    loadDash();
  } catch (e) { msg("backupMsg", "error", e.message); }
});

function downloadCsv(filename, headers, rows) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [headers.join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

document.getElementById("exportPayrollBtn").addEventListener("click", () => {
  downloadCsv(
    `${escHtml(sess.cid)}_${sess.selectedDay}_Hours.csv`,
    ["Staff_ID", "Full_Name", "Role", "Supervisor", "Shift_State", "Status", "Auth_Mode", "Biometric_Verified", "Working_Time", "Outside_Time", "Patrols"],
    sess.employees.map((e) => [e.staff_id, e.full_name, e.role, Number(e.is_supervisor) === 1 ? "YES" : "NO", e.shift_state, e.status_label, e.auth_mode || "SIMPLE_BLINK", isBiometricVerifiedEmp(e) ? 1 : 0, formatBase60FromEmpOrHours(e), formatBase60FromEmpOrHours(e.outside_hours), e.patrol_count])
  );
});

document.getElementById("exportLogsBtn").addEventListener("click", () => {
  downloadCsv(
    `${escHtml(sess.cid)}_Full_Logs.csv`,
    ["Server_IST", "Device_IST", "Record_ID", "Staff_ID", "Name", "Action", "Checkpoint", "Distance_M", "Liveness", "Auth_Mode", "Biometric_Verified", "Audit", "Selfie_URL"],
    sess.logs.map((r) => [r.server_sync_ist, r.device_ist_time, r.record_id, r.staff_id, r.staff_name, r.punch_type, r.checkpoint_id, r.distance_m, r.liveness_status, r.auth_mode || "SIMPLE_BLINK", r.biometric_verified ? 1 : 0, r.clock_audit_flag, r.selfie_url])
  );
});

document.getElementById("todayJumpBtn")?.addEventListener("click", () => {
  sess.selectedDay = "";
  const now = new Date();
  sess.calYear = now.getFullYear();
  sess.calMonth = now.getMonth();
  syncUrlState();
  loadDash();
});

window.addEventListener("popstate", () => {
  const params = new URLSearchParams(window.location.search);
  const dt = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") || "") ? params.get("date") : "";
  sess.selectedDay = dt;
  loadDash();
});

const adminSync = createSyncManager();
const adminAuthed = () => !!(sess.cid && sessionStorage.getItem("attpro_auth_token"));
adminSync.add("dash", { priority: 2, everyMs: 40000, when: adminAuthed, run: loadDash });
window.addEventListener("focus", () => { if (adminAuthed()) adminSync.kick("dash"); });
if (sess.cid && sessionStorage.getItem("attpro_auth_token")) {
  sess.pin = "SESSION";
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("shellView").classList.remove("hidden");
  loadDash();
}

function renderAdminAndStaffQr() {
  const box = document.getElementById("accessQrGrid");
  if (!box || !sess.cid) return;
  box.innerHTML = "";
  const base = baseUrl();

  const rawSid = (document.getElementById("qrStaffTarget")?.value || sess.employees[0]?.staff_id || "44").trim();
  const sid = rawSid.toUpperCase();

  const adminQrUrl = `${base}/admin.html?company=${encodeURIComponent(sess.cid)}`;
  const staffQrUrl = `${base}/client.html?company=${encodeURIComponent(sess.cid)}&staff=${encodeURIComponent(sid)}`;

  [
    { label: "ADMIN URL QR", sub: `${escHtml(sess.cname)} (${escHtml(sess.cid)})`, payload: adminQrUrl, file: `${escHtml(sess.cid)}_ADMIN_URL_QR.png` },
    { label: "STAFF URL QR", sub: `${escHtml(sess.cid)} • Staff: ${escHtml(sid)}`, payload: staffQrUrl, file: `${escHtml(sess.cid)}_${sid}_STAFF_URL_QR.png` }
  ].forEach((item) => {
    const card = document.createElement("div");
    card.className = "qr-card";
    card.innerHTML = `
      <div class="qh">${item.label}</div>
      <div style="display:flex; justify-content:center; margin:6px 0;"><canvas></canvas></div>
      <div class="qnm">${item.sub}</div>
      <div class="small muted" style="word-break:break-all; margin-top:4px;">${item.payload}</div>
      <div class="qft">Scan to open directly</div>
      <div class="no-print" style="margin-top:8px;"><button type="button" class="btn-sm primary">Download QR PNG</button></div>
    `;
    box.appendChild(card);
    const cvs = card.querySelector("canvas");
    try {
      renderQrToCanvas(cvs, item.payload, 190);
    } catch (err) {
      card.insertAdjacentHTML("beforeend", `<div class="alert error">${escHtml(err.message)}</div>`);
    }
    card.querySelector("button")?.addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = cvs.toDataURL("image/png");
      a.download = item.file;
      a.click();
    });
  });
}

document.getElementById("genAccessQrBtn")?.addEventListener("click", renderAdminAndStaffQr);

const renderAdminChat = (msgs) => {
  const cb = document.getElementById("adminChatBox");
  if (!cb) return;
  cb.innerHTML = msgs.map((m) => `<div class="chat-msg ${m.sender_id === "ADMIN" ? "mine" : ""}"><strong>${escHtml(m.sender_name)} &rarr; ${escHtml(m.peer_id)}:</strong> ${escHtml(m.text)} <span class="small muted">${escHtml(m.ist.split(",")[1] || m.ist)}</span></div>`).join("");
  cb.scrollTop = cb.scrollHeight;
};

const adminComms = createQuickChatController({
  getCompanyId: () => sess.cid,
  getSenderId: () => "ADMIN",
  getSenderName: () => `Admin (${escHtml(sess.cid)})`,
  getPeerId: () => (document.getElementById("chatPeerInput")?.value || "ALL").trim().toUpperCase(),
  onStatus: (t) => { const el = document.getElementById("chatStatusLbl"); if (el) el.textContent = t; },
  onTextMessages: renderAdminChat
});

document.getElementById("clearChatBtn")?.addEventListener("click", async () => {
  await adminComms.clearSessionChat();
});
document.getElementById("adminChatSendBtn")?.addEventListener("click", async () => {
  const inp = document.getElementById("adminChatInput");
  if (!inp || !inp.value.trim()) return;
  await adminComms.sendTextMessage(inp.value);
  inp.value = "";
});

let lastAdminChatPoll = 0;
adminSync.add("chat", { priority: 9, everyMs: 20000, when: adminAuthed, run: async () => {
  const box = document.getElementById("adminChatBox");
  const open = !!(box && box.offsetParent !== null);
  if (!open && Date.now() - lastAdminChatPoll < 80000) return;
  lastAdminChatPoll = Date.now();
  await adminComms.pollOnce();
} });
adminSync.start();
