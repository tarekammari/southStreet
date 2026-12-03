// KOVO calls (WebRTC). Media goes device to device (or through the TURN relay) inside DTLS-SRTP.
// The call set-up (SDP with the DTLS fingerprints) travels inside KOVO's signed, end-to-end sealed
// envelopes, so neither the server nor the relay can step in the middle or hear/see the call.
//
// Speed and size:
//  - Opus for voice: in-band FEC (rebuilds lost packets on weak 3G/4G), 32 kb/s, 16 kb/s in data saver;
//  - video prefers VP9 (≈30–40 % smaller than VP8/H.264 at the same quality), then H.264 (hardware on phones);
//  - every 2 s the sender reads packet loss and round-trip time and lowers or raises its bitrate;
//  - on a weak line the picture keeps its size and sharpness and gives up frames per second first
//    ("maintain-resolution"): a slightly slower but clear face instead of a fast blurry one; only on a
//    very bad line is the size reduced too;
//  - AV1 is used when this phone/PC encodes it in hardware (best picture for the bitrate), otherwise VP9;
//  - the call starts at a good bitrate instead of ramping up from a blurry first few seconds.

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
// Full HD (1920×1080) from the camera; what is sent follows the line (see tune()).
const VIDEO = (facing = 'user', low = false) => ({
  facingMode: facing, width: { ideal: low ? 640 : 1920 }, height: { ideal: low ? 360 : 1080 }, frameRate: { ideal: low ? 15 : 30, max: 30 },
});

function tuneOpus(sdp, low) {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000/i)?.[1];
  if (!pt) return sdp;
  const params = `minptime=10;useinbandfec=1;usedtx=1;stereo=0;sprop-stereo=0;maxaveragebitrate=${low ? 16000 : 32000};maxplaybackrate=48000`;
  const fmtp = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  return fmtp.test(sdp) ? sdp.replace(fmtp, `a=fmtp:${pt} ${params}`) : sdp.replace(`a=rtpmap:${pt} opus/48000/2`, `a=rtpmap:${pt} opus/48000/2\r\na=fmtp:${pt} ${params}`);
}

// Which video codecs does this phone's chip encode in hardware? A codec done in software (VP9 on most
// Android phones) cannot keep up with HD at 30 frames a second: frames drop and the call lags.
// Order: the first hardware one of AV1, VP9, H.264; otherwise H.264 (hardware on nearly every phone).
const hwCodec = {};
try {
  for (const c of ['AV1', 'VP9', 'H264']) {
    navigator.mediaCapabilities?.encodingInfo?.({ type: 'webrtc', video: { contentType: 'video/' + c, width: 1280, height: 720, bitrate: 2_000_000, framerate: 30 } })
      .then((r) => { hwCodec[c] = !!(r?.supported && r.powerEfficient); }).catch(() => {});
  }
} catch { /* not available */ }
const isAndroid = /Android/i.test(navigator.userAgent);
function videoOrder() {
  const hw = ['AV1', 'VP9', 'H264'].filter((c) => hwCodec[c]);
  // On a phone with no answer, H.264 first; on a computer VP9 is fine (strong processor).
  const rest = isAndroid ? ['H264', 'VP9', 'VP8', 'AV1'] : ['VP9', 'H264', 'VP8', 'AV1'];
  return [...new Set([...hw, ...rest])].map((c) => 'video/' + c.toLowerCase());
}

// Start video at ~1.5 Mb/s (browsers otherwise begin at ~300 kb/s and look blurry for the first seconds); up to 6 Mb/s.
function tuneVideo(sdp) {
  const pts = [...sdp.matchAll(/a=rtpmap:(\d+) (VP9|VP8|H264|AV1)\/90000/gi)].map((m) => m[1]);
  for (const pt of pts) {
    const add = 'x-google-start-bitrate=1500;x-google-min-bitrate=120;x-google-max-bitrate=6000';
    const fmtp = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
    sdp = fmtp.test(sdp) ? sdp.replace(fmtp, (l, p) => (p.includes('x-google-start-bitrate') ? l : `a=fmtp:${pt} ${p};${add}`))
      : sdp.replace(new RegExp(`(a=rtpmap:${pt} [^\\r\\n]*)`), `$1\r\na=fmtp:${pt} ${add}`);
  }
  return sdp;
}
const tuneSdp = (sdp, low) => tuneVideo(tuneOpus(sdp, low));

