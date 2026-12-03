/**
 * ============================================================================
 * ATTANDANCE PRO - SHIVTRIX ENTERPRISES (v7.0 Practical Workforce Engine)
 * ============================================================================
 * Practical Attendance State Machine ("No More Infinite Attendance"):
 *  - Enforces strict daily shift state per staff member:
 *      * OFF_DUTY  -> Can ONLY perform CHECK_IN (prevents duplicate check-ins).
 *      * ON_DUTY   -> Can perform PATROL or CHECK_OUT (cannot check in twice).
 *      * COMPLETED -> Already checked out today (prevents duplicate punches).
 *      * ON_LEAVE  -> Approved leave for today (blocks accidental check-in).
 *  - Auto-closes forgotten shifts after 14 hours as AUTO_CLOSED_SHIFT so a
 *    missed evening punch never leaves someone "On-Duty" forever.
 *  - Computes Working Hours, Outside/Break Hours, Top Workers Leaderboard,
 *    Leave Manager, Live Footage Gallery, and In-App Alerts/Notifications.
 */

const MASTER_REGISTRY_SHEET_ID = "13vREoYjQRxlUJZq68KsxkVY2-XfiO0c4FLXOEz58D6g";
const SUPER_ADMIN_KEY = "SHIVTRIX2026";

const TENANTS_TAB = "SaaS_Tenants";
const LOGS_TAB = "Attendance_Logs";
const STAFF_TAB = "Staff_Directory";
const CHECKPOINTS_TAB = "Checkpoints";
const LEAVES_TAB = "Leave_Manager";
const ALERTS_TAB = "Notifications_Log";
const BACKUP_LOG_TAB = "Backup_History";

const ROOT_DRIVE_FOLDER = "AttandancePro_Shivtrix_Selfies";
const ROOT_BACKUP_FOLDER = "AttandancePro_Shivtrix_Backups";

const MAX_SHIFT_HOURS = 14;
const STANDARD_SHIFT_HOURS = 8;
const RETENTION_DAYS = 7;
const CLOCK_AHEAD_TAMPER_MINUTES = 2;
const OFFLINE_DELAY_THRESHOLD_MIN = 5;

function initMasterSaaS() {
  const tab = getTenantsSheet_();
  getOrCreateFolder_(null, ROOT_DRIVE_FOLDER);
  getOrCreateFolder_(null, ROOT_BACKUP_FOLDER);
  Logger.log("Attandance Pro v7.0 Ready | Registry: " + tab.getParent().getName());
}

function installWeeklyBackupTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "scheduledWeeklyBackupAndPrune") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger("scheduledWeeklyBackupAndPrune").timeBased().everyDays(7).create();
}

