/**
 * Attandance Pro - Shivtrix Enterprises | Central SaaS Config
 * Paste your deployed Google Apps Script Web App URL (/exec) below.
 */
export const APP_CONFIG = {
  APP_NAME: "Attandance Pro",
  COMPANY_BRAND: "Shivtrix Enterprises",
  FULL_TITLE: "Attandance Pro - Shivtrix Enterprises",
  SUPPORT_PHONE: "+91 84240 08055",
  SUPPORT_EMAIL: "shivtrix.co.in@gmail.com",

  // Paste your deployed Master SaaS Apps Script URL (/exec) here before pushing to GitHub:
  MASTER_API_URL: "",

  MAX_GPS_ACCURACY_METERS: 35,
  GPS_WARMUP_TIMEOUT_MS: 12000,
  REQUIRED_BLINKS: 2,
  LOW_LIGHT_FALLBACK_MS: 12000,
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

export async function apiCall(payload) {
  const url = getMasterApiUrl();
  if (!url || !url.startsWith("https://")) {
    throw new Error("Server URL not connected. Paste your Apps Script /exec URL on the Home Portal or in config.js.");
  }
  const res = await fetch(url, {
    method: "POST",
    redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.status !== "ok") {
    throw new Error(data?.message || "Server returned an error.");
  }
  return data;
}
