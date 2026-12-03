import { apiCall, getMasterApiUrl } from "./config.js";
import { renderQrToCanvas } from "./qr-engine.js";

const qp = new URLSearchParams(window.location.search);
const sess = {
  cid: qp.get("company") || sessionStorage.getItem("attpro_cid") || "",
  pin: sessionStorage.getItem("attpro_pin") || "",
  cname: "",
  logs: [],
  staff: [],
  cps: [],
  staffSummary: []
};

if (sess.cid) document.getElementById("inCid").value = sess.cid;

function msg(id, type, text) {
  const el = document.getElementById(id);
  el.className = `alert ${type}`;
  el.textContent = text;
  el.classList.remove("hidden");
}

function baseUrl() {
  return window.location.origin + window.location.pathname.replace(/\/[^/]*$/, "");
}

document.querySelectorAll(".tab").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    ["tAnalytics", "tLive", "tStaff", "tSites"].forEach((id) => {
      document.getElementById(id).classList.add("hidden");
    });
    document.getElementById(b.getAttribute("data-tab")).classList.remove("hidden");
    if (sess.cid && sess.pin) loadDash();
  });
});

// Auto-refresh live dashboard every 20 seconds while tab is visible
setInterval(() => {
  if (sess.cid && sess.pin && !document.hidden) {
    loadDash();
  }
}, 20000);

async function loadDash() {
  try {
    const d = await apiCall({ action: "admin_get_dashboard", company_id: sess.cid, admin_pin: sess.pin });
    sess.cname = d.tenant.company_name;
    sess.logs = d.logs || [];
    sess.staff = d.staff || [];
    sess.cps = d.checkpoints || [];
    sess.staffSummary = d.analytics?.staff_summary || [];

    document.getElementById("admTitle").textContent = d.tenant.company_name;
    document.getElementById("admSub").textContent = `Attandance Pro • ${d.tenant.company_id}`;
    document.getElementById("sheetBtn").href = d.tenant.buyer_sheet_url;
    document.getElementById("syncTimeLbl").textContent = `Server IST: ${d.server_ist}`;

    document.getElementById("kOnDuty").textContent = d.kpis.on_duty_now;
    document.getElementById("kPresentSub").textContent = `${d.kpis.present_today} / ${d.kpis.active_staff} present`;
    document.getElementById("kAttRate").textContent = `${d.kpis.attendance_rate}%`;
    document.getElementById("kAbsSub").textContent = `${d.kpis.absenteeism_rate}% absent today`;
    document.getElementById("kPunches").textContent = d.kpis.today_punches;
    document.getElementById("kSitesSub").textContent = `${d.kpis.total_checkpoints} checkpoints`;
    document.getElementById("kLiveRate").textContent = `${d.kpis.liveness_rate}%`;
    document.getElementById("kAlerts").textContent = d.kpis.flagged_today;

    renderAnalytics(d.analytics);
    renderLogs();
    renderStaff();
    renderCps();
  } catch (e) {
    alert("Refresh failed: " + e.message);
  }
}

function renderAnalytics(an) {
  const chart = document.getElementById("trendChart");
  const trend = an?.trend_7d || [];
  const maxVal = Math.max(1, ...trend.map((x) => x.punches));
  chart.innerHTML = trend.map((day) => {
    const pct = Math.max(6, Math.round((day.punches / maxVal) * 100));
    return `
      <div class="bar-col" title="${day.date}: ${day.punches} punches, ${day.present_staff} staff">
        <div class="bar-num">${day.punches}</div>
        <div class="bar-fill" style="height:${pct}%;"></div>
        <div class="bar-lbl">${day.label}</div>
      </div>
    `;
  }).join("");

  const covBox = document.getElementById("coverageBars");
  const cov = an?.checkpoint_coverage || [];
  const maxCp = Math.max(1, ...cov.map((c) => c.count));
  covBox.innerHTML = cov.length ? cov.slice(0, 6).map((c) => {
    const w = Math.round((c.count / maxCp) * 100);
    return `
      <div class="prog-row">
        <div class="prog-head"><span><strong>${c.id}</strong> <span class="muted">${c.name}</span></span><span>${c.count} scans</span></div>
        <div class="prog-track"><div class="prog-bar" style="width:${w}%;"></div></div>
      </div>
    `;
  }).join("") : `<div class="muted">No checkpoint scan data yet.</div>`;

  const pb = document.getElementById("payrollBody");
  if (!sess.staffSummary.length) {
    pb.innerHTML = `<tr><td colspan="7" class="muted">No active staff yet.</td></tr>`;
    return;
  }
  pb.innerHTML = sess.staffSummary.map((s) => {
    const stClass = s.live_status === "ON_DUTY" ? "green" : (s.live_status === "OFF_DUTY" ? "blue" : "red");
    return `
      <tr>
        <td><strong>${s.staff_id}</strong></td>
        <td><strong>${s.full_name}</strong><div class="small muted">${s.role}</div></td>
        <td><span class="pill ${stClass}">${s.live_status.replace("_", " ")}</span></td>
        <td>${s.days_present}</td>
        <td><strong>${s.hours_worked} hrs</strong></td>
        <td>${s.patrol_scans}</td>
        <td><span class="pill ${s.compliance_pct >= 90 ? "green" : "amber"}">${s.compliance_pct}%</span></td>
      </tr>
    `;
  }).join("");
}

