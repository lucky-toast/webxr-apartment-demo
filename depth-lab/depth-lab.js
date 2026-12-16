import * as THREE from 'three';

const $ = id => document.getElementById(id);
const ui = {
  start: $('start-ar'), status: $('status'), root: $('xr-root'), placeholder: $('placeholder'), overlay: $('xr-dom-overlay'), exit: $('exit-ar'),
  live: $('live-indicator'), viewLabel: $('view-label'), depthState: $('depth-state'),
  tracking: $('tracking-state'), freeze: $('freeze'), clearSample: $('clear-sample'),
  sampleValue: $('sample-value'), sampleDetail: $('sample-detail'),
  resolution: $('resolution'), format: $('format'), usage: $('usage'), valid: $('valid'),
  range: $('range'), fps: $('fps'), pose: $('pose'), frameAge: $('frame-age'),
  near: $('near'), far: $('far'), opacity: $('opacity')
};

const state = {
  mode: 'heatmap', near: 0.2, far: 5, opacity: 0.65, frozen: false,
  session: null, renderer: null, scene: null, camera: null, referenceSpace: null,
  depthTexture: null, depthMaterial: null, depthPlane: null, points: null,
  latest: null, lastDepthTime: 0, lastFrameTime: 0, fpsFrames: 0, fpsStart: 0,
  depthFrames: 0, frozenFrame: null, sample: null, disposed: false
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
    float meters = texture2D(depthMap, uv).r;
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
function decodeDepth(info, format) {
  const { width, height, data, rawValueToMeters } = info;
  const count = width * height;
  const meters = new Float32Array(count);
  if (format === 'float32') {
    const raw = data instanceof Float32Array ? data : data instanceof ArrayBuffer ? new Float32Array(data) : new Float32Array(data.buffer, data.byteOffset, count);
    for (let i = 0; i < count; i++) meters[i] = Number.isFinite(raw[i]) && raw[i] > 0 ? raw[i] * rawValueToMeters : 0;
  } else if (format === 'luminance-alpha') {
    const bytes = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, count * 2);
    for (let i = 0; i < count; i++) {
      const raw = bytes[i * 2] + bytes[i * 2 + 1] * 256;
      meters[i] = raw > 0 ? raw * rawValueToMeters : 0;
    }
  } else {
    throw new Error(`Unsupported depth format: ${format}`);
  }
  return meters;
}
function inspectDepth(values) {
  let valid = 0, min = Infinity, max = 0;
  for (const value of values) {
    if (value > 0 && Number.isFinite(value)) { valid++; min = Math.min(min, value); max = Math.max(max, value); }
  }
  return { valid, min: valid ? min : 0, max };
}
function ensureDepthTexture(width, height) {
  if (state.depthTexture && state.depthTexture.image.width === width && state.depthTexture.image.height === height) return;
  state.depthTexture?.dispose();
  state.depthTexture = new THREE.DataTexture(new Float32Array(width * height), width, height, THREE.RedFormat, THREE.FloatType);
  state.depthTexture.minFilter = THREE.NearestFilter;
  state.depthTexture.magFilter = THREE.NearestFilter;
  state.depthTexture.generateMipmaps = false;
  state.depthTexture.unpackAlignment = 1;
  state.depthTexture.needsUpdate = true;
  state.depthMaterial.uniforms.depthMap.value = state.depthTexture;
}
function updateDepth(info, view, time) {
  const format = state.session.depthDataFormat;
  const values = decodeDepth(info, format);
  ensureDepthTexture(info.width, info.height);
  state.depthTexture.image.data.set(values);
  state.depthTexture.needsUpdate = true;
  state.depthMaterial.uniforms.viewToDepth.value.fromArray(info.normDepthBufferFromNormView.matrix);
  const stats = inspectDepth(values);
  state.latest = { values, width: info.width, height: info.height, matrix: Array.from(info.normDepthBufferFromNormView.matrix), rawValueToMeters: info.rawValueToMeters, timestamp: time, projection: Array.from(view.projectionMatrix), cameraMatrix: Array.from(view.transform.matrix), stats };
  state.lastDepthTime = time;
  state.depthFrames++;
  ui.freeze.disabled = false;
  updateDiagnostics(info, stats, view, time);
  if (state.mode === 'pointcloud') updatePointCloud(state.latest);
}
function updateDiagnostics(info, stats, view, time) {
  ui.resolution.textContent = `${info.width} × ${info.height}`;
  ui.format.textContent = state.session.depthDataFormat || 'unknown';
  ui.usage.textContent = state.session.depthUsage || 'unknown';
  ui.valid.textContent = `${(100 * stats.valid / (info.width * info.height)).toFixed(1)}%`;
  ui.range.textContent = stats.valid ? `${stats.min.toFixed(2)}–${stats.max.toFixed(2)} m` : 'No valid samples';
  const p = view.transform.position;
  ui.pose.textContent = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)} m`;
  ui.frameAge.textContent = `${Math.max(0, performance.now() - time).toFixed(0)} ms`;
  setState(ui.depthState, 'DEPTH ACTIVE', true);
}
function updatePointCloud(frameData) {
  if (!state.points || !state.renderer) return;
  const { values, width, height, matrix, projection, cameraMatrix } = frameData;
  const inverseMap = new THREE.Matrix4().fromArray(matrix).invert();
  const inverseProjection = new THREE.Matrix4().fromArray(projection).invert();
  const cameraWorld = new THREE.Matrix4().fromArray(cameraMatrix);
  const stride = Math.max(2, Math.ceil(Math.sqrt((width * height) / 16000)));
  const positions = state.points.geometry.attributes.position.array;
  const colors = state.points.geometry.attributes.color.array;
  let count = 0;
  const p = new THREE.Vector4();
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const meters = values[y * width + x];
      if (!(meters > 0.08 && meters < 12)) continue;
      const depthUv = new THREE.Vector4((x + 0.5) / width, (y + 0.5) / height, 0, 1).applyMatrix4(inverseMap);
      const ndcX = depthUv.x * 2 - 1;
      const ndcY = 1 - depthUv.y * 2;
      p.set(ndcX, ndcY, 1, 1).applyMatrix4(inverseProjection);
      if (Math.abs(p.w) < 1e-6) continue;
      const rayZ = p.z / p.w;
      if (Math.abs(rayZ) < 1e-6) continue;
      const scale = meters / -rayZ;
      const cameraPoint = new THREE.Vector4((p.x / p.w) * scale, (p.y / p.w) * scale, -meters, 1).applyMatrix4(cameraWorld);
      const offset = count * 3;
      positions[offset] = cameraPoint.x; positions[offset + 1] = cameraPoint.y; positions[offset + 2] = cameraPoint.z;
      const t = THREE.MathUtils.clamp((meters - state.near) / Math.max(0.01, state.far - state.near), 0, 1);
      const color = new THREE.Color().setHSL((1 - t) * 0.68, 0.95, 0.58);
      colors[offset] = color.r; colors[offset + 1] = color.g; colors[offset + 2] = color.b;
      count++;
    }
  }
  state.points.geometry.attributes.position.needsUpdate = true;
  state.points.geometry.attributes.color.needsUpdate = true;
  state.points.geometry.setDrawRange(0, count);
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
    ui.sampleValue.textContent = 'No sample'; ui.sampleDetail.textContent = 'The selected point is outside the depth image.'; return;
  }
  const meters = frame.values[y * frame.width + x];
  state.sample = { x, y, meters };
  ui.sampleValue.textContent = meters > 0 ? `${meters.toFixed(3)} m` : 'No depth';
  ui.sampleDetail.textContent = `Depth pixel ${x}, ${y} · view ${(viewU * 100).toFixed(1)}%, ${(viewV * 100).toFixed(1)}%`;
  ui.clearSample.disabled = false;
}
function clearSample() { state.sample = null; ui.sampleValue.textContent = '—'; ui.sampleDetail.textContent = 'Tap the camera view to inspect a pixel.'; ui.clearSample.disabled = true; }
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
    uniforms: { depthMap: { value: null }, viewToDepth: { value: new THREE.Matrix4() }, nearMeters: { value: state.near }, farMeters: { value: state.far }, opacity: { value: state.opacity }, mode: { value: 0 } },
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  plane.frustumCulled = false; plane.renderOrder = 1000;
  plane.onBeforeRender = (renderer, scene, cameraForView) => {
    const distance = 0.48;
    const sx = distance / Math.max(0.01, cameraForView.projectionMatrix.elements[0]);
    const sy = distance / Math.max(0.01, cameraForView.projectionMatrix.elements[5]);
    const local = new THREE.Matrix4().compose(new THREE.Vector3(0, 0, -distance), new THREE.Quaternion(), new THREE.Vector3(sx, sy, 1));
    plane.matrixWorld.multiplyMatrices(cameraForView.matrixWorld, local);
    plane.matrixWorldNeedsUpdate = false;
  };
  scene.add(plane);
  const geometry = new THREE.BufferGeometry();
  const capacity = 20000;
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
  const points = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.008, vertexColors: true, sizeAttenuation: true, depthTest: false, transparent: true, opacity: 0.95 }));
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
    // Some implementations reject the depth-sensing init dictionary even when the feature is optional.
    // Retry AR without requesting depth so the page can still report the capability gap.
    if (!options.depthSensing) throw error;
    const fallback = { ...options };
    delete fallback.depthSensing;
    session = await navigator.xr.requestSession('immersive-ar', fallback);
  }
  state.session = session; state.disposed = false; state.frozen = false; state.latest = null;
  state.renderer = makeRenderer();
  const built = makeScene();
  Object.assign(state, built);
  ui.placeholder.hidden = true; ui.exit.style.display = 'block'; ui.live.textContent = 'LIVE'; ui.live.classList.add('active');
  ui.start.disabled = true; ui.start.textContent = 'AR session active'; ui.freeze.disabled = true;
  setStatus('AR session started. Sweep your phone slowly across the room.');
  if (!session.enabledFeatures?.includes('depth-sensing')) {
    setState(ui.depthState, 'DEPTH NOT GRANTED');
    setStatus('AR started, but this browser did not enable WebXR depth sensing. The diagnostics page is still running.');
  }
  ui.usage.textContent = session.depthUsage || 'not exposed';
  ui.format.textContent = session.depthDataFormat || 'not exposed';
  await state.renderer.xr.setSession(session);
  setMode(state.mode);
  updateUniforms();
  state.referenceSpace = state.renderer.xr.getReferenceSpace();
  session.addEventListener('end', endSession, { once: true });
  state.fpsStart = 0; state.fpsFrames = 0;
  state.renderer.setAnimationLoop(onXRFrame);
  state.renderer.domElement.addEventListener('pointerdown', onCanvasPointer);
}
function onCanvasPointer(event) { if (state.latest && !state.frozen) sampleAt(event.clientX, event.clientY); else if (state.latest) sampleAt(event.clientX, event.clientY); }
function onXRFrame(time, frame) {
  if (!frame || !state.session || state.disposed) return;
  const pose = frame.getViewerPose(state.referenceSpace);
  const view = pose?.views?.[0];
  if (pose) {
    setState(ui.tracking, pose.emulatedPosition ? 'EMULATED POSE' : 'TRACKING', !pose.emulatedPosition);
    if (view && !state.frozen && state.session.enabledFeatures?.includes('depth-sensing')) {
      let depthInfo = null;
      try { depthInfo = frame.getDepthInformation(view); } catch (error) { console.warn('Depth read failed:', error); }
      if (depthInfo) {
        try { updateDepth(depthInfo, view, time); }
        catch (error) { setState(ui.depthState, 'DECODE ERROR'); console.error(error); }
      }
    }
  } else setState(ui.tracking, 'TRACKING LOST');
  if (time - state.fpsStart >= 1000) {
    ui.fps.textContent = state.fpsFrames ? `${state.fpsFrames} fps` : '—';
    state.fpsFrames = 0; state.fpsStart = time;
  } else state.fpsFrames++;
  if (state.lastDepthTime) ui.frameAge.textContent = `${Math.max(0, time - state.lastDepthTime).toFixed(0)} ms`;
  state.renderer.render(state.scene, state.camera);
}
function requestEndSession() { state.session?.end().catch(error => console.warn('Could not end XR session:', error)); }
function endSession() {
  if (state.disposed) return;
  state.disposed = true;
  state.renderer?.setAnimationLoop(null);
  state.renderer?.domElement.removeEventListener('pointerdown', onCanvasPointer);
  state.depthTexture?.dispose(); state.depthTexture = null;
  state.depthPlane?.geometry?.dispose(); state.depthMaterial?.dispose();
  state.points?.geometry?.dispose(); state.points?.material?.dispose();
  state.renderer?.dispose(); state.renderer?.domElement.remove();
  state.session = null; state.renderer = null; state.latest = null; state.depthMaterial = null; state.depthPlane = null; state.points = null;
  ui.placeholder.hidden = false; ui.exit.style.display = 'none'; ui.live.textContent = 'IDLE'; ui.live.classList.remove('active');
  ui.start.disabled = false; ui.start.textContent = 'Start AR scan'; ui.freeze.disabled = true; ui.freeze.textContent = 'Freeze frame'; state.frozen = false;
  setState(ui.depthState, 'NO DATA'); setState(ui.tracking, 'NOT TRACKING');
  setStatus('AR session ended.');
}

ui.start.addEventListener('click', async () => {
  ui.start.disabled = true; setStatus('Requesting AR session…');
  try { await startSession(); }
  catch (error) { console.error(error); ui.start.disabled = false; setStatus(error.message || String(error), true); }
});
document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.mode)));
ui.near.addEventListener('input', () => { state.near = Number(ui.near.value); $('near-value').textContent = `${state.near.toFixed(2)} m`; updateUniforms(); if (state.latest && state.mode === 'pointcloud') updatePointCloud(state.latest); });
ui.far.addEventListener('input', () => { state.far = Number(ui.far.value); $('far-value').textContent = `${state.far.toFixed(2)} m`; updateUniforms(); if (state.latest && state.mode === 'pointcloud') updatePointCloud(state.latest); });
ui.opacity.addEventListener('input', () => { state.opacity = Number(ui.opacity.value) / 100; $('opacity-value').textContent = `${ui.opacity.value}%`; updateUniforms(); });
ui.freeze.addEventListener('click', () => { state.frozen = !state.frozen; ui.freeze.textContent = state.frozen ? 'Resume live depth' : 'Freeze frame'; setStatus(state.frozen ? 'Depth frame frozen. AR tracking continues.' : 'Live depth updates resumed.'); });
ui.clearSample.addEventListener('click', clearSample);
ui.exit.addEventListener('click', requestEndSession);
ui.exit.style.display = 'none';
window.addEventListener('resize', resize);
window.addEventListener('pagehide', () => { if (state.session) state.session.end().catch(() => {}); });

if (!navigator.xr) setStatus('WebXR is unavailable in this browser. Use Chrome on an ARCore-supported Android phone over HTTPS.');
else navigator.xr.isSessionSupported('immersive-ar').then(ok => setStatus(ok ? 'Ready. Start AR to inspect live depth.' : 'Immersive AR is not supported on this device/browser.')).catch(() => setStatus('Unable to query WebXR support.'));
