export const PLAN_URLS = ['floorplans/studio.json', 'floorplans/one-bedroom.json'];

const SQUARE_FEET_PER_SQUARE_METER = 10.763910416709722;

export const roomsArea = rooms => rooms.reduce((total, room) => total + room.w * room.d, 0);

export const toSquareFeet = squareMeters => squareMeters * SQUARE_FEET_PER_SQUARE_METER;

export function describePlan(plan) {
  const [title, subtitle = ''] = plan.name.split(' — ');
  return { title, subtitle };
}

export function formatArea(plan) {
  return `${plan.areaM2.toFixed(1)} m² · ${Math.round(plan.areaSqFt)} sq ft`;
}

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const isPositive = value => isFiniteNumber(value) && value > 0;
const isPoint = value => Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
const hasNumbers = (item, keys) => keys.every(key => isFiniteNumber(item[key]));

const RULES = [
  [plan => typeof plan.id === 'string' && plan.id !== '', 'id must be a non-empty string'],
  [plan => typeof plan.name === 'string' && plan.name !== '', 'name must be a non-empty string'],
  [plan => plan.units === 'meters', 'units must be "meters"'],
  [plan => isPositive(plan.ceilingHeight), 'ceilingHeight must be positive'],
  [plan => isPositive(plan.wallThickness), 'wallThickness must be positive'],
  [plan => isPositive(plan.footprint?.w) && isPositive(plan.footprint?.d), 'footprint needs positive w and d'],
  [plan => Array.isArray(plan.rooms) && plan.rooms.length > 0, 'rooms must be a non-empty array'],
  [plan => plan.rooms.every(room => hasNumbers(room, ['x', 'z', 'w', 'd']) && typeof room.name === 'string'), 'every room needs a name, x, z, w, and d'],
  [plan => Array.isArray(plan.walls) && plan.walls.length > 0, 'walls must be a non-empty array'],
  [plan => plan.walls.every(wall => isPoint(wall.a) && isPoint(wall.b)), 'every wall needs points a and b'],
  [plan => Array.isArray(plan.openings), 'openings must be an array'],
  [
    plan => plan.openings.every(opening => ['door', 'window'].includes(opening.type) && isPoint(opening.a) && isPoint(opening.b) && hasNumbers(opening, ['sill', 'height'])),
    'every opening needs a door or window type, points a and b, sill, and height'
  ],
  [plan => Array.isArray(plan.fixtures), 'fixtures must be an array'],
  [plan => plan.fixtures.every(fixture => hasNumbers(fixture, ['x', 'z', 'w', 'd', 'h'])), 'every fixture needs x, z, w, d, and h']
];

export function validatePlan(plan) {
  const label = plan?.id ?? 'unknown';
  if (typeof plan !== 'object' || plan === null) throw new Error(`Invalid floor plan "${label}": not an object`);
  for (const [isValid, message] of RULES) {
    if (!isValid(plan)) throw new Error(`Invalid floor plan "${label}": ${message}`);
  }
  return plan;
}

export function withArea(plan) {
  const areaM2 = roomsArea(plan.rooms);
  return { ...plan, areaM2, areaSqFt: toSquareFeet(areaM2) };
}

const GEOMETRY_KEYS = ['ceilingHeight', 'wallThickness', 'footprint', 'rooms', 'walls', 'openings', 'fixtures'];

// FNV-1a over the fields that shape the 3D model, so a baked model can be matched to the plan it came from.
export function planSignature(plan) {
  const text = JSON.stringify(GEOMETRY_KEYS.map(key => plan[key]));
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export async function loadPlans(urls = PLAN_URLS, fetchImpl = fetch) {
  return Promise.all(
    urls.map(async url => {
      const response = await fetchImpl(url);
      if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
      return withArea(validatePlan(await response.json()));
    })
  );
}
