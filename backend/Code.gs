/**
 * ============================================================================
 * ATTANDANCE PRO - SHIVTRIX ENTERPRISES (B2B SaaS Server Engine v5.0)
 * ============================================================================
 * Multi-Tenant Architecture:
 *  - Master Registry Sheet (yours) tracks all B2B Buyer Companies.
 *  - Each Buyer Company has their OWN Google Sheet (Attendance_Logs, Staff_Directory, Checkpoints).
 *  - Computes live Workforce Analytics (Attendance Rate, Absenteeism Rate,
 *    7-Day Trend, Checkpoint Coverage, Staff Hours Worked & Compliance Score).
 *
 * SETUP (2 MINUTES):
 *  1. Open your Master Google Sheet > Extensions > Apps Script.
 *  2. Paste this file, optionally change SUPER_ADMIN_KEY, and Save.
 *  3. Run "initMasterSaaS" once from the toolbar to authorize Sheet + Drive.
 *  4. Deploy > New Deployment > Web App (Execute as: Me, Access: Anyone).
 *  5. Paste the /exec URL into site/config.js (MASTER_API_URL).
 */

const MASTER_REGISTRY_SHEET_ID = "13vREoYjQRxlUJZq68KsxkVY2-XfiO0c4FLXOEz58D6g";
const SUPER_ADMIN_KEY = "SHIVTRIX2026";

const TENANTS_TAB = "SaaS_Tenants";
const LOGS_TAB = "Attendance_Logs";
const STAFF_TAB = "Staff_Directory";
const CHECKPOINTS_TAB = "Checkpoints";
const ROOT_DRIVE_FOLDER = "AttandancePro_Shivtrix_Selfies";

const CLOCK_AHEAD_TAMPER_MINUTES = 2;
const OFFLINE_DELAY_THRESHOLD_MIN = 5;

function initMasterSaaS() {
  const tab = getTenantsSheet_();
  const rootFolder = getOrCreateFolder_(null, ROOT_DRIVE_FOLDER);
  Logger.log(
    "Attandance Pro Ready | Registry: " + tab.getParent().getName() +
    " | Tab: " + tab.getName() +
    " | Drive: " + rootFolder.getName()
  );
}

