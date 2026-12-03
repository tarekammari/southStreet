// Sharpen video (beta): makes a low-resolution incoming call picture look sharper, on the receiving phone,
// with its graphics chip (WebGL 2). Nothing changes on the sending side and no extra data is used.
//
// Two ways, chosen per frame:
//  - KOVO's own neural network (sr2x.json, trained by ml/train_sr.py) for small pictures (up to 400 lines):
//    a smooth 2x enlargement plus the fine detail the network learned to put back (eyes, hair, letters).
//    Three small layers run on the small picture: 5x5 conv 1→16, 3x3 16→8, 3x3 8→4, then 2x2 pixel shuffle.
//  - Otherwise (or if the phone cannot run the network): a smooth enlargement (Catmull-Rom) and
//    contrast-adaptive sharpening.
//
// It only works on what was really sent: it never invents a face. It switches itself off when the incoming
// picture is already big, or when this phone is too slow for it.

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

// Catmull-Rom in 9 bilinear taps (instead of 16). Shared by both ways.
const CATMULL = `
vec3 catmull(sampler2D src, vec2 t, vec2 srcSize) {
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
  return c;
}`;

const UPSCALE = `#version 300 es
precision highp float;
uniform sampler2D src; uniform vec2 srcSize;
in vec2 uv; out vec4 o;
${CATMULL}
void main() { o = vec4(clamp(catmull(src, vec2(uv.x, 1.0 - uv.y), srcSize), 0.0, 1.0), 1.0); }`;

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

// ---- the neural network (each pass reads whole pixels with texelFetch; edges repeat the border pixel)
const FETCH = `ivec2 at(ivec2 q, ivec2 d, ivec2 n) { return clamp(q + d, ivec2(0), n - 1); }`;

// layer 1: brightness (Y) → 16 channels, 5×5
const L1 = `#version 300 es
precision highp float;
uniform sampler2D src; uniform vec4 W[100]; uniform vec4 B[4];
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1; layout(location = 2) out vec4 o2; layout(location = 3) out vec4 o3;
${FETCH}
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy), n = textureSize(src, 0);
  vec4 a0 = B[0], a1 = B[1], a2 = B[2], a3 = B[3];
  for (int t = 0; t < 25; t++) {
    vec3 c = texelFetch(src, at(q, ivec2(t % 5 - 2, t / 5 - 2), n), 0).rgb;
    float y = dot(c, vec3(0.299, 0.587, 0.114));
    a0 += y * W[t * 4]; a1 += y * W[t * 4 + 1]; a2 += y * W[t * 4 + 2]; a3 += y * W[t * 4 + 3];
  }
  o0 = max(a0, 0.0); o1 = max(a1, 0.0); o2 = max(a2, 0.0); o3 = max(a3, 0.0);
}`;

// layer 2: 16 → 4 channels (run twice: 8 outputs), 3×3
const L2 = `#version 300 es
precision highp float;
uniform sampler2D i0, i1, i2, i3; uniform mat4 W[36]; uniform vec4 B;
out vec4 o;
${FETCH}
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy), n = textureSize(i0, 0);
  vec4 a = B;
  for (int t = 0; t < 9; t++) {
    ivec2 p = at(q, ivec2(t % 3 - 1, t / 3 - 1), n);
    a += W[t * 4] * texelFetch(i0, p, 0) + W[t * 4 + 1] * texelFetch(i1, p, 0) + W[t * 4 + 2] * texelFetch(i2, p, 0) + W[t * 4 + 3] * texelFetch(i3, p, 0);
  }
  o = max(a, 0.0);
}`;

// layer 3: 8 → 4 channels (the 2×2 detail block), 3×3
const L3 = `#version 300 es
precision highp float;
uniform sampler2D i0, i1; uniform mat4 W[18]; uniform vec4 B;
out vec4 o;
${FETCH}
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy), n = textureSize(i0, 0);
  vec4 a = B;
  for (int t = 0; t < 9; t++) {
    ivec2 p = at(q, ivec2(t % 3 - 1, t / 3 - 1), n);
    a += W[t * 2] * texelFetch(i0, p, 0) + W[t * 2 + 1] * texelFetch(i1, p, 0);
  }
  o = a;
}`;

