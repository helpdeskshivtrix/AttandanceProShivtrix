import { apiCall, getMasterApiUrl } from "./config.js";

let superKey = sessionStorage.getItem("attpro_sa_key") || "";

function showMsg(id, type, text) {
  const el = document.getElementById(id);
  el.className = `alert ${type}`;
  el.textContent = text;
  el.classList.remove("hidden");
}

function getBaseUrl() {
  return window.location.origin + window.location.pathname.replace(/\/[^/]*$/, "");
}

async function loadTenants() {
  const box = document.getElementById("tenantsList");
  box.innerHTML = `<div class="muted">Loading...</div>`;
  try {
    const res = await apiCall({ action: "super_list_tenants", super_key: superKey });
    const list = res.tenants || [];
    if (!list.length) { box.innerHTML = `<div class="muted">No companies registered yet.</div>`; return; }
    const base = getBaseUrl();
    const apiP = encodeURIComponent(getMasterApiUrl());
    box.innerHTML = "";
    list.forEach((t) => {
      const adminUrl = `${base}/admin.html?company=${encodeURIComponent(t.company_id)}&api=${apiP}`;
      const staffUrl = `${base}/client.html?company=${encodeURIComponent(t.company_id)}&api=${apiP}`;
      const sheetUrl = `https://docs.google.com/spreadsheets/d/${t.buyer_sheet_id}/edit`;
      const active = t.status === "ACTIVE";
      const row = document.createElement("div");
      row.className = "emp-row";
      row.innerHTML = `
        <div><strong>${t.company_name}</strong><div class="emp-role">${t.company_id} &bull; PIN: ${t.admin_pin}</div></div>
        <div><span class="pill ${active ? "green" : "red"}">${t.status}</span></div>
        <div>${t.max_staff} staff &bull; ${t.geofence_m}m</div>
        <div></div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="btn-sm primary" data-copy="${adminUrl}">Admin Link</button>
          <button class="btn-sm orange" data-copy="${staffUrl}">Staff Link</button>
          <a class="btn-sm green" href="${sheetUrl}" target="_blank" rel="noopener">Sheet &#8599;</a>
          <button class="btn-sm ${active ? "danger" : "green"}" data-tog="${t.company_id}" data-next="${active ? "SUSPENDED" : "ACTIVE"}">${active ? "Suspend" : "Activate"}</button>
        </div>
      `;
      box.appendChild(row);
    });

    box.querySelectorAll("[data-copy]").forEach((b) => {
      b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(b.getAttribute("data-copy")); b.textContent = "Copied!"; setTimeout(() => { b.textContent = "Copy Link"; }, 1400); }
        catch (_) { prompt("Link:", b.getAttribute("data-copy")); }
      });
    });
    box.querySelectorAll("[data-tog]").forEach((b) => {
      b.addEventListener("click", async () => {
        await apiCall({ action: "super_toggle_status", super_key: superKey, company_id: b.getAttribute("data-tog"), status: b.getAttribute("data-next") });
        loadTenants();
      });
    });
  } catch (e) { box.innerHTML = `<div class="alert error">${e.message}</div>`; }
}

async function unlock(key) {
  try {
    await apiCall({ action: "super_list_tenants", super_key: key });
    superKey = key;
    sessionStorage.setItem("attpro_sa_key", key);
    document.getElementById("saLoginCard").classList.add("hidden");
    document.getElementById("saDashboard").classList.remove("hidden");
    document.getElementById("saLogoutBtn").classList.remove("hidden");
    loadTenants();
  } catch (e) { showMsg("saLoginErr", "error", e.message); }
}

document.getElementById("saLoginBtn").addEventListener("click", () => unlock(document.getElementById("saKeyInput").value.trim()));
document.getElementById("saLogoutBtn").addEventListener("click", () => { sessionStorage.clear(); location.reload(); });
document.getElementById("saRefreshBtn").addEventListener("click", loadTenants);
document.getElementById("saSaveTenantBtn").addEventListener("click", async () => {
  showMsg("saActionMsg", "info", "Linking Google Sheet...");
  try {
    const res = await apiCall({
      action: "super_upsert_tenant", super_key: superKey,
      company_id: document.getElementById("tCompanyId").value.trim(),
      company_name: document.getElementById("tCompanyName").value.trim(),
      admin_name: document.getElementById("tAdminName").value.trim(),
      admin_pin: document.getElementById("tAdminPin").value.trim(),
      max_staff: Number(document.getElementById("tMaxStaff").value) || 200,
      geofence_m: Number(document.getElementById("tGeofenceM").value) || 40,
      buyer_sheet_id: document.getElementById("tBuyerSheet").value.trim(),
      plan_notes: document.getElementById("tPlanNotes").value.trim()
    });
    showMsg("saActionMsg", "success", `${res.message} (${res.buyer_sheet_title})`);
    loadTenants();
  } catch (e) { showMsg("saActionMsg", "error", e.message); }
});
if (superKey) unlock(superKey);