function doGet() {
  return jsonOut_({
    status: "ok",
    service: "Attandance Pro - Shivtrix Enterprises (v5.0)",
    server_ist: formatIST_(new Date())
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return jsonOut_({ status: "error", message: "Server busy. Retry in a moment." });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ status: "error", message: "Empty request body." });
    }
    const req = JSON.parse(e.postData.contents);
    const action = String(req.action || "").trim();

    switch (action) {
      case "super_list_tenants":      return handleSuperListTenants_(req);
      case "super_upsert_tenant":     return handleSuperUpsertTenant_(req);
      case "super_toggle_status":     return handleSuperToggleStatus_(req);

      case "admin_login":             return handleAdminLogin_(req);
      case "admin_get_dashboard":     return handleAdminGetDashboard_(req);
      case "admin_upsert_staff":      return handleAdminUpsertStaff_(req);
      case "admin_toggle_staff":      return handleAdminToggleStaff_(req);
      case "admin_upsert_checkpoint": return handleAdminUpsertCheckpoint_(req);
      case "admin_delete_checkpoint": return handleAdminDeleteCheckpoint_(req);

      case "client_auth":             return handleClientAuth_(req);
      case "client_punch":            return handleClientPunch_(req);
      case "client_my_logs":          return handleClientMyLogs_(req);

      default:
        return jsonOut_({ status: "error", message: "Unknown action: " + action });
    }
  } catch (err) {
    return jsonOut_({ status: "error", message: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

// ==========================================
// SUPER ADMIN (SHIVTRIX) HANDLERS
// ==========================================
function verifySuperKey_(req) {
  if (!req.super_key || String(req.super_key).trim() !== SUPER_ADMIN_KEY) {
    throw new Error("Invalid Super Admin Key.");
  }
}

function handleSuperListTenants_(req) {
  verifySuperKey_(req);
  return jsonOut_({ status: "ok", tenants: getAllTenants_() });
}

function handleSuperUpsertTenant_(req) {
  verifySuperKey_(req);
  const companyId = normalizeId_(req.company_id);
  const companyName = String(req.company_name || "").trim();
  const adminName = String(req.admin_name || "").trim();
  const adminPin = String(req.admin_pin || "1234").trim();
  const buyerSheetId = extractSheetId_(String(req.buyer_sheet_id || "").trim());
  const status = String(req.status || "ACTIVE").toUpperCase();
  const maxStaff = Number(req.max_staff) || 50;
  const geofenceM = Number(req.geofence_m) || 40;
  const planNotes = String(req.plan_notes || "Standard AMC").trim();

  if (!companyId || !companyName || !buyerSheetId) {
    return jsonOut_({ status: "error", message: "Company ID, Name, and Buyer Google Sheet URL/ID are required." });
  }

  let buyerSs;
  try {
    buyerSs = SpreadsheetApp.openById(buyerSheetId);
    ensureBuyerWorkbookSchema_(buyerSs, companyId, companyName);
  } catch (sheetErr) {
    return jsonOut_({
      status: "error",
      message: "Cannot open Buyer Sheet. Ensure the buyer shared it with your Google account as Editor. (" + sheetErr.message + ")"
    });
  }

  const sheet = getTenantsSheet_();
  const lastRow = sheet.getLastRow();
  let foundRow = -1;
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    const idx = ids.indexOf(companyId);
    if (idx !== -1) foundRow = idx + 2;
  }

  const rowData = [
    companyId, companyName, adminName, adminPin, buyerSheetId,
    status, maxStaff, geofenceM, planNotes, formatIST_(new Date())
  ];

  if (foundRow > 0) {
    sheet.getRange(foundRow, 1, 1, rowData.length).setValues([rowData]);
  } else {
    sheet.appendRow(rowData);
  }

  return jsonOut_({
    status: "ok",
    message: "Business '" + companyName + "' (" + companyId + ") linked & initialized.",
    buyer_sheet_title: buyerSs.getName(),
    company_id: companyId
  });
}

function handleSuperToggleStatus_(req) {
  verifySuperKey_(req);
  const companyId = normalizeId_(req.company_id);
  const newStatus = String(req.status || "SUSPENDED").toUpperCase();
  const sheet = getTenantsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    const idx = ids.indexOf(companyId);
    if (idx !== -1) {
      sheet.getRange(idx + 2, 6).setValue(newStatus);
      return jsonOut_({ status: "ok", company_id: companyId, new_status: newStatus });
    }
  }
  return jsonOut_({ status: "error", message: "Company ID not found." });
}

// ==========================================
// BUSINESS ADMIN (BUYER) HANDLERS + ANALYTICS
// ==========================================
function authenticateAdmin_(req) {
  const companyId = normalizeId_(req.company_id);
  const adminPin = String(req.admin_pin || "").trim();
  const tenant = findTenant_(companyId);
  if (!tenant) throw new Error("Company ID '" + companyId + "' not found.");
  if (tenant.status !== "ACTIVE") throw new Error("Account is " + tenant.status + ". Contact Shivtrix Helpdesk.");
  if (String(tenant.admin_pin) !== adminPin) throw new Error("Incorrect Admin PIN.");
  return tenant;
}

function handleAdminLogin_(req) {
  const tenant = authenticateAdmin_(req);
  return jsonOut_({
    status: "ok",
    tenant: {
      company_id: tenant.company_id,
      company_name: tenant.company_name,
      admin_name: tenant.admin_name,
      buyer_sheet_url: "https://docs.google.com/spreadsheets/d/" + tenant.buyer_sheet_id + "/edit",
      max_staff: tenant.max_staff,
      geofence_m: tenant.geofence_m
    }
  });
}

function handleAdminGetDashboard_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);

  const staff = readStaffList_(ss);
  const checkpoints = readCheckpointsList_(ss);
  const logs = readRecentLogs_(ss, 500);

  const now = new Date();
  const todayStr = Utilities.formatDate(now, "Asia/Kolkata", "dd/MM/yyyy");
  const activeStaff = staff.filter(function(s) { return s.status === "ACTIVE"; });
  const todayLogs = logs.filter(function(r) { return String(r.server_sync_ist || "").indexOf(todayStr) === 0; });

  const latestToday = {};
  todayLogs.forEach(function(r) { latestToday[r.staff_id] = r; });

  let onDutyCount = 0;
  Object.keys(latestToday).forEach(function(sid) {
    const pt = String(latestToday[sid].punch_type || "").toUpperCase();
    if (pt === "CHECK_IN" || pt === "PATROL") onDutyCount++;
  });

  const presentTodayCount = Object.keys(latestToday).length;
  const activeCount = activeStaff.length;
  const attendanceRate = activeCount > 0 ? Math.round((presentTodayCount / activeCount) * 100) : 0;
  const absenteeismRate = activeCount > 0 ? Math.max(0, 100 - attendanceRate) : 0;

  const totalLogs = logs.length;
  const blinkOkCount = logs.filter(function(r) { return r.liveness_status === "BLINK_VERIFIED"; }).length;
  const livenessRate = totalLogs > 0 ? Math.round((blinkOkCount / totalLogs) * 100) : 100;
  const flaggedToday = todayLogs.filter(function(r) {
    return String(r.liveness_status).indexOf("FALLBACK") !== -1 ||
           String(r.clock_audit_flag).indexOf("TAMPER") !== -1;
  }).length;

  // 7-Day Attendance & Patrol Trend
  const trend7d = [];
  for (var d = 6; d >= 0; d--) {
    var dt = new Date(now.getTime() - d * 86400000);
    var dKey = Utilities.formatDate(dt, "Asia/Kolkata", "dd/MM/yyyy");
    var label = Utilities.formatDate(dt, "Asia/Kolkata", "dd MMM");
    var dayRows = logs.filter(function(r) { return String(r.server_sync_ist || "").indexOf(dKey) === 0; });
    var uniqueStaff = {};
    dayRows.forEach(function(r) { uniqueStaff[r.staff_id] = true; });
    trend7d.push({
      label: label,
      date: dKey,
      punches: dayRows.length,
      present_staff: Object.keys(uniqueStaff).length
    });
  }

  // Checkpoint Coverage
  const cpCounts = {};
  checkpoints.forEach(function(c) { cpCounts[c.checkpoint_id] = { id: c.checkpoint_id, name: c.checkpoint_name, count: 0 }; });
  logs.forEach(function(r) {
    if (!cpCounts[r.checkpoint_id]) {
      cpCounts[r.checkpoint_id] = { id: r.checkpoint_id, name: r.checkpoint_name || r.checkpoint_id, count: 0 };
    }
    cpCounts[r.checkpoint_id].count++;
  });
  const checkpointCoverage = Object.keys(cpCounts).map(function(k) { return cpCounts[k]; })
    .sort(function(a, b) { return b.count - a.count; });

  // Per-Staff Hours, Patrols & Compliance Summary
  const staffSummary = activeStaff.map(function(s) {
    const sLogs = logs.filter(function(r) { return r.staff_id === s.staff_id; });
    const daysSet = {};
    let patrolCount = 0;
    let verifiedCount = 0;
    let totalMs = 0;
    let openCheckInMs = null;

    sLogs.forEach(function(r) {
      var dayPart = String(r.server_sync_ist || "").split(",")[0];
      if (dayPart) daysSet[dayPart] = true;
      if (r.punch_type === "PATROL") patrolCount++;
      if (r.liveness_status === "BLINK_VERIFIED") verifiedCount++;

      var ts = parseISTToMs_(r.server_sync_ist);
      if (ts) {
        if (r.punch_type === "CHECK_IN") {
          openCheckInMs = ts;
        } else if (r.punch_type === "CHECK_OUT" && openCheckInMs && ts > openCheckInMs) {
          var diff = ts - openCheckInMs;
          if (diff < 24 * 3600000) totalMs += diff;
          openCheckInMs = null;
        }
      }
    });

    const todayRec = latestToday[s.staff_id];
    let liveStatus = "ABSENT";
    if (todayRec) {
      liveStatus = (todayRec.punch_type === "CHECK_OUT") ? "OFF_DUTY" : "ON_DUTY";
    }

    return {
      staff_id: s.staff_id,
      full_name: s.full_name,
      role: s.role,
      live_status: liveStatus,
      days_present: Object.keys(daysSet).length,
      hours_worked: Number((totalMs / 3600000).toFixed(1)),
      patrol_scans: patrolCount,
      total_punches: sLogs.length,
      compliance_pct: sLogs.length > 0 ? Math.round((verifiedCount / sLogs.length) * 100) : 100,
      last_seen: sLogs.length > 0 ? sLogs[sLogs.length - 1].server_sync_ist : "Never"
    };
  });

  return jsonOut_({
    status: "ok",
    server_ist: formatIST_(now),
    tenant: {
      company_id: tenant.company_id,
      company_name: tenant.company_name,
      admin_name: tenant.admin_name,
      buyer_sheet_url: "https://docs.google.com/spreadsheets/d/" + tenant.buyer_sheet_id + "/edit",
      geofence_m: tenant.geofence_m,
      max_staff: tenant.max_staff
    },
    kpis: {
      on_duty_now: onDutyCount,
      present_today: presentTodayCount,
      active_staff: activeCount,
      attendance_rate: attendanceRate,
      absenteeism_rate: absenteeismRate,
      today_punches: todayLogs.length,
      liveness_rate: livenessRate,
      flagged_today: flaggedToday,
      total_checkpoints: checkpoints.length
    },
    analytics: {
      trend_7d: trend7d,
      checkpoint_coverage: checkpointCoverage,
      staff_summary: staffSummary
    },
    staff: staff,
    checkpoints: checkpoints,
    logs: logs.reverse().slice(0, 250)
  });
}

