/**
 * Attandance Pro - Shivtrix Enterprises (v9.0 Config)
 * Sync cadence: once every 40 seconds automatically + 1-tap Manual Sync button.
 */
export const APP_CONFIG = {
  APP_NAME: "Attandance Pro",
  COMPANY_BRAND: "Shivtrix Enterprises",
  SUPPORT_PHONE: "+91 84240 08055",
  MASTER_API_URL: "", // Paste your Google Apps Script /exec URL here
  AUTO_SYNC_INTERVAL_MS: 40000, // Sync once in 40 seconds
  REQUEST_TIMEOUT_MS: 30000,
  MAX_GPS_ACCURACY_METERS: 35,
  GPS_WARMUP_TIMEOUT_MS: 10000,
  REQUIRED_BLINKS: 2,
  LOW_LIGHT_FALLBACK_MS: 9000,
  AUTO_NIGHT_FLASH_START_HR: 18,
  AUTO_NIGHT_FLASH_END_HR: 6
};

const API_KEY = "attpro_master_api_url";

export function getMasterApiUrl() {
  // Do not accept an API endpoint from query parameters: a crafted link could redirect
  // session tokens to an attacker-controlled endpoint.
  const saved = localStorage.getItem(API_KEY);
  if (isTrustedAppsScriptUrl(saved)) return saved;
  return isTrustedAppsScriptUrl(APP_CONFIG.MASTER_API_URL) ? APP_CONFIG.MASTER_API_URL : "";
}

function isTrustedAppsScriptUrl(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "https:" && u.hostname === "script.google.com" &&
      /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u.pathname);
  } catch (_) { return false; }
}

export function setMasterApiUrl(url) {
  const clean = String(url || "").trim();
  if (!isTrustedAppsScriptUrl(clean)) throw new Error("Use your official https://script.google.com/macros/s/.../exec URL.");
  localStorage.setItem(API_KEY, clean);
}

async function postOnce(url, bodyStr, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      redirect: "follow",
      signal: ctrl.signal,
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: bodyStr
    });
    if (!res.ok) throw new Error(`Server returned HTTP ${res.status}`);
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error("Server returned non-JSON response. Check Apps Script deployment access (Anyone).");
    }
    if (!data || data.status !== "ok") {
      const apiError = new Error(data?.message || "Server rejected request.");
      apiError.isApiError = true;
      throw apiError;
    }
    return data;
  } catch (err) {
    if (err.name === "AbortError") throw new Error("Request timed out. Please retry.");
    if (err.message === "Failed to fetch" || err.message === "Load failed") {
      throw new Error("Connection error reaching server. Check internet or Apps Script Web App access (Anyone).");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function apiCall(payload) {
  const url = getMasterApiUrl();
  if (!isTrustedAppsScriptUrl(url)) {
    throw new Error("Server URL not set. Paste your /exec URL on Home or in config.js.");
  }
  const body = { ...payload };
  const loginActions = ["super_login", "admin_login"];
  if (!body.auth_token && loginActions.indexOf(body.action) === -1 && body.action !== "client_auth") {
    const staffScoped = ["client_punch", "client_request_leave", "client_get_attendance"].indexOf(body.action) >= 0 ||
      (String(body.action || "").startsWith("chat_") && !sessionStorage.getItem("attpro_auth_token"));
    body.auth_token = staffScoped
      ? (localStorage.getItem("attpro_client_token") || "")
      : (sessionStorage.getItem("attpro_auth_token") || localStorage.getItem("attpro_client_token") || "");
  }
  const bodyStr = JSON.stringify(body);
  try {
    return await postOnce(url, bodyStr, APP_CONFIG.REQUEST_TIMEOUT_MS);
  } catch (err) {
    if (err && err.isApiError) throw err; // Never repeat failed password attempts or mutating API errors.
    await new Promise((r) => setTimeout(r, 600));
    return await postOnce(url, bodyStr, APP_CONFIG.REQUEST_TIMEOUT_MS);
  }
}
