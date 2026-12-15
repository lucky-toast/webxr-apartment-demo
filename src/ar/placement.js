import * as THREE from 'three';
import { buildPlanGroup, cloneGroupWithOwnMaterials, disposeGroupMaterials, setVisualState } from '../planMesh.js';
import { PLACEMENT_MARGIN, createFootprint, footprintsOverlap, yawFacingEntry } from '../footprint.js';
import { POKE_JOINT, POKE_RELEASE_MARGIN, createPokeTracker, isInsideBox } from './hands.js';

export const TABLETOP_SCALE = 1 / 25;

const QUARTER_TURN = Math.PI / 2;
const HIT_PADDING = 0.4;
const MIN_VIEWER_DISTANCE_FOR_TURNING = 0.05;
const RETICLE_LIFT = 0.001;
const DRIFT_NOTICE = 'Anchors unavailable: pins may drift.';

function createReticle() {
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const reticle = new THREE.Group();
  reticle.add(new THREE.Mesh(new THREE.RingGeometry(0.035, 0.05, 40).rotateX(-Math.PI / 2), material));
  reticle.add(new THREE.Mesh(new THREE.CircleGeometry(0.006, 16).rotateX(-Math.PI / 2), material));
  reticle.visible = false;
  return reticle;
}

function createHitMesh({ footprint, ceilingHeight }) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(footprint.w + HIT_PADDING, ceilingHeight, footprint.d + HIT_PADDING),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  mesh.position.y = ceilingHeight / 2;
  return mesh;
}

// The poke target matches the invisible hit box, in the plan's own (unscaled) units.
function pokeBoxFor({ footprint, ceilingHeight }) {
  return { halfWidth: (footprint.w + HIT_PADDING) / 2, height: ceilingHeight, halfDepth: (footprint.d + HIT_PADDING) / 2 };
}

function createReservedSpaceMarker({ footprint }) {
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(footprint.w, 0.04, footprint.d),
    new THREE.MeshBasicMaterial({ color: 0x8fa3b6, transparent: true, opacity: 0.35, depthWrite: false })
  );
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(slab.geometry), new THREE.LineBasicMaterial({ color: 0x5d7488 }));
  const marker = new THREE.Group();
  marker.add(slab, outline);
  marker.position.y = 0.02;
  marker.visible = false;
  return marker;
}

function createMount(template) {
  const pivot = new THREE.Group();
  pivot.scale.setScalar(TABLETOP_SCALE);
  const model = cloneGroupWithOwnMaterials(template);
  pivot.add(model);
  return { pivot, model };
}

