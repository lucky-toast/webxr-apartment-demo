const EPSILON = 1e-6;
const SIDE_ORDER = ['-x', '+x', '-z', '+z'];
const BACK_VECTORS = { '-x': [-1, 0], '+x': [1, 0], '-z': [0, -1], '+z': [0, 1] };
const DOOR_PROBE_DISTANCE = 0.3;

function fixtureEdges({ x, z, w, d }) {
  return {
    '-x': { axis: 'x', at: x, from: z, to: z + d },
    '+x': { axis: 'x', at: x + w, from: z, to: z + d },
    '-z': { axis: 'z', at: z, from: x, to: x + w },
    '+z': { axis: 'z', at: z + d, from: x, to: x + w }
  };
}

function wallAsLine({ a, b }) {
  if (Math.abs(a[0] - b[0]) < EPSILON) return { axis: 'x', at: a[0], from: Math.min(a[1], b[1]), to: Math.max(a[1], b[1]) };
  if (Math.abs(a[1] - b[1]) < EPSILON) return { axis: 'z', at: a[1], from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]) };
  return null;
}

function edgeTouchesWall(edge, line, tolerance) {
  if (!line || line.axis !== edge.axis || Math.abs(line.at - edge.at) > tolerance) return false;
  return Math.min(edge.to, line.to) - Math.max(edge.from, line.from) > EPSILON;
}

export function touchingSides(fixture, walls, tolerance) {
  const edges = fixtureEdges(fixture);
  const lines = walls.map(wallAsLine);
  return SIDE_ORDER.filter(side => lines.some(line => edgeTouchesWall(edges[side], line, tolerance)));
}

export function chooseBackSide(fixture, walls, tolerance) {
  if (fixture.back && BACK_VECTORS[fixture.back]) return fixture.back;
  const edges = fixtureEdges(fixture);
  const length = side => edges[side].to - edges[side].from;
  const candidates = touchingSides(fixture, walls, tolerance);
  if (!candidates.length) return null;
  return candidates.reduce((best, side) => (length(side) > length(best) + EPSILON ? side : best));
}

export function fixtureFrame(fixture, walls, wallThickness) {
  const inset = wallThickness / 2;
  const touching = touchingSides(fixture, walls, wallThickness);
  const shrink = side => (touching.includes(side) ? inset : 0);
  const minX = fixture.x + shrink('-x');
  const maxX = fixture.x + fixture.w - shrink('+x');
  const minZ = fixture.z + shrink('-z');
  const maxZ = fixture.z + fixture.d - shrink('+z');
  const back = chooseBackSide(fixture, walls, wallThickness);
  const alongX = back === '-x' || back === '+x';
  const [backX, backZ] = back ? BACK_VECTORS[back] : [0, -1];

  return {
    center: [(minX + maxX) / 2, (minZ + maxZ) / 2],
    width: alongX ? maxZ - minZ : maxX - minX,
    depth: alongX ? maxX - minX : maxZ - minZ,
    yaw: Math.atan2(-backX, -backZ),
    againstWall: Boolean(back)
  };
}

const containsPoint = (room, [x, z]) => x > room.x && x < room.x + room.w && z > room.z && z < room.z + room.d;
const roomAt = (rooms, point) => rooms.find(room => containsPoint(room, point)) ?? null;
const PRIVATE_ROOM = /bath|bed|closet|laundry|powder/i;
const swingPriority = room => (PRIVATE_ROOM.test(room.name) ? 1000 : 0) - room.w * room.d;

export function doorSwing(opening, rooms) {
  const [ax, az] = opening.a;
  const [bx, bz] = opening.b;
  const width = Math.hypot(bx - ax, bz - az);
  const along = [(bx - ax) / width, (bz - az) / width];
  const normal = [-along[1], along[0]];
  const middle = [(ax + bx) / 2, (az + bz) / 2];
  const probe = sign => [middle[0] + normal[0] * DOOR_PROBE_DISTANCE * sign, middle[1] + normal[1] * DOOR_PROBE_DISTANCE * sign];
  const positiveRoom = roomAt(rooms, probe(1));
  const negativeRoom = roomAt(rooms, probe(-1));
  const swingsPositive = !negativeRoom || (positiveRoom && swingPriority(positiveRoom) >= swingPriority(negativeRoom));
  const sign = swingsPositive ? 1 : -1;

  return { hinge: [ax, az], along, into: [normal[0] * sign, normal[1] * sign], width };
}
