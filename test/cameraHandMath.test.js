import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INDEX_TIP, MIN_FINGERTIP_DISTANCE, fingertipDistance, palmDistance, rayThroughImagePoint } from '../src/ar/cameraHandMath.js';

// A symmetric perspective projection with a 60° vertical field of view, 4:3 aspect.
const f = 1 / Math.tan(Math.PI / 6);
const projection = [f / (4 / 3), 0, 0, 0, 0, f, 0, 0, 0, 0, -1.0002, -1, 0, 0, -0.02, 0];

// An adult hand, in meters, palm facing the camera, landmarks indexed as MediaPipe numbers them.
const handShape = { 0: [0, -0.04, 0], 5: [-0.035, 0.045, 0], 9: [-0.01, 0.05, 0], 13: [0.012, 0.047, 0], 17: [0.032, 0.04, 0], 8: [-0.04, 0.115, 0.02] };
const landmarksFor = transform => Array.from({ length: 21 }, (_, index) => {
  const [x, y, z] = handShape[index] ?? [0, 0, 0];
  return transform({ x, y, z });
});
const tiltAboutY = degrees => ({ x, y, z }) => {
  const a = (degrees * Math.PI) / 180;
  return { x: x * Math.cos(a) + z * Math.sin(a), y, z: -x * Math.sin(a) + z * Math.cos(a) };
};

// Places the hand `distance` meters in front of the camera and returns what MediaPipe would report.
function observe(distance, shape = p => p) {
  const world = landmarksFor(shape);
  const rays = world.map(({ x, y, z }) => {
    const view = { x, y, z: -(distance + z) };
    const u = ((view.x * projection[0]) / -view.z + 1) / 2;
    const v = (1 - (view.y * projection[5]) / -view.z) / 2;
    return rayThroughImagePoint(projection, u, v);
  });
  return { rays, world };
}

test('the image center looks straight ahead', () => {
  const ray = rayThroughImagePoint(projection, 0.5, 0.5);
  assert.deepEqual([ray.x, ray.y, ray.z].map(n => Math.round(n * 1e6) / 1e6), [0, 0, -1]);
});

test('the top of the image looks up, the left looks left', () => {
  assert.ok(rayThroughImagePoint(projection, 0.5, 0).y > 0);
  assert.ok(rayThroughImagePoint(projection, 0, 0.5).x < 0);
});

for (const distance of [0.2, 0.35, 0.6]) {
  test(`a palm facing the camera at ${distance} m is measured within 2%`, () => {
    const { rays, world } = observe(distance);
    assert.ok(Math.abs(palmDistance(rays, world) - distance) / distance < 0.02);
  });
}

test('a palm turned 50° away is still measured within 10%', () => {
  const { rays, world } = observe(0.35, tiltAboutY(50));
  assert.ok(Math.abs(palmDistance(rays, world) - 0.35) / 0.35 < 0.1);
});

test('the fingertip sits deeper than the palm by the hand shape', () => {
  const { world } = observe(0.35);
  assert.ok(Math.abs(fingertipDistance(0.35, world) - (0.35 + world[INDEX_TIP].z)) < 1e-9);
});

test('the fingertip is never placed behind the camera', () => {
  const world = landmarksFor(p => ({ ...p, z: p.z - 1 }));
  world[INDEX_TIP] = { x: 0, y: 0, z: -5 };
  assert.equal(fingertipDistance(0.1, world), MIN_FINGERTIP_DISTANCE);
});

test('a degenerate detection gives no distance', () => {
  const ray = rayThroughImagePoint(projection, 0.5, 0.5);
  const world = landmarksFor(p => p);
  assert.equal(palmDistance(Array(21).fill(ray), world), null);
});
