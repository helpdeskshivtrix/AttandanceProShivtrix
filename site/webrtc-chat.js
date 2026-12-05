import { apiCall } from "./config.js";

/**
 * Attandance Pro Quick Chat Controller (v10.2)
 * Stores messages in Google Sheets (Quick_Chat) and auto-deletes after session close or 7 days.
 * Incremental: after the first load only NEW messages are requested (since_epoch); a full refresh
 * happens every 6th poll so messages deleted on the server also disappear here.
 */
export function createQuickChatController({
  getCompanyId,
  getSenderId,
  getSenderName,
  getPeerId,
  onStatus,
  onTextMessages
}) {
  let pollTimer = null;
  let inflight = null;
  let store = new Map();      // msg_id -> message
  let lastEpoch = 0;
  let pollCount = 0;
  let storeKey = "";

  function setStatus(txt) {
    if (typeof onStatus === "function") onStatus(txt);
  }

  function norm(v) {
    return String(v || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "_");
  }

  function tokenFor(id) {
    return id === "ADMIN" ? (sessionStorage.getItem("attpro_auth_token") || "") : (localStorage.getItem("attpro_client_token") || "");
  }

  function resetStore() { store = new Map(); lastEpoch = 0; pollCount = 0; }

  async function sendTextMessage(text) {
    const trimmed = String(text || "").trim().slice(0, 1000);
    const cid = norm(getCompanyId());
    const sid = norm(getSenderId());
    const pid = norm(getPeerId() || (sid === "ADMIN" ? "ALL" : "ADMIN"));
    if (!trimmed) return;
    if (!cid || !sid) {
      setStatus("Sign in first to send messages.");
      return;
    }
    setStatus("Sending...");
    try {
      await apiCall({
        action: "chat_send",
        auth_token: tokenFor(sid),
        company_id: cid,
        sender_id: sid,
        sender_name: String(getSenderName() || sid).trim(),
        peer_id: pid,
        msg_type: "TEXT",
        text: trimmed
      });
      setStatus("Sent");
    } catch (err) {
      setStatus("Not sent: " + (err && err.message ? err.message : "network problem"));
      return;
    }
    await pollOnce(true);
  }

  async function clearSessionChat() {
    const cid = norm(getCompanyId());
    const ownerId = norm(getSenderId());
    const peerId = norm(getPeerId() || "");
    if (!cid || !ownerId) return;
    setStatus("Clearing session chat...");
    try {
      await apiCall({
        action: "chat_clear_session",
        auth_token: tokenFor(ownerId),
        company_id: cid,
        owner_id: ownerId,
        peer_id: peerId && peerId !== "ALL" ? peerId : ""
      });
    } catch (err) {
      setStatus("Could not clear: " + (err && err.message ? err.message : "network problem"));
      return;
    }
    resetStore();
    setStatus("Session chat cleared.");
    if (typeof onTextMessages === "function") onTextMessages([]);
  }

  /** force=true polls even while the page is hidden (used right after sending). */
  function pollOnce(force) {
    if (inflight) return inflight;
    inflight = (async () => {
      const cid = norm(getCompanyId());
      const vid = norm(getSenderId());
      if (!cid || !vid) return;
      if (document.hidden && !force) return;
      if (!navigator.onLine) return;
      try {
        const pid = norm(getPeerId() || "");
        const peer = pid && pid !== "ALL" ? pid : "";
        const key = cid + "|" + vid + "|" + peer;
        if (key !== storeKey) { storeKey = key; resetStore(); }
        const full = lastEpoch === 0 || (++pollCount % 6 === 0);
        const res = await apiCall({
          action: "chat_poll",
          auth_token: tokenFor(vid),
          company_id: cid,
          viewer_id: vid,
          peer_id: peer,
          since_epoch: full ? 0 : lastEpoch
        });
        const incoming = (res.messages || []).filter((m) => m.msg_type === "TEXT");
        if (full) store = new Map();
        incoming.forEach((m) => {
          store.set(m.msg_id, m);
          if (Number(m.epoch_ms) > lastEpoch) lastEpoch = Number(m.epoch_ms);
        });
        const all = [...store.values()].sort((a, b) => a.epoch_ms - b.epoch_ms).slice(-80);
        if (full || incoming.length) {
          if (typeof onTextMessages === "function") onTextMessages(all);
        }
      } catch (_) { /* background poll: stay silent, the sync manager backs off */ }
    })().finally(() => { inflight = null; });
    return inflight;
  }

  // Kept for backward compatibility. The sync manager is the preferred scheduler.
  function startPolling(intervalMs = 20000) {
    stopPolling();
    pollOnce();
    pollTimer = setInterval(() => pollOnce(), intervalMs);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  return {
    sendTextMessage,
    clearSessionChat,
    pollOnce,
    startPolling,
    stopPolling
  };
}
