import { createQuickChatController } from "./webrtc-chat.js";
import { APP_CONFIG, apiCall } from "./config.js";
import { createSyncManager } from "./sync-manager.js";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}

const SESS_KEY = "attpro_client_v8";
const DB_NAME = "AttProOfflineDB_v8";
const STORE = "punches";
const BIO_CRED_KEY = "attpro_bio_cred_v1";
const SUP_MODE_KEY = "attpro_supervisor_mode_v1";
const LOC_BYPASS_KEY = "attpro_loc_bypass_v1";

const st = {
  sess: JSON.parse(localStorage.getItem(SESS_KEY) || "null"),
  punch: "CHECK_IN",
  dfPunch: "CHECK_IN",
  verifyMethod: "SIMPLE_BLINK",
  supervisorMode: localStorage.getItem(SUP_MODE_KEY) === "1",
  localLocationBypass: localStorage.getItem(LOC_BYPASS_KEY) === "1",
  esslStage1: null,
  kioskTimer: null,
  cpId: null,
  cp: null,
  gps: null,
  dist: null,
  qr: null,
  qrOn: false,
  qrBusy: false,
  cameras: [],
  camIdx: 0,
  gpsWatch: null,
  gpsTimer: null,
  fl: null,
  stream: null,
  blinks: 0,
  closed: false,
  detecting: false,
  fbTimer: null,
  syncing: false
};

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "record_id" });
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => { try { db.close(); } catch (_) {} dbPromise = null; };
      res(db);
    };
    r.onerror = () => { dbPromise = null; rej(r.error); };
    r.onblocked = () => { dbPromise = null; };
  });
  return dbPromise;
}

async function qPut(item) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(item);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error("Could not save punch on this device (storage full?)."));
  });
}

async function qAll() {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, "readonly");
    const r = tx.objectStore(STORE).getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => rej(r.error);
  });
}

async function qCount() {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, "readonly");
    const r = tx.objectStore(STORE).count();
    r.onsuccess = () => res(r.result || 0);
    r.onerror = () => rej(r.error);
  });
}

async function qDel(id) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}

function escHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "'":"&#39;"}[c]));
}

function getIST() {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
  }).format(new Date());
}

