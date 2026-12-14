const PALETTE = {
  rooms: ['#f2ede3', '#e9e2d4'],
  wall: '#35433c',
  door: '#e8803a',
  window: '#4f8fd0',
  fixture: '#bccad8',
  fixtureOutline: '#8fa3b6',
  label: '#55645c'
};

const MARGIN = 0.4;
const LABEL_SIZE = 0.3;

const round = value => Number(value.toFixed(3));

const escapeText = text =>
  text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const roomMarkup = (room, index) =>
  `<rect x="${round(room.x)}" y="${round(room.z)}" width="${round(room.w)}" height="${round(room.d)}" fill="${PALETTE.rooms[index % PALETTE.rooms.length]}"/>`;

const fixtureMarkup = fixture =>
  `<rect x="${round(fixture.x)}" y="${round(fixture.z)}" width="${round(fixture.w)}" height="${round(fixture.d)}" fill="${PALETTE.fixture}" stroke="${PALETTE.fixtureOutline}" stroke-width="0.03"><title>${escapeText(fixture.name)}</title></rect>`;

const segmentMarkup = (segment, stroke, width, cap = 'butt') =>
  `<line x1="${round(segment.a[0])}" y1="${round(segment.a[1])}" x2="${round(segment.b[0])}" y2="${round(segment.b[1])}" stroke="${stroke}" stroke-width="${round(width)}" stroke-linecap="${cap}"/>`;

const labelMarkup = room =>
  `<text x="${round(room.x + room.w / 2)}" y="${round(room.z + room.d / 2)}" font-size="${LABEL_SIZE}" fill="${PALETTE.label}" text-anchor="middle" dominant-baseline="middle">${escapeText(room.name)}</text>`;

export function planToSvg(plan) {
  const { w, d } = plan.footprint;
  const viewBox = [-MARGIN, -MARGIN, w + MARGIN * 2, d + MARGIN * 2].map(round).join(' ');
  const doors = plan.openings.filter(opening => opening.type === 'door');
  const windows = plan.openings.filter(opening => opening.type === 'window');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="Floor plan of ${escapeText(plan.name)}">`,
    ...plan.rooms.map(roomMarkup),
    ...plan.fixtures.map(fixtureMarkup),
    ...plan.walls.map(wall => segmentMarkup(wall, PALETTE.wall, plan.wallThickness, 'square')),
    ...windows.map(opening => segmentMarkup(opening, PALETTE.window, plan.wallThickness * 0.7)),
    ...doors.map(opening => segmentMarkup(opening, PALETTE.door, plan.wallThickness * 0.9)),
    ...plan.rooms.map(labelMarkup),
    '</svg>'
  ].join('');
}