function handleAdminUpsertStaff_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  const sheet = ss.getSheetByName(STAFF_TAB);

  const staffId = normalizeId_(req.staff_id);
  const fullName = String(req.full_name || "").trim();
  const role = String(req.role || "Field Staff").trim();
  const phone = String(req.phone || "").trim();
  const email = String(req.email || "").trim().toLowerCase();
  const status = String(req.status || "ACTIVE").toUpperCase();

  if (!staffId || !fullName) {
    return jsonOut_({ status: "error", message: "Unique Staff ID and Full Name are required." });
  }

  const lastRow = sheet.getLastRow();
  let foundRow = -1;
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    const idx = ids.indexOf(staffId);
    if (idx !== -1) foundRow = idx + 2;
  }

  if (foundRow === -1 && (lastRow - 1) >= tenant.max_staff) {
    return jsonOut_({ status: "error", message: "Plan limit reached (" + tenant.max_staff + " staff). Contact Shivtrix to upgrade." });
  }

  const rowData = [staffId, fullName, role, phone, email, status, formatIST_(new Date())];
  if (foundRow > 0) sheet.getRange(foundRow, 1, 1, rowData.length).setValues([rowData]);
  else sheet.appendRow(rowData);

  return jsonOut_({ status: "ok", staff_id: staffId });
}

