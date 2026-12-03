import { FaceLandmarker, FilesetResolver } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21";
import { APP_CONFIG, apiCall } from "./config.js";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}

const SESS_KEY = "attpro_client_v5";
const DB_NAME = "AttProOfflineDB";
const STORE = "punches";

const st = {
  sess: JSON.parse(localStorage.getItem(SESS_KEY) || "null"),
  punch: "CHECK_IN",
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

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "record_id" });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function qPut(item) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(item);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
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

async function qDel(id) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}

function getIST() {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
  }).format(new Date());
}

function isNight() {
  const hr = parseInt(new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }).formatToParts(new Date()).find((p) => p.type === "hour")?.value || "12", 10);
  return hr >= APP_CONFIG.AUTO_NIGHT_FLASH_START_HR || hr < APP_CONFIG.AUTO_NIGHT_FLASH_END_HR;
}

setInterval(() => {
  if (st.sess) document.getElementById("pMeta").textContent = `${st.sess.staff.staff_id} • ${getIST()}`;
}, 1000);

function updateNet() {
  const el = document.getElementById("netPill");
  if (navigator.onLine) {
    el.textContent = "ONLINE";
    el.className = "pill green";
    syncQueue();
  } else {
    el.textContent = "OFFLINE";
    el.className = "pill red";
  }
}
window.addEventListener("online", updateNet);
window.addEventListener("offline", updateNet);

async function updQ() {
  const n = (await qAll()).length;
  document.getElementById("qPill").textContent = `Q: ${n}`;
  return n;
}

const up = new URLSearchParams(window.location.search);
if (up.get("company")) document.getElementById("cCid").value = up.get("company");
if (up.get("staff")) document.getElementById("cSid").value = up.get("staff");

function enterApp() {
  document.getElementById("cTitle").textContent = st.sess.company.company_name;
  document.getElementById("cSub").textContent = `Attandance Pro • ${st.sess.company.company_id}`;
  document.getElementById("pName").textContent = `${st.sess.staff.full_name} (${st.sess.staff.role})`;
  document.getElementById("authCard").classList.add("hidden");
  ["staffBar", "scanCard", "histCard"].forEach((id) => document.getElementById(id).classList.remove("hidden"));

  const sel = document.getElementById("demoSel");
  sel.innerHTML = "";
  Object.entries(st.sess.checkpoints || {}).forEach(([id, cp]) => {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = `${id} — ${cp.name}`;
    sel.appendChild(o);
  });
  updQ();
  loadHist();
  refreshCheckpointsQuietly();
}

async function refreshCheckpointsQuietly() {
  if (!st.sess || !navigator.onLine) return;
  try {
    const d = await apiCall({
      action: "client_auth",
      company_id: st.sess.company.company_id,
      staff_id: st.sess.staff.staff_id
    });
    if (d && d.checkpoints) {
      st.sess.checkpoints = d.checkpoints;
      st.sess.company = d.company;
      localStorage.setItem(SESS_KEY, JSON.stringify(st.sess));
      const sel = document.getElementById("demoSel");
      if (sel) {
        sel.innerHTML = "";
        Object.entries(st.sess.checkpoints).forEach(([id, cp]) => {
          const o = document.createElement("option");
          o.value = id;
          o.textContent = `${id} — ${cp.name}`;
          sel.appendChild(o);
        });
      }
    }
  } catch (_) {}
}

document.getElementById("cLoginBtn").addEventListener("click", async () => {
  const cid = document.getElementById("cCid").value.trim();
  const sid = document.getElementById("cSid").value.trim();
  const m = document.getElementById("cAuthMsg");
  if (!cid || !sid) { m.className = "alert error"; m.textContent = "Enter Company ID and Staff ID."; m.classList.remove("hidden"); return; }
  m.className = "alert info"; m.textContent = "Verifying..."; m.classList.remove("hidden");
  try {
    const d = await apiCall({ action: "client_auth", company_id: cid, staff_id: sid });
    st.sess = { company: d.company, staff: d.staff, checkpoints: d.checkpoints };
    localStorage.setItem(SESS_KEY, JSON.stringify(st.sess));
    m.classList.add("hidden");
    enterApp();
  } catch (e) { m.className = "alert error"; m.textContent = e.message; }
});

document.getElementById("cExitBtn").addEventListener("click", async () => {
  await stopQr(); stopGps(); stopBlink();
  localStorage.removeItem(SESS_KEY);
  location.reload();
});

document.querySelectorAll(".act-btn").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll(".act-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    st.punch = b.getAttribute("data-p");
  });
});

