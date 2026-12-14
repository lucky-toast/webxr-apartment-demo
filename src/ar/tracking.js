export const MIN_SURFACE_UP_Y = 0.9;
export const REQUIRED_HORIZONTAL_FRAMES = 20;
export const REQUIRED_CAMERA_TRAVEL = 0.25;

export const surfaceUpY = ({ x, z }) => 1 - 2 * (x * x + z * z);

export const isHorizontalSurface = orientation => surfaceUpY(orientation) > MIN_SURFACE_UP_Y;

const distanceBetween = (from, to) => Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);

export function createScanTracker() {
  let consecutiveHorizontalFrames = 0;
  let cameraTravel = 0;
  let previousPosition = null;
  let ready = false;

  return {
    update({ hasHorizontalHit, viewerPosition, trackingLost }) {
      if (trackingLost || !viewerPosition) {
        consecutiveHorizontalFrames = 0;
        previousPosition = null;
        return { ready, trackingLost: true };
      }

      if (previousPosition) cameraTravel += distanceBetween(previousPosition, viewerPosition);
      previousPosition = { x: viewerPosition.x, y: viewerPosition.y, z: viewerPosition.z };
      consecutiveHorizontalFrames = hasHorizontalHit ? consecutiveHorizontalFrames + 1 : 0;

      if (consecutiveHorizontalFrames >= REQUIRED_HORIZONTAL_FRAMES && cameraTravel >= REQUIRED_CAMERA_TRAVEL) {
        ready = true;
      }
      return { ready, trackingLost: false };
    },
    get cameraTravel() {
      return cameraTravel;
    }
  };
}
