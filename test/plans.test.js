import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PLAN_URLS, describePlan, formatArea, loadPlans, planSignature, roomsArea, toSquareFeet, validatePlan, withArea } from '../src/plans.js';

const readLocal = async url => {
  const text = await readFile(new URL(`../${url}`, import.meta.url), 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(text) };
};

test('roomsArea sums room rectangles', () => {
  assert.equal(roomsArea([{ w: 2, d: 3 }, { w: 1.5, d: 2 }]), 9);
});

test('toSquareFeet converts square meters', () => {
  assert.ok(Math.abs(toSquareFeet(1) - 10.7639) < 1e-4);
});

test('studio and one-bedroom match the published areas', async () => {
  const [studio, oneBedroom] = await loadPlans(PLAN_URLS, readLocal);
  assert.ok(Math.abs(studio.areaM2 - 46.8) < 1e-9);
  assert.equal(Math.round(studio.areaSqFt), 504);
  assert.ok(Math.abs(oneBedroom.areaM2 - 65.52) < 1e-9);
  assert.equal(Math.round(oneBedroom.areaSqFt), 705);
});

test('room areas fill each footprint exactly', async () => {
  for (const plan of await loadPlans(PLAN_URLS, readLocal)) {
    assert.ok(Math.abs(plan.areaM2 - plan.footprint.w * plan.footprint.d) < 1e-9, plan.id);
  }
});

test('formatArea shows one decimal of m² and whole sq ft', async () => {
  const [studio, oneBedroom] = await loadPlans(PLAN_URLS, readLocal);
  assert.equal(formatArea(studio), '46.8 m² · 504 sq ft');
  assert.equal(formatArea(oneBedroom), '65.5 m² · 705 sq ft');
});

test('describePlan splits the title from the unit type', () => {
  assert.deepEqual(describePlan({ name: 'The Alder — Studio' }), { title: 'The Alder', subtitle: 'Studio' });
  assert.deepEqual(describePlan({ name: 'Solo' }), { title: 'Solo', subtitle: '' });
});

test('validatePlan rejects malformed plans with the plan id in the message', async () => {
  const [studio] = await loadPlans(PLAN_URLS, readLocal);
  assert.throws(() => validatePlan({ ...studio, units: 'feet' }), /"studio".*meters/);
  assert.throws(() => validatePlan({ ...studio, walls: [{ a: [0, 0] }] }), /wall/);
  assert.throws(() => validatePlan({ ...studio, openings: [{ type: 'hatch', a: [0, 0], b: [1, 0], sill: 0, height: 1 }] }), /opening/);
  assert.throws(() => validatePlan(null), /not an object/);
});

test('withArea does not mutate its input', async () => {
  const [studio] = await loadPlans(PLAN_URLS, readLocal);
  const raw = { ...studio };
  delete raw.areaM2;
  delete raw.areaSqFt;
  withArea(raw);
  assert.equal('areaM2' in raw, false);
});

test('planSignature follows the geometry and ignores names and computed areas', async () => {
  const [studio] = await loadPlans(PLAN_URLS, readLocal);
  assert.match(planSignature(studio), /^[0-9a-f]{8}$/);
  assert.equal(planSignature({ ...studio, name: 'Renamed', areaM2: 0 }), planSignature(studio));
  const movedSofa = { ...studio, fixtures: studio.fixtures.map(fixture => (fixture.name === 'Sofa' ? { ...fixture, z: fixture.z + 0.1 } : fixture)) };
  assert.notEqual(planSignature(movedSofa), planSignature(studio));
});

test('baked lighting matches the current floor plans (run npm run bake after editing a plan)', async () => {
  for (const plan of await loadPlans(PLAN_URLS, readLocal)) {
    const meta = JSON.parse(await readFile(new URL(`../baked/${plan.id}.json`, import.meta.url), 'utf8'));
    assert.equal(meta.signature, planSignature(plan), plan.id);
  }
});
