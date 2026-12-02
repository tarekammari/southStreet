// KOVO calls (WebRTC). Media goes device to device (or through the TURN relay) inside DTLS-SRTP.
// The call set-up (SDP with the DTLS fingerprints) travels inside KOVO's signed, end-to-end sealed
// envelopes, so neither the server nor the relay can step in the middle or hear/see the call.
//
// Speed and size:
//  - Opus for voice: in-band FEC (rebuilds lost packets on weak 3G/4G), 32 kb/s, 16 kb/s in data saver;
//  - video prefers VP9 (≈30–40 % smaller than VP8/H.264 at the same quality), then H.264 (hardware on phones);
//  - every 2 s the sender reads packet loss and round-trip time and lowers or raises its bitrate,
//    resolution and frame rate, so a call keeps going on a bad line instead of freezing.

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
const VIDEO = (facing = 'user', low = false) => ({
  facingMode: facing, width: { ideal: low ? 480 : 1280 }, height: { ideal: low ? 360 : 720 }, frameRate: { ideal: low ? 15 : 30, max: 30 },
});

function tuneOpus(sdp, low) {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000/i)?.[1];
  if (!pt) return sdp;
  const params = `minptime=10;useinbandfec=1;usedtx=${low ? 1 : 0};stereo=0;sprop-stereo=0;maxaveragebitrate=${low ? 16000 : 32000};maxplaybackrate=48000`;
  const fmtp = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  return fmtp.test(sdp) ? sdp.replace(fmtp, `a=fmtp:${pt} ${params}`) : sdp.replace(`a=rtpmap:${pt} opus/48000/2`, `a=rtpmap:${pt} opus/48000/2\r\na=fmtp:${pt} ${params}`);
}

function preferVideoCodecs(pc) {
  if (!globalThis.RTCRtpSender?.getCapabilities) return;
  const caps = RTCRtpSender.getCapabilities('video')?.codecs || [];
  const rank = (c) => { const m = c.mimeType.toLowerCase(); return m === 'video/vp9' ? 0 : m === 'video/h264' ? 1 : m === 'video/vp8' ? 2 : m === 'video/av1' ? 3 : 4; };
  const sorted = [...caps].sort((a, b) => rank(a) - rank(b));
  for (const t of pc.getTransceivers()) {
    if (t.receiver.track?.kind === 'video' && t.setCodecPreferences) { try { t.setCodecPreferences(sorted); } catch { /* browser refuses: keep its order */ } }
  }
}

function waitIce(pc, ms = 2500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { pc.removeEventListener('icegatheringstatechange', check); clearTimeout(to); resolve(); };
    const check = () => { if (pc.iceGatheringState === 'complete') done(); };
    const to = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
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
      if (tr.kind === 'video') tr.contentHint = 'motion';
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
    this.signal({ t: 'offer', id: this.id, video: this.video, sdp: tuneOpus(pc.localDescription.sdp, this.low) });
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
    this.signal({ t: 'answer', id: this.id, sdp: tuneOpus(pc.localDescription.sdp, this.low) }, fromDevice);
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

  async flip() {
    if (!this.pc || !this.local?.getVideoTracks().length) return;
    this.facing = this.facing === 'user' ? 'environment' : 'user';
    const s = await navigator.mediaDevices.getUserMedia({ video: VIDEO(this.facing, this.low) });
    const nt = s.getVideoTracks()[0];
    const sender = this.pc.getSenders().find((x) => x.track?.kind === 'video');
    const old = this.local.getVideoTracks()[0];
    await sender?.replaceTrack(nt);
    this.local.removeTrack(old); old.stop(); this.local.addTrack(nt);
    this.onLocalStream?.(this.local);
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
        p.encodings[0].maxBitrate = Math.round(150_000 + 1_350_000 * level);
        p.encodings[0].scaleResolutionDownBy = level < 0.35 ? 2 : level < 0.7 ? 1.5 : 1;
        p.encodings[0].maxFramerate = level < 0.35 ? 15 : 30;
        p.degradationPreference = 'balanced';
      } else {
        p.encodings[0].maxBitrate = level < 0.35 ? 16_000 : 32_000;
        p.encodings[0].priority = 'high'; p.encodings[0].networkPriority = 'high';
      }
      try { await s.setParameters(p); } catch { /* some browsers refuse a field */ }
    }
  }

  adapt() {
    let level = this.low ? 0.3 : 1, lastLost = 0, lastSent = 0;
    this.tune(level);
    this.statsTimer = setInterval(async () => {
      if (!this.pc) return;
      const stats = await this.pc.getStats();
      let lost = 0, sent = 0, rtt = 0;
      stats.forEach((r) => {
        if (r.type === 'remote-inbound-rtp') { lost += r.packetsLost || 0; rtt = Math.max(rtt, r.roundTripTime || 0); }
        if (r.type === 'outbound-rtp') sent += r.packetsSent || 0;
      });
      const dl = lost - lastLost, ds = sent - lastSent;
      lastLost = lost; lastSent = sent;
      const loss = ds > 0 ? dl / ds : 0;
      const cap = this.low ? 0.3 : 1;
      const next = loss > 0.08 || rtt > 0.6 ? Math.max(0.1, level * 0.6) : loss < 0.02 && rtt < 0.3 ? Math.min(cap, level + 0.1) : level;
      if (Math.abs(next - level) > 0.05) { level = next; this.tune(level); }
      this.onQuality?.(loss > 0.08 || rtt > 0.6 ? 'poor' : loss > 0.03 || rtt > 0.35 ? 'fair' : 'good');
    }, 2000);
  }
}