function preferVideoCodecs(pc) {
  if (!globalThis.RTCRtpSender?.getCapabilities) return;
  // Voice: RED sends each bit of speech twice (in the next packet too), so a lost packet costs no sound.
  const acaps = RTCRtpSender.getCapabilities('audio')?.codecs || [];
  const arank = (c) => { const m = c.mimeType.toLowerCase(); return m === 'audio/red' ? 0 : m === 'audio/opus' ? 1 : 2; };
  const asorted = [...acaps].sort((a, b) => arank(a) - arank(b));
  for (const t of pc.getTransceivers()) {
    if (t.receiver.track?.kind === 'audio' && t.setCodecPreferences && acaps.some((c) => c.mimeType.toLowerCase() === 'audio/red')) {
      try { t.setCodecPreferences(asorted); } catch { /* keep the browser's order */ }
    }
  }
  const caps = RTCRtpSender.getCapabilities('video')?.codecs || [];
  const order = videoOrder();
  const rank = (c) => { const i = order.indexOf(c.mimeType.toLowerCase()); return i < 0 ? 9 : i; };
  const sorted = [...caps].sort((a, b) => rank(a) - rank(b));
  for (const t of pc.getTransceivers()) {
    if (t.receiver.track?.kind === 'video' && t.setCodecPreferences) { try { t.setCodecPreferences(sorted); } catch { /* browser refuses: keep its order */ } }
  }
}

// Wait for the connection routes to gather, but not for the slow ones: as soon as the relay route
// (which always works) is known, send — at most 1.5 s. Waiting for "complete" took up to 2.5 s per side.
function waitIce(pc, ms = 1500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let soon = 0;
    const done = () => { pc.removeEventListener('icegatheringstatechange', check); pc.removeEventListener('icecandidate', cand); clearTimeout(to); clearTimeout(soon); resolve(); };
    const check = () => { if (pc.iceGatheringState === 'complete') done(); };
    const cand = (e) => { if (e.candidate?.type === 'relay' && !soon) soon = setTimeout(done, 250); };
    const to = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
    pc.addEventListener('icecandidate', cand);
  });
}

export class Call {
  constructor(o) {
    Object.assign(this, { video: false, low: false, muted: false, camOff: false, facing: 'user', state: 'idle', remoteDevice: null }, o);
    this.ended = false;
  }

