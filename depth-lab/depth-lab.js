import * as THREE from 'three';

const $ = id => document.getElementById(id);
const ui = {
  start: $('start-ar'), status: $('status'), root: $('xr-root'), placeholder: $('placeholder'), overlay: $('xr-dom-overlay'), exit: $('exit-ar'),
  live: $('live-indicator'), viewLabel: $('view-label'), depthState: $('depth-state'),
  tracking: $('tracking-state'), freeze: $('freeze'), clearSample: $('clear-sample'),
  sampleValue: $('sample-value'), sampleDetail: $('sample-detail'),
  resolution: $('resolution'), format: $('format'), usage: $('usage'), valid: $('valid'),
  range: $('range'), fps: $('fps'), pose: $('pose'), frameAge: $('frame-age'),
  cpuPrep: $('cpu-prep'), pointCost: $('point-cost'), pointCount: $('point-count'),
  near: $('near'), far: $('far'), opacity: $('opacity'),
  markHandEnter: $('mark-hand-enter'), markHandLeave: $('mark-hand-leave'), handTestHint: $('hand-test-hint'), handTestState: $('hand-test-state'),
  tapTarget: $('depth-tap-target'), depthTypeSelect: $('depth-type'), depthTypeGranted: $('depth-type-granted'),
  xrFps: $('xr-fps'), interpolate: $('interpolate'), showMissing: $('show-missing'),
  results: $('session-results'), resultsMeta: $('results-meta'), resultsMetrics: $('results-metrics'), resultsEvents: $('results-events'), dismissResults: $('dismiss-results')
};

const state = {
  mode: 'heatmap', near: 0.2, far: 5, opacity: 0.65, frozen: false, interpolate: true, showMissing: true,
  session: null, renderer: null, scene: null, camera: null, referenceSpace: null,
  depthTexture: null, depthMaterial: null, depthPlane: null, points: null,
  latest: null, lastDepthTime: 0, lastStatsAt: 0,
  // depthFrames counts *new* depth images. The runtime hands back the same buffer on XR frames
  // where ARCore has not produced a new one; those are counted in xrFrames only.
  depthFrames: 0, xrFrames: 0, fpsStart: 0, depthFps: 0, hasDepth: false, pointGridKey: null,
  sample: null, disposed: false, rawBuffer: null, rawFormat: null,
  lastCpuPrepMs: 0, lastPointCount: 0,
  sessionData: null, lastDepthSignature: null, stableChecks: 0, pendingHandEvent: null,
  scratch: {
    planePosition: new THREE.Vector3(0, 0, -0.48),
    planeQuaternion: new THREE.Quaternion(),
    planeScale: new THREE.Vector3(1, 1, 1),
    localPlane: new THREE.Matrix4(),
    matrixBuffer: new Float32Array(16),
    projectionBuffer: new Float32Array(16),
    cameraBuffer: new Float32Array(16)
  }
};

// Near → far: bright blue, cyan, green, yellow, red. The old ramp started at dark navy, which
// over a hand at 65% opacity read as "darker", not "blue". Shared with the point cloud.
const PALETTE_GLSL = `
  vec3 palette(float t) {
    t = clamp(t, 0.0, 1.0);
    vec3 c0 = vec3(0.15, 0.45, 1.0), c1 = vec3(0.0, 0.9, 1.0), c2 = vec3(0.25, 1.0, 0.35);
    vec3 c3 = vec3(1.0, 0.9, 0.0), c4 = vec3(1.0, 0.15, 0.1);
    if (t < 0.25) return mix(c0, c1, t / 0.25);
    if (t < 0.5) return mix(c1, c2, (t - 0.25) / 0.25);
    if (t < 0.75) return mix(c2, c3, (t - 0.5) / 0.25);
    return mix(c3, c4, (t - 0.75) / 0.25);
  }
`;
const vertexShader = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const fragmentShader = `
  uniform sampler2D depthMap;
  uniform mat4 viewToDepth;
  uniform float rawToMeters;
  uniform bool packedDepth;
  uniform float nearMeters;
  uniform float farMeters;
  uniform float opacity;
  uniform int mode;
  uniform vec2 depthSize;
  uniform bool interpolate;
  uniform bool showMissing;
  varying vec2 vUv;
  float metersAt(vec2 uv) {
    vec4 s = texture2D(depthMap, uv);
    float raw = packedDepth ? dot(s.rg, vec2(255.0, 65280.0)) : s.r;
    return raw * rawToMeters;
  }
  float isValid(float m) { return (m > 0.001 && m <= 100.0) ? 1.0 : 0.0; }
  // Bilinear interpolation of the coarse depth grid that refuses to blend across depth edges:
  // a neighbour only contributes if it is valid and close to the nearest texel's depth. This
  // smooths gradients inside a surface while a hand in front of a wall keeps a sharp outline.
  // (Packed luminance-alpha depth cannot use hardware filtering, so it is done by hand.)
  float edgeAwareMeters(vec2 uv) {
    float ref = metersAt(uv);
    if (isValid(ref) == 0.0) return 0.0;
    vec2 inv = 1.0 / depthSize;
    vec2 p = uv * depthSize - 0.5;
    vec2 base = floor(p);
    vec2 f = p - base;
    vec2 c = (base + 0.5) * inv;
    float d00 = metersAt(c), d10 = metersAt(c + vec2(inv.x, 0.0));
    float d01 = metersAt(c + vec2(0.0, inv.y)), d11 = metersAt(c + inv);
    float tol = 0.04 + 0.06 * ref;
    float w00 = (1.0 - f.x) * (1.0 - f.y) * isValid(d00) * step(abs(d00 - ref), tol);
    float w10 = f.x * (1.0 - f.y) * isValid(d10) * step(abs(d10 - ref), tol);
    float w01 = (1.0 - f.x) * f.y * isValid(d01) * step(abs(d01 - ref), tol);
    float w11 = f.x * f.y * isValid(d11) * step(abs(d11 - ref), tol);
    float sum = w00 + w10 + w01 + w11;
    return sum > 1e-4 ? (w00 * d00 + w10 * d10 + w01 * d01 + w11 * d11) / sum : ref;
  }
  ${PALETTE_GLSL}
  void main() {
    vec2 normView = vec2(vUv.x, 1.0 - vUv.y);
    vec2 uv = (viewToDepth * vec4(normView, 0.0, 1.0)).xy;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      gl_FragColor = vec4(0.0); return;
    }
    float meters = interpolate ? edgeAwareMeters(uv) : metersAt(uv);
    if (meters <= 0.001 || meters > 100.0) {
      // Missing depth gets a magenta hatch, so "no depth here" is visibly different from
      // "the camera image with no tint" and from any distance colour.
      float stripe = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 16.0));
      gl_FragColor = showMissing ? vec4(0.9, 0.15, 0.85, (0.15 + 0.45 * stripe) * opacity) : vec4(0.0);
      return;
    }
    float t = clamp((meters - nearMeters) / max(0.001, farMeters - nearMeters), 0.0, 1.0);
    if (mode == 1) {
      gl_FragColor = vec4(vec3(1.0 - t), opacity);
    } else if (mode == 2) {
      gl_FragColor = vec4(palette(t), opacity * 0.72);
    } else {
      gl_FragColor = vec4(palette(t), opacity);
    }
  }
`;