function handleAdminToggleStaff_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  const sheet = ss.getSheetByName(STAFF_TAB);
  const staffId = normalizeId_(req.staff_id);
  const newStatus = String(req.status || "INACTIVE").toUpperCase();

  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    const idx = ids.indexOf(staffId);
    if (idx !== -1) {
      sheet.getRange(idx + 2, 6).setValue(newStatus);
      return jsonOut_({ status: "ok", staff_id: staffId, new_status: newStatus });
    }
  }
  return jsonOut_({ status: "error", message: "Staff ID not found." });
}

function handleAdminUpsertCheckpoint_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  const sheet = ss.getSheetByName(CHECKPOINTS_TAB);

  const cpId = normalizeId_(req.checkpoint_id);
  const cpName = String(req.checkpoint_name || "").trim();
  const lat = Number(req.lat);
  const lng = Number(req.lng);
  const radiusM = Number(req.radius_m) || tenant.geofence_m || 40;

  if (!cpId || !cpName || isNaN(lat) || isNaN(lng)) {
    return jsonOut_({ status: "error", message: "Checkpoint ID, Site Name, Latitude, and Longitude are required." });
  }

  const lastRow = sheet.getLastRow();
  let foundRow = -1;
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    const idx = ids.indexOf(cpId);
    if (idx !== -1) foundRow = idx + 2;
  }

  const rowData = [cpId, cpName, lat, lng, radiusM, "ACTIVE"];
  if (foundRow > 0) sheet.getRange(foundRow, 1, 1, rowData.length).setValues([rowData]);
  else sheet.appendRow(rowData);

  return jsonOut_({ status: "ok", checkpoint_id: cpId });
}