document.getElementById("demoChk").addEventListener("change", (e) => {
  document.getElementById("demoBox").classList.toggle("hidden", !e.target.checked);
});
document.getElementById("demoGoBtn").addEventListener("click", () => {
  const v = document.getElementById("demoSel").value;
  if (v) onQr(v);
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

  // If QR ID not in local cache yet, auto-sync latest checkpoints from server once
  if (!cps[id] && navigator.onLine) {
    qm.className = "alert info";
    qm.textContent = `Scanned "${id}" — checking latest site list...`;
    qm.classList.remove("hidden");
    await refreshCheckpointsQuietly();
    cps = st.sess?.checkpoints || {};
  }

  if (!cps[id]) {
    qm.className = "alert error";
    qm.textContent = `Unknown QR "${id}". Register this ID in Business Admin first.`;
    qm.classList.remove("hidden");
    return;
  }

  st.qrBusy = true;
  await stopQr();
  st.cpId = id;
  st.cp = cps[id];
  document.getElementById("scanCard").classList.add("hidden");
  startGps();
}

async function startCameraWithSource(cameraConfig) {
  const qm = document.getElementById("qrMsg");
  st.qr = new window.Html5Qrcode("qrBox", {
    verbose: false,
    experimentalFeatures: { useBarCodeDetectorIfSupported: true }
  });

  const scanCfg = {
    fps: 12,
    qrbox: (vw, vh) => {
      const side = Math.max(180, Math.floor(Math.min(vw, vh) * 0.78));
      return { width: side, height: side };
    },
    disableFlip: false
  };

  await st.qr.start(cameraConfig, scanCfg, (t) => onQr(t), () => {});
  st.qrOn = true;
  document.getElementById("startQrBtn").classList.add("hidden");
  document.getElementById("qrCamControls").classList.remove("hidden");
  qm.className = "alert info";
  qm.textContent = "Point rear camera at checkpoint QR code.";
}

document.getElementById("startQrBtn").addEventListener("click", async () => {
  if (st.qrOn) return;
  const qm = document.getElementById("qrMsg");
  qm.className = "alert info"; qm.textContent = "Opening rear camera..."; qm.classList.remove("hidden");
  if (typeof window.Html5Qrcode === "undefined") {
    qm.className = "alert error"; qm.textContent = "QR scanner library not loaded. Check connection.";
    return;
  }

  try {
    // Enumerate cameras so we can select the primary rear lens and allow switching
    const cams = await window.Html5Qrcode.getCameras();
    if (cams && cams.length > 0) {
      st.cameras = cams;
      const backIdx = cams.findIndex((c) => /back|rear|environment/i.test(c.label));
      st.camIdx = backIdx !== -1 ? backIdx : cams.length - 1;
    }
  } catch (_) {}

  try {
    if (st.cameras.length > 0) {
      await startCameraWithSource(st.cameras[st.camIdx].id);
    } else {
      await startCameraWithSource({ facingMode: "environment" });
    }
  } catch (_) {
    try {
      await startCameraWithSource({ facingMode: "environment" });
    } catch (err2) {
      st.qrOn = false;
      qm.className = "alert error";
      qm.textContent = "Camera blocked or busy. Allow camera permission or use 'Scan QR from Camera Photo' below.";
    }
  }
});

document.getElementById("switchCamBtn").addEventListener("click", async () => {
  if (!st.cameras || st.cameras.length < 2) {
    const qm = document.getElementById("qrMsg");
    qm.className = "alert warn";
    qm.textContent = "Only one camera lens detected on this device.";
    qm.classList.remove("hidden");
    return;
  }
  await stopQr();
  st.camIdx = (st.camIdx + 1) % st.cameras.length;
  const qm = document.getElementById("qrMsg");
  qm.className = "alert info";
  qm.textContent = `Switching to lens ${st.camIdx + 1}/${st.cameras.length}...`;
  qm.classList.remove("hidden");
  try {
    await startCameraWithSource(st.cameras[st.camIdx].id);
  } catch (e) {
    qm.className = "alert error";
    qm.textContent = "Failed switching lens: " + e.message;
  }
});

document.getElementById("stopQrBtn").addEventListener("click", stopQr);

// Photo / File QR Scan Fallback (works on every Android camera app)
document.getElementById("scanPhotoBtn").addEventListener("click", () => {
  document.getElementById("qrFileInput").click();
});

document.getElementById("qrFileInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const qm = document.getElementById("qrMsg");
  qm.className = "alert info";
  qm.textContent = "Reading QR from photo...";
  qm.classList.remove("hidden");

  await stopQr();
  try {
    const fileScanner = new window.Html5Qrcode("qrBox", {
      verbose: false,
      experimentalFeatures: { useBarCodeDetectorIfSupported: true }
    });
    const decoded = await fileScanner.scanFile(file, false);
    try { fileScanner.clear(); } catch (_) {}
    e.target.value = "";
    onQr(decoded);
  } catch (_) {
    e.target.value = "";
    qm.className = "alert error";
    qm.textContent = "Could not detect a clear QR code in that photo. Hold steady and try again.";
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

function startGps() {
  stopGps();
  const rad = st.cp.radius_m || st.sess.company.geofence_m || 40;
  document.getElementById("gpsCard").classList.remove("hidden");
  document.getElementById("retryGpsBtn").classList.add("hidden");
  document.getElementById("radLbl").textContent = rad;
  document.getElementById("cpLbl").textContent = `${st.cpId} (${st.cp.name})`;
  document.getElementById("dVal").textContent = "--";
  document.getElementById("aVal").textContent = "--";
  const gm = document.getElementById("gpsMsg");
  gm.className = "alert info"; gm.textContent = "Acquiring GPS lock...";

  if (document.getElementById("demoChk").checked) {
    st.gps = { lat: st.cp.lat, lng: st.cp.lng, accuracy: 6 };
    st.dist = 1.1;
    document.getElementById("dVal").textContent = "1.1m";
    document.getElementById("aVal").textContent = "±6m";
    gm.className = "alert success"; gm.textContent = "Test Mode Verified. Opening selfie cam...";
    setTimeout(() => { document.getElementById("gpsCard").classList.add("hidden"); startBlink(); }, 600);
    return;
  }

  let best = null;
  st.gpsWatch = navigator.geolocation.watchPosition(
    (p) => {
      const { latitude, longitude, accuracy } = p.coords;
      const d = distM(latitude, longitude, st.cp.lat, st.cp.lng);
      if (!best || accuracy < best.accuracy) best = { accuracy };
      document.getElementById("dVal").textContent = `${d.toFixed(1)}m`;
      document.getElementById("aVal").textContent = `±${Math.round(accuracy)}m`;
      if (accuracy <= APP_CONFIG.MAX_GPS_ACCURACY_METERS) {
        stopGps();
        if (d > rad) {
          gm.className = "alert error"; gm.textContent = `Out of zone: ${d.toFixed(1)}m away (limit ${rad}m).`;
          document.getElementById("retryGpsBtn").classList.remove("hidden");
          return;
        }
        st.gps = { lat: latitude, lng: longitude, accuracy: Math.round(accuracy) };
        st.dist = Number(d.toFixed(1));
        gm.className = "alert success"; gm.textContent = `Verified (${st.dist}m). Opening blink cam...`;
        setTimeout(() => { document.getElementById("gpsCard").classList.add("hidden"); startBlink(); }, 600);
      }
    },
    (e) => { stopGps(); gm.className = "alert error"; gm.textContent = e.message; document.getElementById("retryGpsBtn").classList.remove("hidden"); },
    { enableHighAccuracy: true, timeout: APP_CONFIG.GPS_WARMUP_TIMEOUT_MS, maximumAge: 0 }
  );

  st.gpsTimer = setTimeout(() => {
    stopGps();
    gm.className = "alert warn";
    gm.textContent = best ? `Weak GPS (±${Math.round(best.accuracy)}m). Step into open sky & Retry.` : "GPS timeout. Enable Location & Retry.";
    document.getElementById("retryGpsBtn").classList.remove("hidden");
  }, APP_CONFIG.GPS_WARMUP_TIMEOUT_MS);
}

document.getElementById("retryGpsBtn").addEventListener("click", startGps);
document.getElementById("backQrBtn").addEventListener("click", () => {
  stopGps();
  document.getElementById("gpsCard").classList.add("hidden");
  document.getElementById("scanCard").classList.remove("hidden");
});

async function initFL() {
  if (st.fl) return;
  const v = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm");
  const model = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
  try {
    st.fl = await FaceLandmarker.createFromOptions(v, { baseOptions: { modelAssetPath: model, delegate: "GPU" }, outputFaceBlendshapes: true, runningMode: "VIDEO", numFaces: 1 });
  } catch (_) {
    st.fl = await FaceLandmarker.createFromOptions(v, { baseOptions: { modelAssetPath: model, delegate: "CPU" }, outputFaceBlendshapes: true, runningMode: "VIDEO", numFaces: 1 });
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
  fb.classList.add("hidden");
  st.blinks = 0; st.closed = false; st.detecting = true;
  if (isNight()) document.body.classList.add("night-flash");
  bm.className = "alert warn"; bm.textContent = "Starting blink AI...";

  st.fbTimer = setTimeout(() => { if (st.detecting) fb.classList.remove("hidden"); }, APP_CONFIG.LOW_LIGHT_FALLBACK_MS);

  try {
    st.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 480 }, height: { ideal: 480 } }, audio: false });
    vid.srcObject = st.stream;
    await vid.play();
  } catch (_) { bm.className = "alert error"; bm.textContent = "Front camera denied."; return; }

  try {
    await initFL();
    bm.textContent = `Blink twice (0 / ${APP_CONFIG.REQUIRED_BLINKS})`;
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
  } catch (_) { bm.textContent = "Use Low-Light Manual Capture below."; fb.classList.remove("hidden"); }
}

