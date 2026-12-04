#!/usr/bin/env node
/**
 * Attandance Pro - adds the Android permissions the app needs.
 *
 * ROOT CAUSE of "app never asks for camera permission": the CI builds run
 * `npx cap add android`, which generates a manifest with INTERNET only. Without
 * <uses-permission CAMERA> Android never shows the permission dialog, so
 * getUserMedia() (QR scan + blink selfie) fails silently. Same for GPS.
 *
 * Usage: node scripts/patch-android-manifest.js <path/to/AndroidManifest.xml>
 */
const fs = require("fs");
const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error("Manifest not found:", file); process.exit(1); }

let xml = fs.readFileSync(file, "utf8");

const permissions = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.CAMERA",
  "android.permission.ACCESS_FINE_LOCATION",
  "android.permission.ACCESS_COARSE_LOCATION",
  "android.permission.MODIFY_AUDIO_SETTINGS"
];
// required="false" so the APK still installs on devices missing one of these features.
const features = [
  "android.hardware.camera",
  "android.hardware.camera.autofocus",
  "android.hardware.camera.front",
  "android.hardware.location.gps"
];

let add = "";
permissions.forEach((p) => {
  if (!xml.includes(`android:name="${p}"`)) add += `    <uses-permission android:name="${p}" />\n`;
});
features.forEach((f) => {
  if (!xml.includes(`android:name="${f}"`)) add += `    <uses-feature android:name="${f}" android:required="false" />\n`;
});

if (add) {
  if (!xml.includes("</manifest>")) { console.error("Invalid manifest (no </manifest>)"); process.exit(1); }
  xml = xml.replace("</manifest>", "\n    <!-- Added by scripts/patch-android-manifest.js -->\n" + add + "</manifest>");
  fs.writeFileSync(file, xml);
}

// Verify
const out = fs.readFileSync(file, "utf8");
const missing = permissions.filter((p) => !out.includes(`android:name="${p}"`));
if (missing.length) { console.error("Missing after patch:", missing.join(", ")); process.exit(1); }
console.log("AndroidManifest OK: camera, location & network permissions present.");