function scheduledWeeklyBackupAndPrune() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return;
  try {
    getAllTenants_().filter(function(t) { return t.status === "ACTIVE"; }).forEach(function(t) {
      try { runBackupAndPruneForTenant_(t, RETENTION_DAYS); } catch (e) {}
    });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return jsonOut_({
    status: "ok",
    service: "Attandance Pro - Shivtrix Enterprises (v7.0)",
    server_ist: formatIST_(new Date())
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return jsonOut_({ status: "error", message: "Server busy. Please retry." });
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
      case "admin_upsert_leave":      return handleAdminUpsertLeave_(req);
      case "admin_backup_and_prune":  return handleAdminBackupAndPrune_(req);
      case "admin_send_alert":        return handleAdminSendAlert_(req);

      case "client_auth":             return handleClientAuth_(req);
      case "client_punch":            return handleClientPunch_(req);
      case "client_my_logs":          return handleClientMyLogs_(req);
      case "client_request_leave":    return handleClientRequestLeave_(req);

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
// SUPER ADMIN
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
  const maxStaff = Number(req.max_staff) || 200;
  const geofenceM = Number(req.geofence_m) || 40;
  const planNotes = String(req.plan_notes || "Standard Plan").trim();

  if (!companyId || !companyName || !buyerSheetId) {
    return jsonOut_({ status: "error", message: "Company ID, Name, and Buyer Google Sheet URL/ID are required." });
  }

  let buyerSs;
  try {
    buyerSs = SpreadsheetApp.openById(buyerSheetId);
    ensureBuyerWorkbookSchema_(buyerSs, companyId, companyName);
  } catch (err) {
    return jsonOut_({
      status: "error",
      message: "Cannot open Buyer Sheet. Share it with your master Google account as Editor first. (" + err.message + ")"
    });
  }

  const sheet = getTenantsSheet_();
  const lastRow = sheet.getLastRow();
  let foundRow = -1;
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat().map(normalizeId_);
    const idx = ids.indexOf(companyId);
    if (idx !== -1) foundRow = idx + 2;
  }

  const rowData = [companyId, companyName, adminName, adminPin, buyerSheetId, status, maxStaff, geofenceM, planNotes, formatIST_(new Date())];
  if (foundRow > 0) sheet.getRange(foundRow, 1, 1, rowData.length).setValues([rowData]);
  else sheet.appendRow(rowData);

  return jsonOut_({
    status: "ok",
    message: "Business '" + companyName + "' (" + companyId + ") linked & initialized.",
    buyer_sheet_title: buyerSs.getName()
  });
}

function handleSuperToggleStatus_(req) {
  verifySuperKey_(req);
  const companyId = normalizeId_(req.company_id);
  const newStatus = String(req.status || "SUSPENDED").toUpperCase();
  const sheet = getTenantsSheet_();
  if (sheet.getLastRow() > 1) {
    const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getDisplayValues().flat().map(normalizeId_);
    const idx = ids.indexOf(companyId);
    if (idx !== -1) {
      sheet.getRange(idx + 2, 6).setValue(newStatus);
      return jsonOut_({ status: "ok", company_id: companyId, new_status: newStatus });
    }
  }
  return jsonOut_({ status: "error", message: "Company ID not found." });
}

// ==========================================
// PRACTICAL SHIFT STATE ENGINE (NO INFINITE ATTENDANCE)
// ==========================================
function computeStaffShiftState_(staffId, logs, leaves, targetDayKey, nowMs) {
  const sid = normalizeId_(staffId);
  const onLeaveToday = leaves.some(function(lv) {
    return lv.staff_id === sid && lv.status === "APPROVED" &&
           lv.from_date <= targetDayKey && lv.to_date >= targetDayKey;
  });

  const dayLogs = logs.filter(function(r) {
    return r.staff_id === sid && r.ist_day_key === targetDayKey;
  });

  // Sort chronological by epoch_ms
  dayLogs.sort(function(a, b) { return (a.epoch_ms || 0) - (b.epoch_ms || 0); });

  let firstInRec = null;
  let lastOutRec = null;
  let lastRec = dayLogs.length ? dayLogs[dayLogs.length - 1] : null;
  let workingMs = 0;
  let openInMs = null;
  let patrolCount = 0;

  dayLogs.forEach(function(r) {
    if (r.punch_type === "PATROL") patrolCount++;
    if (r.punch_type === "CHECK_IN") {
      if (!firstInRec) firstInRec = r;
      if (openInMs === null) openInMs = r.epoch_ms;
    } else if (r.punch_type === "CHECK_OUT") {
      lastOutRec = r;
      if (openInMs !== null && r.epoch_ms && r.epoch_ms >= openInMs) {
        workingMs += Math.min(MAX_SHIFT_HOURS * 3600000, r.epoch_ms - openInMs);
        openInMs = null;
      }
    }
  });

  let state = "OUTSIDE"; // OUTSIDE (not checked in yet), INSIDE (actively working), COMPLETED (checked out), ON_LEAVE
  let autoClosed = false;

  if (onLeaveToday && dayLogs.length === 0) {
    state = "ON_LEAVE";
  } else if (dayLogs.length > 0) {
    if (openInMs !== null) {
      // Currently inside shift — check if forgotten (> MAX_SHIFT_HOURS)
      const elapsed = nowMs - openInMs;
      if (elapsed > MAX_SHIFT_HOURS * 3600000) {
        state = "COMPLETED";
        autoClosed = true;
        workingMs += MAX_SHIFT_HOURS * 3600000;
      } else {
        state = "INSIDE";
        if (elapsed > 0) workingMs += elapsed;
      }
    } else {
      state = "COMPLETED";
    }
  }

  const workingHours = Number((workingMs / 3600000).toFixed(2));
  let outsideHours = 0;
  if (firstInRec && firstInRec.epoch_ms) {
    const endSpanMs = (state === "INSIDE") ? nowMs : (lastOutRec && lastOutRec.epoch_ms ? lastOutRec.epoch_ms : firstInRec.epoch_ms);
    const totalSpanHrs = Math.max(0, (endSpanMs - firstInRec.epoch_ms) / 3600000);
    outsideHours = Number(Math.max(0, totalSpanHrs - workingHours).toFixed(2));
  }

  let statusLabel = "Not Punched";
  if (state === "ON_LEAVE") statusLabel = "ON LEAVE";
  else if (state === "INSIDE" && firstInRec) statusLabel = "IN " + extractTime12_(firstInRec.server_sync_ist);
  else if (state === "COMPLETED" && lastOutRec) statusLabel = "OUT " + extractTime12_(lastOutRec.server_sync_ist);
  else if (autoClosed && firstInRec) statusLabel = "AUTO-OUT (" + MAX_SHIFT_HOURS + "h cap)";

  return {
    state: state,
    status_label: statusLabel,
    working_hours: workingHours,
    outside_hours: outsideHours,
    patrol_count: patrolCount,
    punch_count: dayLogs.length,
    first_in: firstInRec ? firstInRec.server_sync_ist : "",
    last_out: lastOutRec ? lastOutRec.server_sync_ist : "",
    last_selfie: lastRec ? lastRec.selfie_url : "",
    allowed_actions: getAllowedActionsForState_(state)
  };
}

function getAllowedActionsForState_(state) {
  if (state === "ON_LEAVE") return [];
  if (state === "OUTSIDE") return ["CHECK_IN"];
  if (state === "INSIDE") return ["PATROL", "CHECK_OUT"];
  return []; // COMPLETED for the day
}

function extractTime12_(istStr) {
  const m = String(istStr || "").match(/(\d{1,2}):(\d{2})/);
  if (!m) return "";
  let h = Number(m[1]);
  const min = m[2];
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return h + ":" + min + " " + ap;
}

// ==========================================
// BUSINESS ADMIN DASHBOARD
// ==========================================
function authenticateAdmin_(req) {
  const companyId = normalizeId_(req.company_id);
  const adminPin = String(req.admin_pin || "").trim();
  const tenant = findTenant_(companyId);
  if (!tenant) throw new Error("Company ID '" + companyId + "' not found.");
  if (tenant.status !== "ACTIVE") throw new Error("Account is " + tenant.status + ".");
  if (String(tenant.admin_pin).trim() !== adminPin) throw new Error("Incorrect Admin PIN.");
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
  const logs = readRecentLogs_(ss, 600);
  const leaves = readLeavesList_(ss);
  const alerts = readAlertsList_(ss);
  const backups = readBackupHistory_(ss);

  const now = new Date();
  const nowMs = now.getTime();
  const todayKey = Utilities.formatDate(now, "Asia/Kolkata", "yyyy-MM-dd");
  const selectedDay = String(req.date_key || todayKey).trim();

  const activeStaff = staff.filter(function(s) { return s.status === "ACTIVE"; });
  const totalCount = activeStaff.length;

  let insideCount = 0;
  let outsideCount = 0;
  let onLeaveCount = 0;

  const employeeRows = activeStaff.map(function(s) {
    const st = computeStaffShiftState_(s.staff_id, logs, leaves, selectedDay, nowMs);
    if (st.state === "INSIDE") insideCount++;
    else if (st.state === "ON_LEAVE") onLeaveCount++;
    else outsideCount++; // OUTSIDE or COMPLETED

    return {
      staff_id: s.staff_id,
      full_name: s.full_name,
      role: s.role,
      phone: s.phone,
      email: s.email,
      status: s.status,
      shift_state: st.state,
      status_label: st.status_label,
      working_hours: st.working_hours,
      outside_hours: st.outside_hours,
      patrol_count: st.patrol_count,
      last_selfie: st.last_selfie
    };
  });

  const insidePct = totalCount > 0 ? Math.round((insideCount / totalCount) * 100) : 0;
  const outsidePct = totalCount > 0 ? Math.round((outsideCount / totalCount) * 100) : 0;
  const leavePct = totalCount > 0 ? Math.round((onLeaveCount / totalCount) * 100) : 0;

  // Top Workers sorted by working_hours descending
  const topWorkers = employeeRows
    .filter(function(e) { return e.working_hours > 0; })
    .sort(function(a, b) { return b.working_hours - a.working_hours; })
    .slice(0, 5);

  // Marked calendar days in current month
  const monthPrefix = selectedDay.slice(0, 7);
  const activeDates = {};
  logs.forEach(function(r) {
    if (r.ist_day_key && r.ist_day_key.indexOf(monthPrefix) === 0) {
      activeDates[r.ist_day_key] = (activeDates[r.ist_day_key] || 0) + 1;
    }
  });

  return jsonOut_({
    status: "ok",
    server_ist: formatIST_(now),
    selected_day: selectedDay,
    today_key: todayKey,
    tenant: {
      company_id: tenant.company_id,
      company_name: tenant.company_name,
      admin_name: tenant.admin_name,
      buyer_sheet_url: "https://docs.google.com/spreadsheets/d/" + tenant.buyer_sheet_id + "/edit",
      geofence_m: tenant.geofence_m,
      max_staff: tenant.max_staff
    },
    kpis: {
      total_employees: totalCount,
      employees_inside: insideCount,
      inside_pct: insidePct,
      employees_outside: outsideCount,
      outside_pct: outsidePct,
      employees_on_leave: onLeaveCount,
      leave_pct: leavePct
    },
    employees: employeeRows,
    top_workers: topWorkers,
    active_dates: activeDates,
    leaves: leaves.reverse().slice(0, 40),
    alerts: alerts.reverse().slice(0, 40),
    backups: backups.reverse().slice(0, 20),
    checkpoints: checkpoints,
    logs: logs.reverse().slice(0, 200)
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
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat().map(normalizeId_);
    const idx = ids.indexOf(staffId);
    if (idx !== -1) foundRow = idx + 2;
  }

  if (foundRow === -1 && (lastRow - 1) >= tenant.max_staff) {
    return jsonOut_({ status: "error", message: "Staff cap reached (" + tenant.max_staff + ")." });
  }

  const rowData = [staffId, fullName, role, phone, email, status, formatIST_(new Date())];
  if (foundRow > 0) {
    sheet.getRange(foundRow, 1, 1, rowData.length).setValues([rowData]);
    sheet.getRange(foundRow, 1).setNumberFormat("@");
  } else {
    sheet.appendRow(rowData);
    sheet.getRange(sheet.getLastRow(), 1).setNumberFormat("@");
  }
  return jsonOut_({ status: "ok", staff_id: staffId });
}

function handleAdminToggleStaff_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  const sheet = ss.getSheetByName(STAFF_TAB);
  const staffId = normalizeId_(req.staff_id);
  const newStatus = String(req.status || "INACTIVE").toUpperCase();

  if (sheet.getLastRow() > 1) {
    const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getDisplayValues().flat().map(normalizeId_);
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
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat().map(normalizeId_);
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

  if (sheet.getLastRow() > 1) {
    const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getDisplayValues().flat().map(normalizeId_);
    const idx = ids.indexOf(cpId);
    if (idx !== -1) {
      sheet.deleteRow(idx + 2);
      return jsonOut_({ status: "ok", deleted: cpId });
    }
  }
  return jsonOut_({ status: "error", message: "Checkpoint not found." });
}

function handleAdminUpsertLeave_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);
  const sheet = ss.getSheetByName(LEAVES_TAB);

  const staffId = normalizeId_(req.staff_id);
  const staffList = readStaffList_(ss);
  const stObj = staffList.find(function(s) { return s.staff_id === staffId; });
  if (!stObj) return jsonOut_({ status: "error", message: "Staff ID not found." });

  const leaveId = String(req.leave_id || ("LV-" + Date.now())).trim();
  const fromDate = String(req.from_date || "").trim();
  const toDate = String(req.to_date || fromDate).trim();
  const reason = String(req.reason || "Leave").trim();
  const status = String(req.status || "APPROVED").toUpperCase();

  const lastRow = sheet.getLastRow();
  let foundRow = -1;
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat();
    const idx = ids.indexOf(leaveId);
    if (idx !== -1) foundRow = idx + 2;
  }

  const rowData = [leaveId, staffId, stObj.full_name, fromDate, toDate, reason, status, formatIST_(new Date())];
  if (foundRow > 0) sheet.getRange(foundRow, 1, 1, rowData.length).setValues([rowData]);
  else sheet.appendRow(rowData);

  pushAlert_(ss, "LEAVE_" + status, staffId + " (" + stObj.full_name + ")", "Leave " + status + " for " + fromDate + " to " + toDate + " (" + reason + ")");
  return jsonOut_({ status: "ok", leave_id: leaveId });
}