function renderLogs() {
  const q = document.getElementById("logSearch").value.trim().toLowerCase();
  const tb = document.getElementById("logsBody");
  const rows = sess.logs.filter((r) => !q || `${r.staff_id} ${r.staff_name} ${r.checkpoint_id} ${r.punch_type}`.toLowerCase().includes(q));
  if (!rows.length) {
    tb.innerHTML = `<tr><td colspan="6" class="muted">No logs yet.</td></tr>`;
    return;
  }
  tb.innerHTML = rows.map((r) => {
    const lv = r.liveness_status === "BLINK_VERIFIED" ? "green" : "amber";
    const au = String(r.clock_audit_flag).includes("TAMPER") ? "red" : "blue";
    return `
      <tr>
        <td><strong>${r.server_sync_ist}</strong></td>
        <td><strong>${r.staff_id}</strong><div class="small muted">${r.staff_name || ""}</div></td>
        <td><span class="pill blue">${r.punch_type}</span></td>
        <td><strong>${r.checkpoint_id}</strong><div class="small muted">${r.distance_m}m</div></td>
        <td><span class="pill ${lv}">${r.liveness_status}</span> <span class="pill ${au}">${r.clock_audit_flag}</span></td>
        <td style="display:flex; gap:5px;">
          ${r.selfie_url && r.selfie_url.startsWith("http") ? `<a class="btn-sm primary" href="${r.selfie_url}" target="_blank" rel="noopener">Selfie</a>` : ""}
          <a class="btn-sm" href="https://www.google.com/maps?q=${r.lat},${r.lng}" target="_blank" rel="noopener">Map</a>
        </td>
      </tr>
    `;
  }).join("");
}

function renderStaff() {
  const tb = document.getElementById("staffBody");
  if (!sess.staff.length) {
    tb.innerHTML = `<tr><td colspan="5" class="muted">No staff added.</td></tr>`;
    return;
  }
  const base = baseUrl();
  const apiP = encodeURIComponent(getMasterApiUrl());
  tb.innerHTML = "";
  sess.staff.forEach((s) => {
    const act = s.status === "ACTIVE";
    const inv = `${base}/client.html?company=${encodeURIComponent(sess.cid)}&staff=${encodeURIComponent(s.staff_id)}&api=${apiP}`;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${s.staff_id}</strong></td>
      <td><strong>${s.full_name}</strong><div class="small muted">${s.role}</div></td>
      <td>${s.phone || "-"}</td>
      <td><span class="pill ${act ? "green" : "red"}">${s.status}</span></td>
      <td style="display:flex; gap:5px; flex-wrap:wrap;">
        <button class="btn-sm orange" data-inv="${inv}">App Link</button>
        <button class="btn-sm ${act ? "danger" : "green"}" data-st="${s.staff_id}" data-nx="${act ? "INACTIVE" : "ACTIVE"}">${act ? "Pause" : "Activate"}</button>
      </td>
    `;
    tb.appendChild(tr);
  });

  tb.querySelectorAll("[data-inv]").forEach((b) => {
    b.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(b.getAttribute("data-inv"));
        b.textContent = "Copied!";
        setTimeout(() => { b.textContent = "App Link"; }, 1400);
      } catch (_) {
        prompt("Staff App Link:", b.getAttribute("data-inv"));
      }
    });
  });

  tb.querySelectorAll("[data-st]").forEach((b) => {
    b.addEventListener("click", async () => {
      await apiCall({ action: "admin_toggle_staff", company_id: sess.cid, admin_pin: sess.pin, staff_id: b.getAttribute("data-st"), status: b.getAttribute("data-nx") });
      loadDash();
    });
  });
}

function renderCps() {
  const tb = document.getElementById("cpBody");
  const grid = document.getElementById("qrGrid");
  grid.innerHTML = "";
  if (!sess.cps.length) {
    tb.innerHTML = `<tr><td colspan="5" class="muted">No checkpoints.</td></tr>`;
    return;
  }
  tb.innerHTML = "";
  sess.cps.forEach((c) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${c.checkpoint_id}</strong></td>
      <td>${c.checkpoint_name}</td>
      <td><code>${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}</code></td>
      <td>${c.radius_m}m</td>
      <td><button class="btn-sm danger" data-del="${c.checkpoint_id}">Delete</button></td>
    `;
    tb.appendChild(tr);

    const card = document.createElement("div");
    card.className = "qr-card";
    card.innerHTML = `
      <div class="qh">${sess.cname} &bull; ${sess.cid}</div>
      <div style="display:flex; justify-content:center; margin:6px 0;"><canvas></canvas></div>
      <div class="qid">${c.checkpoint_id}</div>
      <div class="qnm">${c.checkpoint_name}</div>
      <div class="qft">Scan within ${c.radius_m}m &bull; Attandance Pro - Shivtrix Enterprises</div>
      <div class="no-print" style="margin-top:8px;">
        <button type="button" class="btn-sm primary" data-dlqr="${c.checkpoint_id}">Download QR PNG</button>
      </div>
    `;
    grid.appendChild(card);
    const cvs = card.querySelector("canvas");
    renderQrToCanvas(cvs, c.checkpoint_id, 180);
    card.querySelector("[data-dlqr]").addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = cvs.toDataURL("image/png");
      a.download = `${sess.cid}_${c.checkpoint_id}_QR.png`;
      a.click();
    });
  });

  tb.querySelectorAll("[data-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      const id = b.getAttribute("data-del");
      if (!confirm(`Delete ${id}?`)) return;
      await apiCall({ action: "admin_delete_checkpoint", company_id: sess.cid, admin_pin: sess.pin, checkpoint_id: id });
      loadDash();
    });
  });
}