export function createPlacement({ scene, plans, bakedPlans = [], overlay, referenceSpace, anchorsAvailable, initialPlanId }) {
  const entries = plans.map((plan, index) => {
    const template = buildPlanGroup(plan, bakedPlans[index] ?? null);
    const ghost = createMount(template);
    ghost.pivot.visible = false;
    setVisualState(ghost.model, 'ghost');
    scene.add(ghost.pivot);
    return { plan, template, ghost, ghostState: 'ghost' };
  });
  const reticle = createReticle();
  scene.add(reticle);

  const raycaster = new THREE.Raycaster();
  const rayOrientation = new THREE.Quaternion();
  const placedByPlanId = new Map();
  const pokes = createPokeTracker();
  const fingertipLocal = new THREE.Vector3();
  let handsTracked = false;
  let fingertipTouching = false;
  let selectedPlanId = null;
  let armedPlanId = (plans.find(plan => plan.id === initialPlanId) ?? plans[0]).id;
  let status = 'searching';
  let pendingPlacement = false;
  let ghostYaw = 0;
  let driftReported = false;
  // Set once the XR session is over: its anchors are gone and must not be touched again.
  let xrReleased = false;

  const entryFor = planId => entries.find(entry => entry.plan.id === planId);
  const hasUnplacedPlans = () => placedByPlanId.size < entries.length;

  const footprintFor = (plan, position, yaw) =>
    createFootprint({
      centerX: position.x,
      centerZ: position.z,
      width: plan.footprint.w * TABLETOP_SCALE,
      depth: plan.footprint.d * TABLETOP_SCALE,
      yaw
    });

  const overlapsPlacedModel = (footprint, ignoredPlanId = null) =>
    [...placedByPlanId.values()].some(
      placed =>
        placed.plan.id !== ignoredPlanId &&
        footprintsOverlap(footprint, footprintFor(placed.plan, placed.pivot.position, placed.yaw), PLACEMENT_MARGIN)
    );

  function nextUnplacedPlanId(afterPlanId) {
    const startIndex = entries.findIndex(entry => entry.plan.id === afterPlanId);
    for (let offset = 1; offset <= entries.length; offset += 1) {
      const candidate = entries[(startIndex + offset) % entries.length].plan.id;
      if (!placedByPlanId.has(candidate)) return candidate;
    }
    return null;
  }

  function refreshPicker() {
    overlay.renderPicker({ plans, armedPlanId, placedPlanIds: new Set(placedByPlanId.keys()) });
  }

  function reportDrift() {
    if (driftReported) return;
    driftReported = true;
    overlay.setNotice(DRIFT_NOTICE);
  }

  async function attachAnchor(placed, hitResult) {
    if (!anchorsAvailable) return;
    try {
      const anchor = await hitResult.createAnchor();
      if (xrReleased) return;
      if (placed.removed) anchor.delete();
      else placed.anchor = anchor;
    } catch {
      if (!xrReleased) reportDrift();
    }
  }

  function followAnchors(frame) {
    for (const placed of placedByPlanId.values()) {
      if (!placed.anchor || !frame.trackedAnchors?.has(placed.anchor)) continue;
      const pose = frame.getPose(placed.anchor.anchorSpace, referenceSpace);
      if (pose) placed.pivot.position.copy(pose.transform.position);
    }
  }

  function refreshPlacedModels() {
    for (const placed of placedByPlanId.values()) {
      setVisualState(placed.model, placed.plan.id === selectedPlanId ? 'selected' : 'solid');
      placed.model.visible = !placed.hidden;
      placed.reservedSpaceMarker.visible = placed.hidden;
    }
    const selected = placedByPlanId.get(selectedPlanId);
    if (selected) overlay.showActions({ hidden: selected.hidden });
    else overlay.hideActions();
  }

  function commitPlacement(entry, hitResult, position, yaw) {
    const { pivot, model } = createMount(entry.template);
    const hitMesh = createHitMesh(entry.plan);
    const reservedSpaceMarker = createReservedSpaceMarker(entry.plan);
    pivot.add(hitMesh, reservedSpaceMarker);
    pivot.position.copy(position);
    pivot.rotation.y = yaw;
    scene.add(pivot);
    const placed = {
      plan: entry.plan,
      pivot,
      model,
      hitMesh,
      pokeBox: pokeBoxFor(entry.plan),
      reservedSpaceMarker,
      yaw,
      hidden: false,
      anchor: null,
      removed: false
    };
    placedByPlanId.set(entry.plan.id, placed);
    armedPlanId = nextUnplacedPlanId(entry.plan.id);
    refreshPicker();
    refreshPlacedModels();
    attachAnchor(placed, hitResult);
  }

  function pickPlacedModel(event) {
    const pose = event.frame.getPose(event.inputSource.targetRaySpace, referenceSpace);
    if (!pose) return null;
    const { position, orientation } = pose.transform;
    rayOrientation.set(orientation.x, orientation.y, orientation.z, orientation.w);
    raycaster.ray.origin.set(position.x, position.y, position.z);
    raycaster.ray.direction.set(0, 0, -1).applyQuaternion(rayOrientation);
    scene.updateMatrixWorld(true);
    const placedModels = [...placedByPlanId.values()];
    const [closest] = raycaster.intersectObjects(placedModels.map(placed => placed.hitMesh), false);
    return closest ? placedModels.find(placed => placed.hitMesh === closest.object) : null;
  }

  function fingertipInside(placed, fingertip, margin) {
    fingertipLocal.set(fingertip.x, fingertip.y, fingertip.z);
    placed.pivot.worldToLocal(fingertipLocal);
    return isInsideBox(fingertipLocal, placed.pokeBox, margin / TABLETOP_SCALE);
  }

  // Index fingertips of WebXR tracked hands (needs the 'hand-tracking' feature).
  function xrFingertips(frame) {
    const fingertips = [];
    for (const source of frame.session.inputSources) {
      const joint = source.hand?.get(POKE_JOINT);
      const pose = joint && frame.getJointPose?.(joint, referenceSpace);
      if (pose) fingertips.push({ hand: source.handedness, position: pose.transform.position, tolerance: 0 });
    }
    return fingertips;
  }

  // Selects a placed plan when a fingertip pushes into it. Returns whether any fingertip is touching a plan.
  function handlePokes(fingertips) {
    const placedModels = [...placedByPlanId.values()];
    let touching = false;
    if (placedModels.length && fingertips.length) scene.updateMatrixWorld(true);

    for (const { hand, position, tolerance } of fingertips) {
      const touched = placedModels.find(placed => fingertipInside(placed, position, tolerance));
      touching ||= Boolean(touched);
      const poked = pokes.update(hand, {
        insideId: touched?.plan.id ?? null,
        stillNear: planId => {
          const held = placedByPlanId.get(planId);
          return Boolean(held) && fingertipInside(held, position, tolerance + POKE_RELEASE_MARGIN);
        }
      });
      if (poked) selectPlan(poked);
    }

    pokes.retain(new Set(fingertips.map(fingertip => fingertip.hand)));
    return touching;
  }

  function selectedPlacedModel() {
    return placedByPlanId.get(selectedPlanId) ?? null;
  }

  function rotateSelected() {
    const placed = selectedPlacedModel();
    if (!placed) return;
    const nextYaw = placed.yaw + QUARTER_TURN;
    if (overlapsPlacedModel(footprintFor(placed.plan, placed.pivot.position, nextYaw), placed.plan.id)) {
      overlay.flash('No room to rotate here');
      return;
    }
    placed.yaw = nextYaw;
    placed.pivot.rotation.y = nextYaw;
  }

  function toggleSelectedVisibility() {
    const placed = selectedPlacedModel();
    if (!placed) return;
    placed.hidden = !placed.hidden;
    refreshPlacedModels();
  }

  function deleteAnchor(placed) {
    const { anchor } = placed;
    placed.anchor = null;
    if (!anchor || xrReleased) return;
    try {
      anchor.delete();
    } catch {
      // The session may already be shutting down; its anchors go with it.
    }
  }

  function discardPlaced(placed) {
    placed.removed = true;
    deleteAnchor(placed);
    scene.remove(placed.pivot);
    disposeGroupMaterials(placed.pivot);
  }

  function removeSelected() {
    const placed = selectedPlacedModel();
    if (!placed) return;
    discardPlaced(placed);
    placedByPlanId.delete(placed.plan.id);
    pokes.forgetTarget(placed.plan.id);
    selectedPlanId = null;
    armedPlanId ??= placed.plan.id;
    refreshPicker();
    refreshPlacedModels();
  }

  function selectPlan(planId) {
    selectedPlanId = planId;
    refreshPlacedModels();
  }

  function updateGhost(entry, position, viewerPosition) {
    const horizontalDistance = viewerPosition ? Math.hypot(viewerPosition.x - position.x, viewerPosition.z - position.z) : 0;
    if (viewerPosition && horizontalDistance > MIN_VIEWER_DISTANCE_FOR_TURNING) ghostYaw = yawFacingEntry(position, viewerPosition);

    const { pivot, model } = entry.ghost;
    pivot.position.copy(position);
    pivot.rotation.y = ghostYaw;
    pivot.visible = true;

    const blocked = overlapsPlacedModel(footprintFor(entry.plan, position, ghostYaw));
    const nextState = blocked ? 'blocked' : 'ghost';
    if (nextState !== entry.ghostState) {
      setVisualState(model, nextState);
      entry.ghostState = nextState;
    }
    return blocked;
  }

  refreshPicker();
  overlay.on('pick', ({ planId }) => {
    if (placedByPlanId.has(planId)) return;
    armedPlanId = planId;
    refreshPicker();
  });
  overlay.on('rotate', rotateSelected);
  overlay.on('toggle-visibility', toggleSelectedVisibility);
  overlay.on('remove', removeSelected);
  overlay.on('deselect', () => selectPlan(null));

  return {
    get status() {
      return status;
    },
    get fingertipTouching() {
      return fingertipTouching;
    },
    get handsTracked() {
      return handsTracked;
    },
    get armedPlan() {
      return armedPlanId ? entryFor(armedPlanId).plan : null;
    },

    update(frame, { hitResult, viewerPosition, canPlace, extraFingertips = [] }) {
      followAnchors(frame);
      if (!xrReleased) {
        const handFingertips = xrFingertips(frame);
        handsTracked = handFingertips.length > 0;
        fingertipTouching = handlePokes([...handFingertips, ...extraFingertips]);
      }
      entries.forEach(entry => {
        entry.ghost.pivot.visible = false;
      });

      const pose = hitResult?.getPose(referenceSpace);
      reticle.visible = Boolean(pose) && hasUnplacedPlans();
      if (!hasUnplacedPlans()) {
        status = 'complete';
        pendingPlacement = false;
        return;
      }
      if (!pose) {
        status = 'searching';
        pendingPlacement = false;
        return;
      }

      const { x, y, z } = pose.transform.position;
      reticle.position.set(x, y + RETICLE_LIFT, z);
      if (!canPlace) {
        status = 'searching';
        pendingPlacement = false;
        return;
      }

      const entry = entryFor(armedPlanId);
      const position = new THREE.Vector3(x, y, z);
      const blocked = updateGhost(entry, position, viewerPosition);
      status = blocked ? 'blocked' : 'ready';

      if (pendingPlacement && !blocked) commitPlacement(entry, hitResult, position, ghostYaw);
      pendingPlacement = false;
    },

    handleSelect(event) {
      const tapped = pickPlacedModel(event);
      if (tapped) selectPlan(tapped.plan.id);
      else if (status === 'ready') pendingPlacement = true;
    },

    // Deletes anchors while the session is still running. After this, nothing here calls into WebXR again.
    releaseXr() {
      placedByPlanId.forEach(deleteAnchor);
      xrReleased = true;
    },

    // Frees GPU resources only; safe to call after the session has ended.
    dispose() {
      xrReleased = true;
      placedByPlanId.forEach(discardPlaced);
      placedByPlanId.clear();
      entries.forEach(entry => {
        scene.remove(entry.ghost.pivot);
        disposeGroupMaterials(entry.ghost.pivot);
        disposeGroupMaterials(entry.template);
      });
      scene.remove(reticle);
      reticle.children.forEach(child => child.geometry.dispose());
      reticle.children[0].material.dispose();
    }
  };
}