// Point cloud reconstructed on the GPU: one vertex per depth pixel (the full grid, not a decimated
// one), each unprojected in the vertex shader from the depth texture. No per-frame CPU work, and it
// updates on every new depth image instead of on a throttled timer.
const pointVertexShader = `
  uniform sampler2D depthMap;
  uniform bool packedDepth;
  uniform float rawToMeters;
  uniform mat4 depthToView;
  uniform mat4 inverseProjection;
  uniform mat4 captureCameraWorld;
  uniform float nearMeters;
  uniform float farMeters;
  uniform float cellPixels;
  varying vec3 vColor;
  ${PALETTE_GLSL}
  void main() {
    vec2 depthUv = position.xy;
    vec4 s = texture2D(depthMap, depthUv);
    float raw = packedDepth ? dot(s.rg, vec2(255.0, 65280.0)) : s.r;
    float meters = raw * rawToMeters;
    if (!(meters > 0.08 && meters < 12.0)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vColor = vec3(0.0); return;
    }
    vec2 viewUv = (depthToView * vec4(depthUv, 0.0, 1.0)).xy;
    vec4 ray = inverseProjection * vec4(viewUv.x * 2.0 - 1.0, 1.0 - viewUv.y * 2.0, 1.0, 1.0);
    vec3 dir = ray.xyz / ray.w;
    vec3 cameraPoint = dir * (meters / -dir.z);
    vec4 mv = viewMatrix * (captureCameraWorld * vec4(cameraPoint, 1.0));
    gl_Position = projectionMatrix * mv;
    // Sized so neighbouring depth pixels just touch when seen from where they were captured.
    gl_PointSize = clamp(cellPixels * meters / max(0.05, -mv.z), 1.0, 64.0);
    vColor = palette(clamp((meters - nearMeters) / max(0.01, farMeters - nearMeters), 0.0, 1.0));
  }
`;
const pointFragmentShader = `
  varying vec3 vColor;
  void main() { gl_FragColor = vec4(vColor, 0.95); }
`;