function handleAdminSendAlert_(req) {
  const tenant = authenticateAdmin_(req);
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);
  const target = normalizeId_(req.target_staff || "ALL");
  const title = String(req.title || "Admin Notice").trim();
  const message = String(req.message || "").trim();
  if (!message) return jsonOut_({ status: "error", message: "Message is required." });

  pushAlert_(ss, "ADMIN_NOTICE", target, title + ": " + message);
  return jsonOut_({ status: "ok" });
}

// ==========================================
// CLIENT APP HANDLERS (STRICT SHIFT LOCK)
// ==========================================
function handleClientAuth_(req) {
  const companyId = normalizeId_(req.company_id);
  const staffId = normalizeId_(req.staff_id);
  const tenant = findTenant_(companyId);

  if (!tenant) return jsonOut_({ status: "error", message: "Company ID '" + companyId + "' not found." });
  if (tenant.status !== "ACTIVE") return jsonOut_({ status: "error", message: "Company account paused." });

  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);

  const staff = readStaffList_(ss).find(function(s) { return s.staff_id === staffId; });
  if (!staff) return jsonOut_({ status: "error", message: "Staff ID '" + staffId + "' not registered." });
  if (staff.status !== "ACTIVE") return jsonOut_({ status: "error", message: "Staff ID '" + staffId + "' is deactivated." });

  const cpMap = {};
  readCheckpointsList_(ss).forEach(function(cp) {
    cpMap[cp.checkpoint_id] = {
      name: cp.checkpoint_name,
      lat: cp.lat,
      lng: cp.lng,
      radius_m: cp.radius_m || tenant.geofence_m || 40
    };
  });

  const now = new Date();
  const todayKey = Utilities.formatDate(now, "Asia/Kolkata", "yyyy-MM-dd");
  const logs = readRecentLogs_(ss, 250);
  const leaves = readLeavesList_(ss);
  const shiftState = computeStaffShiftState_(staffId, logs, leaves, todayKey, now.getTime());

  // Latest unread/recent notifications for this staff or ALL
  const allAlerts = readAlertsList_(ss);
  const myAlerts = allAlerts.filter(function(a) {
    return a.target === "ALL" || a.target.indexOf(staffId) !== -1;
  }).slice(-10).reverse();

  return jsonOut_({
    status: "ok",
    company: { company_id: tenant.company_id, company_name: tenant.company_name, geofence_m: tenant.geofence_m },
    staff: staff,
    checkpoints: cpMap,
    shift_state: shiftState,
    notifications: myAlerts
  });
}

