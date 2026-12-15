// Geometry for finding a fingertip in 3D from one camera image: MediaPipe gives each hand landmark
// as a position in the image plus a metric 3D shape of the hand, but not how far away the hand is.
// The distance comes from comparing the hand's real size with how large it looks.

export const WRIST = 0;
export const INDEX_TIP = 8;
const PALM_LANDMARKS = [0, 5, 9, 17];
// Bones of the palm that stay rigid; the least foreshortened one gives the best distance.
const PALM_SEGMENTS = [[0, 5], [0, 9], [0, 17], [5, 17]];
const MIN_ANGLE = 1e-4;
export const MIN_FINGERTIP_DISTANCE = 0.05;

const length = v => Math.hypot(v.x, v.y, v.z);
const normalize = v => {
  const n = length(v);
  return { x: v.x / n, y: v.y / n, z: v.z / n };
};
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

// Unit ray, in the view's own space, through an image point given as 0..1 from the top-left.
// `projection` is the view's column-major projection matrix.
export function rayThroughImagePoint(projection, u, v) {
  const ndcX = 2 * u - 1;
  const ndcY = 1 - 2 * v;
  return normalize({ x: (ndcX + projection[8]) / projection[0], y: (ndcY + projection[9]) / projection[5], z: -1 });
}

// Distance from the camera to the palm, in meters.
export function palmDistance(rays, worldLandmarks) {
  let best = Infinity;
  for (const [a, b] of PALM_SEGMENTS) {
    const realLength = length({
      x: worldLandmarks[a].x - worldLandmarks[b].x,
      y: worldLandmarks[a].y - worldLandmarks[b].y,
      z: worldLandmarks[a].z - worldLandmarks[b].z
    });
    const angle = Math.acos(Math.min(1, dot(rays[a], rays[b])));
    if (angle < MIN_ANGLE || realLength === 0) continue;
    // Foreshortening only shrinks the apparent size, so the smallest estimate is the most trustworthy.
    best = Math.min(best, realLength / (2 * Math.tan(angle / 2)));
  }
  return Number.isFinite(best) ? best : null;
}

// MediaPipe's world landmarks put larger z farther from the camera, relative to the hand's center.
export function fingertipDistance(palm, worldLandmarks) {
  const palmZ = PALM_LANDMARKS.reduce((sum, index) => sum + worldLandmarks[index].z, 0) / PALM_LANDMARKS.length;
  return Math.max(MIN_FINGERTIP_DISTANCE, palm + worldLandmarks[INDEX_TIP].z - palmZ);
}
