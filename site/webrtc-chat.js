import { apiCall } from "./config.js";

/**
 * Attandance Pro Quick Chat & WebRTC Audio/Video Call Controller
 * Signals & messages persist in Google Sheets (Quick_Chat) and auto-delete after 7 days or on session close.
 */
export function createCommsController({ getCompanyId, getSenderId, getSenderName, getPeerId, onStatus }) {
  let pc = null;
  let localStream = null;
  let remoteStream = null;
  let seenSignalIds = new Set();
  let lastChatEpoch = 0;
  let pollTimer = null;

  const iceConfig = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  };

  function setStatus(txt) {
    if (typeof onStatus === "function") onStatus(txt);
  }

  async function sendSignal(msgType, textObjOrStr) {
    const cid = getCompanyId();
    const sid = getSenderId();
    const pid = getPeerId();
    if (!cid || !sid || !pid || pid === "ALL") {
      setStatus("Select a specific Staff/Admin chat partner first.");
      return;
    }
    const payloadStr = typeof textObjOrStr === "string" ? textObjOrStr : JSON.stringify(textObjOrStr);
    return apiCall({
      action: "chat_send",
      company_id: cid,
      sender_id: sid,
      sender_name: getSenderName(),
      peer_id: pid,
      msg_type: msgType,
      text: payloadStr
    });
  }

  async function sendTextMessage(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed) return;
    await sendSignal("TEXT", trimmed);
  }

  async function clearSessionChat(closeCall = true) {
    if (closeCall) hangupWebRtc(false);
    const cid = getCompanyId();
    const ownerId = getSenderId();
    const peerId = getPeerId();
    if (!cid || !ownerId) return;
    await apiCall({
      action: "chat_clear_session",
      company_id: cid,
      owner_id: ownerId,
      peer_id: peerId && peerId !== "ALL" ? peerId : ""
    });
    lastChatEpoch = 0;
    seenSignalIds.clear();
    setStatus("Session chat & call logs cleared from sheet.");
  }

  function hangupWebRtc(notifyPeer = true) {
    if (notifyPeer) {
      sendSignal("CALL_END", "ENDED").catch(() => {});
    }
    if (pc) {
      try { pc.close(); } catch (_) {}
      pc = null;
    }
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }
    remoteStream = null;
    const remVid = document.getElementById("rtcRemoteVideo");
    const locVid = document.getElementById("rtcLocalVideo");
    if (remVid) remVid.srcObject = null;
    if (locVid) locVid.srcObject = null;
    setStatus("Call idle");
  }

  async function ensurePeerConnection(videoEnabled = true) {
    if (pc) return pc;
    pc = new RTCPeerConnection(iceConfig);
    remoteStream = new MediaStream();
    const remVid = document.getElementById("rtcRemoteVideo");
    if (remVid) remVid.srcObject = remoteStream;

    pc.ontrack = (event) => {
      event.streams[0]?.getTracks().forEach((tr) => remoteStream.addTrack(tr));
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal("WEBRTC_ICE", event.candidate.toJSON()).catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      setStatus(`WebRTC: ${pc.connectionState}`);
    };

    localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: videoEnabled ? { facingMode: "user", width: { ideal: 480 }, height: { ideal: 360 } } : false
    });
    const locVid = document.getElementById("rtcLocalVideo");
    if (locVid) locVid.srcObject = localStream;
    localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
    return pc;
  }

  async function startWebRtcCall(videoEnabled = true) {
    try {
      setStatus("Starting WebRTC call...");
      const conn = await ensurePeerConnection(videoEnabled);
      const offer = await conn.createOffer();
      await conn.setLocalDescription(offer);
      await sendSignal("WEBRTC_OFFER", offer);
      setStatus("Calling peer via WebRTC...");
    } catch (err) {
      setStatus("Call error: " + err.message);
    }
  }

  async function handleIncomingSignal(msg) {
    if (seenSignalIds.has(msg.msg_id)) return;
    seenSignalIds.add(msg.msg_id);
    if (msg.epoch_ms > lastChatEpoch) lastChatEpoch = msg.epoch_ms;

    const myId = getSenderId();
    if (msg.sender_id === myId) return;

    if (msg.msg_type === "WEBRTC_OFFER") {
      try {
        setStatus(`Incoming call from ${msg.sender_name || msg.sender_id}...`);
        const conn = await ensurePeerConnection(true);
        const offer = JSON.parse(msg.text);
        await conn.setRemoteDescription(new RTCSessionDescription(offer));
        const answer = await conn.createAnswer();
        await conn.setLocalDescription(answer);
        await sendSignal("WEBRTC_ANSWER", answer);
        setStatus("Connected via WebRTC!");
      } catch (err) {
        setStatus("Answer failed: " + err.message);
      }
    } else if (msg.msg_type === "WEBRTC_ANSWER") {
      try {
        if (pc) {
          const ans = JSON.parse(msg.text);
          await pc.setRemoteDescription(new RTCSessionDescription(ans));
          setStatus("Connected via WebRTC!");
        }
      } catch (_) {}
    } else if (msg.msg_type === "WEBRTC_ICE") {
      try {
        if (pc && pc.remoteDescription) {
          const cand = JSON.parse(msg.text);
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        }
      } catch (_) {}
    } else if (msg.msg_type === "CALL_END") {
      hangupWebRtc(false);
      setStatus("Call ended by peer.");
    }
  }

  async function pollOnce(onTextMessages) {
    const cid = getCompanyId();
    const vid = getSenderId();
    if (!cid || !vid) return;
    try {
      const res = await apiCall({
        action: "chat_poll",
        company_id: cid,
        viewer_id: vid,
        peer_id: getPeerId() || ""
      });
      const list = res.messages || [];
      const textMsgs = [];
      for (const m of list) {
        if (m.msg_type === "TEXT") {
          textMsgs.push(m);
        } else {
          await handleIncomingSignal(m);
        }
      }
      if (typeof onTextMessages === "function") onTextMessages(textMsgs);
    } catch (_) {}
  }

  function startPolling(onTextMessages, intervalMs = 6000) {
    stopPolling();
    pollOnce(onTextMessages);
    pollTimer = setInterval(() => pollOnce(onTextMessages), intervalMs);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  return {
    sendTextMessage,
    startWebRtcCall,
    hangupWebRtc,
    clearSessionChat,
    pollOnce,
    startPolling,
    stopPolling
  };
}