function handleClientPunch_(req) {
  const companyId = normalizeId_(req.company_id);
  const staffId = normalizeId_(req.staff_id);
  const cpId = normalizeId_(req.checkpoint_id);
  const punchType = normalizeId_(req.punch_type || "PATROL");
  const tenant = findTenant_(companyId);
  if (!tenant || tenant.status !== "ACTIVE") {
    return jsonOut_({ status: "error", message: "Company inactive or not found." });
  }

  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);
  const sheet = ss.getSheetByName(LOGS_TAB);

  // Idempotency check for offline retries
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const existingIds = sheet.getRange(2, 3, lastRow - 1, 1).getDisplayValues().flat();
    if (existingIds.indexOf(String(req.record_id)) !== -1) {
      return jsonOut_({ status: "ok", duplicate: true, record_id: req.record_id });
    }
  }

  // Enforce practical shift state lock ("No More Infinite Attendance")
  const now = new Date();
  const todayKey = Utilities.formatDate(now, "Asia/Kolkata", "yyyy-MM-dd");
  const logs = readRecentLogs_(ss, 250);
  const leaves = readLeavesList_(ss);
  const current = computeStaffShiftState_(staffId, logs, leaves, todayKey, now.getTime());

  if (current.allowed_actions.indexOf(punchType) === -1) {
    let reasonMsg = "Action '" + punchType + "' is not allowed right now (Current status: " + current.state + ").";
    if (current.state === "ON_LEAVE") reasonMsg = "You are marked ON LEAVE today. Punching is disabled.";
    else if (current.state === "OUTSIDE") reasonMsg = "You must SHIFT IN first before logging Patrol or Shift Out.";
    else if (current.state === "INSIDE" && punchType === "CHECK_IN") reasonMsg = "You are already SHIFTED IN today (" + current.status_label + ").";
    else if (current.state === "COMPLETED") reasonMsg = "Your shift for today is already COMPLETED (" + current.status_label + ").";
    return jsonOut_({ status: "error", message: reasonMsg, shift_state: current });
  }

  const rootFolder = getOrCreateFolder_(null, ROOT_DRIVE_FOLDER);
  const companyFolder = getOrCreateFolder_(rootFolder, "Company_" + companyId);
  const fileName = req.record_id + "_" + staffId + "_" + cpId + ".jpg";
  const selfieUrl = saveBase64Image_(companyFolder, req.selfie_base64, fileName);

  const serverIst = formatIST_(now);
  const auditFlag = computeClockAuditFlag_(now.getTime(), req.device_epoch_ms);

  sheet.appendRow([
    serverIst, req.device_ist_time || "", req.record_id, companyId,
    staffId, req.staff_name || "", punchType,
    cpId, req.checkpoint_name || "",
    req.lat, req.lng, req.distance_m, req.gps_accuracy_m,
    req.liveness_status || "UNKNOWN", selfieUrl, auditFlag
  ]);

  const newRow = sheet.getLastRow();
  sheet.getRange(newRow, 1, 1, 2).setNumberFormat("@");
  sheet.getRange(newRow, 5).setNumberFormat("@");

  // Push live in-app notification for Admin dashboard
  pushAlert_(
    ss,
    punchType,
    staffId + " (" + (req.staff_name || staffId) + ")",
    punchType + " verified at " + cpId + " (" + req.distance_m + "m) • " + (req.liveness_status || "")
  );

  // Recompute updated shift state after punch
  const updatedLogs = readRecentLogs_(ss, 250);
  const nextState = computeStaffShiftState_(staffId, updatedLogs, leaves, todayKey, now.getTime());

  return jsonOut_({
    status: "ok",
    record_id: req.record_id,
    server_ist: serverIst,
    audit_flag: auditFlag,
    shift_state: nextState
  });
}

