import * as THREE from 'three';
import { addLighting, configureRenderer } from '../lighting.js';
import { loadBakedPlan } from '../bakedPlans.js';
import { createOverlay } from './overlay.js';
import { createPlacement } from './placement.js';
import { createScanTracker, isHorizontalSurface } from './tracking.js';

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
      return `Tap to place ${planName}`;
    case 'blocked':
      return 'Too close to another plan: move it away';
    case 'complete':
      return 'All plans placed: tap one to adjust it';
    default:
      return `Aim at a flat surface to place ${planName}`;
  }
}

export async function startArSession({ plans, initialPlanId, overlayRoot, onEnd }) {
  // Start fetching baked lighting now, but request the session first: it must run inside the tap's user activation.
  const bakedLoad = Promise.all(plans.map(loadBakedPlan));
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test', 'local'],
    optionalFeatures: ['anchors', 'dom-overlay'],
    domOverlay: { root: overlayRoot }
  });

  const renderer = getRenderer();
  const bakedPlans = await bakedLoad;
  const scene = createScene(renderer, { baked: bakedPlans.every(Boolean) });
  const camera = new THREE.PerspectiveCamera();
  const overlay = createOverlay(overlayRoot);
  const tracker = createScanTracker();
  let placement = null;
  let hitTestSource = null;
  let referenceSpace = null;

  const finish = () => {
    hitTestSource?.cancel();
    renderer.setAnimationLoop(null);
    placement?.dispose();
    overlay.dispose();
    overlayRoot.classList.remove('is-active');
    onEnd?.();
  };
  session.addEventListener('end', finish, { once: true });

  try {
    if (!session.domOverlayState) throw new Error('This browser did not grant the DOM overlay that AR needs.');

    overlayRoot.classList.add('is-active');
    await renderer.xr.setSession(session);
    referenceSpace = renderer.xr.getReferenceSpace();
    const viewerSpace = await session.requestReferenceSpace('viewer');
    hitTestSource = await session.requestHitTestSource({ space: viewerSpace });

    const anchorsAvailable = anchorsAreAvailable(session);
    placement = createPlacement({ scene, plans, bakedPlans, overlay, referenceSpace, anchorsAvailable, initialPlanId });
    if (!anchorsAvailable) overlay.setNotice(DRIFT_NOTICE);
  } catch (error) {
    await session.end().catch(() => {});
    throw error;
  }

  overlay.on('exit', () => session.end());
  session.addEventListener('select', event => placement.handleSelect(event));

  renderer.setAnimationLoop((_time, frame) => {
    if (!frame) return;
    const viewerPose = frame.getViewerPose(referenceSpace);
    const trackingLost = !viewerPose || viewerPose.emulatedPosition;
    const hitResult = trackingLost ? null : findHorizontalHit(frame, hitTestSource, referenceSpace);
    const scan = tracker.update({
      hasHorizontalHit: Boolean(hitResult),
      viewerPosition: viewerPose?.transform.position ?? null,
      trackingLost
    });

    placement.update(frame, { hitResult, viewerPosition: viewerPose?.transform.position ?? null, canPlace: scan.ready && !scan.trackingLost });
    overlay.setHint(chooseHint({ scan, placement }));
    renderer.render(scene, camera);
  });
}