function formatBase60HMS(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(remSec).padStart(2, "0")}s`;
}

function playPunchChime() {
  try {
    if (navigator.vibrate) navigator.vibrate(140);
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
  } catch (_) {}
}

function isAttendanceDoneState(shiftState) {
  if (!shiftState) return false;
  return Boolean(shiftState.attendance_done) || shiftState.state === "COMPLETED" || Number(shiftState.punch_count || 0) >= 2;
}

function isStaffSupervisor() {
  if (!st.sess) return false;
  return Number(st.sess.staff?.is_supervisor) === 1 || String(st.sess.staff?.role || "").toUpperCase().includes("SUPERVISOR");
}

function isLocationOptional() {
  if (!st.sess) return st.localLocationBypass;
  const adminDisabledLock = st.sess.company?.location_lock === false;
  return adminDisabledLock || isStaffSupervisor() || st.localLocationBypass || st.supervisorMode;
}

function renderLoginAttendanceDone(staffName, staffId, shiftState) {
  const box = document.getElementById("loginAttDoneBox");
  if (!box) return;
  if (!isAttendanceDoneState(shiftState)) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  const sec = Number.isFinite(Number(shiftState.working_seconds))
    ? Number(shiftState.working_seconds)
    : Math.round((Number(shiftState.working_hours || 0)) * 3600);
  const punches = Number(shiftState.punch_count || 2);
  box.className = "alert success";
  box.innerHTML = `<strong>Attendance Done</strong> — ${escHtml(staffName || staffId)} (${escHtml(staffId)}) has ${punches} punch(es) today • Total: <strong>${formatBase60HMS(sec)}</strong>`;
  box.classList.remove("hidden");
}

function isNight() {
  const hr = parseInt(new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }).formatToParts(new Date()).find((p) => p.type === "hour")?.value || "12", 10);
  return hr >= APP_CONFIG.AUTO_NIGHT_FLASH_START_HR || hr < APP_CONFIG.AUTO_NIGHT_FLASH_END_HR;
}

function strToBytes(str) {
  return new TextEncoder().encode(str);
}
function b64UrlToBytes(b64u) {
  const b64 = String(b64u || "").replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(b64u || "").length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64Url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function normUserKey(cid, sid) {
  return `${String(cid || "").trim().toUpperCase()}|${String(sid || "").trim().toUpperCase()}`;
}
function getBioMap() {
  try { return JSON.parse(localStorage.getItem(BIO_CRED_KEY) || "{}"); } catch (_) { return {}; }
}
function saveBioCred(cid, sid, credId) {
  if (!cid || !sid || !credId) return;
  const map = getBioMap();
  map[normUserKey(cid, sid)] = credId;
  localStorage.setItem(BIO_CRED_KEY, JSON.stringify(map));
  updateBioBadgeUI();
}
function getExactUserBioCred(cid, sid) {
  if (!cid || !sid) return "";
  const map = getBioMap();
  return String(map[normUserKey(cid, sid)] || "").trim();
}
function updateBioBadgeUI() {
  const el = document.getElementById("bioEnrollStatus");
  if (!el || !st.sess) return;
  const cred = getExactUserBioCred(st.sess.company.company_id, st.sess.staff.staff_id);
  if (cred) {
    el.className = "pill green";
    el.textContent = `Biometric Bound (${st.sess.staff.staff_id})`;
  } else {
    el.className = "pill amber";
    el.textContent = "Biometric Not Enrolled";
  }
}

function applyLocationAndSupervisorUI() {
  const sup = isStaffSupervisor();
  const locOpt = isLocationOptional();

  const supBadge = document.getElementById("supRoleBadge");
  const supPanel = document.getElementById("supervisorPanel");
  if (supBadge) supBadge.classList.toggle("hidden", !sup);
  if (supPanel) supPanel.classList.toggle("hidden", !sup);

  const btn = document.getElementById("supervisorModeBtn");
  const banner = document.getElementById("supervisorBanner");
  if (btn) {
    btn.textContent = st.supervisorMode ? "Table Kiosk: ON" : "Table Kiosk: OFF";
    btn.className = st.supervisorMode ? "btn-sm green" : "btn-sm";
  }
  if (banner) banner.classList.toggle("hidden", !st.supervisorMode);

  const locBtn = document.getElementById("locLockToggleBtn");
  const quickBtn = document.getElementById("quickDirectPunchBtn");
  const skipGpsBtn = document.getElementById("skipGpsBtn");
  if (locBtn) {
    const adminLockedOff = st.sess?.company?.location_lock === false;
    locBtn.textContent = adminLockedOff
      ? "Location Lock: OFF (Admin)"
      : (locOpt ? "Location Lock: OFF (Optional)" : "Location Lock: ON");
    locBtn.className = locOpt ? "btn-sm amber" : "btn-sm green";
  }
  if (quickBtn) quickBtn.classList.toggle("hidden", !locOpt);
  if (skipGpsBtn) skipGpsBtn.classList.toggle("hidden", !locOpt);
}

async function enrollDeviceBiometric() {
  const msgEl = document.getElementById("bioEnrollMsg");
  if (!st.sess) return;
  if (!window.PublicKeyCredential || !navigator.credentials) {
    if (msgEl) msgEl.textContent = "Biometrics/Passkeys not supported on this browser.";
    return;
  }
  if (msgEl) msgEl.textContent = `Enrolling per-user passkey for ${st.sess.staff.staff_id}...`;
  try {
    const opts = await apiCall({
      action: "passkey_register_options",
      rp_id: window.location.hostname
    });
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: b64UrlToBytes(opts.challenge),
        rp: opts.rp,
        user: {
          id: b64UrlToBytes(opts.user.id),
          name: opts.user.name,
          displayName: opts.user.displayName
        },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: opts.authenticatorSelection,
        timeout: 45000
      }
    });
    const credId = bytesToB64Url(cred.rawId);
    const pubKeyB64 = cred.response?.getPublicKey ? bytesToB64Url(cred.response.getPublicKey()) : credId;
    await apiCall({
      action: "passkey_register_verify",
      credential_id: credId,
      public_key_b64: pubKeyB64,
      challenge: opts.challenge,
      sign_count: 0
    });
    saveBioCred(st.sess.company.company_id, st.sess.staff.staff_id, credId);
    if (msgEl) msgEl.textContent = `Passkey bound to ${st.sess.staff.staff_id}@${st.sess.company.company_id}.`;
  } catch (err) {
    if (msgEl) msgEl.textContent = err?.message || "Biometric enrollment cancelled or failed.";
  }
}

async function promptPerUserBiometricAssertion(cid, sid, expectedCredId = "", challengeStr = "") {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("Biometric passkeys are not supported on this device/browser.");
  }
  const cleanCid = String(cid || "").trim().toUpperCase();
  const cleanSid = String(sid || "").trim().toUpperCase();
  const boundCred = expectedCredId || (cleanSid ? getExactUserBioCred(cleanCid, cleanSid) : "");
  const publicKey = {
    challenge: strToBytes(challengeStr || `attpro-bio-${cleanCid}-${cleanSid}-${Date.now()}`),
    userVerification: "required",
    timeout: 45000
  };
  if (boundCred) {
    publicKey.allowCredentials = [{ id: b64UrlToBytes(boundCred), type: "public-key" }];
  }
  const assertion = await navigator.credentials.get({ publicKey });
  const credId = bytesToB64Url(assertion.rawId);
  if (boundCred && credId !== boundCred) {
    throw new Error("Fingerprint does not match the bound passkey for this user.");
  }
  return {
    credential_id: credId,
    sign_count: 1
  };
}

async function captureQuickAuditSelfie() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return "";
  let tempStream = null;
  try {
    tempStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "user" }, width: { ideal: 320 }, height: { ideal: 320 } },
      audio: false
    });
    const v = document.createElement("video");
    v.setAttribute("playsinline", "true");
    v.muted = true;
    v.srcObject = tempStream;
    await v.play();
    await new Promise((r) => setTimeout(r, 250));
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 320;
    const ctx = c.getContext("2d");
    const vw = v.videoWidth || 320, vh = v.videoHeight || 320, side = Math.min(vw, vh);
    ctx.drawImage(v, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, 320, 320);
    return c.toDataURL("image/jpeg", 0.55);
  } catch (_) {
    return "";
  } finally {
    if (tempStream) tempStream.getTracks().forEach((t) => t.stop());
  }
}

async function getQuickLiveGps(timeoutMs = 3500) {
  if (!navigator.geolocation) return null;
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; resolve(val); } };
    const t = setTimeout(() => done(null), timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        clearTimeout(t);
        done({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy || 20) });
      },
      () => { clearTimeout(t); done(null); },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 10000 }
    );
  });
}

function clearKioskTimer() {
  if (st.kioskTimer) {
    clearInterval(st.kioskTimer);
    st.kioskTimer = null;
  }
  const box = document.getElementById("kioskCountdownBox");
  if (box) box.classList.add("hidden");
}

function startKioskAutoLogoutIfEnabled() {
  clearKioskTimer();
  if (!st.supervisorMode) return;
  const box = document.getElementById("kioskCountdownBox");
  let secs = 3;
  if (box) {
    box.classList.remove("hidden");
    box.textContent = `Table Kiosk Auto-Reset: Returning to sign-in screen in ${secs}s...`;
  }
  st.kioskTimer = setInterval(() => {
    secs--;
    if (secs <= 0) {
      clearKioskTimer();
      logoutSession(true);
    } else if (box) {
      box.textContent = `Table Kiosk Auto-Reset: Returning to sign-in screen in ${secs}s...`;
    }
  }, 1000);
}

async function logoutSession(resetFieldsForNextUser = true) {
  clearKioskTimer();
  const prevStaffName = st.sess?.staff?.full_name || "";
  const prevStaffId = st.sess?.staff?.staff_id || "";
  const prevShift = st.sess?.shift_state || null;
  const preserveCid = st.sess?.company?.company_id || document.getElementById("cCid")?.value || "";
  await stopQr();
  stopGps();
  stopBlink();
  try {
    await apiCall({ action: "auth_logout", auth_token: localStorage.getItem("attpro_client_token") || "" });
  } catch (_) {}
  localStorage.removeItem(SESS_KEY);
  localStorage.removeItem("attpro_client_token");
  localStorage.removeItem(ATT_CACHE_KEY);
  st.sess = null;
  st.esslStage1 = null;

  ["staffBar", "attCard", "notifCard", "scanCard", "staffCommsCard", "gpsCard", "blinkCard", "doneCard"].forEach((id) => {
    document.getElementById(id)?.classList.add("hidden");
  });
  document.getElementById("authCard")?.classList.remove("hidden");
  document.getElementById("esslFinger2Btn")?.classList.add("hidden");
  const stepLbl = document.getElementById("esslStepStatus");
  if (stepLbl) stepLbl.textContent = "Enter Company ID & Staff ID, then tap Finger 1 to verify your bound passkey.";

  renderLoginAttendanceDone(prevStaffName, prevStaffId, prevShift);

  if (resetFieldsForNextUser) {
    if (preserveCid) document.getElementById("cCid").value = preserveCid;
    document.getElementById("cSid").value = "";
    document.getElementById("cPin").value = "";
  }
}

setInterval(() => {
  if (st.sess) {
    const modeTag = isStaffSupervisor() ? " • SUPERVISOR" : (st.supervisorMode ? " • KIOSK" : "");
    document.getElementById("pMeta").textContent = `${st.sess.staff.staff_id}${modeTag} • ${getIST()}`;
  }
}, 1000);

function updateNet() {
  const el = document.getElementById("netPill");
  if (navigator.onLine) { el.textContent = "ONLINE"; el.className = "pill green"; syncQueue(); }
  else { el.textContent = "OFFLINE"; el.className = "pill red"; }
}
window.addEventListener("online", updateNet);
window.addEventListener("offline", updateNet);

async function updQ() {
  const n = await qCount();
  document.getElementById("qPill").textContent = `Q: ${n}`;
  return n;
}

function applyShiftStateUI(shiftState) {
  if (!shiftState) return;
  const done = isAttendanceDoneState(shiftState);
  const donePill = document.getElementById("attDonePill");
  if (donePill) donePill.classList.toggle("hidden", !done);

  document.getElementById("shiftStateLbl").textContent = done
    ? "Attendance Done"
    : (shiftState.status_label || shiftState.state);

  const sec = Number.isFinite(Number(shiftState.working_seconds))
    ? Number(shiftState.working_seconds)
    : Math.round((Number(shiftState.working_hours || 0)) * 3600);
  document.getElementById("workHrsLbl").textContent = formatBase60HMS(sec);

  renderLoginAttendanceDone(st.sess?.staff?.full_name, st.sess?.staff?.staff_id, shiftState);

  const allowed = done ? [] : (shiftState.allowed_actions || []);
  const btnIn = document.getElementById("btnCheckIn");
  const btnPat = document.getElementById("btnPatrol");
  const btnOut = document.getElementById("btnCheckOut");
  const lockAlert = document.getElementById("shiftLockAlert");
  const startBtn = document.getElementById("startQrBtn");
  const photoBtn = document.getElementById("scanPhotoBtn");
  const quickBtn = document.getElementById("quickDirectPunchBtn");

  btnIn.disabled = !allowed.includes("CHECK_IN");
  btnPat.disabled = !allowed.includes("PATROL");
  btnOut.disabled = !allowed.includes("CHECK_OUT");

  [btnIn, btnPat, btnOut].forEach((b) => b.classList.remove("active"));

  if (allowed.length === 0) {
    startBtn.disabled = true;
    photoBtn.disabled = true;
    if (quickBtn) quickBtn.disabled = true;
    lockAlert.classList.remove("hidden");
    lockAlert.textContent = shiftState.state === "ON_LEAVE"
      ? "You are on Approved Leave today. Punching is locked."
      : `Attendance Done for today (${shiftState.status_label || "Shift completed"}).`;
  } else {
    startBtn.disabled = false;
    photoBtn.disabled = false;
    if (quickBtn) quickBtn.disabled = false;
    lockAlert.classList.add("hidden");
    if (!allowed.includes(st.punch)) st.punch = allowed[0];
    if (st.punch === "CHECK_IN") btnIn.classList.add("active");
    else if (st.punch === "PATROL") btnPat.classList.add("active");
    else if (st.punch === "CHECK_OUT") btnOut.classList.add("active");
  }
}

function renderNotifs(list) {
  const box = document.getElementById("clientNotifList");
  if (!list || !list.length) {
    box.textContent = "No new messages from Control Room.";
    return;
  }
  box.innerHTML = list.slice(0, 4).map((n) => `
    <div style="padding:5px 0; border-bottom:1px solid var(--border);">
      <strong>${escHtml(n.message)}</strong> <span class="muted">(${escHtml(n.time_ist.split(",")[1] || n.time_ist)})</span>
    </div>
  `).join("");
}

const up = new URLSearchParams(window.location.search);
if (up.get("company")) document.getElementById("cCid").value = up.get("company");
if (up.get("staff")) document.getElementById("cSid").value = up.get("staff");

const ATT_CACHE_KEY = "attpro_att_v1";
const ATT_COLLAPSED_ROWS = 7;
const ATT_STATUS = {
  PRESENT:      { label: "Present",     cls: "green" },
  ABSENT:       { label: "Absent",      cls: "red" },
  ON_LEAVE:     { label: "On leave",    cls: "amber" },
  NOT_PUNCHED:  { label: "Not yet in",  cls: "blue" },
  WEEKLY_OFF:   { label: "Weekly off",  cls: "blue" }
};
const att = { data: null, expanded: false, loading: false, lastFetch: 0, sig: "" };

function attKey() {
  return st.sess ? `${st.sess.company.company_id}|${st.sess.staff.staff_id}` : "";
}

function readAttCache() {
  try {
    const c = JSON.parse(localStorage.getItem(ATT_CACHE_KEY) || "null");
    return c && c.key === attKey() ? c.data : null;
  } catch (_) { return null; }
}

function renderAttendance() {
  const d = att.data;
  const body = document.getElementById("attBody");
  if (!d) return;
  const sig = JSON.stringify(d.summary) + "|" + d.history.length + "|" + (d.history[0]?.status || "") + (d.history[0]?.check_in || "") + "|" + att.expanded;
  if (sig === att.sig) return;
  att.sig = sig;

  document.getElementById("attMonth").textContent = d.month_label ? `${d.month_label} • so far` : "This month";
  document.getElementById("attPresent").textContent = d.summary.present;
  document.getElementById("attAbsent").textContent = d.summary.absent;
  document.getElementById("attLeave").textContent = d.summary.on_leave;

  const rows = att.expanded ? d.history : d.history.slice(0, ATT_COLLAPSED_ROWS);
  body.innerHTML = rows.length ? rows.map((r) => {
    const s = ATT_STATUS[r.status] || { label: r.status, cls: "blue" };
    return `<tr>
      <td><strong>${escHtml(r.date_label)}</strong><span class="att-wd">${escHtml(r.weekday)}</span></td>
      <td>${r.check_in ? escHtml(r.check_in) : "&mdash;"}</td>
      <td><span class="pill ${s.cls}">${escHtml(s.label)}</span></td>
    </tr>`;
  }).join("") : `<tr><td colspan="3" class="att-empty">No attendance recorded yet. Your first Shift In will appear here.</td></tr>`;

  const more = document.getElementById("attMoreBtn");
  if (d.history.length > ATT_COLLAPSED_ROWS) {
    more.classList.remove("hidden");
    more.textContent = att.expanded ? "Show less" : `Show more (${d.history.length - ATT_COLLAPSED_ROWS})`;
  } else more.classList.add("hidden");
}

function setAttMsg(text, isErr) {
  const el = document.getElementById("attMsg");
  el.textContent = text;
  el.classList.toggle("err", !!isErr);
}

async function loadAttendance(force) {
  if (!st.sess || att.loading) return;
  if (!force && Date.now() - att.lastFetch < 20000) return;
  if (!navigator.onLine) { if (att.data) setAttMsg("Offline: showing last saved attendance.", false); return; }
  att.loading = true;
  const btn = document.getElementById("attRefreshBtn");
  btn.classList.add("spin");
  try {
    const d = await apiCall({ action: "client_get_attendance" });
    att.data = { month_label: d.month_label, summary: d.summary, history: d.history || [], generated_ist: d.generated_ist };
    att.lastFetch = Date.now();
    localStorage.setItem(ATT_CACHE_KEY, JSON.stringify({ key: attKey(), data: att.data }));
    renderAttendance();
    setAttMsg("Only you can see these records.", false);
  } catch (e) {
    if (!att.data) {
      document.getElementById("attBody").innerHTML = `<tr><td colspan="3" class="att-empty">Could not load attendance. Tap &#8635; to retry.</td></tr>`;
      setAttMsg(e.message || "Could not load attendance.", true);
    } else {
      setAttMsg("Could not refresh. Showing last saved data.", true);
    }
  } finally {
    att.loading = false;
    setTimeout(() => btn.classList.remove("spin"), 350);
  }
}