function handleClientMyLogs_(req) {
  const companyId = normalizeId_(req.company_id);
  const staffId = normalizeId_(req.staff_id);
  const tenant = findTenant_(companyId);
  if (!tenant) return jsonOut_({ status: "error", message: "Company not found." });

  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  const now = new Date();
  const todayKey = Utilities.formatDate(now, "Asia/Kolkata", "yyyy-MM-dd");
  const logs = readRecentLogs_(ss, 250);
  const leaves = readLeavesList_(ss);
  const shiftState = computeStaffShiftState_(staffId, logs, leaves, todayKey, now.getTime());
  const mine = logs.filter(function(r) { return r.staff_id === staffId; }).slice(-15).reverse();

  return jsonOut_({ status: "ok", logs: mine, shift_state: shiftState });
}

function handleClientRequestLeave_(req) {
  const companyId = normalizeId_(req.company_id);
  const staffId = normalizeId_(req.staff_id);
  const tenant = findTenant_(companyId);
  if (!tenant) return jsonOut_({ status: "error", message: "Company not found." });

  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);
  const stObj = readStaffList_(ss).find(function(s) { return s.staff_id === staffId; });
  if (!stObj) return jsonOut_({ status: "error", message: "Staff ID not found." });

  const leaveId = "LV-" + Date.now();
  const fromDate = String(req.from_date || "").trim();
  const toDate = String(req.to_date || fromDate).trim();
  const reason = String(req.reason || "Personal Leave").trim();
  if (!fromDate) return jsonOut_({ status: "error", message: "Leave date is required." });

  ss.getSheetByName(LEAVES_TAB).appendRow([
    leaveId, staffId, stObj.full_name, fromDate, toDate, reason, "PENDING", formatIST_(new Date())
  ]);
  pushAlert_(ss, "LEAVE_REQUEST", staffId + " (" + stObj.full_name + ")", "Requested leave " + fromDate + " to " + toDate + ": " + reason);
  return jsonOut_({ status: "ok", leave_id: leaveId });
}