  async media() {
    try {
      this.local = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: this.video ? VIDEO(this.facing, this.low) : false });
    } catch (e) {
      if (this.video) { this.video = false; this.local = await navigator.mediaDevices.getUserMedia({ audio: AUDIO }); }
      else throw e;
    }
    this.onLocalStream?.(this.local);
  }

  makePc() {
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
    for (const tr of this.local.getTracks()) {
      const s = pc.addTrack(tr, this.local);
      if (tr.kind === 'video') tr.contentHint = 'detail';
      if (tr.kind === 'audio') tr.contentHint = 'speech';
      void s;
    }
    if (!this.local.getVideoTracks().length && this.video) pc.addTransceiver('video', { direction: 'recvonly' });
    preferVideoCodecs(pc);
    const remote = new MediaStream();
    pc.ontrack = (e) => { remote.addTrack(e.track); this.onRemoteStream?.(remote); };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected') { clearTimeout(this.dropTimer); if (this.state !== 'active') { this.connectedAt = Date.now(); this.set('active'); this.adapt(); } }
      else if (s === 'disconnected') { clearTimeout(this.dropTimer); this.dropTimer = setTimeout(() => this.finish('failed', true), 10_000); this.onQuality?.('reconnecting'); }
      else if (s === 'failed') this.finish('failed', true);
    };
    return pc;
  }

  set(s) { this.state = s; this.onState?.(s); }

  /** Caller side. */
  async start() {
    this.set('calling');
    await this.media();
    if (this.ended) return this.stopMedia();
    const pc = this.makePc();
    await pc.setLocalDescription(await pc.createOffer());
    await waitIce(pc);
    if (this.ended) return;
    this.signal({ t: 'offer', id: this.id, video: this.video, sdp: tuneSdp(pc.localDescription.sdp, this.low) });
    this.ringTimer = setTimeout(() => this.finish('no_answer', true), 45_000);
  }

  /** Callee side, after the person tapped Answer. */
  async accept(offerSdp, fromDevice) {
    this.remoteDevice = fromDevice;
    this.set('connecting');
    await this.media();
    if (this.ended) return this.stopMedia();
    const pc = this.makePc();
    await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
    preferVideoCodecs(pc);
    await pc.setLocalDescription(await pc.createAnswer());
    await waitIce(pc);
    if (this.ended) return;
    this.signal({ t: 'answer', id: this.id, sdp: tuneSdp(pc.localDescription.sdp, this.low) }, fromDevice);
  }

  async onAnswer(sdp, fromDevice) {
    if (this.remoteDevice || this.ended || !this.pc) return false;
    this.remoteDevice = fromDevice;
    clearTimeout(this.ringTimer);
    this.set('connecting');
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    return true;
  }

  hangup() { this.finish('ended', true); }

  finish(reason, notify) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.ringTimer); clearTimeout(this.dropTimer); clearInterval(this.statsTimer);
    if (notify) this.signal({ t: 'end', id: this.id, reason }, this.remoteDevice || undefined);
    this.stopMedia();
    try { this.pc?.close(); } catch { /* closed */ }
    this.set('ended');
    this.onEnd?.(reason, this.connectedAt ? Math.round((Date.now() - this.connectedAt) / 1000) : 0);
  }

  stopMedia() { for (const tr of this.local?.getTracks() || []) tr.stop(); }

  toggleMute() {
    this.muted = !this.muted;
    for (const tr of this.local?.getAudioTracks() || []) tr.enabled = !this.muted;
    return this.muted;
  }

  toggleCamera() {
    this.camOff = !this.camOff;
    for (const tr of this.local?.getVideoTracks() || []) tr.enabled = !this.camOff;
    return this.camOff;
  }

  /** Front ↔ back camera. Most phones cannot open two cameras at once, so the current one is closed first. */
  async flip() {
    const old = this.local?.getVideoTracks()[0];
    if (!this.pc || !old) return false;
    const sender = this.pc.getSenders().find((x) => x.track?.kind === 'video' || x === this.videoSender);
    this.videoSender = sender;
    const want = this.facing === 'user' ? 'environment' : 'user';
    const oldId = old.getSettings?.().deviceId;
    old.stop();
    const gum = (video) => navigator.mediaDevices.getUserMedia({ video }).then((s) => s.getVideoTracks()[0]);
    const base = VIDEO(want, this.low);
    let nt = null;
    try { nt = await gum({ ...base, facingMode: { exact: want } }); } catch { /* this phone does not name its cameras: try by device */ }
    if (!nt) {
      try {
        const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const pick = cams.find((d) => d.deviceId !== oldId && (want === 'environment' ? /back|rear|environment|arrière|0$/i : /front|user|face/i).test(d.label))
          || cams.find((d) => d.deviceId && d.deviceId !== oldId);
        if (pick) nt = await gum({ ...base, facingMode: undefined, deviceId: { exact: pick.deviceId } });
      } catch { /* fall through */ }
    }
    let ok = !!nt;
    if (!nt) nt = await gum(VIDEO(this.facing, this.low)).catch(() => null);   // could not switch: reopen the camera we had
    if (!nt) return false;
    if (ok) this.facing = want;
    nt.contentHint = 'detail';
    nt.enabled = !this.camOff;
    await sender?.replaceTrack(nt);
    this.local.removeTrack(old); this.local.addTrack(nt);
    this.onLocalStream?.(this.local);
    return ok;
  }

  setLowData(on) { this.low = on; this.tune(on ? 0.3 : 1); }

  /** Bitrate ladder: 1 = full quality, lower on loss. */
  async tune(level) {
    if (!this.pc) return;
    for (const s of this.pc.getSenders()) {
      if (!s.track) continue;
      const p = s.getParameters();
      if (!p.encodings?.length) p.encodings = [{}];
      if (s.track.kind === 'video') {
        // A very bad line: pause our video so the voice stays clear (like a normal phone call); back when the line recovers.
        const pause = !!this.pauseVideo;
        if (pause !== !!this.videoPaused) { this.videoPaused = pause; this.onVideoPaused?.(pause); }
        p.encodings[0].active = !pause;
        p.encodings[0].maxBitrate = Math.round(150_000 + 5_850_000 * level);
        // 1080p from ~2.5 Mb/s, 720p from ~1.3 Mb/s, then 540p and 360p: always the sharpest picture the line can carry.
        p.encodings[0].scaleResolutionDownBy = level >= 0.4 ? 1 : level >= 0.2 ? 1.5 : level >= 0.1 ? 2 : 3;
        // Keep the motion smooth: the encoder lowers the picture size first, frames only on a very slow line.
        p.encodings[0].maxFramerate = level < 0.12 ? 15 : 30;
        p.encodings[0].priority = 'high';
        // When the phone is busy: lower the picture size a little rather than drop frames (dropped frames look like lag).
        p.degradationPreference = 'balanced';
      } else {
        p.encodings[0].maxBitrate = level < 0.35 ? 16_000 : 32_000;
        p.encodings[0].priority = 'high'; p.encodings[0].networkPriority = 'high';
      }
      try { await s.setParameters(p); } catch { /* some browsers refuse a field */ }
    }
  }

  adapt() {
    // The browser measures the line itself (availableOutgoingBitrate) and its congestion control already
    // follows it; here we only pick a picture size that fits that speed, and pause the video only when the
    // line has been really unusable for 6 s (never in the first seconds, while the browser is still measuring).
    let level = this.low ? 0.3 : 1, lastLost = 0, lastSent = 0, bad = 0, good = 0;
    const t0 = Date.now();
    this.tune(level);
    this.statsTimer = setInterval(async () => {
      if (!this.pc) return;
      const stats = await this.pc.getStats();
      let lost = 0, sent = 0, rtt = 0, abr = 0, pair = null;
      // The route in use: the transport's selected pair (older browsers: the nominated, working pair).
      stats.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId); });
      if (!pair) stats.forEach((r) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r; });
      if (pair) { abr = pair.availableOutgoingBitrate || 0; rtt = pair.currentRoundTripTime || 0; }
      stats.forEach((r) => {
        if (r.type === 'remote-inbound-rtp') { lost += r.packetsLost || 0; rtt = Math.max(rtt, r.roundTripTime || 0); }
        if (r.type === 'outbound-rtp') sent += r.packetsSent || 0;
      });
      const dl = lost - lastLost, ds = sent - lastSent;
      lastLost = lost; lastSent = sent;
      const loss = ds > 0 ? Math.max(0, dl / ds) : 0;
      const cap = this.low ? 0.3 : 1;
      const warm = Date.now() - t0 > 8000;
      let next = level;
      if (!this.pauseVideo) {
        // Picture size from the measured speed (≈90%, the voice keeps its share); a big loss steps down at once.
        if (abr) next = Math.min(cap, Math.max(0.12, (abr * 0.9 - 100_000) / 5_850_000));
        if (loss > 0.1) next = Math.min(next, Math.max(0.12, level * 0.7));
      }
      // Pause only after 3 bad checks in a row (6 s); back after 2 good ones (4 s).
      bad = warm && ((abr && abr < 150_000 && !this.pauseVideo) || loss > 0.2 || rtt > 2) ? bad + 1 : 0;
      good = loss < 0.05 && rtt < 1 ? good + 1 : 0;
      let changed = Math.abs(next - level) > 0.04;
      if (!this.pauseVideo && bad >= 3) { this.pauseVideo = true; changed = true; }
      else if (this.pauseVideo && good >= 2) { this.pauseVideo = false; next = Math.max(next, 0.2); changed = true; }
      if (changed) { level = next; this.tune(level); }
      this.onQuality?.(loss > 0.1 || rtt > 0.8 ? 'poor' : loss > 0.04 || rtt > 0.45 ? 'fair' : 'good');
      const lc = pair && stats.get(pair.localCandidateId), rc = pair && stats.get(pair.remoteCandidateId);
      const relayed = lc?.candidateType === 'relay' || rc?.candidateType === 'relay';
      this.onStats?.({ relayed, proto: lc?.relayProtocol || lc?.protocol || '', rtt: Math.round(rtt * 1000), kbps: Math.round(abr / 1000), loss: Math.round(loss * 100) });
    }, 2000);
  }
}