document.getElementById("attRefreshBtn").addEventListener("click", () => loadAttendance(true));
document.getElementById("attMoreBtn").addEventListener("click", () => {
  att.expanded = !att.expanded;
  renderAttendance();
});

function enterApp() {
  document.getElementById("cTitle").textContent = st.sess.company.company_name;
  document.getElementById("cSub").textContent = `Attandance Pro • ${st.sess.company.company_id}`;
  document.getElementById("pName").textContent = `${st.sess.staff.full_name} (${st.sess.staff.role})`;
  document.getElementById("authCard").classList.add("hidden");
  ["staffBar", "attCard", "notifCard", "scanCard", "staffCommsCard"].forEach((id) => document.getElementById(id).classList.remove("hidden"));

  applyLocationAndSupervisorUI();
  updateBioBadgeUI();
  applyShiftStateUI(st.sess.shift_state);
  renderNotifs(st.sess.notifications);
  updQ();
  att.data = readAttCache(); att.sig = "";
  if (att.data) renderAttendance();
  refreshSessionLive();
  loadAttendance(true);
}

let refreshing = false;
async function refreshSessionLive() {
  if (!st.sess || !navigator.onLine || refreshing) return;
  refreshing = true;
  try {
    const d = await apiCall({ action: "client_auth", auth_token: localStorage.getItem("attpro_client_token") || "" });
    st.sess.company = d.company;
    st.sess.staff = d.staff;
    st.sess.checkpoints = d.checkpoints;
    st.sess.shift_state = d.shift_state;
    st.sess.notifications = d.notifications;
    if (d.bound_credential_id && st.sess.company?.company_id && st.sess.staff?.staff_id) {
      saveBioCred(st.sess.company.company_id, st.sess.staff.staff_id, d.bound_credential_id);
    }
    localStorage.setItem(SESS_KEY, JSON.stringify(st.sess));
    applyLocationAndSupervisorUI();
    applyShiftStateUI(d.shift_state);
    renderNotifs(d.notifications);
    updateBioBadgeUI();
  } catch (e) {
    if (/session expired|invalid session/i.test(String(e.message || ""))) {
      await logoutSession(true);
    }
  } finally {
    refreshing = false;
  }
}

