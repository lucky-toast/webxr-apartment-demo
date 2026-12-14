import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findWallOpenings, splitWall } from '../src/wallSplit.js';

const CEILING = 2.6;
const door = (a, b, extra = {}) => ({ type: 'door', a, b, sill: 0, height: 2.03, ...extra });
const windowOpening = (a, b) => ({ type: 'window', a, b, sill: 0.9, height: 1.5 });
const round = value => Number(value.toFixed(6));
const summarize = pieces =>
  pieces.map(piece => [...piece.start.map(round), ...piece.end.map(round), round(piece.bottom), round(piece.top)]);

const readPlan = async name => JSON.parse(await readFile(new URL(`../floorplans/${name}.json`, import.meta.url), 'utf8'));

test('a wall without openings is one full-height piece', () => {
  const pieces = splitWall({ a: [0, 0], b: [6, 0] }, [], CEILING);
  assert.deepEqual(summarize(pieces), [[0, 0, 6, 0, 0, CEILING]]);
});

test('a door leaves solid pieces on both sides and a lintel above', () => {
  const pieces = splitWall({ a: [0, 0], b: [6, 0] }, [door([2.4, 0], [3.3, 0])], CEILING);
  assert.deepEqual(summarize(pieces), [
    [0, 0, 2.4, 0, 0, CEILING],
    [2.4, 0, 3.3, 0, 2.03, CEILING],
    [3.3, 0, 6, 0, 0, CEILING]
  ]);
});

test('a window adds pieces below the sill and above the head', () => {
  const pieces = splitWall({ a: [0, 7.8], b: [6, 7.8] }, [windowOpening([1, 7.8], [2.8, 7.8])], CEILING);
  assert.deepEqual(summarize(pieces), [
    [0, 7.8, 1, 7.8, 0, CEILING],
    [1, 7.8, 2.8, 7.8, 0, 0.9],
    [1, 7.8, 2.8, 7.8, 2.4, CEILING],
    [2.8, 7.8, 6, 7.8, 0, CEILING]
  ]);
});

test('openings are sorted along the wall regardless of input order', () => {
  const wall = { a: [0, 0], b: [8, 0] };
  const pieces = splitWall(wall, [door([5, 0], [6, 0]), door([1, 0], [2, 0])], CEILING);
  const solidStarts = summarize(pieces).filter(piece => piece[5] === CEILING && piece[4] === 0).map(piece => piece[0]);
  assert.deepEqual(solidStarts, [0, 2, 6]);
});

test('walls drawn right to left still split correctly', () => {
  const pieces = splitWall({ a: [6, 7.8], b: [0, 7.8] }, [windowOpening([3.4, 7.8], [5.2, 7.8])], CEILING);
  assert.deepEqual(summarize(pieces), [
    [6, 7.8, 5.2, 7.8, 0, CEILING],
    [5.2, 7.8, 3.4, 7.8, 0, 0.9],
    [5.2, 7.8, 3.4, 7.8, 2.4, CEILING],
    [3.4, 7.8, 0, 7.8, 0, CEILING]
  ]);
});

test('vertical walls split along z', () => {
  const pieces = splitWall({ a: [4.8, 0], b: [4.8, 7.8] }, [door([4.8, 1], [4.8, 1.8])], CEILING);
  assert.deepEqual(summarize(pieces), [
    [4.8, 0, 4.8, 1, 0, CEILING],
    [4.8, 1, 4.8, 1.8, 2.03, CEILING],
    [4.8, 1.8, 4.8, 7.8, 0, CEILING]
  ]);
});

test('an opening that fills the wall to its end leaves no empty slivers', () => {
  const pieces = splitWall({ a: [0, 0], b: [2, 0] }, [door([1, 0], [2, 0])], CEILING);
  assert.deepEqual(summarize(pieces), [
    [0, 0, 1, 0, 0, CEILING],
    [1, 0, 2, 0, 2.03, CEILING]
  ]);
});

test('openings on other walls or outside the wall are ignored', () => {
  const wall = { a: [0, 0], b: [6, 0] };
  const otherLine = door([2, 1], [3, 1]);
  const beyondEnd = door([5.5, 0], [6.5, 0]);
  assert.deepEqual(findWallOpenings(wall, [otherLine, beyondEnd]), []);
  assert.deepEqual(summarize(splitWall(wall, [otherLine, beyondEnd], CEILING)), [[0, 0, 6, 0, 0, CEILING]]);
});

test('a door taller than the ceiling produces no lintel', () => {
  const pieces = splitWall({ a: [0, 0], b: [4, 0] }, [door([1, 0], [2, 0], { height: 3 })], CEILING);
  assert.deepEqual(summarize(pieces), [
    [0, 0, 1, 0, 0, CEILING],
    [2, 0, 4, 0, 0, CEILING]
  ]);
});

test('every opening in both floor plans lands on exactly one wall', async () => {
  for (const name of ['studio', 'one-bedroom']) {
    const plan = await readPlan(name);
    for (const opening of plan.openings) {
      const owners = plan.walls.filter(wall => findWallOpenings(wall, [opening]).length === 1);
      assert.equal(owners.length, 1, `${name}: ${opening.type} ${JSON.stringify(opening.a)}`);
    }
  }
});

test('split pieces tile each wall without gaps outside openings', async () => {
  for (const name of ['studio', 'one-bedroom']) {
    const plan = await readPlan(name);
    for (const wall of plan.walls) {
      const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
      const openings = findWallOpenings(wall, plan.openings);
      const openingLength = openings.reduce((sum, { start, end }) => sum + end - start, 0);
      const solidLength = splitWall(wall, plan.openings, plan.ceilingHeight)
        .filter(piece => piece.bottom === 0 && piece.top === plan.ceilingHeight)
        .reduce((sum, piece) => sum + Math.hypot(piece.end[0] - piece.start[0], piece.end[1] - piece.start[1]), 0);
      assert.ok(Math.abs(solidLength + openingLength - length) < 1e-6, `${name}: ${JSON.stringify(wall)}`);
    }
  }
});