function handleAdminDeleteCheckpoint_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  const sheet = ss.getSheetByName(CHECKPOINTS_TAB);
  const cpId = normalizeId_(req.checkpoint_id);

  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    const idx = ids.indexOf(cpId);
    if (idx !== -1) {
      sheet.deleteRow(idx + 2);
      return jsonOut_({ status: "ok", deleted: cpId });
    }
  }
  return jsonOut_({ status: "error", message: "Checkpoint not found." });
}

// ==========================================
// CLIENT / FIELD STAFF APP HANDLERS
// ==========================================
function handleClientAuth_(req) {
  const companyId = normalizeId_(req.company_id);
  const staffId = normalizeId_(req.staff_id);
  const tenant = findTenant_(companyId);

  if (!tenant) return jsonOut_({ status: "error", message: "Company ID '" + companyId + "' not found." });
  if (tenant.status !== "ACTIVE") return jsonOut_({ status: "error", message: "Company account paused. Contact Admin." });

  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);

  const staff = readStaffList_(ss).find(function(s) { return s.staff_id === staffId; });
  if (!staff) return jsonOut_({ status: "error", message: "Staff ID '" + staffId + "' not registered." });
  if (staff.status !== "ACTIVE") return jsonOut_({ status: "error", message: "Staff ID '" + staffId + "' is inactive." });

  const cpMap = {};
  readCheckpointsList_(ss).forEach(function(cp) {
    cpMap[cp.checkpoint_id] = {
      name: cp.checkpoint_name,
      lat: cp.lat,
      lng: cp.lng,
      radius_m: cp.radius_m || tenant.geofence_m || 40
    };
  });

  return jsonOut_({
    status: "ok",
    company: { company_id: tenant.company_id, company_name: tenant.company_name, geofence_m: tenant.geofence_m },
    staff: staff,
    checkpoints: cpMap
  });
}

function handleClientPunch_(req) {
  const companyId = normalizeId_(req.company_id);
  const staffId = normalizeId_(req.staff_id);
  const tenant = findTenant_(companyId);
  if (!tenant || tenant.status !== "ACTIVE") {
    return jsonOut_({ status: "error", message: "Company inactive or not found." });
  }

  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);
  const sheet = ss.getSheetByName(LOGS_TAB);

  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const existingIds = sheet.getRange(2, 3, lastRow - 1, 1).getValues().flat();
    if (existingIds.indexOf(req.record_id) !== -1) {
      return jsonOut_({ status: "ok", duplicate: true, record_id: req.record_id });
    }
  }

  const rootFolder = getOrCreateFolder_(null, ROOT_DRIVE_FOLDER);
  const companyFolder = getOrCreateFolder_(rootFolder, "Company_" + companyId);
  const fileName = req.record_id + "_" + staffId + "_" + req.checkpoint_id + ".jpg";
  const selfieUrl = saveBase64Image_(companyFolder, req.selfie_base64, fileName);

  const now = new Date();
  const serverIst = formatIST_(now);
  const auditFlag = computeClockAuditFlag_(now.getTime(), req.device_epoch_ms);

  sheet.appendRow([
    serverIst, req.device_ist_time || "", req.record_id, companyId,
    staffId, req.staff_name || "", req.punch_type || "PATROL",
    req.checkpoint_id, req.checkpoint_name || "",
    req.lat, req.lng, req.distance_m, req.gps_accuracy_m,
    req.liveness_status || "UNKNOWN", selfieUrl, auditFlag
  ]);

  return jsonOut_({ status: "ok", record_id: req.record_id, server_ist: serverIst, audit_flag: auditFlag });
}