document.getElementById("cLoginBtn").addEventListener("click", async () => {
  const cid = document.getElementById("cCid").value.trim();
  const sid = document.getElementById("cSid").value.trim();
  const employeePin = document.getElementById("cPin").value;
  const m = document.getElementById("cAuthMsg");
  if (!cid || !sid || !employeePin) { m.className = "alert error"; m.textContent = "Enter Company ID, Staff ID and Employee PIN."; m.classList.remove("hidden"); return; }
  m.className = "alert info"; m.textContent = "Connecting to server..."; m.classList.remove("hidden");
  try {
    const d = await apiCall({ action: "client_auth", company_id: cid, staff_id: sid, employee_pin: employeePin });
    localStorage.setItem("attpro_client_token", d.auth_token);
    st.sess = { company: d.company, staff: d.staff, checkpoints: d.checkpoints, shift_state: d.shift_state, notifications: d.notifications };
    if (d.bound_credential_id) {
      saveBioCred(d.company.company_id, d.staff.staff_id, d.bound_credential_id);
    }
    localStorage.setItem(SESS_KEY, JSON.stringify(st.sess));
    m.classList.add("hidden");
    enterApp();
  } catch (e) { m.className = "alert error"; m.textContent = e.message; }
});

document.querySelectorAll("[data-df]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-df]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    st.dfPunch = btn.getAttribute("data-df");
    st.punch = st.dfPunch;
  });
});

// ---- eSSL Two-Finger Flow: Company ID + Staff ID -> Finger 1 -> Finger 2 ----
document.getElementById("esslFinger1Btn")?.addEventListener("click", async () => {
  const cid = document.getElementById("cCid").value.trim().toUpperCase();
  const sid = document.getElementById("cSid").value.trim().toUpperCase();
  const m = document.getElementById("cAuthMsg");
  const stepLbl = document.getElementById("esslStepStatus");
  const f2Btn = document.getElementById("esslFinger2Btn");

  if (!cid || !sid) {
    m.className = "alert error";
    m.textContent = "Enter both Company ID and Staff ID first so your per-user passkey can be verified.";
    m.classList.remove("hidden");
    return;
  }
  m.className = "alert info";
  m.textContent = `Finger 1: Verifying bound biometric for ${sid}...`;
  m.classList.remove("hidden");

  try {
    const chRes = await apiCall({ action: "passkey_challenge", company_id: cid, staff_id: sid });
    const boundCred = chRes.allowCredentials?.[0]?.id || getExactUserBioCred(cid, sid);
    const bio1 = await promptPerUserBiometricAssertion(cid, sid, boundCred, chRes.challenge);

    st.esslStage1 = {
      companyId: cid,
      staffId: sid,
      credentialId: bio1.credential_id,
      signCount: bio1.sign_count,
      challenge: chRes.challenge
    };
    f2Btn?.classList.remove("hidden");
    if (stepLbl) stepLbl.textContent = `Finger 1 verified for ${sid}! Tap Step 2: Finger 2 to confirm & log punch.`;
    m.className = "alert success";
    m.textContent = `Finger 1 accepted for ${sid}. Tap Step 2: Finger 2 to log ${st.dfPunch}.`;
  } catch (e) {
    st.esslStage1 = null;
    f2Btn?.classList.add("hidden");
    m.className = "alert error";
    m.textContent = e.message || "Finger 1 verification failed.";
  }
});

async function finishDirectEsslPunch(credentialId, modeLabel = "ESSL_TWO_FINGER") {
  const ist = getIST(), ep = Date.now();
  const auditSelfie = await captureQuickAuditSelfie();
  const rec = {
    action: "client_punch",
    record_id: "AP-" + ep + "-" + Math.random().toString(36).substring(2, 6).toUpperCase(),
    company_id: st.sess.company.company_id,
    staff_id: st.sess.staff.staff_id,
    staff_name: st.sess.staff.full_name,
    punch_type: st.punch,
    checkpoint_id: st.cpId || "DESK-STATION",
    checkpoint_name: st.cp?.name || "Table / Station",
    device_ist_time: ist,
    device_epoch_ms: ep,
    lat: st.gps.lat,
    lng: st.gps.lng,
    distance_m: st.dist,
    gps_accuracy_m: st.gps.accuracy,
    location_bypass: isLocationOptional(),
    liveness_status: auditSelfie ? "BIOMETRIC_AND_SELFIE_VERIFIED" : "BIOMETRIC_VERIFIED",
    auth_mode: modeLabel,
    biometric_verified: credentialId ? 1 : 0,
    credential_id: credentialId || "",
    selfie_base64: auditSelfie
  };
  await qPut(rec);
  await updQ();
  playPunchChime();
  document.getElementById("doneCard").classList.remove("hidden");
  document.getElementById("doneHeading").textContent = "Punch Logged";
  document.getElementById("doneSummary").innerHTML = `
    <div><strong>${escHtml(rec.punch_type)}</strong> @ ${escHtml(rec.checkpoint_id)} (${escHtml(rec.distance_m)}m) &bull; <span class="pill green">${escHtml(modeLabel)}</span></div>
    <div class="small">${escHtml(rec.record_id)} &bull; ${escHtml(rec.device_ist_time)}</div>
  `;
  await syncQueue();
  startKioskAutoLogoutIfEnabled();
}

document.getElementById("esslFinger2Btn")?.addEventListener("click", async () => {
  const m = document.getElementById("cAuthMsg");
  const stepLbl = document.getElementById("esslStepStatus");
  const f2Btn = document.getElementById("esslFinger2Btn");

  if (!st.esslStage1) {
    m.className = "alert error";
    m.textContent = "Complete Step 1 (Finger 1) first.";
    m.classList.remove("hidden");
    return;
  }

  m.className = "alert info";
  m.textContent = "Finger 2: Confirming second biometric scan & checking GPS...";
  m.classList.remove("hidden");

  try {
    const ch2 = await apiCall({
      action: "passkey_challenge",
      company_id: st.esslStage1.companyId,
      staff_id: st.esslStage1.staffId
    });
    const bio2 = await promptPerUserBiometricAssertion(
      st.esslStage1.companyId,
      st.esslStage1.staffId,
      st.esslStage1.credentialId,
      ch2.challenge
    );

    const d = await apiCall({
      action: "passkey_login",
      company_id: st.esslStage1.companyId,
      staff_id: st.esslStage1.staffId,
      credential_id: bio2.credential_id,
      challenge: ch2.challenge,
      sign_count: bio2.sign_count + 1,
      auth_mode: "ESSL_TWO_FINGER",
      biometric_verified: 1
    });

    saveBioCred(d.company.company_id, d.staff.staff_id, bio2.credential_id);
    localStorage.setItem("attpro_client_token", d.auth_token);
    st.sess = {
      company: d.company,
      staff: d.staff,
      checkpoints: d.checkpoints,
      shift_state: d.shift_state,
      notifications: d.notifications
    };
    st.punch = st.dfPunch;
    localStorage.setItem(SESS_KEY, JSON.stringify(st.sess));
    st.esslStage1 = null;
    f2Btn?.classList.add("hidden");
    m.classList.add("hidden");
    enterApp();

    const allowed = d.shift_state?.allowed_actions || [];
    const cpIds = Object.keys(d.checkpoints || {});
    if (allowed.includes(st.punch)) {
      const liveGps = await getQuickLiveGps(3200);
      let chosenCpId = cpIds[0] || "DESK-STATION";
      let chosenCp = d.checkpoints[chosenCpId] || { name: "Table / Station", lat: 0, lng: 0, radius_m: 100 };

      if (liveGps && cpIds.length > 0) {
        let bestDist = Infinity;
        for (const id of cpIds) {
          const c = d.checkpoints[id];
          const dm = distM(liveGps.lat, liveGps.lng, c.lat, c.lng);
          if (dm < bestDist) {
            bestDist = dm;
            chosenCpId = id;
            chosenCp = c;
          }
        }
        st.cpId = chosenCpId;
        st.cp = chosenCp;
        st.gps = liveGps;
        st.dist = Number(bestDist.toFixed(1));
      } else {
        st.cpId = chosenCpId;
        st.cp = chosenCp;
        st.gps = { lat: chosenCp.lat || 0, lng: chosenCp.lng || 0, accuracy: 20 };
        st.dist = 0;
      }

      document.getElementById("scanCard").classList.add("hidden");
      await finishDirectEsslPunch(bio2.credential_id, "ESSL_TWO_FINGER");
    } else if (stepLbl) {
      stepLbl.textContent = "Verified. Select an available action below.";
    }
  } catch (e) {
    m.className = "alert error";
    m.textContent = e.message || "Finger 2 confirmation failed.";
  }
});

