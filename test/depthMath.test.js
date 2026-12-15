import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeLuminanceAlpha, metersToWindowDepth, viewToDepthImage } from '../src/ar/depthMath.js';

// A perspective projection with near 0.1 m and far 2000 m, the AR camera's defaults.
const near = 0.1;
const far = 2000;
const projection = Array(16).fill(0);
projection[0] = 1.5;
projection[5] = 2;
projection[10] = -(far + near) / (far - near);
projection[11] = -1;
projection[14] = (-2 * far * near) / (far - near);

test('luminance-alpha depth is little-endian 16-bit', () => {
  assert.equal(decodeLuminanceAlpha(0x34, 0x12), 0x1234);
  assert.equal(decodeLuminanceAlpha(255, 255), 65535);
});

test('the near plane maps to 0 and the far plane to 1', () => {
  assert.ok(Math.abs(metersToWindowDepth(near, projection)) < 1e-9);
  assert.ok(Math.abs(metersToWindowDepth(far, projection) - 1) < 1e-6);
});

test('a farther point always gets a larger depth value', () => {
  const depths = [0.2, 0.3, 0.45, 0.6, 1, 3].map(meters => metersToWindowDepth(meters, projection));
  depths.slice(1).forEach((depth, i) => assert.ok(depth > depths[i]));
});

test('a 3 cm bias still keeps a hand 10 cm above a plan in front of it', () => {
  const plan = metersToWindowDepth(0.5, projection);
  assert.ok(metersToWindowDepth(0.4 + 0.03, projection) < plan);
  // ...while the table under the plan stays behind the plan's floor.
  assert.ok(metersToWindowDepth(0.5 + 0.03, projection) > plan);
});

test('the identity transform leaves view coordinates alone; a quarter-turn transform rotates them', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  assert.deepEqual(viewToDepthImage(identity, 0.25, 0.75), { u: 0.25, v: 0.75 });
  // u' = 1 - v, v' = u.
  const quarterTurn = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1];
  assert.deepEqual(viewToDepthImage(quarterTurn, 0.25, 0.75), { u: 0.25, v: 0.25 });
});