function handleClientMyLogs_(req) {
  const companyId = normalizeId_(req.company_id);
  const staffId = normalizeId_(req.staff_id);
  const tenant = findTenant_(companyId);
  if (!tenant) return jsonOut_({ status: "error", message: "Company not found." });

  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  const mine = readRecentLogs_(ss, 250).filter(function(r) { return r.staff_id === staffId; }).slice(-15).reverse();
  return jsonOut_({ status: "ok", logs: mine });
}

// ==========================================
// HELPERS & SHEET SCHEMA
// ==========================================
function getTenantsSheet_() {
  const ss = MASTER_REGISTRY_SHEET_ID
    ? SpreadsheetApp.openById(MASTER_REGISTRY_SHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(TENANTS_TAB);
  if (!sheet) {
    sheet = ss.insertSheet(TENANTS_TAB);
    const h = ["Company_ID","Company_Name","Admin_Name","Admin_PIN","Buyer_Sheet_ID","Status","Max_Staff","Geofence_M","Plan_Notes","Updated_IST"];
    sheet.appendRow(h);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, h.length).setBackground("#070b14").setFontColor("#ffffff").setFontWeight("bold");
  }
  return sheet;
}

function getAllTenants_() {
  const sheet = getTenantsSheet_();
  if (sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 10).getValues()
    .filter(function(r) { return r[0]; })
    .map(function(r) {
      return {
        company_id: String(r[0]), company_name: String(r[1]), admin_name: String(r[2]),
        admin_pin: String(r[3]), buyer_sheet_id: String(r[4]), status: String(r[5] || "ACTIVE"),
        max_staff: Number(r[6]) || 50, geofence_m: Number(r[7]) || 40,
        plan_notes: String(r[8] || ""), updated_ist: String(r[9] || "")
      };
    });
}

function findTenant_(cid) {
  return getAllTenants_().find(function(t) { return t.company_id === cid; }) || null;
}

function ensureBuyerWorkbookSchema_(ss, companyId, companyName) {
  let logs = ss.getSheetByName(LOGS_TAB);
  if (!logs) {
    logs = ss.insertSheet(LOGS_TAB);
    const h = ["Server_Sync_IST","Device_Captured_IST","Record_ID","Company_ID","Staff_ID","Staff_Name","Punch_Type","Checkpoint_ID","Checkpoint_Name","Latitude","Longitude","Distance_Meters","GPS_Accuracy_Meters","Liveness_Status","Selfie_Drive_Link","Clock_Audit_Flag"];
    logs.appendRow(h);
    logs.setFrozenRows(1);
    logs.getRange(1, 1, 1, h.length).setBackground("#070b14").setFontColor("#ffffff").setFontWeight("bold");
    const rules = logs.getConditionalFormatRules();
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextContains("LOW_LIGHT_FALLBACK").setBackground("#fef3c7").setFontColor("#92400e").setRanges([logs.getRange("N2:N10000")]).build());
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextContains("CLOCK_TAMPER").setBackground("#fee2e2").setFontColor("#991b1b").setRanges([logs.getRange("P2:P10000")]).build());
    logs.setConditionalFormatRules(rules);
  }

  let staff = ss.getSheetByName(STAFF_TAB);
  if (!staff) {
    staff = ss.insertSheet(STAFF_TAB);
    const sh = ["Staff_ID","Full_Name","Role","Phone","Email","Status","Updated_IST"];
    staff.appendRow(sh);
    staff.setFrozenRows(1);
    staff.getRange(1, 1, 1, sh.length).setBackground("#0f172a").setFontColor("#ffffff").setFontWeight("bold");
    staff.appendRow(["EMP-101", "Demo Staff", "Field Officer", "", "", "ACTIVE", formatIST_(new Date())]);
  }

  let cps = ss.getSheetByName(CHECKPOINTS_TAB);
  if (!cps) {
    cps = ss.insertSheet(CHECKPOINTS_TAB);
    const ch = ["Checkpoint_ID","Checkpoint_Name","Latitude","Longitude","Radius_M","Status"];
    cps.appendRow(ch);
    cps.setFrozenRows(1);
    cps.getRange(1, 1, 1, ch.length).setBackground("#0f172a").setFontColor("#ffffff").setFontWeight("bold");
    cps.appendRow(["GATE_01", companyName + " - Main Gate", 23.6889, 86.9661, 40, "ACTIVE"]);
  }
}