// ---- Table Kiosk Toggle & Location Lock Button ----
document.getElementById("supervisorModeBtn")?.addEventListener("click", () => {
  st.supervisorMode = !st.supervisorMode;
  localStorage.setItem(SUP_MODE_KEY, st.supervisorMode ? "1" : "0");
  applyLocationAndSupervisorUI();
});

document.getElementById("locLockToggleBtn")?.addEventListener("click", () => {
  if (st.sess?.company?.location_lock === false) {
    alert("Admin has already disabled Location Lock for the entire company.");
    return;
  }
  if (!isStaffSupervisor()) {
    alert("Only Admin or an assigned Supervisor can disable Location Lock. Ask your Admin to assign you as Supervisor.");
    return;
  }
  st.localLocationBypass = !st.localLocationBypass;
  localStorage.setItem(LOC_BYPASS_KEY, st.localLocationBypass ? "1" : "0");
  applyLocationAndSupervisorUI();
});

document.getElementById("quickDirectPunchBtn")?.addEventListener("click", async () => {
  if (!isLocationOptional()) return;
  const cpIds = Object.keys(st.sess?.checkpoints || {});
  const cpId = cpIds[0] || "DESK-STATION";
  const cp = st.sess?.checkpoints?.[cpId] || { name: "Table / Station", lat: 0, lng: 0, radius_m: 100 };
  const liveGps = await getQuickLiveGps(2500);
  st.cpId = cpId;
  st.cp = cp;
  st.gps = liveGps || { lat: cp.lat || 0, lng: cp.lng || 0, accuracy: 25 };
  st.dist = liveGps && cp.lat ? Number(distM(liveGps.lat, liveGps.lng, cp.lat, cp.lng).toFixed(1)) : 0;
  document.getElementById("scanCard").classList.add("hidden");
  if (st.verifyMethod === "TWO_WAY_BIOMETRIC") {
    await finishBiometricPunch();
  } else {
    startBlink();
  }
});

// ---- Supervisor Privilege: Team Member Override Punch ----
document.getElementById("toggleSupOverrideBtn")?.addEventListener("click", () => {
  document.getElementById("supOverrideBox")?.classList.toggle("hidden");
});

document.getElementById("submitSupOverrideBtn")?.addEventListener("click", async () => {
  const targetSid = document.getElementById("ovTargetSid")?.value.trim().toUpperCase();
  const punchType = document.getElementById("ovPunchType")?.value || "CHECK_IN";
  const msgEl = document.getElementById("supOverrideMsg");
  if (!targetSid) {
    if (msgEl) { msgEl.className = "alert error"; msgEl.textContent = "Enter Team Member Staff ID first."; msgEl.classList.remove("hidden"); }
    return;
  }
  if (msgEl) { msgEl.className = "alert info"; msgEl.textContent = "Capturing audit photo & logging team punch..."; msgEl.classList.remove("hidden"); }
  try {
    const selfie = await captureQuickAuditSelfie();
    const cpIds = Object.keys(st.sess?.checkpoints || {});
    const cpId = cpIds[0] || "DESK-STATION";
    const cp = st.sess?.checkpoints?.[cpId] || { lat: 0, lng: 0 };
    const res = await apiCall({
      action: "supervisor_override_punch",
      target_staff_id: targetSid,
      punch_type: punchType,
      checkpoint_id: cpId,
      lat: cp.lat || 0,
      lng: cp.lng || 0,
      selfie_base64: selfie
    });
    playPunchChime();
    if (msgEl) {
      msgEl.className = "alert success";
      msgEl.textContent = `Logged ${punchType} for ${res.target_staff_name} (${res.target_staff_id})!`;
    }
    document.getElementById("ovTargetSid").value = "";
  } catch (e) {
    if (msgEl) { msgEl.className = "alert error"; msgEl.textContent = e.message || "Override failed."; }
  }
});

document.getElementById("enrollBioBtn")?.addEventListener("click", enrollDeviceBiometric);

document.getElementById("modeBlinkBtn")?.addEventListener("click", () => {
  st.verifyMethod = "SIMPLE_BLINK";
  document.getElementById("modeBlinkBtn").classList.add("primary");
  document.getElementById("modeBioBtn").classList.remove("primary");
});

document.getElementById("modeBioBtn")?.addEventListener("click", () => {
  st.verifyMethod = "TWO_WAY_BIOMETRIC";
  document.getElementById("modeBioBtn").classList.add("primary");
  document.getElementById("modeBlinkBtn").classList.remove("primary");
});

document.getElementById("cExitBtn").addEventListener("click", () => logoutSession(true));
document.getElementById("doneLogoutBtn")?.addEventListener("click", () => logoutSession(true));

document.querySelectorAll(".act-btn[data-p]").forEach((b) => {
  b.addEventListener("click", () => {
    if (b.disabled) return;
    document.querySelectorAll(".act-btn[data-p]").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    st.punch = b.getAttribute("data-p");
  });
});

document.getElementById("toggleLeaveReqBtn").addEventListener("click", () => {
  document.getElementById("leaveReqBox").classList.toggle("hidden");
});

document.getElementById("submitLeaveBtn").addEventListener("click", async () => {
  const m = document.getElementById("leaveReqMsg");
  m.className = "alert info"; m.textContent = "Sending leave request..."; m.classList.remove("hidden");
  try {
    await apiCall({
      action: "client_request_leave",
      company_id: st.sess.company.company_id,
      staff_id: st.sess.staff.staff_id,
      from_date: document.getElementById("reqFrom").value,
      to_date: document.getElementById("reqTo").value || document.getElementById("reqFrom").value,
      reason: document.getElementById("reqReason").value.trim()
    });
    m.className = "alert success"; m.textContent = "Leave request sent to Admin!";
    refreshSessionLive();
  } catch (e) { m.className = "alert error"; m.textContent = e.message; }
});

async function stopQr() {
  if (st.qr && st.qrOn) {
    try { await st.qr.stop(); } catch (_) {}
    try { st.qr.clear(); } catch (_) {}
  }
  st.qrOn = false; st.qrBusy = false; st.qr = null;
  document.getElementById("startQrBtn").classList.remove("hidden");
  document.getElementById("qrCamControls").classList.add("hidden");
}

async function onQr(raw) {
  if (st.qrBusy) return;
  const id = raw.trim().toUpperCase();
  const qm = document.getElementById("qrMsg");
  let cps = st.sess?.checkpoints || {};

  if (!cps[id] && navigator.onLine) {
    await refreshSessionLive();
    cps = st.sess?.checkpoints || {};
  }
  if (!cps[id]) {
    qm.className = "alert error";
    qm.textContent = `Unknown QR "${id}". Register this ID in Admin Settings first.`;
    qm.classList.remove("hidden");
    return;
  }
  st.qrBusy = true;
  await stopQr();
  st.cpId = id;
  st.cp = cps[id];
  document.getElementById("scanCard").classList.add("hidden");

  if (isLocationOptional()) {
    const liveGps = await getQuickLiveGps(2500);
    st.gps = liveGps || { lat: st.cp.lat, lng: st.cp.lng, accuracy: 20 };
    st.dist = liveGps ? Number(distM(liveGps.lat, liveGps.lng, st.cp.lat, st.cp.lng).toFixed(1)) : 0;
    if (st.verifyMethod === "TWO_WAY_BIOMETRIC") await finishBiometricPunch();
    else startBlink();
    return;
  }
  startGps();
}

