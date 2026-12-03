// Sharpen video (beta): makes a low-resolution incoming call picture look sharper, on the receiving phone,
// with its graphics chip (WebGL 2). Nothing changes on the sending side and no extra data is used.
//
//   pass 1  upscale to the screen size with a Catmull-Rom (bicubic) filter: keeps edges crisp, no blocky pixels;
//   pass 2  contrast-adaptive sharpening (the CAS idea): strengthens fine detail (eyes, hair, letters)
//           more where the picture is flat and less where it is already contrasted, so edges get no halos.
//
// It only works on what was really sent: it never invents a face or details that were not in the video.
// It switches itself off when the incoming picture is already big, or when this phone is too slow for it.

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

// Catmull-Rom in 9 bilinear taps (instead of 16).
const UPSCALE = `#version 300 es
precision highp float;
uniform sampler2D src; uniform vec2 srcSize; uniform bool flip;
in vec2 uv; out vec4 o;
void main() {
  vec2 t = flip ? vec2(uv.x, 1.0 - uv.y) : uv;
  vec2 sp = t * srcSize, t1 = floor(sp - 0.5) + 0.5, f = sp - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t12 = (t1 + w2 / w12) / srcSize, t0 = (t1 - 1.0) / srcSize, t3 = (t1 + 2.0) / srcSize;
  vec3 c = vec3(0.0);
  c += texture(src, vec2(t0.x, t0.y)).rgb * w0.x * w0.y;
  c += texture(src, vec2(t12.x, t0.y)).rgb * w12.x * w0.y;
  c += texture(src, vec2(t3.x, t0.y)).rgb * w3.x * w0.y;
  c += texture(src, vec2(t0.x, t12.y)).rgb * w0.x * w12.y;
  c += texture(src, vec2(t12.x, t12.y)).rgb * w12.x * w12.y;
  c += texture(src, vec2(t3.x, t12.y)).rgb * w3.x * w12.y;
  c += texture(src, vec2(t0.x, t3.y)).rgb * w0.x * w3.y;
  c += texture(src, vec2(t12.x, t3.y)).rgb * w12.x * w3.y;
  c += texture(src, vec2(t3.x, t3.y)).rgb * w3.x * w3.y;
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

// Contrast-adaptive sharpening on the 4 neighbours.
const SHARPEN = `#version 300 es
precision highp float;
uniform sampler2D src; uniform vec2 px; uniform float amount;
in vec2 uv; out vec4 o;
void main() {
  vec3 e = texture(src, uv).rgb;
  vec3 b = texture(src, uv + vec2(0.0, px.y)).rgb, h = texture(src, uv - vec2(0.0, px.y)).rgb;
  vec3 d = texture(src, uv - vec2(px.x, 0.0)).rgb, f = texture(src, uv + vec2(px.x, 0.0)).rgb;
  vec3 mn = min(min(min(d, e), min(f, b)), h), mx = max(max(max(d, e), max(f, b)), h);
  vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
  vec3 w = amp * (-1.0 / mix(8.0, 4.5, amount));
  o = vec4(clamp((b * w + d * w + f * w + h * w + e) / (1.0 + 4.0 * w), 0.0, 1.0), 1.0);
}`;

function program(gl, fs) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
function texture(gl) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  return t;
}

export const sharpenSupported = () => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } };

/**
 * Draw `video` sharpened into `canvas` while the incoming picture is small (height <= maxIn).
 * onState(active) tells when the sharpened picture is shown; onSlow() when this phone could not keep up.
 * Returns stop().
 */
export function startSharpen(video, canvas, { maxIn = 560, amount = 0.6, onState, onSlow } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  if (!gl) { onSlow?.(); return () => {}; }
  let up, sh;
  try { up = program(gl, UPSCALE); sh = program(gl, SHARPEN); } catch (e) { console.warn('sharpen', e); onSlow?.(); return () => {}; }
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const srcTex = texture(gl), midTex = texture(gl), fbo = gl.createFramebuffer();
  let midW = 0, midH = 0, active = false, stopped = false, handle = 0;
  let frames = 0, slowSince = 0, t0 = performance.now(), busy = 0;

  const setActive = (a) => { if (a !== active) { active = a; onState?.(a); } };

  const draw = () => {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || vh > maxIn) { setActive(false); return; }
    // Output: up to 2.25× the incoming picture, never above the screen's own pixels or 1080 lines.
    const screenH = Math.max(1, canvas.clientHeight * (devicePixelRatio || 1));
    const scale = Math.max(1, Math.min(2.25, 1080 / vh, screenH / vh));
    const ow = Math.round(vw * scale), oh = Math.round(vh * scale);
    if (canvas.width !== ow || canvas.height !== oh) { canvas.width = ow; canvas.height = oh; }
    const start = performance.now();
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    if (midW !== ow || midH !== oh) {
      midW = ow; midH = oh;
      gl.bindTexture(gl.TEXTURE_2D, midTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ow, oh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, midTex, 0);
    }
    gl.viewport(0, 0, ow, oh);
    // pass 1: upscale into midTex
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.useProgram(up);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(gl.getUniformLocation(up, 'src'), 0);
    gl.uniform2f(gl.getUniformLocation(up, 'srcSize'), vw, vh);
    gl.uniform1i(gl.getUniformLocation(up, 'flip'), 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // pass 2: sharpen onto the screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(sh);
    gl.bindTexture(gl.TEXTURE_2D, midTex);
    gl.uniform1i(gl.getUniformLocation(sh, 'src'), 0);
    gl.uniform2f(gl.getUniformLocation(sh, 'px'), 1 / ow, 1 / oh);
    gl.uniform1f(gl.getUniformLocation(sh, 'amount'), amount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    busy += performance.now() - start;
    frames++;
    setActive(true);
  };

  const loop = () => {
    if (stopped) return;
    try { draw(); } catch (e) { console.warn('sharpen', e); stop(); onSlow?.(); return; }
    // Every 3 s: is this phone keeping up? (more than ~25 ms of work per frame, or under 12 frames a second, while video plays)
    const now = performance.now();
    if (now - t0 > 3000) {
      const fps = frames * 1000 / (now - t0), per = frames ? busy / frames : 0;
      const slow = active && !video.paused && (per > 25 || fps < 12);
      slowSince = slow ? (slowSince || now) : 0;
      if (slowSince && now - slowSince > 5000) { stop(); onSlow?.(); return; }
      frames = 0; busy = 0; t0 = now;
    }
    handle = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
  };
  handle = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);

  function stop() {
    if (stopped) return;
    stopped = true;
    try { video.cancelVideoFrameCallback?.(handle); cancelAnimationFrame(handle); } catch { /* ignore */ }
    setActive(false);
    try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* ignore */ }
  }
  return stop;
}
