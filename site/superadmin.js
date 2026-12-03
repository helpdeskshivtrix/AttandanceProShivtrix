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
  const tbody = document.getElementById("tenantsTableBody");
  tbody.innerHTML = `<tr><td colspan="6" class="muted">Loading...</td></tr>`;
  try {
    const res = await apiCall({ action: "super_list_tenants", super_key: superKey });
    const list = res.tenants || [];
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">No businesses yet. Add your first client above.</td></tr>`;
      return;
    }
    const base = getBaseUrl();
    const apiP = encodeURIComponent(getMasterApiUrl());
    tbody.innerHTML = "";
    list.forEach((t) => {
      const adminUrl = `${base}/admin.html?company=${encodeURIComponent(t.company_id)}&api=${apiP}`;
      const staffUrl = `${base}/client.html?company=${encodeURIComponent(t.company_id)}&api=${apiP}`;
      const sheetUrl = `https://docs.google.com/spreadsheets/d/${t.buyer_sheet_id}/edit`;
      const active = t.status === "ACTIVE";
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><strong>${t.company_id}</strong><div class="small muted">${t.plan_notes || ""}</div></td>
        <td><strong>${t.company_name}</strong><div class="small muted">${t.admin_name || "-"}</div></td>
        <td><code>${t.admin_pin}</code></td>
        <td><span class="pill ${active ? "green" : "red"}">${t.status}</span></td>
        <td>${t.max_staff} staff &bull; ${t.geofence_m}m</td>
        <td style="display:flex; gap:5px; flex-wrap:wrap;">
          <button class="btn-sm primary" data-copy="${adminUrl}">Admin Link</button>
          <button class="btn-sm orange" data-copy="${staffUrl}">Staff Link</button>
          <a class="btn-sm green" href="${sheetUrl}" target="_blank" rel="noopener">Sheet &#8599;</a>
          <button class="btn-sm ${active ? "danger" : "green"}" data-tog="${t.company_id}" data-next="${active ? "SUSPENDED" : "ACTIVE"}">${active ? "Suspend" : "Activate"}</button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll("[data-copy]").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(b.getAttribute("data-copy"));
          const old = b.textContent;
          b.textContent = "Copied!";
          setTimeout(() => { b.textContent = old; }, 1400);
        } catch (_) {
          prompt("Copy link:", b.getAttribute("data-copy"));
        }
      });
    });

    tbody.querySelectorAll("[data-tog]").forEach((b) => {
      b.addEventListener("click", async () => {
        const cid = b.getAttribute("data-tog");
        const next = b.getAttribute("data-next");
        if (!confirm(`Change ${cid} to ${next}?`)) return;
        await apiCall({ action: "super_toggle_status", super_key: superKey, company_id: cid, status: next });
        loadTenants();
      });
    });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" style="color:#fca5a5;">${e.message}</td></tr>`;
  }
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
  } catch (e) {
    showMsg("saLoginErr", "error", e.message);
  }
}

document.getElementById("saLoginBtn").addEventListener("click", () => {
  const k = document.getElementById("saKeyInput").value.trim();
  if (k) unlock(k);
});
document.getElementById("saLogoutBtn").addEventListener("click", () => {
  sessionStorage.removeItem("attpro_sa_key");
  location.reload();
});
document.getElementById("saRefreshBtn").addEventListener("click", loadTenants);

document.getElementById("saSaveTenantBtn").addEventListener("click", async () => {
  showMsg("saActionMsg", "info", "Linking Buyer Google Sheet...");
  try {
    const res = await apiCall({
      action: "super_upsert_tenant",
      super_key: superKey,
      company_id: document.getElementById("tCompanyId").value.trim(),
      company_name: document.getElementById("tCompanyName").value.trim(),
      admin_name: document.getElementById("tAdminName").value.trim(),
      admin_pin: document.getElementById("tAdminPin").value.trim(),
      max_staff: Number(document.getElementById("tMaxStaff").value) || 50,
      geofence_m: Number(document.getElementById("tGeofenceM").value) || 40,
      buyer_sheet_id: document.getElementById("tBuyerSheet").value.trim(),
      plan_notes: document.getElementById("tPlanNotes").value.trim()
    });
    showMsg("saActionMsg", "success", `${res.message} (${res.buyer_sheet_title})`);
    loadTenants();
  } catch (e) {
    showMsg("saActionMsg", "error", e.message);
  }
});

if (superKey) unlock(superKey);