function cameraErrorText(err, which) {
  const n = err && err.name ? err.name : "";
  if (n === "NotAllowedError" || n === "SecurityError" || /permission|denied/i.test(String(err && err.message))) {
    return `${which} camera permission is blocked. Open browser/phone Camera permissions -> Allow, then try again.`;
  }
  if (n === "NotFoundError" || n === "OverconstrainedError") return `No ${which.toLowerCase()} camera found on this device.`;
  if (n === "NotReadableError" || n === "AbortError") return "Camera is busy in another app. Close it and try again.";
  return "Camera could not start. Use 'Scan QR from Camera Photo' below.";
}

let qrLibPromise = null;
function loadQrLib() {
  if (window.Html5Qrcode) return Promise.resolve();
  if (qrLibPromise) return qrLibPromise;
  qrLibPromise = new Promise((res, rej) => {
    const sc = document.createElement("script");
    sc.src = "./vendor/html5-qrcode.min.js";
    sc.onload = () => (window.Html5Qrcode ? res() : rej(new Error("QR library missing")));
    sc.onerror = () => { qrLibPromise = null; rej(new Error("QR library failed to load")); };
    document.head.appendChild(sc);
  });
  return qrLibPromise;
}

async function startCameraWithSource(cameraConfig) {
  const qm = document.getElementById("qrMsg");
  st.qr = new window.Html5Qrcode("qrBox", {
    verbose: false,
    experimentalFeatures: { useBarCodeDetectorIfSupported: false }
  });
  await st.qr.start(
    cameraConfig,
    {
      fps: 12,
      qrbox: (vw, vh) => {
        const s = Math.max(180, Math.floor(Math.min(vw, vh) * 0.75));
        return { width: s, height: s };
      },
      disableFlip: false
    },
    (t) => onQr(t),
    () => {}
  );
  st.qrOn = true;
  document.getElementById("startQrBtn").classList.add("hidden");
  document.getElementById("qrCamControls").classList.remove("hidden");
  qm.className = "alert info";
  qm.textContent = "Point rear camera at Gate QR code.";
}

document.getElementById("startQrBtn").addEventListener("click", async () => {
  if (st.qrOn) return;
  const qm = document.getElementById("qrMsg");
  qm.className = "alert info"; qm.textContent = "Opening camera..."; qm.classList.remove("hidden");
  try { await loadQrLib(); } catch (_) { qm.className = "alert error"; qm.textContent = "Scanner could not load. Check your connection and tap again."; return; }
  try {
    await startCameraWithSource({ facingMode: "environment" });
  } catch (err) {
    try {
      const cams = await window.Html5Qrcode.getCameras();
      if (cams && cams.length > 0) {
        st.cameras = cams;
        const backIdx = cams.findIndex((c) => /back|rear|environment/i.test(c.label));
        st.camIdx = backIdx !== -1 ? backIdx : cams.length - 1;
        await startCameraWithSource(st.cameras[st.camIdx].id);
      } else {
        qm.className = "alert error";
        qm.textContent = cameraErrorText(err, "Rear");
      }
    } catch (err2) {
      qm.className = "alert error";
      qm.textContent = cameraErrorText(err2, "Rear");
    }
  }
});

document.getElementById("switchCamBtn").addEventListener("click", async () => {
  if (!st.cameras || st.cameras.length < 2) return;
  await stopQr();
  st.camIdx = (st.camIdx + 1) % st.cameras.length;
  await startCameraWithSource(st.cameras[st.camIdx].id);
});
document.getElementById("stopQrBtn").addEventListener("click", stopQr);

document.getElementById("scanPhotoBtn").addEventListener("click", () => document.getElementById("qrFileInput").click());
document.getElementById("qrFileInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  await stopQr();
  try {
    await loadQrLib();
    const fs = new window.Html5Qrcode("qrBox", { verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: false } });
    const decoded = await fs.scanFile(file, false);
    try { fs.clear(); } catch (_) {}
    e.target.value = "";
    onQr(decoded);
  } catch (_) {
    e.target.value = "";
    const qm = document.getElementById("qrMsg");
    qm.className = "alert error"; qm.textContent = "QR not clear in photo. Try again."; qm.classList.remove("hidden");
  }
});