document.getElementById("flashBtn").addEventListener("click", () => document.body.classList.toggle("night-flash"));
document.getElementById("fbBtn").addEventListener("click", () => finishPunch(false));
document.getElementById("cancelBlinkBtn").addEventListener("click", () => {
  stopBlink();
  document.getElementById("blinkCard").classList.add("hidden");
  document.getElementById("scanCard").classList.remove("hidden");
});

async function finishPunch(ok) {
  const vid = document.getElementById("sVid");
  const can = document.getElementById("sCan");
  const sz = 400;
  can.width = sz; can.height = sz;
  const ctx = can.getContext("2d");
  const vw = vid.videoWidth || sz, vh = vid.videoHeight || sz, side = Math.min(vw, vh);
  ctx.drawImage(vid, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, sz, sz);

  const ist = getIST(), ep = Date.now();
  ctx.fillStyle = "rgba(7,11,20,0.78)";
  ctx.fillRect(0, sz - 36, sz, 36);
  ctx.fillStyle = "#fff";
  ctx.font = "bold 11px monospace";
  ctx.fillText(`${st.sess.company.company_id} | ${st.sess.staff.staff_id} | ${st.cpId}`, 8, sz - 20);
  ctx.fillText(`${st.punch} | ${ist} IST`, 8, sz - 6);

  const b64 = can.toDataURL("image/jpeg", 0.68);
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
    liveness_status: ok ? "BLINK_VERIFIED" : "LOW_LIGHT_FALLBACK",
    selfie_base64: b64
  };

  await qPut(rec);
  await updQ();
  document.getElementById("doneCard").classList.remove("hidden");
  document.getElementById("doneSummary").innerHTML = `
    <div><strong>${rec.punch_type}</strong> @ ${rec.checkpoint_id} (${rec.distance_m}m)</div>
    <div class="small muted">${rec.record_id} &bull; ${rec.device_ist_time} &bull; ${rec.liveness_status}</div>
  `;
  syncQueue();
}