function readStaffList_(ss) {
  const s = ss.getSheetByName(STAFF_TAB);
  if (!s || s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 7).getValues()
    .filter(function(r) { return r[0]; })
    .map(function(r) {
      return { staff_id: String(r[0]), full_name: String(r[1]), role: String(r[2]), phone: String(r[3]), email: String(r[4]), status: String(r[5] || "ACTIVE"), updated_ist: String(r[6] || "") };
    });
}

function readCheckpointsList_(ss) {
  const s = ss.getSheetByName(CHECKPOINTS_TAB);
  if (!s || s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 6).getValues()
    .filter(function(r) { return r[0]; })
    .map(function(r) {
      return { checkpoint_id: String(r[0]), checkpoint_name: String(r[1]), lat: Number(r[2]), lng: Number(r[3]), radius_m: Number(r[4]) || 40, status: String(r[5] || "ACTIVE") };
    });
}

function readRecentLogs_(ss, limit) {
  const s = ss.getSheetByName(LOGS_TAB);
  if (!s || s.getLastRow() < 2) return [];
  const start = Math.max(2, s.getLastRow() - limit + 1);
  const count = s.getLastRow() - start + 1;
  return s.getRange(start, 1, count, 16).getValues()
    .filter(function(r) { return r[2]; })
    .map(function(r) {
      return {
        server_sync_ist: String(r[0]), device_ist_time: String(r[1]), record_id: String(r[2]),
        company_id: String(r[3]), staff_id: String(r[4]), staff_name: String(r[5]),
        punch_type: String(r[6]), checkpoint_id: String(r[7]), checkpoint_name: String(r[8]),
        lat: Number(r[9]), lng: Number(r[10]), distance_m: Number(r[11]),
        gps_accuracy_m: Number(r[12]), liveness_status: String(r[13]),
        selfie_url: String(r[14]), clock_audit_flag: String(r[15])
      };
    });
}

function parseISTToMs_(str) {
  if (!str) return null;
  const m = String(str).match(/(\d{2})\/(\d{2})\/(\d{4}),?\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
}

function computeClockAuditFlag_(serverMs, devMs) {
  if (!devMs || isNaN(Number(devMs))) return "UNVERIFIED_EPOCH";
  const diffMin = Math.round((Number(devMs) - serverMs) / 60000);
  if (diffMin > CLOCK_AHEAD_TAMPER_MINUTES) return "CLOCK_TAMPER_AHEAD (+" + diffMin + "m)";
  if (diffMin < -OFFLINE_DELAY_THRESHOLD_MIN) return "OFFLINE_DELAY_SYNC (" + Math.abs(diffMin) + "m)";
  return "VERIFIED";
}

function extractSheetId_(input) {
  const m = String(input || "").match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : String(input || "").trim();
}

function normalizeId_(v) {
  return String(v || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "_");
}

function formatIST_(d) {
  return Utilities.formatDate(d, "Asia/Kolkata", "dd/MM/yyyy, HH:mm:ss");
}

function getOrCreateFolder_(parent, name) {
  const it = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent ? parent.createFolder(name) : DriveApp.createFolder(name);
}

function saveBase64Image_(folder, b64, name) {
  if (!b64 || typeof b64 !== "string") return "NO_IMAGE";
  const parts = b64.split(",");
  if (parts.length < 2) return "INVALID_IMAGE";
  const mt = parts[0].match(/data:(.*?);base64/);
  const blob = Utilities.newBlob(Utilities.base64Decode(parts[1]), mt ? mt[1] : "image/jpeg", name);
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