// final: smooth 2× enlargement + the learned detail (pixel shuffle), onto the screen
const FINAL = `#version 300 es
precision highp float;
uniform sampler2D src, det; uniform vec2 srcSize; uniform vec2 outSize;
in vec2 uv; out vec4 o;
${CATMULL}
void main() {
  ivec2 f = ivec2(gl_FragCoord.xy);
  int ry = int(outSize.y) - 1 - f.y;                       // row from the top
  vec4 d = texelFetch(det, ivec2(f.x >> 1, ry >> 1), 0);
  int s = (ry & 1) * 2 + (f.x & 1);
  float r = s == 0 ? d.x : s == 1 ? d.y : s == 2 ? d.z : d.w;
  vec3 c = catmull(src, vec2(uv.x, 1.0 - uv.y), srcSize);
  o = vec4(clamp(c + r, 0.0, 1.0), 1.0);
}`;

function program(gl, fs) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  p.u = (name) => gl.getUniformLocation(p, name);
  return p;
}
function texture(gl, filter) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  const f = filter || gl.LINEAR;
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, f], [gl.TEXTURE_MAG_FILTER, f], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  return t;
}

// The trained weights, fetched once.
let model = null;
const modelReady = fetch('/static/sr2x.json').then((r) => (r.ok ? r.json() : null)).then((m) => { model = m; return m; }).catch(() => null);

// Pack the weights for the shaders. PyTorch order: w[out][in][ky][kx].
function packModel(m) {
  const [c1, c2, c3] = m.layers;
  const w = (L, o, i, ky, kx) => L.w[((o * L.in + i) * L.k + ky) * L.k + kx];
  const W1 = new Float32Array(100 * 4);                 // [tap][group] → vec4 of 4 outputs
  for (let t = 0; t < 25; t++) for (let g = 0; g < 4; g++) for (let j = 0; j < 4; j++) W1[(t * 4 + g) * 4 + j] = w(c1, g * 4 + j, 0, Math.floor(t / 5), t % 5);
  // mat4 (column-major): column = input channel, row = output channel
  const mats = (L, og, groups) => {
    const out = new Float32Array(9 * groups * 16);
    for (let t = 0; t < 9; t++) for (let g = 0; g < groups; g++) for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
      out[((t * groups + g) * 4 + col) * 4 + row] = w(L, og * 4 + row, g * 4 + col, Math.floor(t / 3), t % 3);
    }
    return out;
  };
  return {
    W1, B1: Float32Array.from(c1.b),
    W2: [mats(c2, 0, 4), mats(c2, 1, 4)], B2: [Float32Array.from(c2.b.slice(0, 4)), Float32Array.from(c2.b.slice(4, 8))],
    W3: mats(c3, 0, 2), B3: Float32Array.from(c3.b),
  };
}

export const sharpenSupported = () => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } };

// One renderer on a canvas: draw(source, w, h) → 'neural' | 'cas'.
function renderer(canvas, { amount = 0.6, neuralMax = 400 } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const up = program(gl, UPSCALE), sh = program(gl, SHARPEN);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const srcTex = texture(gl), midTex = texture(gl), fbo = gl.createFramebuffer();
  let midW = 0, midH = 0;

  // neural parts (only if the phone can render to half-float textures)
  const canFloat = !!gl.getExtension('EXT_color_buffer_float');
  let nn = null, nnFailed = false, actW = 0, actH = 0;
  const acts = [];
  const fbs = {};
  const setupNN = () => {
    if (nn || nnFailed || !model || !canFloat) return !!nn;
    try {
      const p = packModel(model);
      nn = { p, l1: program(gl, L1), l2: program(gl, L2), l3: program(gl, L3), fin: program(gl, FINAL) };
      for (let i = 0; i < 7; i++) acts.push(texture(gl, gl.NEAREST));   // 4 (layer 1) + 2 (layer 2) + 1 (layer 3)
      fbs.l1 = gl.createFramebuffer(); fbs.l2a = gl.createFramebuffer(); fbs.l2b = gl.createFramebuffer(); fbs.l3 = gl.createFramebuffer();
    } catch (e) { console.warn('sharpen: neural off', e); nn = null; nnFailed = true; }
    return !!nn;
  };
  const sizeActs = (w, h) => {
    if (actW === w && actH === h) return;
    actW = w; actH = h;
    for (const t of acts) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null); }
    const attach = (fb, list) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      list.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
      gl.drawBuffers(list.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer');
    };
    attach(fbs.l1, acts.slice(0, 4)); attach(fbs.l2a, [acts[4]]); attach(fbs.l2b, [acts[5]]); attach(fbs.l3, [acts[6]]);
  };
  const bindTex = (prog, names) => names.forEach(([name, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(prog.u(name), i); });

  function drawNeural(vw, vh) {
    const { p, l1, l2, l3, fin } = nn;
    sizeActs(vw, vh);
    gl.viewport(0, 0, vw, vh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbs.l1); gl.useProgram(l1);
    bindTex(l1, [['src', srcTex]]);
    gl.uniform4fv(l1.u('W'), p.W1); gl.uniform4fv(l1.u('B'), p.B1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(l2);
    bindTex(l2, [['i0', acts[0]], ['i1', acts[1]], ['i2', acts[2]], ['i3', acts[3]]]);
    for (const k of [0, 1]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, k ? fbs.l2b : fbs.l2a);
      gl.uniformMatrix4fv(l2.u('W'), false, p.W2[k]); gl.uniform4fv(l2.u('B'), p.B2[k]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbs.l3); gl.useProgram(l3);
    bindTex(l3, [['i0', acts[4]], ['i1', acts[5]]]);
    gl.uniformMatrix4fv(l3.u('W'), false, p.W3); gl.uniform4fv(l3.u('B'), p.B3);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const ow = vw * 2, oh = vh * 2;
    if (canvas.width !== ow || canvas.height !== oh) { canvas.width = ow; canvas.height = oh; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, ow, oh); gl.useProgram(fin);
    bindTex(fin, [['src', srcTex], ['det', acts[6]]]);
    gl.uniform2f(fin.u('srcSize'), vw, vh); gl.uniform2f(fin.u('outSize'), ow, oh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function drawCas(vw, vh) {
    // Output: up to 2.25× the incoming picture, never above the screen's own pixels or 1080 lines.
    const screenH = Math.max(1, canvas.clientHeight * (devicePixelRatio || 1));
    const scale = Math.max(1, Math.min(2.25, 1080 / vh, screenH / vh));
    const ow = Math.round(vw * scale), oh = Math.round(vh * scale);
    if (canvas.width !== ow || canvas.height !== oh) { canvas.width = ow; canvas.height = oh; }
    if (midW !== ow || midH !== oh) {
      midW = ow; midH = oh;
      gl.bindTexture(gl.TEXTURE_2D, midTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ow, oh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, midTex, 0);
    }
    gl.viewport(0, 0, ow, oh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.useProgram(up);
    bindTex(up, [['src', srcTex]]);
    gl.uniform2f(up.u('srcSize'), vw, vh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.useProgram(sh);
    bindTex(sh, [['src', midTex]]);
    gl.uniform2f(sh.u('px'), 1 / ow, 1 / oh); gl.uniform1f(sh.u('amount'), amount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  return {
    gl,
    draw(source, vw, vh) {
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      if (vh <= neuralMax && setupNN()) {
        try { drawNeural(vw, vh); return 'neural'; } catch (e) { console.warn('sharpen: neural off', e); nn = null; nnFailed = true; }
      }
      drawCas(vw, vh);
      return 'cas';
    },
    lose() { try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* ignore */ } },
  };
}

/** For tests: draw one picture (img/canvas) with the neural network; resolves to the mode used. */
export async function sharpenOnce(source, canvas) {
  await modelReady;
  const r = renderer(canvas);
  return r.draw(source, source.naturalWidth || source.width, source.naturalHeight || source.height);
}

/**
 * Draw `video` sharpened into `canvas` while the incoming picture is small (height <= maxIn).
 * onState(active) tells when the sharpened picture is shown; onSlow() when this phone could not keep up.
 * Returns stop().
 */
export function startSharpen(video, canvas, { maxIn = 560, onState, onSlow, onMode } = {}) {
  let r;
  try { r = renderer(canvas); } catch (e) { console.warn('sharpen', e); }
  if (!r) { onSlow?.(); return () => {}; }
  let active = false, stopped = false, handle = 0, mode = '';
  let frames = 0, slowSince = 0, t0 = performance.now(), busy = 0;
  const setActive = (a) => { if (a !== active) { active = a; onState?.(a); } };

  const loop = () => {
    if (stopped) return;
    try {
      const vw = video.videoWidth, vh = video.videoHeight;
      if (!vw || !vh || vh > maxIn) setActive(false);
      else {
        const start = performance.now();
        const m = r.draw(video, vw, vh);
        if (m !== mode) { mode = m; onMode?.(m); }
        busy += performance.now() - start; frames++;
        setActive(true);
      }
    } catch (e) { console.warn('sharpen', e); stop(); onSlow?.(); return; }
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
    r.lose();
  }
  return stop;
}
