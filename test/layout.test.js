import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chooseBackSide, doorSwing, fixtureFrame } from '../src/layout.js';

const readPlan = async name => JSON.parse(await readFile(new URL(`../floorplans/${name}.json`, import.meta.url), 'utf8'));
const fixtureNamed = (plan, name) => plan.fixtures.find(fixture => fixture.name === name);
const backOf = (plan, name) => chooseBackSide(fixtureNamed(plan, name), plan.walls, plan.wallThickness);
const round = value => Number(value.toFixed(6));

test('furniture backs onto the wall it touches', async () => {
  const studio = await readPlan('studio');
  assert.equal(backOf(studio, 'Sofa'), '-x');
  assert.equal(backOf(studio, 'Queen bed'), '+x');
  assert.equal(backOf(studio, 'Toilet'), '+x');
  assert.equal(backOf(studio, 'Vanity'), '-x');

  const oneBedroom = await readPlan('one-bedroom');
  assert.equal(backOf(oneBedroom, 'Queen bed'), '+z');
  assert.equal(backOf(oneBedroom, 'Vanity'), '+z');
  assert.equal(backOf(oneBedroom, 'Dining table'), null);
});

test('corner fixtures back onto the longer touching edge, preferring x on a tie', async () => {
  const studio = await readPlan('studio');
  assert.equal(backOf(studio, 'Tub'), '-z');
  assert.equal(backOf(studio, 'Fridge'), '-x');
});

test('an explicit back overrides inference', () => {
  const fixture = { name: 'Fridge', x: 0, z: 0, w: 0.75, d: 0.75, h: 1.8, back: '-z' };
  assert.equal(chooseBackSide(fixture, [{ a: [0, 0], b: [0, 5] }], 0.15), '-z');
});

test('the frame swaps width and depth when the back faces along x and insets from walls', async () => {
  const studio = await readPlan('studio');
  const frame = fixtureFrame(fixtureNamed(studio, 'Queen bed'), studio.walls, studio.wallThickness);
  assert.equal(round(frame.width), 1.52);
  assert.equal(round(frame.depth), 1.955);
  assert.equal(round(frame.yaw), round(-Math.PI / 2));
});

test('doors swing into private rooms, and entry doors swing inside', async () => {
  const oneBedroom = await readPlan('one-bedroom');
  const swingOf = label => doorSwing(oneBedroom.openings.find(opening => opening.label === label), oneBedroom.rooms);
  assert.deepEqual(swingOf('Entry').into.map(round), [0, 1]);
  assert.deepEqual(swingOf('Bedroom').into.map(round), [1, 0]);
  assert.deepEqual(swingOf('Bath').into.map(round), [1, 0]);
});
