import * as THREE from 'three';
import { addLighting, configureRenderer } from '../lighting.js';
import { loadBakedPlan } from '../bakedPlans.js';
import { createOverlay } from './overlay.js';
import { createPlacement } from './placement.js';
import { createScanTracker, isHorizontalSurface } from './tracking.js';
import { cameraAccessGranted, cameraHandsRequested, createCameraHands } from './cameraHands.js';

const SCAN_HINT = 'Move your phone slowly left and right to scan the surface';
const TRACKING_LOST_HINT = 'Tracking lost: move slowly';
const DRIFT_NOTICE = 'Anchors unavailable: pins may drift.';

let sharedRenderer = null;

function getRenderer() {
  if (!sharedRenderer) {
    sharedRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    sharedRenderer.setPixelRatio(window.devicePixelRatio);
    sharedRenderer.xr.enabled = true;
    sharedRenderer.xr.setReferenceSpaceType('local');
    configureRenderer(sharedRenderer);
  }
  return sharedRenderer;
}

function createScene(renderer, { baked }) {
  const scene = new THREE.Scene();
  addLighting(scene, renderer, { baked });
  return scene;
}

function anchorsAreAvailable(session) {
  if (session.enabledFeatures) return session.enabledFeatures.includes('anchors');
  return typeof XRHitTestResult !== 'undefined' && 'createAnchor' in XRHitTestResult.prototype;
}

function findHorizontalHit(frame, hitTestSource, referenceSpace) {
  if (!hitTestSource) return null;
  return (
    frame.getHitTestResults(hitTestSource).find(result => {
      const pose = result.getPose(referenceSpace);
      return pose && isHorizontalSurface(pose.transform.orientation);
    }) ?? null
  );
}

function chooseHint({ scan, placement }) {
  if (scan.trackingLost) return TRACKING_LOST_HINT;
  if (!scan.ready) return SCAN_HINT;
  const planName = placement.armedPlan?.name;
  switch (placement.status) {
    case 'ready':
      return placement.handsTracked ? `Pinch to place ${planName}, or poke a plan to select it` : `Tap to place ${planName}`;
    case 'blocked':
      return 'Too close to another plan: move it away';
    case 'complete':
      return placement.handsTracked ? 'All plans placed: poke or pinch one to adjust it' : 'All plans placed: tap one to adjust it';
    default:
      return `Aim at a flat surface to place ${planName}`;
  }
}

export async function startArSession({ plans, initialPlanId, overlayRoot, onEnd }) {
  // Start fetching baked lighting now, but request the session first: it must run inside the tap's user activation.
  const bakedLoad = Promise.all(plans.map(loadBakedPlan));
  const wantsCameraHands = cameraHandsRequested();
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test', 'local'],
    optionalFeatures: ['anchors', 'dom-overlay', 'hand-tracking', ...(wantsCameraHands ? ['camera-access'] : [])],
    domOverlay: { root: overlayRoot }
  });

  const renderer = getRenderer();
  const bakedPlans = await bakedLoad;
  const scene = createScene(renderer, { baked: bakedPlans.every(Boolean) });
  const camera = new THREE.PerspectiveCamera();
  const overlay = createOverlay(overlayRoot);
  const tracker = createScanTracker();
  let placement = null;
  let cameraHands = null;
  let hitTestSource = null;
  let referenceSpace = null;

  let ended = false;

  // Calls into WebXR must happen while the session is still alive: run this before session.end().
  const releaseXr = () => {
    try {
      hitTestSource?.cancel();
    } catch {
      // Already cancelled or the session is shutting down.
    }
    hitTestSource = null;
    placement?.releaseXr();
  };

  const endSession = () => {
    if (ended) return Promise.resolve();
    releaseXr();
    return session.end().catch(() => {});
  };

  const disposeScene = () => {
    try {
      cameraHands?.dispose();
      placement?.dispose();
    } catch (error) {
      console.warn(`AR cleanup failed: ${error.message}`);
    }
    scene.clear();
  };

  const finish = () => {
    ended = true;
    // The session is gone, and so are its hit-test source and anchors: do not touch them from here on.
    hitTestSource = null;
    renderer.setAnimationLoop(null);
    try {
      overlay.dispose();
    } finally {
      overlayRoot.classList.remove('is-active');
      // three.js restores the renderer in its own 'end' listener, which runs after this one.
      // Free GPU resources only once that is done, not in the middle of the XR teardown.
      setTimeout(disposeScene, 0);
      onEnd?.();
    }
  };
  session.addEventListener('end', finish, { once: true });

  try {
    if (!session.domOverlayState) throw new Error('This browser did not grant the DOM overlay that AR needs.');

    overlayRoot.classList.add('is-active');
    await renderer.xr.setSession(session);
    referenceSpace = renderer.xr.getReferenceSpace();
    const viewerSpace = await session.requestReferenceSpace('viewer');
    hitTestSource = await session.requestHitTestSource({ space: viewerSpace });
    if (ended) return;

    const anchorsAvailable = anchorsAreAvailable(session);
    placement = createPlacement({ scene, plans, bakedPlans, overlay, referenceSpace, anchorsAvailable, initialPlanId });
    if (!anchorsAvailable) overlay.setNotice(DRIFT_NOTICE);
    if (wantsCameraHands) startCameraHands();
  } catch (error) {
    await endSession();
    throw error;
  }

  function startCameraHands() {
    if (!cameraAccessGranted(session)) {
      overlay.flash('Camera access not granted: hand tracking is off');
      return;
    }
    cameraHands = createCameraHands({ renderer, scene });
    overlay.flash('Loading hand tracking…');
    cameraHands.load().then(
      () => {
        if (!ended) overlay.flash('Hand tracking on: touch a placed plan with your fingertip');
      },
      error => {
        console.warn(`Hand tracking failed to load: ${error?.message ?? error}`);
        if (!ended) overlay.flash('Hand tracking could not load');
      }
    );
  }

  overlay.on('exit', endSession);
  session.addEventListener('select', event => {
    if (!ended) placement.handleSelect(event);
  });

  renderer.setAnimationLoop((time, frame) => {
    if (!frame || ended) return;
    const viewerPose = frame.getViewerPose(referenceSpace);
    const trackingLost = !viewerPose || viewerPose.emulatedPosition;
    const hitResult = trackingLost ? null : findHorizontalHit(frame, hitTestSource, referenceSpace);
    const scan = tracker.update({
      hasHorizontalHit: Boolean(hitResult),
      viewerPosition: viewerPose?.transform.position ?? null,
      trackingLost
    });

    cameraHands?.update(time, viewerPose);
    placement.update(frame, {
      hitResult,
      viewerPosition: viewerPose?.transform.position ?? null,
      canPlace: scan.ready && !scan.trackingLost,
      extraFingertips: cameraHands?.fingertips(time) ?? []
    });
    cameraHands?.setTouching(placement.fingertipTouching);
    overlay.setHint(chooseHint({ scan, placement }));
    renderer.render(scene, camera);
  });
}
