import * as THREE from 'three';
import { INDEX_TIP, fingertipDistance, palmDistance, rayThroughImagePoint } from './cameraHandMath.js';

// Experimental: finds a hand in the phone's rear camera image (WebXR Raw Camera Access) with
// MediaPipe's hand landmarker, and turns its index fingertip into a point in the AR scene.
// Chrome on Android phones offers no WebXR hand tracking, so this is the only hand input there.

const VISION_VERSION = '1.4.0';
const VISION_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}/vision_bundle.mjs`;
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}/wasm`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

// The camera image is shrunk to this before detection: big enough for a hand at arm's length, cheap to copy off the GPU.
const SAMPLE_LONG_SIDE = 320;
const DETECT_INTERVAL_MS = 50;
const FINGERTIP_TTL_MS = 250;
const SMOOTHING = 0.5;
const MARKER_RADIUS = 0.006;
const MARKER_IDLE = 0xffffff;
const MARKER_TOUCHING = 0x3fbf7f;
// The fingertip's depth is an estimate: let it count as touching a little outside a plan.
export const CAMERA_FINGERTIP_TOLERANCE = 0.015;

export const CAMERA_HANDS_QUERY = 'hands';

export const cameraHandsRequested = () => new URLSearchParams(location.search).get(CAMERA_HANDS_QUERY) === 'camera';

export const cameraAccessGranted = session => session.enabledFeatures?.includes('camera-access') ?? false;

async function loadLandmarker() {
  const { FilesetResolver, HandLandmarker } = await import(VISION_URL);
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  const options = delegate => ({ baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'VIDEO', numHands: 1 });
  try {
    return await HandLandmarker.createFromOptions(fileset, options('GPU'));
  } catch {
    return HandLandmarker.createFromOptions(fileset, options('CPU'));
  }
}

function createCameraCopy() {
  const cameraTexture = new THREE.ExternalTexture();
  const material = new THREE.ShaderMaterial({
    uniforms: { cameraImage: { value: cameraTexture } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    // Flipped so the pixels read back top row first, the way image data is laid out.
    fragmentShader:
      'uniform sampler2D cameraImage; varying vec2 vUv; void main() { gl_FragColor = texture2D(cameraImage, vec2(vUv.x, 1.0 - vUv.y)); }',
    depthTest: false,
    depthWrite: false
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  return { cameraTexture, scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad };
}

export function createCameraHands({ renderer, scene }) {
  const copy = createCameraCopy();
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(MARKER_RADIUS, 16, 12),
    new THREE.MeshBasicMaterial({ color: MARKER_IDLE, depthTest: false, transparent: true, opacity: 0.9 })
  );
  marker.renderOrder = 10;
  marker.visible = false;
  scene.add(marker);

  let landmarker = null;
  let target = null;
  let pixels = null;
  let busy = false;
  let disposed = false;
  let lastDetectAt = -Infinity;
  let lastTimestamp = 0;
  let fingertip = null;
  const direction = new THREE.Vector3();

  function ensureTarget(cameraWidth, cameraHeight) {
    const scale = SAMPLE_LONG_SIDE / Math.max(cameraWidth, cameraHeight);
    const width = Math.max(1, Math.round(cameraWidth * scale));
    const height = Math.max(1, Math.round(cameraHeight * scale));
    if (target?.width === width && target?.height === height) return;
    target?.dispose();
    target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false });
    pixels = new Uint8Array(width * height * 4);
  }

  // Draws the camera image small into `target`. three.js swaps in the XR camera whenever XR is on, so switch it off for this pass.
  function copyCameraImage(glTexture) {
    copy.cameraTexture.sourceTexture = glTexture;
    const previousTarget = renderer.getRenderTarget();
    renderer.xr.enabled = false;
    try {
      renderer.setRenderTarget(target);
      renderer.render(copy.scene, copy.camera);
    } finally {
      renderer.xr.enabled = true;
      renderer.setRenderTarget(previousTarget);
      copy.cameraTexture.sourceTexture = null;
    }
  }

  function locateFingertip(result, capture) {
    const landmarks = result.landmarks?.[0];
    const worldLandmarks = result.worldLandmarks?.[0];
    if (!landmarks || !worldLandmarks) return null;
    const rays = landmarks.map(point => rayThroughImagePoint(capture.projection, point.x, point.y));
    const palm = palmDistance(rays, worldLandmarks);
    if (palm === null) return null;
    const distance = fingertipDistance(palm, worldLandmarks);
    const tipRay = rays[INDEX_TIP];
    direction.set(tipRay.x, tipRay.y, tipRay.z).applyQuaternion(capture.orientation);
    return capture.position.clone().addScaledVector(direction, distance);
  }

  function detect(capture) {
    if (disposed) return;
    lastTimestamp = Math.max(lastTimestamp + 1, Math.round(capture.time));
    const image = new ImageData(new Uint8ClampedArray(pixels.buffer, 0, pixels.length), target.width, target.height);
    const position = locateFingertip(landmarker.detectForVideo(image, lastTimestamp), capture);
    if (!position) {
      fingertip = null;
      return;
    }
    if (fingertip && capture.time - fingertip.time < FINGERTIP_TTL_MS) position.lerp(fingertip.position, SMOOTHING);
    fingertip = { position, time: capture.time };
  }

  const current = time => (fingertip && time - fingertip.time < FINGERTIP_TTL_MS ? fingertip : null);

  return {
    async load() {
      const loaded = await loadLandmarker();
      if (disposed) loaded.close();
      else landmarker = loaded;
    },

    // Call once per XR frame with that frame's viewer pose. Detection runs a few frames behind, off the render path.
    update(time, viewerPose) {
      const tip = current(time);
      marker.visible = Boolean(tip);
      if (tip) marker.position.copy(tip.position);

      if (!landmarker || busy || disposed || time - lastDetectAt < DETECT_INTERVAL_MS) return;
      const view = viewerPose?.views[0];
      if (!view?.camera) return;
      const glTexture = renderer.xr.getBinding().getCameraImage(view.camera);
      if (!glTexture) return;

      ensureTarget(view.camera.width, view.camera.height);
      copyCameraImage(glTexture);
      const { position, orientation } = view.transform;
      const capture = {
        time,
        projection: Array.from(view.projectionMatrix),
        position: new THREE.Vector3(position.x, position.y, position.z),
        orientation: new THREE.Quaternion(orientation.x, orientation.y, orientation.z, orientation.w)
      };
      busy = true;
      lastDetectAt = time;
      renderer
        .readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height, pixels)
        .then(() => detect(capture))
        .catch(error => console.warn(`Camera hand tracking skipped a frame: ${error?.message ?? error}`))
        .finally(() => {
          busy = false;
        });
    },

    fingertips(time) {
      const tip = current(time);
      return tip ? [{ hand: 'camera', position: tip.position, tolerance: CAMERA_FINGERTIP_TOLERANCE }] : [];
    },

    setTouching(touching) {
      marker.material.color.setHex(touching ? MARKER_TOUCHING : MARKER_IDLE);
    },

    dispose() {
      disposed = true;
      landmarker?.close();
      landmarker = null;
      scene.remove(marker);
      marker.geometry.dispose();
      marker.material.dispose();
      copy.quad.geometry.dispose();
      copy.quad.material.dispose();
      target?.dispose();
    }
  };
}