// ==========================================
// 7-DAY BACKUP CSV & PRUNE
// ==========================================
function handleAdminBackupAndPrune_(req) {
  const tenant = authenticateAdmin_(req);
  const days = Math.max(1, Number(req.retention_days) || RETENTION_DAYS);
  const result = runBackupAndPruneForTenant_(tenant, days);
  return jsonOut_({
    status: "ok",
    exported_count: result.exported_count,
    deleted_count: result.deleted_count,
    csv_url: result.csv_url,
    message: result.message
  });
}

function runBackupAndPruneForTenant_(tenant, days) {
  const ss = SpreadsheetApp.openById(tenant.buyer_sheet_id);
  ensureBuyerWorkbookSchema_(ss, tenant.company_id, tenant.company_name);
  const sheet = ss.getSheetByName(LOGS_TAB);
  const histSheet = ss.getSheetByName(BACKUP_LOG_TAB);

  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return { exported_count: 0, deleted_count: 0, csv_url: "", message: "No logs to archive." };
  }

  const numRows = lastRow - 1;
  const numCols = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, numCols).getDisplayValues()[0];
  const rawVals = sheet.getRange(2, 1, numRows, numCols).getValues();
  const dispVals = sheet.getRange(2, 1, numRows, numCols).getDisplayValues();
  const cutoffMs = new Date().getTime() - (days * 86400000);

  const expired = [];
  const keep = [];
  for (var i = 0; i < numRows; i++) {
    const ep = parseCellTimestampMs_(rawVals[i][0], dispVals[i][0]) || parseCellTimestampMs_(rawVals[i][1], dispVals[i][1]);
    if (ep && ep < cutoffMs) expired.push(dispVals[i]);
    else keep.push(dispVals[i]);
  }

  if (expired.length === 0) {
    return { exported_count: 0, deleted_count: 0, csv_url: "", message: "No logs older than " + days + " days." };
  }

  const csvLines = [headers.map(csvEscape_).join(",")];
  expired.forEach(function(r) { csvLines.push(r.map(csvEscape_).join(",")); });
  const csvName = tenant.company_id + "_Backup_" + Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd_HH-mm") + ".csv";

  const rootB = getOrCreateFolder_(null, ROOT_BACKUP_FOLDER);
  const compB = getOrCreateFolder_(rootB, "Company_" + tenant.company_id);
  const file = compB.createFile(Utilities.newBlob("\uFEFF" + csvLines.join("\r\n"), "text/csv;charset=utf-8", csvName));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const csvUrl = file.getUrl();
  if (!csvUrl) throw new Error("Backup CSV creation failed; rows preserved.");

  sheet.getRange(2, 1, lastRow - 1, numCols).clearContent();
  if (keep.length > 0) {
    sheet.getRange(2, 1, keep.length, numCols).setValues(keep);
    sheet.getRange(2, 1, keep.length, 2).setNumberFormat("@");
    sheet.getRange(2, 5, keep.length, 1).setNumberFormat("@");
  }

  if (histSheet) {
    histSheet.appendRow([formatIST_(new Date()), tenant.company_id, csvName, expired.length, keep.length, csvUrl]);
  }

  return {
    exported_count: expired.length,
    deleted_count: expired.length,
    csv_url: csvUrl,
    message: "Archived " + expired.length + " rows to CSV (" + csvName + ") & deleted old rows. Kept " + keep.length + " recent rows."
  };
}

// ==========================================
// SHEET SCHEMA & READERS
// ==========================================
function getTenantsSheet_() {
  const ss = MASTER_REGISTRY_SHEET_ID ? SpreadsheetApp.openById(MASTER_REGISTRY_SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(TENANTS_TAB);
  if (!sheet) {
    sheet = ss.insertSheet(TENANTS_TAB);
    const h = ["Company_ID","Company_Name","Admin_Name","Admin_PIN","Buyer_Sheet_ID","Status","Max_Staff","Geofence_M","Plan_Notes","Updated_IST"];
    sheet.appendRow(h);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, h.length).setBackground("#1e2139").setFontColor("#ffffff").setFontWeight("bold");
  }
  return sheet;
}

function getAllTenants_() {
  const s = getTenantsSheet_();
  if (s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 10).getDisplayValues().filter(function(r) { return r[0]; }).map(function(r) {
    return {
      company_id: normalizeId_(r[0]), company_name: String(r[1]).trim(), admin_name: String(r[2]).trim(),
      admin_pin: String(r[3]).trim(), buyer_sheet_id: String(r[4]).trim(), status: String(r[5] || "ACTIVE").trim().toUpperCase(),
      max_staff: Number(r[6]) || 200, geofence_m: Number(r[7]) || 40, plan_notes: String(r[8] || "").trim()
    };
  });
}

function findTenant_(cid) {
  return getAllTenants_().find(function(t) { return t.company_id === cid; }) || null;
}