async function doLogin(cid, pin) {
  try {
    await apiCall({ action: "admin_login", company_id: cid, admin_pin: pin });
    sess.cid = cid.trim().toUpperCase();
    sess.pin = pin.trim();
    sessionStorage.setItem("attpro_cid", sess.cid);
    sessionStorage.setItem("attpro_pin", sess.pin);
    document.getElementById("loginCard").classList.add("hidden");
    document.getElementById("dashWrap").classList.remove("hidden");
    ["sheetBtn", "refreshBtn", "logoutBtn"].forEach((id) => document.getElementById(id).classList.remove("hidden"));
    loadDash();
  } catch (e) {
    msg("loginErr", "error", e.message);
  }
}

document.getElementById("loginBtn").addEventListener("click", () => {
  doLogin(document.getElementById("inCid").value, document.getElementById("inPin").value);
});
document.getElementById("logoutBtn").addEventListener("click", () => {
  sessionStorage.removeItem("attpro_cid");
  sessionStorage.removeItem("attpro_pin");
  location.reload();
});
document.getElementById("refreshBtn").addEventListener("click", loadDash);
document.getElementById("logSearch").addEventListener("input", renderLogs);
document.getElementById("printQrBtn").addEventListener("click", () => window.print());

document.getElementById("saveStaffBtn").addEventListener("click", async () => {
  msg("staffMsg", "info", "Saving...");
  try {
    await apiCall({
      action: "admin_upsert_staff", company_id: sess.cid, admin_pin: sess.pin,
      staff_id: document.getElementById("sId").value.trim(),
      full_name: document.getElementById("sName").value.trim(),
      role: document.getElementById("sRole").value.trim(),
      phone: document.getElementById("sPhone").value.trim(),
      email: document.getElementById("sEmail").value.trim()
    });
    msg("staffMsg", "success", "Staff saved!");
    ["sId", "sName", "sRole", "sPhone", "sEmail"].forEach((id) => { document.getElementById(id).value = ""; });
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
    `${sess.cid}_Payroll_Summary.csv`,
    ["Staff_ID", "Full_Name", "Role", "Live_Status", "Days_Present", "Hours_Worked", "Patrol_Scans", "Compliance_Pct", "Last_Seen"],
    sess.staffSummary.map((s) => [s.staff_id, s.full_name, s.role, s.live_status, s.days_present, s.hours_worked, s.patrol_scans, s.compliance_pct, s.last_seen])
  );
});

document.getElementById("exportLogsBtn").addEventListener("click", () => {
  downloadCsv(
    `${sess.cid}_Attendance_Logs.csv`,
    ["Server_IST", "Device_IST", "Record_ID", "Staff_ID", "Name", "Action", "Checkpoint", "Distance_M", "Liveness", "Clock_Audit", "Selfie_URL"],
    sess.logs.map((r) => [r.server_sync_ist, r.device_ist_time, r.record_id, r.staff_id, r.staff_name, r.punch_type, r.checkpoint_id, r.distance_m, r.liveness_status, r.clock_audit_flag, r.selfie_url])
  );
});

if (sess.cid && sess.pin) doLogin(sess.cid, sess.pin);
