export const PLACEMENT_MARGIN = 0.02;

export function createFootprint({ centerX, centerZ, width, depth, yaw = 0 }) {
  const cosine = Math.cos(yaw);
  const sine = Math.sin(yaw);
  const widthAxis = { x: cosine, z: -sine };
  const depthAxis = { x: sine, z: cosine };
  const halfWidth = width / 2;
  const halfDepth = depth / 2;

  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1]
  ].map(([widthSign, depthSign]) => ({
    x: centerX + widthSign * halfWidth * widthAxis.x + depthSign * halfDepth * depthAxis.x,
    z: centerZ + widthSign * halfWidth * widthAxis.z + depthSign * halfDepth * depthAxis.z
  }));

  return { centerX, centerZ, width, depth, yaw, axes: [widthAxis, depthAxis], corners };
}

function projectOntoAxis(corners, axis) {
  const distances = corners.map(corner => corner.x * axis.x + corner.z * axis.z);
  return { min: Math.min(...distances), max: Math.max(...distances) };
}

export function footprintsOverlap(first, second, margin = 0) {
  return [...first.axes, ...second.axes].every(axis => {
    const firstSpan = projectOntoAxis(first.corners, axis);
    const secondSpan = projectOntoAxis(second.corners, axis);
    const gap = Math.max(firstSpan.min - secondSpan.max, secondSpan.min - firstSpan.max);
    return gap < margin;
  });
}

export function yawFacingEntry(center, viewer) {
  return Math.atan2(-(viewer.x - center.x), -(viewer.z - center.z));
}

export function entryDirection(yaw) {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}