function ensureBuyerWorkbookSchema_(ss, companyId, companyName) {
  if (!ss.getSheetByName(LOGS_TAB)) {
    const logs = ss.insertSheet(LOGS_TAB);
    const h = ["Server_Sync_IST","Device_Captured_IST","Record_ID","Company_ID","Staff_ID","Staff_Name","Punch_Type","Checkpoint_ID","Checkpoint_Name","Latitude","Longitude","Distance_Meters","GPS_Accuracy_Meters","Liveness_Status","Selfie_Drive_Link","Clock_Audit_Flag"];
    logs.appendRow(h); logs.setFrozenRows(1);
    logs.getRange(1, 1, 1, h.length).setBackground("#1e2139").setFontColor("#ffffff").setFontWeight("bold");
  }
  if (!ss.getSheetByName(STAFF_TAB)) {
    const staff = ss.insertSheet(STAFF_TAB);
    const sh = ["Staff_ID","Full_Name","Role","Phone","Email","Status","Updated_IST"];
    staff.appendRow(sh); staff.setFrozenRows(1);
    staff.getRange(1, 1, 1, sh.length).setBackground("#1e2139").setFontColor("#ffffff").setFontWeight("bold");
    staff.appendRow(["EMP-101", "Demo Staff", "Field Officer", "", "", "ACTIVE", formatIST_(new Date())]);
  }
  if (!ss.getSheetByName(CHECKPOINTS_TAB)) {
    const cps = ss.insertSheet(CHECKPOINTS_TAB);
    const ch = ["Checkpoint_ID","Checkpoint_Name","Latitude","Longitude","Radius_M","Status"];
    cps.appendRow(ch); cps.setFrozenRows(1);
    cps.getRange(1, 1, 1, ch.length).setBackground("#1e2139").setFontColor("#ffffff").setFontWeight("bold");
    cps.appendRow(["GATE_01", companyName + " - Main Gate", 23.6659, 87.1641, 40, "ACTIVE"]);
  }
  if (!ss.getSheetByName(LEAVES_TAB)) {
    const lv = ss.insertSheet(LEAVES_TAB);
    const lh = ["Leave_ID","Staff_ID","Staff_Name","From_Date","To_Date","Reason","Status","Updated_IST"];
    lv.appendRow(lh); lv.setFrozenRows(1);
    lv.getRange(1, 1, 1, lh.length).setBackground("#1e2139").setFontColor("#ffffff").setFontWeight("bold");
  }
  if (!ss.getSheetByName(ALERTS_TAB)) {
    const al = ss.insertSheet(ALERTS_TAB);
    const ah = ["Time_IST","Type","Target","Message"];
    al.appendRow(ah); al.setFrozenRows(1);
    al.getRange(1, 1, 1, ah.length).setBackground("#1e2139").setFontColor("#ffffff").setFontWeight("bold");
  }
  if (!ss.getSheetByName(BACKUP_LOG_TAB)) {
    const bh = ss.insertSheet(BACKUP_LOG_TAB);
    const bhh = ["Backup_IST","Company_ID","CSV_File_Name","Archived_Deleted_Rows","Kept_Rows","Drive_CSV_Link"];
    bh.appendRow(bhh); bh.setFrozenRows(1);
    bh.getRange(1, 1, 1, bhh.length).setBackground("#1e2139").setFontColor("#ffffff").setFontWeight("bold");
  }
}

function pushAlert_(ss, type, target, message) {
  const s = ss.getSheetByName(ALERTS_TAB);
  if (!s) return;
  s.appendRow([formatIST_(new Date()), type, target, message]);
  // Keep latest 100 notifications
  if (s.getLastRow() > 105) {
    s.deleteRows(2, s.getLastRow() - 101);
  }
}

function readAlertsList_(ss) {
  const s = ss.getSheetByName(ALERTS_TAB);
  if (!s || s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 4).getDisplayValues().filter(function(r) { return r[0]; }).map(function(r) {
    return { time_ist: r[0], type: r[1], target: r[2], message: r[3] };
  });
}

function readLeavesList_(ss) {
  const s = ss.getSheetByName(LEAVES_TAB);
  if (!s || s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 8).getDisplayValues().filter(function(r) { return r[0]; }).map(function(r) {
    return {
      leave_id: r[0], staff_id: normalizeId_(r[1]), staff_name: r[2],
      from_date: r[3], to_date: r[4], reason: r[5], status: String(r[6]).toUpperCase(), updated_ist: r[7]
    };
  });
}

function readBackupHistory_(ss) {
  const s = ss.getSheetByName(BACKUP_LOG_TAB);
  if (!s || s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 6).getDisplayValues().filter(function(r) { return r[2]; }).map(function(r) {
    return { backup_ist: r[0], company_id: r[1], csv_name: r[2], deleted_count: Number(r[3]) || 0, kept_count: Number(r[4]) || 0, csv_url: r[5] };
  });
}

