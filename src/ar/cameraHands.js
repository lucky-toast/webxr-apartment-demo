import * as THREE from 'three';
import { HAND_BONES, INDEX_TIP, PALM_OUTLINE, landmarkDistances, palmDistance, rayThroughImagePoint } from './cameraHandMath.js';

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
// Generous, so the cut-out still covers a finger that has moved since the frame it was found in.
const BONE_RADIUS = 0.011;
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

// An invisible hand that writes only depth, drawn first: models behind it are not drawn there, so the
// camera image of the real hand shows through.
export function createHandOccluder(scene) {
  const material = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  const boneGeometry = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
  const jointGeometry = new THREE.SphereGeometry(1, 10, 8);
  const palmGeometry = new THREE.BufferGeometry();
  const palmPositions = new THREE.BufferAttribute(new Float32Array((PALM_OUTLINE.length + 1) * 3), 3);
  palmGeometry.setAttribute('position', palmPositions);
  palmGeometry.setIndex(PALM_OUTLINE.flatMap((_, i) => [0, i + 1, ((i + 1) % PALM_OUTLINE.length) + 1]));

  const occluderMesh = geometry => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = -1;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };
  const group = new THREE.Group();
  group.visible = false;
  const bones = HAND_BONES.map(() => occluderMesh(boneGeometry));
  const joints = Array.from({ length: 21 }, () => occluderMesh(jointGeometry));
  occluderMesh(palmGeometry);
  scene.add(group);

  const up = new THREE.Vector3(0, 1, 0);
  const along = new THREE.Vector3();
  const centroid = new THREE.Vector3();

  return {
    show(points) {
      group.visible = Boolean(points);
      if (!points) return;
      HAND_BONES.forEach(([a, b], i) => {
        along.subVectors(points[b], points[a]);
        const length = along.length();
        bones[i].position.addVectors(points[a], points[b]).multiplyScalar(0.5);
        bones[i].quaternion.setFromUnitVectors(up, along.divideScalar(length || 1));
        bones[i].scale.set(BONE_RADIUS, length, BONE_RADIUS);
      });
      joints.forEach((joint, i) => {
        joint.position.copy(points[i]);
        joint.scale.setScalar(BONE_RADIUS);
      });
      centroid.set(0, 0, 0);
      PALM_OUTLINE.forEach(index => centroid.add(points[index]));
      centroid.divideScalar(PALM_OUTLINE.length);
      palmPositions.setXYZ(0, centroid.x, centroid.y, centroid.z);
      PALM_OUTLINE.forEach((index, i) => palmPositions.setXYZ(i + 1, points[index].x, points[index].y, points[index].z));
      palmPositions.needsUpdate = true;
    },
    dispose() {
      scene.remove(group);
      [boneGeometry, jointGeometry, palmGeometry, material].forEach(resource => resource.dispose());
    }
  };
}

export function createCameraHands({ renderer, scene, onStatus = () => {} }) {
  const copy = createCameraCopy();
  const occluder = createHandOccluder(scene);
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
  // The latest hand found: every landmark as a point in the scene, and when its camera frame was taken.
  let hand = null;
  let status = '';
  const direction = new THREE.Vector3();

  const report = (text, found = false) => {
    if (text === status) return;
    status = text;
    onStatus(text, found);
  };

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

  function locateHand(result, capture) {
    const landmarks = result.landmarks?.[0];
    const worldLandmarks = result.worldLandmarks?.[0];
    if (!landmarks || !worldLandmarks) return null;
    const rays = landmarks.map(point => rayThroughImagePoint(capture.projection, point.x, point.y));
    const palm = palmDistance(rays, worldLandmarks);
    if (palm === null) return null;
    const distances = landmarkDistances(palm, worldLandmarks);
    return rays.map((ray, i) => {
      direction.set(ray.x, ray.y, ray.z).applyQuaternion(capture.orientation);
      return capture.position.clone().addScaledVector(direction, distances[i]);
    });
  }

  function detect(capture) {
    if (disposed) return;
    lastTimestamp = Math.max(lastTimestamp + 1, Math.round(capture.time));
    const image = new ImageData(new Uint8ClampedArray(pixels.buffer, 0, pixels.length), target.width, target.height);
    const points = locateHand(landmarker.detectForVideo(image, lastTimestamp), capture);
    if (!points) {
      hand = null;
      report('Hand: not seen');
      return;
    }
    if (hand && capture.time - hand.time < FINGERTIP_TTL_MS) points.forEach((point, i) => point.lerp(hand.points[i], SMOOTHING));
    hand = { points, time: capture.time };
    report(`Hand: found, fingertip ${Math.round(points[INDEX_TIP].distanceTo(capture.position) * 100)} cm away`, true);
  }

  const current = time => (hand && time - hand.time < FINGERTIP_TTL_MS ? hand : null);

  return {
    async load() {
      report('Hand tracking: loading…');
      try {
        const loaded = await loadLandmarker();
        if (disposed) loaded.close();
        else landmarker = loaded;
        report('Hand: not seen');
      } catch (error) {
        report('Hand tracking could not load');
        throw error;
      }
    },

    // Call once per XR frame with that frame's viewer pose. Detection runs a few frames behind, off the render path.
    update(time, viewerPose) {
      const seen = current(time);
      marker.visible = Boolean(seen);
      if (seen) marker.position.copy(seen.points[INDEX_TIP]);
      occluder.show(seen?.points ?? null);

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
      const seen = current(time);
      return seen ? [{ hand: 'camera', position: seen.points[INDEX_TIP], tolerance: CAMERA_FINGERTIP_TOLERANCE }] : [];
    },

    setTouching(touching) {
      marker.material.color.setHex(touching ? MARKER_TOUCHING : MARKER_IDLE);
    },

    dispose() {
      disposed = true;
      landmarker?.close();
      landmarker = null;
      occluder.dispose();
      scene.remove(marker);
      marker.geometry.dispose();
      marker.material.dispose();
      copy.quad.geometry.dispose();
      copy.quad.material.dispose();
      target?.dispose();
    }
  };
}
