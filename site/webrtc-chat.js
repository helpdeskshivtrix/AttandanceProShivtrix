import { apiCall } from "./config.js";

/**
 * Attandance Pro Quick Chat Controller
 * Stores messages in Google Sheets (Quick_Chat) and auto-deletes after session close or 7 days.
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

  function setStatus(txt) {
    if (typeof onStatus === "function") onStatus(txt);
  }

  function norm(v) {
    return String(v || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "_");
  }

  async function sendTextMessage(text) {
    const trimmed = String(text || "").trim();
    const cid = norm(getCompanyId());
    const sid = norm(getSenderId());
    const pid = norm(getPeerId() || (sid === "ADMIN" ? "ALL" : "ADMIN"));
    if (!trimmed) return;
    if (!cid || !sid) {
      setStatus("Sign in first to send messages.");
      return;
    }
    setStatus("Sending...");
    await apiCall({
      action: "chat_send",
      auth_token: sid === "ADMIN" ? (sessionStorage.getItem("attpro_auth_token") || "") : (localStorage.getItem("attpro_client_token") || ""),
      company_id: cid,
      sender_id: sid,
      sender_name: String(getSenderName() || sid).trim(),
      peer_id: pid,
      msg_type: "TEXT",
      text: trimmed
    });
    setStatus("Sent");
    await pollOnce();
  }

  async function clearSessionChat() {
    const cid = norm(getCompanyId());
    const ownerId = norm(getSenderId());
    const peerId = norm(getPeerId() || "");
    if (!cid || !ownerId) return;
    setStatus("Clearing session chat...");
    await apiCall({
      action: "chat_clear_session",
      auth_token: ownerId === "ADMIN" ? (sessionStorage.getItem("attpro_auth_token") || "") : (localStorage.getItem("attpro_client_token") || ""),
      company_id: cid,
      owner_id: ownerId,
      peer_id: peerId && peerId !== "ALL" ? peerId : ""
    });
    setStatus("Session chat cleared.");
    if (typeof onTextMessages === "function") onTextMessages([]);
  }

  async function pollOnce() {
    const cid = norm(getCompanyId());
    const vid = norm(getSenderId());
    if (!cid || !vid) return;
    try {
      const pid = norm(getPeerId() || "");
      const res = await apiCall({
        action: "chat_poll",
        auth_token: vid === "ADMIN" ? (sessionStorage.getItem("attpro_auth_token") || "") : (localStorage.getItem("attpro_client_token") || ""),
        company_id: cid,
        viewer_id: vid,
        peer_id: pid && pid !== "ALL" ? pid : ""
      });
      const chats = (res.messages || []).filter((m) => m.msg_type === "TEXT");
      if (typeof onTextMessages === "function") onTextMessages(chats);
    } catch (_) {}
  }

  function startPolling(intervalMs = 8000) {
    stopPolling();
    pollOnce();
    pollTimer = setInterval(pollOnce, intervalMs);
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