function distM(a, b, c, d) {
  const R = 6371000, r = (x) => (x * Math.PI) / 180;
  const x = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function stopGps() {
  if (st.gpsWatch !== null && navigator.geolocation) { navigator.geolocation.clearWatch(st.gpsWatch); st.gpsWatch = null; }
  if (st.gpsTimer !== null) { clearTimeout(st.gpsTimer); st.gpsTimer = null; }
}

function proceedAfterGpsLock() {
  document.getElementById("gpsCard").classList.add("hidden");
  if (st.verifyMethod === "TWO_WAY_BIOMETRIC") finishBiometricPunch();
  else startBlink();
}

function startGps() {
  stopGps();
  const rad = st.cp.radius_m || st.sess.company.geofence_m || 40;
  document.getElementById("gpsCard").classList.remove("hidden");
  document.getElementById("retryGpsBtn").classList.add("hidden");
  document.getElementById("skipGpsBtn")?.classList.toggle("hidden", !isLocationOptional());
  document.getElementById("radLbl").textContent = rad;
  document.getElementById("cpLbl").textContent = `${st.cpId} (${st.cp.name})`;
  document.getElementById("dVal").textContent = "--";
  document.getElementById("aVal").textContent = "--";
  const gm = document.getElementById("gpsMsg");
  gm.className = "alert info"; gm.textContent = "Acquiring GPS lock...";

  let best = null;
  st.gpsWatch = navigator.geolocation.watchPosition(
    (p) => {
      const { latitude, longitude, accuracy } = p.coords;
      const d = distM(latitude, longitude, st.cp.lat, st.cp.lng);
      if (!best || accuracy < best.accuracy) best = { lat: latitude, lng: longitude, accuracy, dist: d };
      document.getElementById("dVal").textContent = `${d.toFixed(1)}m`;
      document.getElementById("aVal").textContent = `±${Math.round(accuracy)}m`;
      if (accuracy <= APP_CONFIG.MAX_GPS_ACCURACY_METERS) {
        stopGps();
        if (d > rad && !isLocationOptional()) {
          gm.className = "alert error"; gm.textContent = `Out of zone: ${d.toFixed(1)}m away (limit ${rad}m).`;
          document.getElementById("retryGpsBtn").classList.remove("hidden");
          return;
        }
        st.gps = { lat: latitude, lng: longitude, accuracy: Math.round(accuracy) };
        st.dist = Number(d.toFixed(1));
        proceedAfterGpsLock();
      }
    },
    (e) => {
      stopGps(); gm.className = "alert error";
      gm.textContent = e && e.code === 1
        ? "Location permission is blocked. Open phone Settings > Apps > Attandance Pro > Permissions > Location > Allow, then Retry."
        : (e && e.message) || "Location unavailable. Enable GPS and Retry.";
      document.getElementById("retryGpsBtn").classList.remove("hidden");
    },
    { enableHighAccuracy: true, timeout: APP_CONFIG.GPS_WARMUP_TIMEOUT_MS, maximumAge: 0 }
  );

  st.gpsTimer = setTimeout(() => {
    stopGps();
    if (best && (best.dist <= rad || isLocationOptional())) {
      st.gps = { lat: best.lat, lng: best.lng, accuracy: Math.round(best.accuracy) };
      st.dist = Number(best.dist.toFixed(1));
      proceedAfterGpsLock();
      return;
    }
    gm.className = "alert warn";
    gm.textContent = best ? `Weak GPS (±${Math.round(best.accuracy)}m). Step into open sky & Retry.` : "GPS timeout. Enable Location & Retry.";
    document.getElementById("retryGpsBtn").classList.remove("hidden");
  }, APP_CONFIG.GPS_WARMUP_TIMEOUT_MS);
}

document.getElementById("skipGpsBtn")?.addEventListener("click", () => {
  if (!isLocationOptional()) return;
  stopGps();
  st.gps = { lat: st.cp.lat, lng: st.cp.lng, accuracy: 20 };
  st.dist = 0;
  proceedAfterGpsLock();
});

document.getElementById("retryGpsBtn").addEventListener("click", startGps);
document.getElementById("backQrBtn").addEventListener("click", () => {
  stopGps();
  document.getElementById("gpsCard").classList.add("hidden");
  document.getElementById("scanCard").classList.remove("hidden");
});

async function initFL() {
  if (st.fl) return;
  const visionMod = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21");
  const v = await visionMod.FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm");
  const model = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
  try {
    st.fl = await visionMod.FaceLandmarker.createFromOptions(v, { baseOptions: { modelAssetPath: model, delegate: "GPU" }, outputFaceBlendshapes: true, runningMode: "VIDEO", numFaces: 1 });
  } catch (_) {
    st.fl = await visionMod.FaceLandmarker.createFromOptions(v, { baseOptions: { modelAssetPath: model, delegate: "CPU" }, outputFaceBlendshapes: true, runningMode: "VIDEO", numFaces: 1 });
  }
}

function stopBlink() {
  st.detecting = false;
  if (st.fbTimer) { clearTimeout(st.fbTimer); st.fbTimer = null; }
  if (st.stream) { st.stream.getTracks().forEach((t) => t.stop()); st.stream = null; }
  document.body.classList.remove("night-flash");
}

async function startBlink() {
  const bm = document.getElementById("bMsg");
  const vid = document.getElementById("sVid");
  const fb = document.getElementById("fbBtn");
  document.getElementById("blinkCard").classList.remove("hidden");
  fb.classList.remove("hidden");
  st.blinks = 0; st.closed = false; st.detecting = true;
  if (isNight()) document.body.classList.add("night-flash");
  bm.className = "alert warn"; bm.textContent = "Starting front camera...";

  try {
    st.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "user" }, width: { ideal: 480 }, height: { ideal: 480 } }, audio: false });
  } catch (_) {
    try {
      st.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } catch (err) {
      bm.className = "alert error"; bm.textContent = cameraErrorText(err, "Front"); return;
    }
  }

  vid.setAttribute("playsinline", "true");
  vid.muted = true;
  vid.srcObject = st.stream;
  try { await vid.play(); } catch (_) {}

  try {
    await initFL();
    bm.textContent = `Blink twice (0 / ${APP_CONFIG.REQUIRED_BLINKS}) or tap Capture Photo below`;
    let lt = -1;
    const loop = () => {
      if (!st.detecting || !st.stream) return;
      if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.currentTime !== lt) {
        lt = vid.currentTime;
        try {
          const r = st.fl.detectForVideo(vid, performance.now());
          if (r.faceBlendshapes?.length) {
            const c = r.faceBlendshapes[0].categories;
            const avg = ((c.find((x) => x.categoryName === "eyeBlinkLeft")?.score || 0) + (c.find((x) => x.categoryName === "eyeBlinkRight")?.score || 0)) / 2;
            if (avg > 0.45 && !st.closed) st.closed = true;
            else if (avg < 0.22 && st.closed) {
              st.closed = false; st.blinks++;
              bm.textContent = `Blink ${st.blinks} / ${APP_CONFIG.REQUIRED_BLINKS}`;
              if (st.blinks >= APP_CONFIG.REQUIRED_BLINKS) { finishPunch(true); return; }
            }
          }
        } catch (_) {}
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  } catch (_) { bm.textContent = "Camera ready — tap Capture Photo & Log Punch below."; }
}

document.getElementById("flashBtn").addEventListener("click", () => document.body.classList.toggle("night-flash"));
document.getElementById("fbBtn").addEventListener("click", () => finishPunch(false));
document.getElementById("cancelBlinkBtn").addEventListener("click", () => {
  stopBlink();
  document.getElementById("blinkCard").classList.add("hidden");
  document.getElementById("scanCard").classList.remove("hidden");
});

async function finishBiometricPunch() {
  const ist = getIST(), ep = Date.now();
  try {
    const boundCred = getExactUserBioCred(st.sess.company.company_id, st.sess.staff.staff_id);
    if (!boundCred) {
      throw new Error("Enroll your per-user biometric passkey first before using Biometric Passkey punch.");
    }
    const bio = await promptPerUserBiometricAssertion(st.sess.company.company_id, st.sess.staff.staff_id, boundCred);
    const auditSelfie = await captureQuickAuditSelfie();
    const rec = {
      action: "client_punch",
      record_id: "AP-" + ep + "-" + Math.random().toString(36).substring(2, 6).toUpperCase(),
      company_id: st.sess.company.company_id,
      staff_id: st.sess.staff.staff_id,
      staff_name: st.sess.staff.full_name,
      punch_type: st.punch,
      checkpoint_id: st.cpId,
      checkpoint_name: st.cp.name,
      device_ist_time: ist,
      device_epoch_ms: ep,
      lat: st.gps.lat,
      lng: st.gps.lng,
      distance_m: st.dist,
      gps_accuracy_m: st.gps.accuracy,
      location_bypass: isLocationOptional(),
      liveness_status: auditSelfie ? "BIOMETRIC_AND_SELFIE_VERIFIED" : "BIOMETRIC_VERIFIED",
      auth_mode: "TWO_WAY_BIOMETRIC",
      biometric_verified: 1,
      credential_id: bio.credential_id,
      selfie_base64: auditSelfie
    };
    await qPut(rec);
    await updQ();
    playPunchChime();
    document.getElementById("doneCard").classList.remove("hidden");
    document.getElementById("doneHeading").textContent = "Punch Logged";
    document.getElementById("doneSummary").innerHTML = `
      <div><strong>${escHtml(rec.punch_type)}</strong> @ ${escHtml(rec.checkpoint_id)} (${escHtml(rec.distance_m)}m) &bull; <span class="pill green">BIOMETRIC VERIFIED</span></div>
      <div class="small">${escHtml(rec.record_id)} &bull; ${escHtml(rec.device_ist_time)}</div>
    `;
    await syncQueue();
    startKioskAutoLogoutIfEnabled();
  } catch (err) {
    alert(err?.message || "Biometric check failed. Falling back to QR/Blink screen.");
    document.getElementById("scanCard").classList.remove("hidden");
  }
}

