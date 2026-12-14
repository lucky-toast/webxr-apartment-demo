import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLACEMENT_MARGIN, createFootprint, entryDirection, footprintsOverlap, yawFacingEntry } from '../src/footprint.js';

const box = (centerX, centerZ, width = 0.2, depth = 0.3, yaw = 0) => createFootprint({ centerX, centerZ, width, depth, yaw });
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} !== ${expected}`);

test('an unrotated footprint has axis-aligned corners', () => {
  const { corners } = box(1, 2, 0.4, 0.6);
  const xs = corners.map(corner => corner.x).sort((a, b) => a - b);
  const zs = corners.map(corner => corner.z).sort((a, b) => a - b);
  close(xs[0], 0.8);
  close(xs[3], 1.2);
  close(zs[0], 1.7);
  close(zs[3], 2.3);
});

test('a quarter turn swaps width and depth', () => {
  const { corners } = box(0, 0, 0.4, 0.6, Math.PI / 2);
  const xs = corners.map(corner => corner.x);
  const zs = corners.map(corner => corner.z);
  close(Math.max(...xs) - Math.min(...xs), 0.6);
  close(Math.max(...zs) - Math.min(...zs), 0.4);
});

test('identical footprints overlap', () => {
  assert.equal(footprintsOverlap(box(0, 0), box(0, 0)), true);
});

test('well separated footprints do not overlap', () => {
  assert.equal(footprintsOverlap(box(0, 0), box(1, 1), PLACEMENT_MARGIN), false);
});

test('footprints closer than the margin count as overlapping', () => {
  const gapOfOneCentimeter = box(0.21, 0);
  const gapOfThreeCentimeters = box(0.23, 0);
  assert.equal(footprintsOverlap(box(0, 0), gapOfOneCentimeter, PLACEMENT_MARGIN), true);
  assert.equal(footprintsOverlap(box(0, 0), gapOfThreeCentimeters, PLACEMENT_MARGIN), false);
});

test('touching footprints do not overlap without a margin', () => {
  assert.equal(footprintsOverlap(box(0, 0), box(0.2, 0)), false);
});

test('overlap is symmetric', () => {
  const first = box(0, 0, 0.3, 0.2, 0.4);
  const second = box(0.2, 0.05, 0.3, 0.2, -0.3);
  assert.equal(footprintsOverlap(first, second), footprintsOverlap(second, first));
});

test('rotated rectangles whose bounding boxes intersect can still be apart', () => {
  const diamond = createFootprint({ centerX: 0, centerZ: 0, width: 1, depth: 1, yaw: Math.PI / 4 });
  const cornerNeighbor = box(0.62, 0.62, 0.2, 0.2);
  assert.equal(footprintsOverlap(diamond, cornerNeighbor), false);
  assert.equal(footprintsOverlap(diamond, box(0.4, 0.4, 0.2, 0.2)), true);
});

test('a long thin rectangle rotated across another is detected only by the rotated axes', () => {
  const longWide = createFootprint({ centerX: 0, centerZ: 0, width: 2, depth: 0.1, yaw: Math.PI / 4 });
  const nearEnd = box(0.6, -0.6, 0.1, 0.1);
  const offLine = box(0.6, 0.6, 0.1, 0.1);
  assert.equal(footprintsOverlap(longWide, nearEnd), true);
  assert.equal(footprintsOverlap(longWide, offLine), false);
});

test('a rotated plan overlaps what its swapped footprint covers', () => {
  const lying = box(0, 0, 0.3, 0.1);
  const standing = box(0, 0, 0.3, 0.1, Math.PI / 2);
  const above = box(0, 0.12, 0.05, 0.05);
  assert.equal(footprintsOverlap(lying, above), false);
  assert.equal(footprintsOverlap(standing, above), true);
});

test('the entry wall faces the viewer from every side', () => {
  const center = { x: 1, z: 1 };
  for (const viewer of [{ x: 1, z: -2 }, { x: 4, z: 1 }, { x: 1, z: 5 }, { x: -3, z: 1 }, { x: 3, z: 3 }]) {
    const toViewer = { x: viewer.x - center.x, z: viewer.z - center.z };
    const length = Math.hypot(toViewer.x, toViewer.z);
    const entry = entryDirection(yawFacingEntry(center, viewer));
    close(entry.x, toViewer.x / length);
    close(entry.z, toViewer.z / length);
  }
});

test('a viewer on the entry side needs no rotation', () => {
  close(yawFacingEntry({ x: 0, z: 0 }, { x: 0, z: -1 }), 0);
});
