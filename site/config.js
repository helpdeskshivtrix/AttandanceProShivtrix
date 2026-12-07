/**
 * Attandance Pro - Shivtrix Enterprises (v11.0 Cloudflare Edge Edition)
 * Sync cadence: once every 40 seconds automatically + 1-tap Manual Sync button.
 */
export const APP_CONFIG = {
  APP_NAME: "Attandance Pro",
  COMPANY_BRAND: "Shivtrix Enterprises",
  SUPPORT_PHONE: "+91 84240 08055",
  MASTER_API_URL: "https://attandance-pro-api.helpdesk-shivtrix-co-in.workers.dev/", // Optional: hardcode your https://attandance-pro-api.<subdomain>.workers.dev URL here
  AUTO_SYNC_INTERVAL_MS: 60000,
  REQUEST_TIMEOUT_MS: 15000,
  READ_TIMEOUT_MS: 10000,
  PUNCH_TIMEOUT_MS: 20000,
  BATCH_TIMEOUT_MS: 30000,
  LONG_TIMEOUT_MS: 45000,
  MAX_GPS_ACCURACY_METERS: 1000,
  GPS_WARMUP_TIMEOUT_MS: 10000,
  REQUIRED_BLINKS: 2,
  LOW_LIGHT_FALLBACK_MS: 9000,
  AUTO_NIGHT_FLASH_START_HR: 18,
  AUTO_NIGHT_FLASH_END_HR: 6
};

const API_KEY = "attpro_master_api_url";

export function getMasterApiUrl() {
  const saved = localStorage.getItem(API_KEY);
  if (isTrustedApiUrl(saved)) return saved;
  return isTrustedApiUrl(APP_CONFIG.MASTER_API_URL) ? APP_CONFIG.MASTER_API_URL : "";
}

function isTrustedApiUrl(value) {
  try {
    const u = new URL(String(value || "").trim());
    if (u.protocol !== "https:") return false;
    // Allow Cloudflare Workers (*.workers.dev), custom HTTPS domains, or legacy Apps Script
    return Boolean(u.hostname && u.hostname.includes("."));
  } catch (_) { return false; }
}

export function setMasterApiUrl(url) {
  const clean = String(url || "").trim().replace(/\/+$/, "");
  if (!isTrustedApiUrl(clean)) throw new Error("Enter a valid HTTPS Cloudflare Worker URL (e.g. https://attandance-pro-api.helpdesk-shivtrix-co-in.workers.dev).");
  localStorage.setItem(API_KEY, clean);
}

const READ_ACTIONS = ["client_auth", "client_get_attendance", "chat_poll", "admin_get_dashboard", "super_list_tenants"];
const IDEMPOTENT_ACTIONS = ["client_punch", "client_punch_batch"];
const LONG_ACTIONS = ["admin_backup_and_prune"];
const LOGIN_ACTIONS = ["super_login", "admin_login"];

function timeoutFor(action) {
  if (READ_ACTIONS.indexOf(action) >= 0) return APP_CONFIG.READ_TIMEOUT_MS;
  if (action === "client_punch") return APP_CONFIG.PUNCH_TIMEOUT_MS;
  if (action === "client_punch_batch") return APP_CONFIG.BATCH_TIMEOUT_MS;
  if (LONG_ACTIONS.indexOf(action) >= 0) return APP_CONFIG.LONG_TIMEOUT_MS;
  return APP_CONFIG.REQUEST_TIMEOUT_MS;
}

function sleepMs(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function postOnce(url, bodyStr, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      redirect: "follow",
      signal: ctrl.signal,
      credentials: "omit",
      cache: "no-store",
      headers: { "Content-Type": "application/json;charset=utf-8" },
      body: bodyStr
    });
    if (!res.ok) {
      const e = new Error(`Server returned HTTP ${res.status}`);
      e.httpStatus = res.status;
      throw e;
    }
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      const e = new Error("Server returned non-JSON response. Verify your Cloudflare Worker URL.");
      e.notJson = true;
      throw e;
    }
    if (!data || data.status !== "ok") {
      const apiError = new Error(data?.message || "Server rejected request.");
      apiError.isApiError = true;
      throw apiError;
    }
    return data;
  } catch (err) {
    if (err.name === "AbortError") { const e = new Error("Request timed out. Please retry."); e.isTimeout = true; throw e; }
    if (err.message === "Failed to fetch" || err.message === "Load failed" || err.message === "NetworkError when attempting to fetch resource.") {
      const e = new Error("Connection error reaching Cloudflare Worker. Check internet or Worker URL.");
      e.isNetwork = true;
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const inflightReads = new Map();

export function isOnline() { return typeof navigator === "undefined" || navigator.onLine !== false; }

export async function apiCall(payload) {
  const url = getMasterApiUrl();
  if (!isTrustedApiUrl(url)) {
    throw new Error("Server URL not set. Paste your Cloudflare Worker URL on Home or in config.js.");
  }
  if (!isOnline()) {
    const e = new Error("You are offline. Changes will sync when the connection returns.");
    e.isNetwork = true; e.isOffline = true;
    throw e;
  }
  const body = { ...payload };
  const action = String(body.action || "");
  if (!body.auth_token && LOGIN_ACTIONS.indexOf(action) === -1 && action !== "client_auth") {
    const staffScoped = ["client_punch", "client_punch_batch", "client_request_leave", "client_get_attendance"].indexOf(action) >= 0 ||
      (action.startsWith("chat_") && !sessionStorage.getItem("attpro_auth_token"));
    body.auth_token = staffScoped
      ? (localStorage.getItem("attpro_client_token") || "")
      : (sessionStorage.getItem("attpro_auth_token") || localStorage.getItem("attpro_client_token") || "");
  }
  const bodyStr = JSON.stringify(body);
  const timeout = timeoutFor(action);
  const isRead = READ_ACTIONS.indexOf(action) >= 0;
  const isIdem = IDEMPOTENT_ACTIONS.indexOf(action) >= 0;

  if (isRead && inflightReads.has(bodyStr)) return inflightReads.get(bodyStr);

  const run = async () => {
    const maxAttempts = isRead ? 3 : (isIdem ? 2 : 1);
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await postOnce(url, bodyStr, timeout);
      } catch (err) {
        lastErr = err;
        if (err && err.isApiError) throw err;
        if (err && err.notJson) throw err;
        if (err && err.httpStatus && err.httpStatus >= 400 && err.httpStatus < 500 && err.httpStatus !== 429) throw err;
        if (attempt >= maxAttempts) break;
        if (!isOnline()) break;
        if (!isRead && err && err.isTimeout) break;
        const backoff = Math.min(3000, 500 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 200);
        await sleepMs(backoff);
      }
    }
    throw lastErr;
  };

  if (!isRead) return run();
  const p = run().finally(() => inflightReads.delete(bodyStr));
  inflightReads.set(bodyStr, p);
  return p;
}