async function finishPunch(ok) {
  const vid = document.getElementById("sVid");
  const can = document.getElementById("sCan");
  const sz = 400;
  can.width = sz; can.height = sz;
  const ctx = can.getContext("2d");
  const vw = vid.videoWidth || sz, vh = vid.videoHeight || sz, side = Math.min(vw, vh);
  ctx.drawImage(vid, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, sz, sz);

  const ist = getIST(), ep = Date.now();
  ctx.fillStyle = "rgba(30,33,57,0.82)";
  ctx.fillRect(0, sz - 36, sz, 36);
  ctx.fillStyle = "#fff";
  ctx.font = "bold 11px monospace";
  ctx.fillText(`${st.sess.company.company_id} | ${st.sess.staff.staff_id} | ${st.cpId}`, 8, sz - 20);
  ctx.fillText(`${st.punch} | ${ist} IST`, 8, sz - 6);

  const b64 = can.toDataURL("image/jpeg", 0.65);
  stopBlink();
  document.getElementById("blinkCard").classList.add("hidden");

  const rec = {
    action: "client_punch",
    record_id: "AP-" + ep + "-" + Math.random().toString(36).substring(2, 6).toUpperCase(),
    company_id: st.sess.company.company_id,
    staff_id: st.sess.staff.staff_id,
    staff_name: st.sess.staff.full_name,
    punch_type: st.punch,
    checkpoint_id: st.cpId,
    checkpoint_name: st.cp.name,
    device_ist_time: ist,
    device_epoch_ms: ep,
    lat: st.gps.lat,
    lng: st.gps.lng,
    distance_m: st.dist,
    gps_accuracy_m: st.gps.accuracy,
    location_bypass: isLocationOptional(),
    liveness_status: ok ? "BLINK_VERIFIED" : "LOW_LIGHT_FALLBACK",
    auth_mode: "SIMPLE_BLINK",
    biometric_verified: 0,
    selfie_base64: b64
  };

  await qPut(rec);
  await updQ();
  playPunchChime();
  document.getElementById("doneCard").classList.remove("hidden");
  document.getElementById("doneHeading").textContent = "Punch Logged";
  document.getElementById("doneSummary").innerHTML = `
    <div><strong>${escHtml(rec.punch_type)}</strong> @ ${escHtml(rec.checkpoint_id)} (${escHtml(rec.distance_m)}m) &bull; <span class="pill blue">SIMPLE BLINK</span></div>
    <div class="small">${escHtml(rec.record_id)} &bull; ${escHtml(rec.device_ist_time)}</div>
  `;
  await syncQueue();
  startKioskAutoLogoutIfEnabled();
}

const SYNC_BATCH = 4;
let batchSupported = true;

function applyShiftFromServer(ss) {
  if (!ss || !st.sess) return;
  st.sess.shift_state = ss;
  localStorage.setItem(SESS_KEY, JSON.stringify(st.sess));
  applyShiftStateUI(ss);
  if (isAttendanceDoneState(ss)) {
    document.getElementById("doneHeading").textContent = "Attendance Done";
  }
}

async function syncQueue() {
  if (st.syncing) return;
  const sm = document.getElementById("syncMsg");
  const items = (await qAll()).sort((x, y) => String(x.record_id).localeCompare(String(y.record_id)));
  if (!items.length) { if (sm) { sm.className = "alert success"; sm.textContent = "All records synced."; } return; }
  if (!navigator.onLine) { if (sm) { sm.className = "alert warn"; sm.textContent = `Offline: ${items.length} queued.`; } return; }

  st.syncing = true;
  if (sm) { sm.className = "alert info"; sm.textContent = `Syncing ${items.length}...`; }
  let done = 0, rejected = 0, lastReject = "";
  try {
    for (let i = 0; i < items.length; i += SYNC_BATCH) {
      const chunk = items.slice(i, i + SYNC_BATCH);
      let results = null;
      if (batchSupported && chunk.length > 1) {
        try {
          const res = await apiCall({ action: "client_punch_batch", items: chunk });
          results = res.results || [];
          if (res.shift_state) applyShiftFromServer(res.shift_state);
        } catch (err) {
          if (/unknown action/i.test(String(err.message))) batchSupported = false;
          else throw err;
        }
      }
      if (!results) {
        results = [];
        for (const it of chunk) {
          try {
            const res = await apiCall(it);
            if (res.shift_state) applyShiftFromServer(res.shift_state);
            results.push({ record_id: it.record_id, status: "ok" });
          } catch (err) {
            if (err && err.isApiError) {
              const m = String(err.message || "");
              results.push({ record_id: it.record_id, status: "error", message: m, retryable: /busy|wait|try again|retry|temporar|upload failed/i.test(m) });
            } else throw err;
          }
        }
      }
      let stop = false;
      for (const r of results) {
        if (r.status === "ok") { await qDel(r.record_id); done++; }
        else if (r.retryable) { stop = true; }
        else { await qDel(r.record_id); rejected++; lastReject = r.message || "Rejected by server."; }
      }
      if (stop) break;
    }
  } catch (err) {
    if (sm) { sm.className = "alert warn"; sm.textContent = `Sync paused: ${err.message || "network problem"}. Will retry automatically.`; }
  }
  st.syncing = false;
  const rem = await updQ();
  if (rejected && sm) { sm.className = "alert error"; sm.textContent = `${rejected} punch(es) rejected by server: ${lastReject}`; }
  if (rem === 0 && done > 0) {
    if (sm && !rejected) { sm.className = "alert success"; sm.textContent = `Synced ${done} punch(es) live.`; }
    refreshSessionLive();
    loadAttendance(true);
  }
}

document.getElementById("syncBtn").addEventListener("click", syncQueue);
document.getElementById("nextBtn").addEventListener("click", () => {
  clearKioskTimer();
  document.getElementById("doneCard").classList.add("hidden");
  document.getElementById("scanCard").classList.remove("hidden");
  document.getElementById("qrMsg").classList.add("hidden");
  refreshSessionLive();
});

updateNet();
if (st.sess && localStorage.getItem("attpro_client_token")) enterApp(); else { st.sess = null; localStorage.removeItem(SESS_KEY); }

const renderStaffChat = (msgs) => {
  const cb = document.getElementById("staffChatBox");
  if (!cb) return;
  const mySid = String(st.sess?.staff?.staff_id || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "_");
  cb.innerHTML = msgs.map((m) => `<div class="chat-msg ${m.sender_id === mySid ? "mine" : ""}"><strong>${escHtml(m.sender_name)}:</strong> ${escHtml(m.text)} <span class="small muted">${escHtml(m.ist.split(",")[1] || m.ist)}</span></div>`).join("");
  cb.scrollTop = cb.scrollHeight;
};

const staffComms = createQuickChatController({
  getCompanyId: () => st.sess?.company?.company_id || "",
  getSenderId: () => st.sess?.staff?.staff_id || "",
  getSenderName: () => st.sess?.staff?.full_name || "Staff",
  getPeerId: () => "ADMIN",
  onStatus: (t) => { const el = document.getElementById("staffChatStatus"); if (el) el.textContent = t; },
  onTextMessages: renderStaffChat
});

document.getElementById("staffClearChatBtn")?.addEventListener("click", async () => {
  await staffComms.clearSessionChat();
});
document.getElementById("staffChatSendBtn")?.addEventListener("click", async () => {
  const inp = document.getElementById("staffChatInput");
  if (!inp || !inp.value.trim()) return;
  await staffComms.sendTextMessage(inp.value);
  inp.value = "";
});

const sync = createSyncManager();
const chatVisible = () => { const el = document.getElementById("staffChatBox"); return !!(el && el.offsetParent !== null); };
let lastChatPoll = 0;
sync.add("queue", { priority: 1, everyMs: 15000, when: () => st.sess && navigator.onLine, run: async () => { if ((await qCount()) > 0) await syncQueue(); } });
sync.add("session", { priority: 2, everyMs: APP_CONFIG.AUTO_SYNC_INTERVAL_MS, when: () => st.sess && navigator.onLine, run: refreshSessionLive });
sync.add("attendance", { priority: 3, everyMs: 300000, when: () => st.sess && navigator.onLine, run: () => loadAttendance(true) });
sync.add("chat", { priority: 9, everyMs: 20000, when: () => st.sess && navigator.onLine, run: async () => {
  if (!chatVisible() && Date.now() - lastChatPoll < 80000) return;
  lastChatPoll = Date.now();
  await staffComms.pollOnce();
} });
sync.start();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && st.sess) loadAttendance(false);
});
document.addEventListener("visibilitychange", () => { if (document.hidden && st.qrOn) { try { stopQr(); } catch (_) {} } });
