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
  REQUEST_TIMEOUT_MS: 16000,
  MAX_GPS_ACCURACY_METERS: 35,
  GPS_WARMUP_TIMEOUT_MS: 10000,
  REQUIRED_BLINKS: 2,
  LOW_LIGHT_FALLBACK_MS: 9000,
  AUTO_NIGHT_FLASH_START_HR: 18,
  AUTO_NIGHT_FLASH_END_HR: 6
};

const API_KEY = "attpro_master_api_url";

export function getMasterApiUrl() {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("api");
  if (fromUrl && fromUrl.startsWith("https://")) {
    localStorage.setItem(API_KEY, fromUrl.trim());
    return fromUrl.trim();
  }
  const saved = localStorage.getItem(API_KEY);
  if (saved && saved.startsWith("https://")) return saved;
  return APP_CONFIG.MASTER_API_URL || "";
}

export function setMasterApiUrl(url) {
  localStorage.setItem(API_KEY, url.trim());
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
      throw new Error(data?.message || "Server rejected request.");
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
  if (!url || !url.startsWith("https://")) {
    throw new Error("Server URL not set. Paste your /exec URL on Home or in config.js.");
  }
  const bodyStr = JSON.stringify(payload);
  try {
    return await postOnce(url, bodyStr, APP_CONFIG.REQUEST_TIMEOUT_MS);
  } catch (_) {
    await new Promise((r) => setTimeout(r, 600));
    return await postOnce(url, bodyStr, APP_CONFIG.REQUEST_TIMEOUT_MS);
  }
}
