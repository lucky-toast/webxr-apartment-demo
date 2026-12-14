import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REQUIRED_CAMERA_TRAVEL, REQUIRED_HORIZONTAL_FRAMES, createScanTracker, isHorizontalSurface, surfaceUpY } from '../src/ar/tracking.js';

const rotationAboutX = degrees => {
  const half = (degrees * Math.PI) / 360;
  return { x: Math.sin(half), y: 0, z: 0, w: Math.cos(half) };
};
const rotationAboutZ = degrees => {
  const half = (degrees * Math.PI) / 360;
  return { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) };
};
const rotationAboutY = degrees => {
  const half = (degrees * Math.PI) / 360;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
};

test('a level surface has an up vector pointing straight up', () => {
  assert.equal(surfaceUpY({ x: 0, y: 0, z: 0, w: 1 }), 1);
  assert.ok(isHorizontalSurface({ x: 0, y: 0, z: 0, w: 1 }));
});

test('spinning about the vertical axis keeps a surface horizontal', () => {
  assert.ok(isHorizontalSurface(rotationAboutY(137)));
});

test('walls and ceilings are rejected', () => {
  assert.equal(isHorizontalSurface(rotationAboutX(90)), false);
  assert.equal(isHorizontalSurface(rotationAboutZ(90)), false);
  assert.equal(isHorizontalSurface(rotationAboutX(180)), false);
});

test('the threshold sits at an up vector y of 0.9', () => {
  assert.ok(isHorizontalSurface(rotationAboutX(25)));
  assert.equal(isHorizontalSurface(rotationAboutX(26)), false);
});

const walk = (tracker, frames, { hit = true, stepMeters = 0.01, startX = 0 } = {}) => {
  let state;
  for (let frame = 0; frame < frames; frame += 1) {
    state = tracker.update({ hasHorizontalHit: hit, viewerPosition: { x: startX + frame * stepMeters, y: 1.4, z: 0 }, trackingLost: false });
  }
  return state;
};

test('scanning completes only after enough frames and camera travel', () => {
  const tracker = createScanTracker();
  assert.equal(walk(tracker, REQUIRED_HORIZONTAL_FRAMES, { stepMeters: 0.001 }).ready, false);

  const enoughTravel = Math.ceil(REQUIRED_CAMERA_TRAVEL / 0.01) + 1;
  assert.equal(walk(createScanTracker(), enoughTravel, { hit: false }).ready, false);
  assert.equal(walk(createScanTracker(), enoughTravel).ready, true);
});

test('a missed hit resets the consecutive frame count', () => {
  const tracker = createScanTracker();
  walk(tracker, REQUIRED_HORIZONTAL_FRAMES - 1, { stepMeters: 0.05 });
  tracker.update({ hasHorizontalHit: false, viewerPosition: { x: 5, y: 1.4, z: 0 }, trackingLost: false });
  const state = tracker.update({ hasHorizontalHit: true, viewerPosition: { x: 5.05, y: 1.4, z: 0 }, trackingLost: false });
  assert.equal(state.ready, false);
});

test('readiness latches once reached', () => {
  const tracker = createScanTracker();
  walk(tracker, 40, { stepMeters: 0.02 });
  const state = tracker.update({ hasHorizontalHit: false, viewerPosition: { x: 1, y: 1.4, z: 0 }, trackingLost: false });
  assert.equal(state.ready, true);
});

test('lost tracking is reported, and the jump on recovery is not counted as travel', () => {
  const tracker = createScanTracker();
  walk(tracker, 5, { stepMeters: 0.01 });
  const lost = tracker.update({ hasHorizontalHit: true, viewerPosition: null, trackingLost: true });
  assert.equal(lost.trackingLost, true);
  const travelBefore = tracker.cameraTravel;
  tracker.update({ hasHorizontalHit: true, viewerPosition: { x: 50, y: 1.4, z: 0 }, trackingLost: false });
  assert.equal(tracker.cameraTravel, travelBefore);
});
