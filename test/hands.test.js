import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPokeTracker, isInsideBox } from '../src/ar/hands.js';

const box = { halfWidth: 2, height: 3, halfDepth: 1 };

test('a point inside the box counts, one outside does not', () => {
  assert.ok(isInsideBox({ x: 1.9, y: 0.5, z: -0.9 }, box));
  assert.equal(isInsideBox({ x: 2.1, y: 0.5, z: 0 }, box), false);
  assert.equal(isInsideBox({ x: 0, y: 3.1, z: 0 }, box), false);
  assert.equal(isInsideBox({ x: 0, y: -0.1, z: 0 }, box), false);
});

test('the margin grows the box on every side', () => {
  assert.ok(isInsideBox({ x: 2.1, y: -0.1, z: 1.1 }, box, 0.2));
  assert.ok(isInsideBox({ x: 0, y: 3.1, z: 0 }, box, 0.2));
});

test('pushing into a plan selects it once, not every frame', () => {
  const pokes = createPokeTracker();
  const near = () => true;
  assert.equal(pokes.update('right', { insideId: 'studio', stillNear: near }), 'studio');
  assert.equal(pokes.update('right', { insideId: 'studio', stillNear: near }), null);
  assert.equal(pokes.update('right', { insideId: null, stillNear: near }), null);
});

test('the finger must pull back past the margin before poking again', () => {
  const pokes = createPokeTracker();
  pokes.update('right', { insideId: 'studio', stillNear: () => true });
  assert.equal(pokes.update('right', { insideId: null, stillNear: () => false }), null);
  assert.equal(pokes.update('right', { insideId: 'studio', stillNear: () => true }), 'studio');
});

test('each hand pokes on its own', () => {
  const pokes = createPokeTracker();
  assert.equal(pokes.update('left', { insideId: 'studio', stillNear: () => true }), 'studio');
  assert.equal(pokes.update('right', { insideId: 'studio', stillNear: () => true }), 'studio');
});

test('sliding from one plan straight into another selects the second', () => {
  const pokes = createPokeTracker();
  pokes.update('right', { insideId: 'studio', stillNear: () => true });
  assert.equal(pokes.update('right', { insideId: 'one-bedroom', stillNear: id => id === 'one-bedroom' }), 'one-bedroom');
});

test('a hand that drops out of tracking lets go', () => {
  const pokes = createPokeTracker();
  pokes.update('right', { insideId: 'studio', stillNear: () => true });
  pokes.retain(new Set());
  assert.equal(pokes.update('right', { insideId: 'studio', stillNear: () => true }), 'studio');
});

test('a removed plan is let go', () => {
  const pokes = createPokeTracker();
  pokes.update('right', { insideId: 'studio', stillNear: () => true });
  pokes.forgetTarget('studio');
  assert.equal(pokes.update('right', { insideId: 'studio', stillNear: () => true }), 'studio');
});
