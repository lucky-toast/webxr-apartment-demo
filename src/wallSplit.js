const EPSILON = 1e-6;

function wallFrame(wall) {
  const [ax, az] = wall.a;
  const [bx, bz] = wall.b;
  const length = Math.hypot(bx - ax, bz - az);
  return { origin: wall.a, direction: length > EPSILON ? [(bx - ax) / length, (bz - az) / length] : [0, 0], length };
}

function project(frame, point) {
  const offsetX = point[0] - frame.origin[0];
  const offsetZ = point[1] - frame.origin[1];
  const [directionX, directionZ] = frame.direction;
  return {
    along: offsetX * directionX + offsetZ * directionZ,
    across: offsetX * directionZ - offsetZ * directionX
  };
}

function pointAlong(frame, distance) {
  return [frame.origin[0] + frame.direction[0] * distance, frame.origin[1] + frame.direction[1] * distance];
}

export function findWallOpenings(wall, openings) {
  const frame = wallFrame(wall);
  if (frame.length <= EPSILON) return [];

  return openings
    .map(opening => {
      const first = project(frame, opening.a);
      const second = project(frame, opening.b);
      return {
        opening,
        start: Math.min(first.along, second.along),
        end: Math.max(first.along, second.along),
        isOnWallLine: Math.abs(first.across) < EPSILON && Math.abs(second.across) < EPSILON
      };
    })
    .filter(match => match.isOnWallLine && match.start > -EPSILON && match.end < frame.length + EPSILON && match.end - match.start > EPSILON)
    .sort((left, right) => left.start - right.start)
    .map(({ opening, start, end }) => ({ opening, start: Math.max(start, 0), end: Math.min(end, frame.length) }));
}

export function splitWall(wall, openings, ceilingHeight) {
  const frame = wallFrame(wall);
  const pieces = [];

  const addPiece = (from, to, bottom, top) => {
    if (to - from > EPSILON && top - bottom > EPSILON) {
      pieces.push({ start: pointAlong(frame, from), end: pointAlong(frame, to), bottom, top });
    }
  };

  let cursor = 0;
  for (const { opening, start, end } of findWallOpenings(wall, openings)) {
    const from = Math.max(start, cursor);
    const head = Math.min(opening.sill + opening.height, ceilingHeight);
    addPiece(cursor, from, 0, ceilingHeight);
    addPiece(from, end, 0, opening.sill);
    addPiece(from, end, head, ceilingHeight);
    cursor = Math.max(cursor, end);
  }
  addPiece(cursor, frame.length, 0, ceilingHeight);

  return pieces;
}