function readStaffList_(ss) {
  const s = ss.getSheetByName(STAFF_TAB);
  if (!s || s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 7).getDisplayValues().filter(function(r) { return r[0]; }).map(function(r) {
    return {
      staff_id: normalizeId_(r[0]), full_name: String(r[1]).trim(), role: String(r[2]).trim(),
      phone: String(r[3]).trim(), email: String(r[4]).trim(), status: String(r[5] || "ACTIVE").trim().toUpperCase()
    };
  });
}

function readCheckpointsList_(ss) {
  const s = ss.getSheetByName(CHECKPOINTS_TAB);
  if (!s || s.getLastRow() < 2) return [];
  const raw = s.getRange(2, 1, s.getLastRow() - 1, 6).getValues();
  const disp = s.getRange(2, 1, s.getLastRow() - 1, 6).getDisplayValues();
  const out = [];
  for (var i = 0; i < raw.length; i++) {
    if (!disp[i][0]) continue;
    out.push({ checkpoint_id: normalizeId_(disp[i][0]), checkpoint_name: String(disp[i][1]).trim(), lat: Number(raw[i][2]), lng: Number(raw[i][3]), radius_m: Number(raw[i][4]) || 40 });
  }
  return out;
}

function readRecentLogs_(ss, limit) {
  const s = ss.getSheetByName(LOGS_TAB);
  if (!s || s.getLastRow() < 2) return [];
  const start = Math.max(2, s.getLastRow() - limit + 1);
  const count = s.getLastRow() - start + 1;
  const raw = s.getRange(start, 1, count, 16).getValues();
  const disp = s.getRange(start, 1, count, 16).getDisplayValues();
  const out = [];
  for (var i = 0; i < raw.length; i++) {
    if (!disp[i][2]) continue;
    var ep = parseCellTimestampMs_(raw[i][0], disp[i][0]) || parseCellTimestampMs_(raw[i][1], disp[i][1]);
    var istDisplay = (raw[i][0] instanceof Date) ? formatIST_(raw[i][0]) : String(disp[i][0]).trim();
    var istDayKey = ep ? Utilities.formatDate(new Date(ep), "Asia/Kolkata", "yyyy-MM-dd") : "";
    out.push({
      server_sync_ist: istDisplay, device_ist_time: (raw[i][1] instanceof Date) ? formatIST_(raw[i][1]) : String(disp[i][1]).trim(),
      record_id: String(disp[i][2]).trim(), company_id: normalizeId_(disp[i][3]), staff_id: normalizeId_(disp[i][4]),
      staff_name: String(disp[i][5]).trim(), punch_type: normalizeId_(disp[i][6] || "PATROL"),
      checkpoint_id: normalizeId_(disp[i][7]), checkpoint_name: String(disp[i][8]).trim(),
      lat: Number(raw[i][9]), lng: Number(raw[i][10]), distance_m: Number(raw[i][11]),
      gps_accuracy_m: Number(raw[i][12]), liveness_status: String(disp[i][13]).trim(),
      selfie_url: String(disp[i][14]).trim(), clock_audit_flag: String(disp[i][15]).trim(),
      epoch_ms: ep, ist_day_key: istDayKey
    });
  }
  return out;
}

function parseCellTimestampMs_(rawVal, dispStr) {
  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) return rawVal.getTime();
  const s = String(dispStr || rawVal || "").trim();
  if (!s) return null;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2}):(\d{2})/);
  if (m) {
    var p1 = Number(m[1]), p2 = Number(m[2]), yr = Number(m[3]), hr = Number(m[4]), mn = Number(m[5]), sc = Number(m[6]);
    var day = p2 > 12 ? p2 : p1, mon = p2 > 12 ? p1 : p2;
    var dt = new Date(yr + "-" + pad2_(mon) + "-" + pad2_(day) + "T" + pad2_(hr) + ":" + pad2_(mn) + ":" + pad2_(sc) + "+05:30");
    if (!isNaN(dt.getTime())) return dt.getTime();
  }
  const fb = new Date(s);
  return isNaN(fb.getTime()) ? null : fb.getTime();
}

function pad2_(n) { return n < 10 ? "0" + n : String(n); }
function csvEscape_(v) { return '"' + String(v === undefined || v === null ? "" : v).replace(/"/g, '""') + '"'; }
function computeClockAuditFlag_(sMs, dMs) {
  if (!dMs || isNaN(Number(dMs))) return "UNVERIFIED_EPOCH";
  const diff = Math.round((Number(dMs) - sMs) / 60000);
  if (diff > CLOCK_AHEAD_TAMPER_MINUTES) return "CLOCK_TAMPER_AHEAD (+" + diff + "m)";
  if (diff < -OFFLINE_DELAY_THRESHOLD_MIN) return "OFFLINE_DELAY_SYNC (" + Math.abs(diff) + "m)";
  return "VERIFIED";
}
function extractSheetId_(i) {
  const m = String(i || "").match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : String(i || "").trim();
}
function normalizeId_(v) { return String(v || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "_"); }
function formatIST_(d) { return Utilities.formatDate(d, "Asia/Kolkata", "dd/MM/yyyy, HH:mm:ss"); }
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
  const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(parts[1]), mt ? mt[1] : "image/jpeg", name));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}
function jsonOut_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
