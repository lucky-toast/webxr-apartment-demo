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
  tapTarget: $('depth-tap-target'),
  results: $('session-results'), resultsMeta: $('results-meta'), resultsMetrics: $('results-metrics'), resultsEvents: $('results-events'), dismissResults: $('dismiss-results')
};

const state = {
  mode: 'heatmap', near: 0.2, far: 5, opacity: 0.65, frozen: false,
  session: null, renderer: null, scene: null, camera: null, referenceSpace: null,
  depthTexture: null, depthMaterial: null, depthPlane: null, points: null,
  latest: null, lastDepthTime: 0, lastStatsAt: 0, lastPointCloudAt: 0,
  depthFrames: 0, fpsFrames: 0, fpsStart: 0, depthFps: 0,
  sample: null, disposed: false, rawBuffer: null, rawFormat: null,
  lastCpuPrepMs: 0, lastPointCloudMs: 0, lastPointCount: 0,
  sessionData: null, lastDepthSignature: null, stableChecks: 0, pendingHandEvent: null,
  scratch: {
    inverseMap: new THREE.Matrix4(),
    inverseProjection: new THREE.Matrix4(),
    cameraWorld: new THREE.Matrix4(),
    depthUv: new THREE.Vector4(),
    ray: new THREE.Vector4(),
    cameraPoint: new THREE.Vector4(),
    planePosition: new THREE.Vector3(0, 0, -0.48),
    planeQuaternion: new THREE.Quaternion(),
    planeScale: new THREE.Vector3(1, 1, 1),
    localPlane: new THREE.Matrix4(),
    matrixBuffer: new Float32Array(16),
    projectionBuffer: new Float32Array(16),
    cameraBuffer: new Float32Array(16)
  }
};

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
  varying vec2 vUv;
  vec3 palette(float t) {
    return clamp(vec3(
      1.5 - abs(4.0*t - 3.0),
      1.5 - abs(4.0*t - 2.0),
      1.5 - abs(4.0*t - 1.0)
    ), 0.0, 1.0);
  }
  void main() {
    vec2 normView = vec2(vUv.x, 1.0 - vUv.y);
    vec2 uv = (viewToDepth * vec4(normView, 0.0, 1.0)).xy;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      gl_FragColor = vec4(0.0); return;
    }
    vec4 sampleValue = texture2D(depthMap, uv);
    float raw = packedDepth ? dot(sampleValue.rg, vec2(255.0, 65280.0)) : sampleValue.r;
    float meters = raw * rawToMeters;
    if (meters <= 0.001 || meters > 100.0) { gl_FragColor = vec4(0.0); return; }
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
  state.depthMaterial.uniforms.depthMap.value = state.depthTexture;
  state.depthMaterial.uniforms.packedDepth.value = format === 'luminance-alpha';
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
  state.rawBuffer.set(source);
  state.depthTexture.needsUpdate = true;
  state.depthMaterial.uniforms.viewToDepth.value.fromArray(info.normDepthBufferFromNormView.matrix);
  state.depthMaterial.uniforms.rawToMeters.value = info.rawValueToMeters;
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
  // Point-cloud reconstruction is deliberately decimated. It is a diagnostic view, not
  // part of the per-frame depth acquisition path.
  if (state.mode === 'pointcloud' && time - state.lastPointCloudAt >= 200) {
    updatePointCloud(state.latest);
    state.lastPointCloudAt = time;
  }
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
  state.pendingHandEvent = { kind, startedAt: performance.now(), baseline, index, confirmations: 0 };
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
  const detected = current > 0 && (pending.kind === 'enter'
    ? current <= pending.baseline - threshold
    : current >= pending.baseline + threshold);
  pending.confirmations = detected ? pending.confirmations + 1 : 0;
  if (pending.confirmations >= 2) {
    const elapsedMs = Math.max(0, time - pending.startedAt);
    state.sessionData?.handEvents.push({ kind: pending.kind, elapsedMs, fromMeters: pending.baseline, toMeters: current, detected: true });
    ui.handTestState.textContent = `${pending.kind === 'enter' ? 'Hand entry' : 'Hand removal'} detected in ${(elapsedMs / 1000).toFixed(2)} s (${pending.baseline.toFixed(2)} → ${current.toFixed(2)} m).`;
    state.pendingHandEvent = null;
    ui.markHandEnter.disabled = false; ui.markHandLeave.disabled = false;
  } else if (time - pending.startedAt > 5000) {
    state.sessionData?.handEvents.push({ kind: pending.kind, detected: false });
    ui.handTestState.textContent = 'No qualifying depth change within 5 seconds. Try again with a clearer hand movement.';
    state.pendingHandEvent = null;
    ui.markHandEnter.disabled = false; ui.markHandLeave.disabled = false;
  }
}
function updateDiagnostics(info, stats, view, time) {
  ui.resolution.textContent = `${info.width} × ${info.height}`;
  ui.format.textContent = state.session.depthDataFormat || 'unknown';
  ui.usage.textContent = state.session.depthUsage || 'unknown';
  ui.valid.textContent = `~${stats.validPercent.toFixed(1)}%`;
  ui.range.textContent = stats.validPercent ? `${stats.min.toFixed(2)}–${stats.max.toFixed(2)} m` : 'No valid samples';
  const p = view.transform.position;
  ui.pose.textContent = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)} m`;
  ui.frameAge.textContent = `${Math.max(0, time - state.lastDepthTime).toFixed(0)} ms`;
  ui.cpuPrep.textContent = `${state.lastCpuPrepMs.toFixed(2)} ms`;
  ui.pointCost.textContent = `${state.lastPointCloudMs.toFixed(2)} ms`;
  ui.pointCount.textContent = state.lastPointCount.toLocaleString();
  setState(ui.depthState, 'DEPTH ACTIVE', true);
}
function updatePointCloud(frameData) {
  if (!state.points || !state.renderer) return;
  const pointStart = performance.now();
  const { raw, width, height, matrix, projection, cameraMatrix, format, rawValueToMeters } = frameData;
  const scratch = state.scratch;
  scratch.inverseMap.fromArray(matrix).invert();
  scratch.inverseProjection.fromArray(projection).invert();
  scratch.cameraWorld.fromArray(cameraMatrix);

  const stride = Math.max(2, Math.ceil(Math.sqrt((width * height) / 10000)));
  const positions = state.points.geometry.attributes.position.array;
  const colors = state.points.geometry.attributes.color.array;
  const capacity = positions.length / 3;
  let count = 0;
  const depthUv = scratch.depthUv;
  const ray = scratch.ray;
  const cameraPoint = scratch.cameraPoint;

  for (let y = 0; y < height && count < capacity; y += stride) {
    for (let x = 0; x < width && count < capacity; x += stride) {
      const meters = readMeters(raw, y * width + x, format, rawValueToMeters);
      if (!(meters > 0.08 && meters < 12)) continue;

      depthUv.set((x + 0.5) / width, (y + 0.5) / height, 0, 1).applyMatrix4(scratch.inverseMap);
      const ndcX = depthUv.x * 2 - 1;
      const ndcY = 1 - depthUv.y * 2;
      ray.set(ndcX, ndcY, 1, 1).applyMatrix4(scratch.inverseProjection);
      if (Math.abs(ray.w) < 1e-6) continue;
      const invW = 1 / ray.w;
      const rayZ = ray.z * invW;
      if (Math.abs(rayZ) < 1e-6) continue;
      const scale = meters / -rayZ;
      cameraPoint.set(ray.x * invW * scale, ray.y * invW * scale, -meters, 1).applyMatrix4(scratch.cameraWorld);

      const offset = count * 3;
      positions[offset] = cameraPoint.x;
      positions[offset + 1] = cameraPoint.y;
      positions[offset + 2] = cameraPoint.z;

      const t = THREE.MathUtils.clamp((meters - state.near) / Math.max(0.01, state.far - state.near), 0, 1);
      // Same approximate blue-to-red ramp as the heatmap, without allocating Color objects.
      const r = THREE.MathUtils.clamp(1.5 - Math.abs(4 * t - 3), 0, 1);
      const g = THREE.MathUtils.clamp(1.5 - Math.abs(4 * t - 2), 0, 1);
      const b = THREE.MathUtils.clamp(1.5 - Math.abs(4 * t - 1), 0, 1);
      colors[offset] = r; colors[offset + 1] = g; colors[offset + 2] = b;
      count++;
    }
  }
  state.points.geometry.attributes.position.needsUpdate = true;
  state.points.geometry.attributes.color.needsUpdate = true;
  state.points.geometry.setDrawRange(0, count);
  state.lastPointCount = count;
  state.lastPointCloudMs = performance.now() - pointStart;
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
  state.sample = { x, y, meters };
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
      opacity: { value: state.opacity }, mode: { value: 0 }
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
  const capacity = 10000;
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
  const pointsMaterial = new THREE.PointsMaterial({ size: 0.008, vertexColors: true, sizeAttenuation: true, depthTest: false, transparent: true, opacity: 0.95 });
  const points = new THREE.Points(geometry, pointsMaterial);
  points.frustumCulled = false; points.visible = false; points.renderOrder = 1100; scene.add(points);
  return { scene, camera, depthMaterial: material, depthPlane: plane, points };
}
function resize() {
  if (!state.renderer || state.session) return;
  state.renderer.setSize(ui.root.clientWidth, ui.root.clientHeight, false);
}
async function startSession() {
  if (!navigator.xr) throw new Error('WebXR is unavailable. Open this page in Chrome on an ARCore-supported Android device over HTTPS.');
  const supported = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
  if (!supported) throw new Error('Immersive AR is not supported by this browser/device.');
  const options = {
    requiredFeatures: ['local'],
    optionalFeatures: ['depth-sensing', 'dom-overlay'],
    depthSensing: { usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'] },
    domOverlay: { root: ui.overlay }
  };
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-ar', options);
  } catch (error) {
    const fallback = { ...options };
    delete fallback.depthSensing;
    session = await navigator.xr.requestSession('immersive-ar', fallback);
  }

  if (!session.domOverlayState) {
    await session.end().catch(() => {});
    throw new Error('Chrome did not enable the WebXR DOM overlay. The Depth Lab needs DOM overlay support to keep its controls visible during AR.');
  }

  state.session = session; state.disposed = false; state.frozen = false; state.latest = null;
  state.rawBuffer = null; state.rawFormat = null; state.lastStatsAt = 0; state.lastPointCloudAt = 0;
  state.lastDepthTime = 0; state.depthFrames = 0; state.fpsFrames = 0;
  state.lastDepthSignature = null; state.stableChecks = 0; state.pendingHandEvent = null;
  state.sessionData = { startedAt: performance.now(), startedWall: new Date(), firstDepthMs: null, stableMs: null,
    totalDepthFrames: 0, width: null, height: null, format: session.depthDataFormat || 'unknown', usage: session.depthUsage || 'unknown',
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
  ui.usage.textContent = session.depthUsage || 'not exposed';
  ui.format.textContent = session.depthDataFormat || 'not exposed';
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

  if (time - state.fpsStart >= 1000) {
    ui.fps.textContent = state.depthFrames ? `${state.depthFrames} fps` : '—';
    state.depthFrames = 0; state.fpsStart = time;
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
    ['Average depth rate', `${avgFps.toFixed(1)} fps`],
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
        ? [event.kind === 'enter' ? 'Hand entered' : 'Hand removed', 'Not detected', '—']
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
document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
  setMode(button.dataset.mode);
  if (state.latest && state.mode === 'pointcloud') updatePointCloud(state.latest);
}));
ui.near.addEventListener('input', () => {
  state.near = Number(ui.near.value);
  $('near-value').textContent = `${state.near.toFixed(2)} m`;
  updateUniforms();
  if (state.latest && state.mode === 'pointcloud') updatePointCloud(state.latest);
});
ui.far.addEventListener('input', () => {
  state.far = Number(ui.far.value);
  $('far-value').textContent = `${state.far.toFixed(2)} m`;
  updateUniforms();
  if (state.latest && state.mode === 'pointcloud') updatePointCloud(state.latest);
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