async function syncQueue() {
  if (st.syncing) return;
  const sm = document.getElementById("syncMsg");
  const items = await qAll();
  if (!items.length) { if (sm) { sm.className = "alert success"; sm.textContent = "All synced to Company Sheet."; } return; }
  if (!navigator.onLine) { if (sm) { sm.className = "alert warn"; sm.textContent = `Offline: ${items.length} queued.`; } return; }

  st.syncing = true;
  if (sm) { sm.className = "alert info"; sm.textContent = `Syncing ${items.length}...`; }
  let done = 0;
  for (const it of items) {
    try { await apiCall(it); await qDel(it.record_id); done++; } catch (_) { break; }
  }
  st.syncing = false;
  const rem = await updQ();
  if (rem === 0) {
    if (sm) { sm.className = "alert success"; sm.textContent = `Synced ${done} punch(es) live.`; }
    loadHist();
  } else if (sm) {
    sm.className = "alert warn"; sm.textContent = `${rem} queued — retrying automatically.`;
  }
}

async function loadHist() {
  if (!st.sess || !navigator.onLine) return;
  const box = document.getElementById("histList");
  try {
    const r = await apiCall({ action: "client_my_logs", company_id: st.sess.company.company_id, staff_id: st.sess.staff.staff_id });
    const l = r.logs || [];
    box.innerHTML = l.length ? l.slice(0, 6).map((x) => `
      <div style="padding:6px 0; border-bottom:1px solid var(--border); display:flex; justify-content:space-between;">
        <span><strong>${x.punch_type}</strong> @ ${x.checkpoint_id}</span>
        <span class="muted">${x.server_sync_ist.split(",")[1] || x.server_sync_ist}</span>
      </div>
    `).join("") : "No punches yet.";
  } catch (_) {}
}

document.getElementById("syncBtn").addEventListener("click", syncQueue);
document.getElementById("refHistBtn").addEventListener("click", loadHist);
document.getElementById("nextBtn").addEventListener("click", () => {
  document.getElementById("doneCard").classList.add("hidden");
  document.getElementById("scanCard").classList.remove("hidden");
  document.getElementById("qrMsg").classList.add("hidden");
});

updateNet();
if (st.sess) enterApp();
