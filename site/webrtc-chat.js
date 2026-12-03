import { apiCall } from "./config.js";

/**
 * Attandance Pro Call & Video Call Engine (adapted from WhatsTrixPro call/video flow)
 * Handles Voice ('voice') and Video ('video') calls, incoming Answer/Decline prompt,
 * live Mic & Camera toggles, call timer, and clean track/peer teardown.
 */
export function createWhatsTrixCallEngine({
  getCompanyId,
  getSenderId,
  getSenderName,
  getPeerId,
  onStatus,
  onTextMessages
}) {
  let pc = null;
  let audioTrack = null;
  let videoTrack = null;
  let localStream = null;
  let remoteStream = null;
  let callKind = "voice"; // "voice" | "video"
  let inCall = false;
  let callStartMs = 0;
  let timerId = null;
  let pollTimer = null;
  const seenIds = new Set();

  const rtcConfig = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  };

  function setStatus(txt) {
    if (typeof onStatus === "function") onStatus(txt);
  }

  function formatDuration(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const m = String(Math.floor(sec / 60)).padStart(2, "0");
    const s = String(sec % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function startCallTimer() {
    stopCallTimer();
    callStartMs = Date.now();
    timerId = setInterval(() => {
      if (!inCall) return;
      const modeText = callKind === "video"
        ? "Video call · tap Camera to switch to voice"
        : "Voice call · tap Camera to switch to video";
      setStatus(`${modeText} (${formatDuration(Date.now() - callStartMs)})`);
    }, 1000);
  }

  function stopCallTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function createBlankVideoTrack() {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#1e2139";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    const stream = canvas.captureStream(5);
    return stream.getVideoTracks()[0] || null;
  }

  function applyLocalVideoPreview(track) {
    const locVid = document.getElementById("rtcLocalVideo");
    if (!locVid) return;
    if (track && track.kind === "video" && callKind === "video") {
      locVid.srcObject = new MediaStream([track]);
      locVid.style.display = "";
      locVid.style.transform = "scaleX(-1)";
    } else {
      locVid.srcObject = null;
      locVid.style.display = "none";
    }
  }

  async function replaceVideoSenderTrack(newTrack) {
    if (!pc) return;
    const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    if (sender) {
      await sender.replaceTrack(newTrack);
    } else if (newTrack && localStream) {
      localStream.addTrack(newTrack);
      pc.addTrack(newTrack, localStream);
    }
  }

  async function mkCallStream(wantVideo) {
    callKind = wantVideo ? "video" : "voice";
    const constraints = {
      audio: true,
      video: wantVideo ? { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } } : false
    };
    const media = await navigator.mediaDevices.getUserMedia(constraints);
    audioTrack = media.getAudioTracks()[0] || null;
    videoTrack = wantVideo ? (media.getVideoTracks()[0] || createBlankVideoTrack()) : createBlankVideoTrack();

    const stream = new MediaStream();
    if (audioTrack) stream.addTrack(audioTrack);
    if (videoTrack) stream.addTrack(videoTrack);
    localStream = stream;
    applyLocalVideoPreview(wantVideo ? videoTrack : null);
    return stream;
  }

  async function buildPeer(wantVideo) {
    if (pc) return pc;
    pc = new RTCPeerConnection(rtcConfig);
    remoteStream = new MediaStream();
    const remVid = document.getElementById("rtcRemoteVideo");
    if (remVid) remVid.srcObject = remoteStream;

    pc.ontrack = (ev) => {
      const tracks = ev.streams && ev.streams[0] ? ev.streams[0].getTracks() : [ev.track];
      tracks.forEach((tr) => {
        if (tr && !remoteStream.getTracks().some((existing) => existing.id === tr.id)) {
          remoteStream.addTrack(tr);
        }
      });
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendSignal("WEBRTC_ICE", ev.candidate.toJSON()).catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      if (!pc) return;
      if (pc.connectionState === "connected") {
        inCall = true;
        startCallTimer();
      } else if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
        endCall(false);
      }
    };

    const stream = await mkCallStream(wantVideo);
    stream.getTracks().forEach((tr) => pc.addTrack(tr, stream));
    return pc;
  }

  async function sendSignal(msgType, payload) {
    const cid = getCompanyId();
    const sid = getSenderId();
    const pid = getPeerId();
    if (!cid || !sid || !pid || pid === "ALL") {
      setStatus("Select a specific Staff/Admin peer first.");
      return;
    }
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    return apiCall({
      action: "chat_send",
      company_id: cid,
      sender_id: sid,
      sender_name: getSenderName(),
      peer_id: pid,
      msg_type: msgType,
      text
    });
  }

  async function startCall(kind = "voice") {
    const wantVideo = kind === "video";
    if (inCall || pc) {
      setStatus("Already in a call.");
      return;
    }
    try {
      setStatus(wantVideo ? "Calling (Video)..." : "Calling (Voice)...");
      const conn = await buildPeer(wantVideo);
      const offer = await conn.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true
      });
      await conn.setLocalDescription(offer);
      await sendSignal("WEBRTC_OFFER", { sdp: offer, kind: callKind });
      inCall = true;
      startCallTimer();
    } catch (err) {
      endCall(false);
      setStatus("Call error: " + (err?.message || "Allow mic/camera"));
    }
  }

  async function togMic() {
    if (!audioTrack) return;
    audioTrack.enabled = !audioTrack.enabled;
    setStatus(audioTrack.enabled ? "Microphone unmuted" : "Microphone muted");
  }

  async function togCam() {
    try {
      if (callKind === "video" && videoTrack && videoTrack.readyState === "live" && !videoTrack.muted) {
        // Switch from video to voice mode
        videoTrack.stop();
        videoTrack = createBlankVideoTrack();
        callKind = "voice";
        await replaceVideoSenderTrack(videoTrack);
        applyLocalVideoPreview(null);
        setStatus("Voice call · tap Camera to switch to video");
      } else {
        // Switch to / turn on camera
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false
        });
        if (videoTrack) {
          try { videoTrack.stop(); } catch (_) {}
        }
        videoTrack = camStream.getVideoTracks()[0];
        callKind = "video";
        await replaceVideoSenderTrack(videoTrack);
        applyLocalVideoPreview(videoTrack);
        setStatus("Video call · tap Camera to switch to voice");
      }
    } catch (_) {
      setStatus("Camera blocked or unavailable.");
    }
  }

  function endCall(notifyPeer = true) {
    if (notifyPeer && (inCall || pc)) {
      sendSignal("CALL_END", "ENDED").catch(() => {});
    }
    stopCallTimer();
    inCall = false;
    callKind = "voice";
    if (pc) {
      try { pc.close(); } catch (_) {}
      pc = null;
    }
    if (audioTrack) {
      try { audioTrack.stop(); } catch (_) {}
      audioTrack = null;
    }
    if (videoTrack) {
      try { videoTrack.stop(); } catch (_) {}
      videoTrack = null;
    }
    localStream = null;
    remoteStream = null;
    const locVid = document.getElementById("rtcLocalVideo");
    const remVid = document.getElementById("rtcRemoteVideo");
    if (locVid) { locVid.srcObject = null; locVid.style.display = "none"; }
    if (remVid) remVid.srcObject = null;
    setStatus("Call idle");
  }

  function showIncomingPrompt(msg, offerObj, incomingKind) {
    document.getElementById("wtIncomingCallBar")?.remove();
    const bar = document.createElement("div");
    bar.id = "wtIncomingCallBar";
    bar.className = "alert warn";
    bar.style.marginBottom = "8px";
    bar.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span><strong>Incoming ${incomingKind} call</strong> from ${msg.sender_name || msg.sender_id}</span>
        <span style="display:flex;gap:6px;">
          <button id="wtAnsCallBtn" class="btn-sm green" type="button">Answer</button>
          <button id="wtDecCallBtn" class="btn-sm danger" type="button">Decline</button>
        </span>
      </div>
    `;
    const anchor = document.getElementById("staffRtcStatus") || document.getElementById("rtcStatusLbl");
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(bar, anchor);
    }

    bar.querySelector("#wtAnsCallBtn")?.addEventListener("click", async () => {
      bar.remove();
      try {
        const wantVideo = incomingKind === "video";
        const conn = await buildPeer(wantVideo);
        await conn.setRemoteDescription(new RTCSessionDescription(offerObj));
        const answer = await conn.createAnswer();
        await conn.setLocalDescription(answer);
        await sendSignal("WEBRTC_ANSWER", answer);
        inCall = true;
        startCallTimer();
        setStatus(`Connected (${incomingKind} call)`);
      } catch (err) {
        endCall(false);
        setStatus("Answer failed: " + err.message);
      }
    });

    bar.querySelector("#wtDecCallBtn")?.addEventListener("click", () => {
      bar.remove();
      sendSignal("CALL_END", "DECLINED").catch(() => {});
      setStatus("Call declined");
    });
  }

  async function handleSignal(msg) {
    if (!msg || !msg.msg_id || seenIds.has(msg.msg_id)) return;
    seenIds.add(msg.msg_id);
    if (msg.sender_id === getSenderId()) return;

    if (msg.msg_type === "WEBRTC_OFFER") {
      try {
        const parsed = JSON.parse(msg.text);
        const offerObj = parsed.sdp ? parsed.sdp : parsed;
        const incomingKind = parsed.kind === "video" ? "video" : "voice";
        showIncomingPrompt(msg, offerObj, incomingKind);
      } catch (_) {}
    } else if (msg.msg_type === "WEBRTC_ANSWER") {
      try {
        if (pc) {
          await pc.setRemoteDescription(new RTCSessionDescription(JSON.parse(msg.text)));
          inCall = true;
          startCallTimer();
          setStatus("Connected");
        }
      } catch (_) {}
    } else if (msg.msg_type === "WEBRTC_ICE") {
      try {
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(JSON.parse(msg.text)));
        }
      } catch (_) {}
    } else if (msg.msg_type === "CALL_END") {
      document.getElementById("wtIncomingCallBar")?.remove();
      endCall(false);
      setStatus("Call ended");
    }
  }

  async function sendTextMessage(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed) return;
    await sendSignal("TEXT", trimmed);
  }

  async function clearSessionChat() {
    endCall(true);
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
    seenIds.clear();
    setStatus("Session chat cleared.");
  }

  async function pollOnce() {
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
      const chats = [];
      for (const m of list) {
        if (m.msg_type === "TEXT") chats.push(m);
        else await handleSignal(m);
      }
      if (typeof onTextMessages === "function") onTextMessages(chats);
    } catch (_) {}
  }

  function startPolling(intervalMs = 6000) {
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
    startCall,
    togMic,
    togCam,
    endCall,
    sendTextMessage,
    clearSessionChat,
    pollOnce,
    startPolling,
    stopPolling
  };
}