function setStatus(message, isError = false) {
  ui.status.textContent = message;
  ui.status.classList.toggle('error', isError);
}
function setState(element, text, good = false) {
  element.textContent = text;
  element.classList.toggle('good', good);
}
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('[data-mode]').forEach(button => button.classList.toggle('active', button.dataset.mode === mode));
  if (state.depthMaterial) state.depthMaterial.uniforms.mode.value = mode === 'grayscale' ? 1 : mode === 'overlay' ? 2 : 0;
  if (state.depthPlane) state.depthPlane.visible = mode !== 'pointcloud';
  if (state.points) state.points.visible = mode === 'pointcloud';
  ui.viewLabel.textContent = mode.toUpperCase() + (mode === 'pointcloud' ? ' · CAMERA-SPACE RECONSTRUCTION' : ' · WEBXR DEPTH');
}
function updateUniforms() {
  if (!state.depthMaterial) return;
  const u = state.depthMaterial.uniforms;
  u.nearMeters.value = state.near;
  u.farMeters.value = Math.max(state.near + 0.05, state.far);
  u.opacity.value = state.opacity;
  u.interpolate.value = state.interpolate;
  u.showMissing.value = state.showMissing;
  if (state.points) {
    const pu = state.points.material.uniforms;
    pu.nearMeters.value = u.nearMeters.value;
    pu.farMeters.value = u.farMeters.value;
  }
}
function sourceArray(info, format) {
  const { data, width, height } = info;
  const required = width * height * (format === 'luminance-alpha' ? 2 : 1);
  if (format === 'float32') {
    if (data instanceof Float32Array) return data.subarray(0, required);
    if (data instanceof ArrayBuffer) return new Float32Array(data, 0, required);
    if (ArrayBuffer.isView(data)) return new Float32Array(data.buffer, data.byteOffset, required);
  } else if (format === 'luminance-alpha') {
    if (data instanceof Uint8Array) return data.subarray(0, required);
    if (data instanceof ArrayBuffer) return new Uint8Array(data, 0, required);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, required);
  }
  throw new Error(`Unexpected ${format} depth buffer`);
}
function ensureDepthTexture(width, height, format) {
  if (state.depthTexture && state.depthTexture.image.width === width &&
      state.depthTexture.image.height === height && state.rawFormat === format) return;
  state.depthTexture?.dispose();
  state.rawFormat = format;
  state.rawBuffer = format === 'float32'
    ? new Float32Array(width * height)
    : new Uint8Array(width * height * 2);
  state.depthTexture = format === 'float32'
    ? new THREE.DataTexture(state.rawBuffer, width, height, THREE.RedFormat, THREE.FloatType)
    : new THREE.DataTexture(state.rawBuffer, width, height, THREE.RGFormat, THREE.UnsignedByteType);
  state.depthTexture.minFilter = THREE.NearestFilter;
  state.depthTexture.magFilter = THREE.NearestFilter;
  state.depthTexture.generateMipmaps = false;
  state.depthTexture.unpackAlignment = 1;
  state.depthTexture.flipY = false;
  state.depthTexture.needsUpdate = true;
  state.hasDepth = false;
  state.depthMaterial.uniforms.depthMap.value = state.depthTexture;
  state.depthMaterial.uniforms.packedDepth.value = format === 'luminance-alpha';
  state.depthMaterial.uniforms.depthSize.value.set(width, height);
  ensurePointGrid(width, height, format);
}
// One vertex per depth pixel; position.xy holds the pixel centre in depth-image UV.
function ensurePointGrid(width, height, format) {
  if (!state.points) return;
  const key = `${width}x${height}`;
  const pu = state.points.material.uniforms;
  pu.depthMap.value = state.depthTexture;
  pu.packedDepth.value = format === 'luminance-alpha';
  if (state.pointGridKey === key) return;
  const grid = new Float32Array(width * height * 3);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 3) {
      grid[i] = (x + 0.5) / width; grid[i + 1] = (y + 0.5) / height;
    }
  }
  state.points.geometry.setAttribute('position', new THREE.BufferAttribute(grid, 3));
  state.points.geometry.setDrawRange(0, width * height);
  state.pointGridKey = key;
  state.lastPointCount = width * height;
}
function sameBuffer(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function readMeters(raw, index, format, scale) {
  if (format === 'float32') return raw[index] > 0 ? raw[index] * scale : 0;
  const value = raw[index * 2] + raw[index * 2 + 1] * 256;
  return value > 0 ? value * scale : 0;
}
// Diagnostics are sampled rather than scanning every pixel on every camera frame.
// This is sufficient for live coverage/range estimates and keeps the frame loop lighter.
function inspectDepthSampled(raw, count, format, scale) {
  const stride = Math.max(1, Math.floor(count / 6000));
  const signature = new Float32Array(Math.ceil(count / stride));
  let valid = 0, samples = 0, min = Infinity, max = 0;
  for (let i = 0; i < count; i += stride) {
    const meters = readMeters(raw, i, format, scale);
    signature[samples] = meters;
    samples++;
    if (meters > 0 && Number.isFinite(meters)) {
      valid++;
      if (meters < min) min = meters;
      if (meters > max) max = meters;
    }
  }
  return { validPercent: samples ? valid / samples * 100 : 0, min: valid ? min : 0, max, samples, signature };
}
function updateDepth(info, view, time) {
  const format = state.session.depthDataFormat;
  if (!['float32', 'luminance-alpha'].includes(format)) throw new Error(`Unsupported depth format: ${format}`);
  ensureDepthTexture(info.width, info.height, format);

  // WebXR depth buffers are frame-scoped. Copy directly into the reusable texture backing
  // array; avoid allocating and converting a new Float32Array for every XR frame.
  const cpuPrepStart = performance.now();
  const source = sourceArray(info, format);
  state.depthMaterial.uniforms.viewToDepth.value.fromArray(info.normDepthBufferFromNormView.matrix);
  state.depthMaterial.uniforms.rawToMeters.value = info.rawValueToMeters;
  // The runtime returns depth on every XR frame (~60 Hz) but ARCore produces new depth images
  // more slowly. Treat byte-identical buffers as repeats: skip the texture upload and don't let
  // them count as depth frames, so FPS, frame age and hand-test timings reflect real updates.
  if (state.hasDepth && sameBuffer(source, state.rawBuffer)) {
    state.lastCpuPrepMs = performance.now() - cpuPrepStart;
    return;
  }
  state.rawBuffer.set(source);
  state.hasDepth = true;
  state.depthTexture.needsUpdate = true;
  state.lastCpuPrepMs = performance.now() - cpuPrepStart;

  state.scratch.matrixBuffer.set(info.normDepthBufferFromNormView.matrix);
  state.scratch.projectionBuffer.set(view.projectionMatrix);
  state.scratch.cameraBuffer.set(view.transform.matrix);
  state.latest = {
    raw: state.rawBuffer, width: info.width, height: info.height,
    matrix: state.scratch.matrixBuffer,
    rawValueToMeters: info.rawValueToMeters, format, timestamp: time,
    projection: state.scratch.projectionBuffer, cameraMatrix: state.scratch.cameraBuffer
  };
  state.lastDepthTime = time;
  state.depthFrames++;
  if (state.sessionData) {
    state.sessionData.totalDepthFrames++;
    state.sessionData.width = info.width; state.sessionData.height = info.height;
    state.sessionData.format = format; state.sessionData.usage = state.session?.depthUsage || 'unknown';
    if (state.sessionData.firstDepthMs == null) state.sessionData.firstDepthMs = time - state.sessionData.startedAt;
  }
  ui.freeze.disabled = false;
  ui.markHandEnter.disabled = !state.sample;
  ui.markHandLeave.disabled = !state.sample;
  checkPendingHandEvent(time);
  updateLiveSample(time);

  if (time - state.lastStatsAt >= 250) {
    const stats = inspectDepthSampled(state.rawBuffer, info.width * info.height, format, info.rawValueToMeters);
    updateStability(stats.signature, time);
    if (state.sessionData) {
      state.sessionData.validPercent = stats.validPercent;
      state.sessionData.minDepth = stats.min; state.sessionData.maxDepth = stats.max;
    }
    updateDiagnostics(info, stats, view, time);
    state.lastStatsAt = time;
  }
  updatePointCloud(state.latest);
}
function updateStability(signature, time) {
  if (!state.sessionData) return;
  if (state.lastDepthSignature && state.lastDepthSignature.length === signature.length) {
    let changed = 0, compared = 0;
    for (let i = 0; i < signature.length; i++) {
      const a = state.lastDepthSignature[i], b = signature[i];
      if (a > 0 && b > 0) { compared++; if (Math.abs(a - b) > 0.08) changed++; }
      else if ((a > 0) !== (b > 0)) { compared++; changed++; }
    }
    const changedPercent = compared ? changed / compared * 100 : 100;
    state.sessionData.lastChangedPercent = changedPercent;
    state.stableChecks = changedPercent <= 6 ? state.stableChecks + 1 : 0;
    if (state.stableChecks >= 3 && state.sessionData.stableMs == null) {
      state.sessionData.stableMs = time - state.sessionData.startedAt;
    }
  }
  state.lastDepthSignature = signature;
}
function markHandEvent(kind) {
  if (!state.latest || !state.sample || state.pendingHandEvent) return;
  const index = state.sample.y * state.latest.width + state.sample.x;
  const baseline = readMeters(state.latest.raw, index, state.latest.format, state.latest.rawValueToMeters);
  if (!(baseline > 0)) {
    ui.handTestState.textContent = 'Selected pixel has no valid depth. Tap a valid wall point first.';
    return;
  }
  state.pendingHandEvent = { kind, startedAt: performance.now(), baseline, index, confirmations: 0, frames: 0, missingFrames: 0, closest: Infinity };
  ui.handTestState.textContent = kind === 'enter'
    ? `Waiting for selected pixel to become closer than ${baseline.toFixed(2)} m…`
    : `Waiting for selected pixel to become farther than ${baseline.toFixed(2)} m…`;
  ui.markHandEnter.disabled = true; ui.markHandLeave.disabled = true;
}
function checkPendingHandEvent(time) {
  const pending = state.pendingHandEvent;
  if (!pending || !state.latest) return;
  const current = readMeters(state.latest.raw, pending.index, state.latest.format, state.latest.rawValueToMeters);
  const threshold = 0.15;
  pending.frames++;
  if (!(current > 0)) pending.missingFrames++;
  else pending.closest = Math.min(pending.closest, current);
  const detected = current > 0 && (pending.kind === 'enter'
    ? current <= pending.baseline - threshold
    : current >= pending.baseline + threshold);
  // Two consecutive *new* depth frames must agree, to reject single-frame noise (raw depth is
  // noisier). The response time is taken from the first of them, not the confirming one.
  if (detected) {
    if (pending.confirmations === 0) pending.firstDetectedAt = time;
    pending.confirmations++;
  } else pending.confirmations = 0;
  if (pending.confirmations >= 2) {
    const elapsedMs = Math.max(0, pending.firstDetectedAt - pending.startedAt);
    state.sessionData?.handEvents.push({ kind: pending.kind, elapsedMs, fromMeters: pending.baseline, toMeters: current, detected: true });
    ui.handTestState.textContent = `${pending.kind === 'enter' ? 'Hand entry' : 'Hand removal'} detected in ${(elapsedMs / 1000).toFixed(2)} s (${pending.baseline.toFixed(2)} → ${current.toFixed(2)} m).`;
    state.pendingHandEvent = null;
    ui.markHandEnter.disabled = false; ui.markHandLeave.disabled = false;
  } else if (time - pending.startedAt > 5000) {
    state.sessionData?.handEvents.push({ kind: pending.kind, detected: false, frames: pending.frames, missingFrames: pending.missingFrames, closest: pending.closest });
    ui.handTestState.textContent = `No change of 15 cm or more within 5 s. ${pending.missingFrames} of ${pending.frames} new depth frames had no depth at this pixel; ` +
      (Number.isFinite(pending.closest) ? `closest reading ${pending.closest.toFixed(2)} m (start ${pending.baseline.toFixed(2)} m).` : 'no valid readings at all.');
    state.pendingHandEvent = null;
    ui.markHandEnter.disabled = false; ui.markHandLeave.disabled = false;
  }
}
function updateDiagnostics(info, stats, view, time) {
  ui.resolution.textContent = `${info.width} × ${info.height}`;
  ui.format.textContent = state.session.depthDataFormat || 'unknown';
  ui.usage.textContent = state.session.depthUsage || 'unknown';
  ui.depthTypeGranted.textContent = grantedDepthType(state.session);
  ui.valid.textContent = `~${stats.validPercent.toFixed(1)}%`;
  ui.range.textContent = stats.validPercent ? `${stats.min.toFixed(2)}–${stats.max.toFixed(2)} m` : 'No valid samples';
  const p = view.transform.position;
  ui.pose.textContent = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)} m`;
  ui.frameAge.textContent = `${Math.max(0, time - state.lastDepthTime).toFixed(0)} ms`;
  ui.cpuPrep.textContent = `${state.lastCpuPrepMs.toFixed(2)} ms`;
  ui.pointCost.textContent = 'GPU (0 ms CPU)';
  ui.pointCount.textContent = state.lastPointCount.toLocaleString();
  setState(ui.depthState, 'DEPTH ACTIVE', true);
}
// The point cloud is built on the GPU; this only hands it the geometry of the depth frame. The
// camera pose is the one the depth was captured with, so points stay locked to the world while
// the phone moves between depth updates (and while frozen).
function updatePointCloud(frameData) {
  if (!state.points || !frameData) return;
  const pu = state.points.material.uniforms;
  pu.depthToView.value.fromArray(frameData.matrix).invert();
  pu.inverseProjection.value.fromArray(frameData.projection).invert();
  pu.captureCameraWorld.value.fromArray(frameData.cameraMatrix);
  pu.rawToMeters.value = frameData.rawValueToMeters;
  // On-screen size of one depth pixel, from the XR framebuffer and the depth grid.
  const layer = state.session?.renderState?.baseLayer;
  const fbLong = layer ? Math.max(layer.framebufferWidth, layer.framebufferHeight) : 1080;
  pu.cellPixels.value = 1.15 * fbLong / Math.max(frameData.width, frameData.height);
}
// The tapped pixel is re-read on every new depth frame, with the closest and farthest readings
// of the last 2 s, so you can hold or wave a hand over it and read what the depth says there.
function updateLiveSample(time) {
  const sample = state.sample, frame = state.latest;
  if (!sample || !frame) return;
  const meters = readMeters(frame.raw, sample.y * frame.width + sample.x, frame.format, frame.rawValueToMeters);
  sample.meters = meters;
  sample.history.push({ time, meters });
  while (sample.history.length && time - sample.history[0].time > 2000) sample.history.shift();
  let min = Infinity, max = 0, missing = 0;
  for (const h of sample.history) {
    if (h.meters > 0) { min = Math.min(min, h.meters); max = Math.max(max, h.meters); } else missing++;
  }
  ui.sampleValue.textContent = meters > 0 ? `${meters.toFixed(3)} m` : 'No depth';
  ui.sampleDetail.textContent = `Pixel ${sample.x}, ${sample.y} · last 2 s: ` +
    (max > 0 ? `${min.toFixed(2)}–${max.toFixed(2)} m` : 'no valid readings') +
    `, ${missing}/${sample.history.length} frames without depth`;
}
function sampleAt(clientX, clientY) {
  const frame = state.latest;
  if (!frame) return;
  const rect = state.renderer.domElement.getBoundingClientRect();
  const viewU = THREE.MathUtils.clamp((clientX - rect.left) / rect.width, 0, 0.999999);
  const viewV = THREE.MathUtils.clamp((clientY - rect.top) / rect.height, 0, 0.999999);
  const m = frame.matrix;
  const u = m[0] * viewU + m[4] * viewV + m[12];
  const v = m[1] * viewU + m[5] * viewV + m[13];
  const x = Math.floor(u * frame.width), y = Math.floor(v * frame.height);
  if (u < 0 || u >= 1 || v < 0 || v >= 1 || x < 0 || y < 0 || x >= frame.width || y >= frame.height) {
    ui.sampleValue.textContent = 'No sample';
    ui.sampleDetail.textContent = 'The selected point is outside the depth image.';
    return;
  }
  const meters = readMeters(frame.raw, y * frame.width + x, frame.format, frame.rawValueToMeters);
  state.sample = { x, y, meters, history: [] };
  ui.sampleValue.textContent = meters > 0 ? `${meters.toFixed(3)} m` : 'No depth';
  ui.sampleDetail.textContent = `Depth pixel ${x}, ${y} · view ${(viewU * 100).toFixed(1)}%, ${(viewV * 100).toFixed(1)}%`;
  ui.clearSample.disabled = false;
  ui.markHandEnter.disabled = false; ui.markHandLeave.disabled = false;
  ui.handTestHint.textContent = `Selected pixel ${x}, ${y}. Press a marker immediately before moving your hand over or away from this point.`;
}
function clearSample() {
  state.sample = null; ui.sampleValue.textContent = '—';
  ui.sampleDetail.textContent = 'Tap the camera view to inspect a pixel.';
  ui.clearSample.disabled = true;
  ui.markHandEnter.disabled = true; ui.markHandLeave.disabled = true;
  ui.handTestHint.textContent = 'Tap a wall point in the depth view, then mark immediately before moving your hand over it.';
}
function makeRenderer() {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(ui.root.clientWidth, ui.root.clientHeight, false);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  ui.root.appendChild(renderer.domElement);
  return renderer;
}
function makeScene() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const material = new THREE.ShaderMaterial({
    vertexShader, fragmentShader,
    uniforms: {
      depthMap: { value: null }, viewToDepth: { value: new THREE.Matrix4() },
      rawToMeters: { value: 0.001 }, packedDepth: { value: false },
      nearMeters: { value: state.near }, farMeters: { value: state.far },
      opacity: { value: state.opacity }, mode: { value: 0 },
      depthSize: { value: new THREE.Vector2(1, 1) }, interpolate: { value: state.interpolate },
      showMissing: { value: state.showMissing }
    },
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  plane.frustumCulled = false; plane.renderOrder = 1000;
  plane.onBeforeRender = (renderer, scene, cameraForView) => {
    const distance = 0.48;
    const sx = distance / Math.max(0.01, cameraForView.projectionMatrix.elements[0]);
    const sy = distance / Math.max(0.01, cameraForView.projectionMatrix.elements[5]);
    const scratch = state.scratch;
    scratch.planePosition.z = -distance;
    scratch.planeScale.set(sx, sy, 1);
    scratch.localPlane.compose(scratch.planePosition, scratch.planeQuaternion, scratch.planeScale);
    plane.matrixWorld.multiplyMatrices(cameraForView.matrixWorld, scratch.localPlane);
    plane.matrixWorldNeedsUpdate = false;
  };
  scene.add(plane);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
  const pointsMaterial = new THREE.ShaderMaterial({
    vertexShader: pointVertexShader, fragmentShader: pointFragmentShader,
    uniforms: {
      depthMap: { value: null }, packedDepth: { value: false }, rawToMeters: { value: 0.001 },
      depthToView: { value: new THREE.Matrix4() }, inverseProjection: { value: new THREE.Matrix4() },
      captureCameraWorld: { value: new THREE.Matrix4() },
      nearMeters: { value: state.near }, farMeters: { value: state.far }, cellPixels: { value: 4 }
    },
    depthTest: true, depthWrite: true, transparent: false
  });
  const points = new THREE.Points(geometry, pointsMaterial);
  points.frustumCulled = false; points.visible = false; points.renderOrder = 1100; scene.add(points);
  return { scene, camera, depthMaterial: material, depthPlane: plane, points };
}
function resize() {
  if (!state.renderer || state.session) return;
  state.renderer.setSize(ui.root.clientWidth, ui.root.clientHeight, false);
}
// The depth attributes throw when depth sensing was not granted.
function safeDepthAttr(session, name) {
  try { return session?.[name] || 'not exposed'; } catch { return 'not exposed'; }
}
function grantedDepthType(session) {
  try {
    const type = session?.depthType;
    if (type) return type;
    return type === null ? 'unspecified (runtime default)' : 'smooth (no depthType support)';
  } catch { return 'not exposed'; }
}
async function startSession() {
  if (!navigator.xr) throw new Error('WebXR is unavailable. Open this page in Chrome on an ARCore-supported Android device over HTTPS.');
  const supported = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
  if (!supported) throw new Error('Immersive AR is not supported by this browser/device.');
  const options = {
    requiredFeatures: ['local'],
    optionalFeatures: ['depth-sensing', 'dom-overlay'],
    depthSensing: {
      usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'],
      // 'smooth' is ARCore's temporally filtered depth: dense, but it blends each image with
      // earlier ones, so a hand moving in front of a far wall takes seconds to appear and is
      // under-reported while blending. 'raw' is per-frame: sparser and noisier, far more responsive.
      // Chrome 139+ honours this; older versions ignore it and give smooth depth.
      depthTypeRequest: [ui.depthTypeSelect.value]
    },
    domOverlay: { root: ui.overlay }
  };
  const withoutDepth = { ...options };
  delete withoutDepth.depthSensing;
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-ar', options);
  } catch (error) {
    session = await navigator.xr.requestSession('immersive-ar', withoutDepth);
  }

  if (!session.domOverlayState) {
    await session.end().catch(() => {});
    throw new Error('Chrome did not enable the WebXR DOM overlay. The Depth Lab needs DOM overlay support to keep its controls visible during AR.');
  }

  state.session = session; state.disposed = false; state.frozen = false; state.latest = null;
  state.rawBuffer = null; state.rawFormat = null; state.lastStatsAt = 0; state.hasDepth = false; state.pointGridKey = null;
  state.lastDepthTime = 0; state.depthFrames = 0; state.xrFrames = 0;
  state.lastDepthSignature = null; state.stableChecks = 0; state.pendingHandEvent = null;
  state.sessionData = { startedAt: performance.now(), startedWall: new Date(), firstDepthMs: null, stableMs: null,
    totalDepthFrames: 0, width: null, height: null, format: safeDepthAttr(session, 'depthDataFormat'), usage: safeDepthAttr(session, 'depthUsage'),
    requestedType: ui.depthTypeSelect.value, depthType: grantedDepthType(session),
    validPercent: null, minDepth: null, maxDepth: null, lastChangedPercent: null, handEvents: [] };
  ui.results.hidden = true; ui.handTestState.textContent = 'No test running';
  clearSample();
  ui.markHandEnter.disabled = true; ui.markHandLeave.disabled = true;
  state.renderer = makeRenderer();
  Object.assign(state, makeScene());
  ui.placeholder.hidden = true; ui.exit.style.display = 'block';
  ui.live.textContent = 'LIVE'; ui.live.classList.add('active');
  ui.start.disabled = true; ui.start.textContent = 'AR session active'; ui.freeze.disabled = true;
  setStatus('AR session started. Sweep your phone slowly across the room.');
  if (!session.enabledFeatures?.includes('depth-sensing')) {
    setState(ui.depthState, 'DEPTH NOT GRANTED');
    setStatus('AR started, but this browser did not enable WebXR depth sensing. The diagnostics page is still running.');
  }
  ui.usage.textContent = safeDepthAttr(session, 'depthUsage');
  ui.format.textContent = safeDepthAttr(session, 'depthDataFormat');
  ui.depthTypeGranted.textContent = grantedDepthType(session);
  if (session.enabledFeatures?.includes('depth-sensing') && ui.depthTypeSelect.value === 'raw' && grantedDepthType(session) !== 'raw') {
    setStatus(`Asked for raw depth but got ${grantedDepthType(session)}. Chrome 139+ is needed for raw depth; expect laggy, smoothed depth.`);
  }
  await state.renderer.xr.setSession(session);
  document.body.classList.add('ar-active');
  $('diagnostics-drawer').open = false;
  setMode(state.mode); updateUniforms();
  state.referenceSpace = state.renderer.xr.getReferenceSpace();
  session.addEventListener('end', endSession, { once: true });
  state.fpsStart = 0;
  state.renderer.setAnimationLoop(onXRFrame);
  state.renderer.domElement.addEventListener('pointerdown', onCanvasPointer);
  // In immersive AR, taps are delivered to the WebXR DOM overlay rather than
  // reliably bubbling to the WebGL canvas. Use a transparent overlay hit area.
  ui.tapTarget.addEventListener('pointerdown', onOverlayPointer);
}
function onCanvasPointer(event) {
  if (state.latest) sampleAt(event.clientX, event.clientY);
}
function onOverlayPointer(event) {
  if (!state.latest || event.target !== ui.tapTarget) return;
  event.preventDefault();
  event.stopPropagation();
  sampleAt(event.clientX, event.clientY);
}
function onXRFrame(time, frame) {
  if (!frame || !state.session || state.disposed) return;
  const pose = frame.getViewerPose(state.referenceSpace);
  const view = pose?.views?.[0];
  if (pose) {
    setState(ui.tracking, pose.emulatedPosition ? 'EMULATED POSE' : 'TRACKING', !pose.emulatedPosition);
    if (view && !state.frozen && state.session.enabledFeatures?.includes('depth-sensing')) {
      let depthInfo = null;
      try { depthInfo = frame.getDepthInformation(view); }
      catch (error) { console.warn('Depth read failed:', error); }
      if (depthInfo) {
        try { updateDepth(depthInfo, view, time); }
        catch (error) { setState(ui.depthState, 'DECODE ERROR'); console.error(error); }
      }
    }
  } else setState(ui.tracking, 'TRACKING LOST');

  state.xrFrames++;
  if (time - state.fpsStart >= 1000) {
    const seconds = (time - state.fpsStart) / 1000;
    ui.fps.textContent = state.depthFrames ? `${(state.depthFrames / seconds).toFixed(1)} fps` : '—';
    ui.xrFps.textContent = `${(state.xrFrames / seconds).toFixed(0)} fps`;
    state.depthFrames = 0; state.xrFrames = 0; state.fpsStart = time;
  }
  if (state.lastDepthTime) ui.frameAge.textContent = `${Math.max(0, time - state.lastDepthTime).toFixed(0)} ms`;
  if (state.lastDepthTime && time - state.lastDepthTime > 750 && !state.frozen && ui.depthState.textContent !== 'DEPTH STALE') setState(ui.depthState, 'DEPTH STALE');
  state.renderer.render(state.scene, state.camera);
}
function requestEndSession() {
  state.session?.end().catch(error => console.warn('Could not end XR session:', error));
}
function renderSessionResults(data, endedAt) {
  if (!data) return;
  const durationMs = endedAt - data.startedAt;
  const avgFps = durationMs > 0 ? data.totalDepthFrames / (durationMs / 1000) : 0;
  const metrics = [
    ['Session duration', `${(durationMs / 1000).toFixed(1)} s`],
    ['Time to first depth', data.firstDepthMs == null ? 'No depth received' : `${(data.firstDepthMs / 1000).toFixed(2)} s`],
    ['Depth-map stabilization*', data.stableMs == null ? 'Not reached' : `${(data.stableMs / 1000).toFixed(2)} s`],
    ['Average new-depth rate', `${avgFps.toFixed(1)} fps`],
    ['Depth type', `${data.depthType} (asked ${data.requestedType})`],
    ['Depth resolution', data.width ? `${data.width} × ${data.height}` : 'Unavailable'],
    ['Depth access', `${data.usage} · ${data.format}`],
    ['Valid pixels (last sample)', data.validPercent == null ? '—' : `${data.validPercent.toFixed(1)}%`],
    ['Last depth range', data.minDepth == null ? '—' : `${data.minDepth.toFixed(2)}–${data.maxDepth.toFixed(2)} m`],
    ['Last map change', data.lastChangedPercent == null ? '—' : `${data.lastChangedPercent.toFixed(1)}% of samples`]
  ];
  ui.resultsMetrics.replaceChildren();
  for (const [label, value] of metrics) {
    const card = document.createElement('div'); card.className = 'results-metric';
    const caption = document.createElement('span'); caption.textContent = label;
    const strong = document.createElement('strong'); strong.textContent = value;
    card.append(caption, strong); ui.resultsMetrics.append(card);
  }
  ui.resultsMeta.textContent = `${data.startedWall.toLocaleString()} · ${data.handEvents.length} hand response measurement(s)`;
  ui.resultsEvents.replaceChildren();
  if (!data.handEvents.length) {
    const empty = document.createElement('p'); empty.textContent = 'No completed hand response measurements. Tap a wall pixel before starting the next test.'; ui.resultsEvents.append(empty);
  } else {
    const table = document.createElement('table');
    const thead = document.createElement('thead'); thead.innerHTML = '<tr><th>Test</th><th>Response</th><th>Depth change</th></tr>';
    const tbody = document.createElement('tbody');
    for (const event of data.handEvents) {
      const row = document.createElement('tr');
      const values = event.detected === false
        ? [event.kind === 'enter' ? 'Hand entered' : 'Hand removed', 'Not detected',
          event.frames ? `${event.missingFrames}/${event.frames} frames no depth${Number.isFinite(event.closest) ? `, closest ${event.closest.toFixed(2)} m` : ''}` : '—']
        : [event.kind === 'enter' ? 'Hand entered' : 'Hand removed', `${(event.elapsedMs / 1000).toFixed(2)} s`, `${event.fromMeters.toFixed(2)} → ${event.toMeters.toFixed(2)} m`];
      for (const value of values) {
        const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
      }
      tbody.append(row);
    }
    table.append(thead, tbody); ui.resultsEvents.append(table);
  }
  ui.results.hidden = false;
}
function endSession() {
  if (state.disposed) return;
  const endedAt = performance.now();
  if (state.pendingHandEvent && state.sessionData) {
    state.sessionData.handEvents.push({ kind: state.pendingHandEvent.kind, detected: false });
    ui.handTestState.textContent = 'Session ended before a depth change was detected.';
  }
  renderSessionResults(state.sessionData, endedAt);
  state.disposed = true;
  document.body.classList.remove('ar-active');
  state.renderer?.setAnimationLoop(null);
  state.renderer?.domElement.removeEventListener('pointerdown', onCanvasPointer);
  ui.tapTarget.removeEventListener('pointerdown', onOverlayPointer);
  state.depthTexture?.dispose(); state.depthTexture = null;
  state.depthPlane?.geometry?.dispose(); state.depthMaterial?.dispose();
  state.points?.geometry?.dispose(); state.points?.material?.dispose();
  state.renderer?.dispose(); state.renderer?.domElement.remove();
  state.session = null; state.renderer = null; state.latest = null;
  state.depthMaterial = null; state.depthPlane = null; state.points = null;
  state.rawBuffer = null; state.rawFormat = null; state.pendingHandEvent = null;
  state.hasDepth = false; state.pointGridKey = null;
  ui.placeholder.hidden = false; ui.exit.style.display = 'none';
  ui.live.textContent = 'IDLE'; ui.live.classList.remove('active');
  ui.start.disabled = false; ui.start.textContent = 'Start AR scan';
  ui.freeze.disabled = true; ui.freeze.textContent = 'Freeze frame'; state.frozen = false;
  setState(ui.depthState, 'NO DATA'); setState(ui.tracking, 'NOT TRACKING');
  setStatus('AR session ended. Results are available below the controls.');
  if (!ui.results.hidden) setTimeout(() => ui.results.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
}

ui.start.addEventListener('click', async () => {
  ui.start.disabled = true; setStatus('Requesting AR session…');
  try { await startSession(); }
  catch (error) {
    console.error(error);
    ui.start.disabled = false;
    setStatus(error.message || String(error), true);
  }
});
document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.mode)));
ui.interpolate.addEventListener('change', () => { state.interpolate = ui.interpolate.checked; updateUniforms(); });
ui.showMissing.addEventListener('change', () => { state.showMissing = ui.showMissing.checked; updateUniforms(); });
ui.near.addEventListener('input', () => {
  state.near = Number(ui.near.value);
  $('near-value').textContent = `${state.near.toFixed(2)} m`;
  updateUniforms();
});
ui.far.addEventListener('input', () => {
  state.far = Number(ui.far.value);
  $('far-value').textContent = `${state.far.toFixed(2)} m`;
  updateUniforms();
});
ui.opacity.addEventListener('input', () => {
  state.opacity = Number(ui.opacity.value) / 100;
  $('opacity-value').textContent = `${ui.opacity.value}%`;
  updateUniforms();
});
ui.freeze.addEventListener('click', () => {
  state.frozen = !state.frozen;
  ui.freeze.textContent = state.frozen ? 'Resume live depth' : 'Freeze frame';
  setStatus(state.frozen ? 'Depth frame frozen. AR tracking continues.' : 'Live depth updates resumed.');
});
ui.clearSample.addEventListener('click', clearSample);
ui.markHandEnter.addEventListener('click', () => markHandEvent('enter'));
ui.markHandLeave.addEventListener('click', () => markHandEvent('leave'));
ui.dismissResults.addEventListener('click', () => { ui.results.hidden = true; });
ui.exit.addEventListener('click', requestEndSession);
ui.exit.style.display = 'none';
window.addEventListener('resize', resize);
window.addEventListener('pagehide', () => { if (state.session) state.session.end().catch(() => {}); });

if (!navigator.xr) setStatus('WebXR is unavailable in this browser. Use Chrome on an ARCore-supported Android phone over HTTPS.');
else navigator.xr.isSessionSupported('immersive-ar')
  .then(ok => setStatus(ok ? 'Ready. Start AR to inspect live depth.' : 'Immersive AR is not supported on this device/browser.'))
  .catch(() => setStatus('Unable to query WebXR support.'));
