// Conversions for WebXR depth sensing, kept apart so they can be tested; the occlusion shader repeats them.

// 'luminance-alpha' depth packs a 16-bit raw value per pixel, low byte first.
export const decodeLuminanceAlpha = (low, high) => low + high * 256;

// The value the depth buffer holds for a point `meters` in front of the camera, under a
// column-major projection matrix (0 at the near plane, 1 at the far plane).
export function metersToWindowDepth(meters, projection) {
  const ndc = (projection[10] * -meters + projection[14]) / meters;
  return Math.min(1, Math.max(0, ndc * 0.5 + 0.5));
}

// Maps a point of the view, 0..1 from its top-left corner, into the depth image the same way.
export function viewToDepthImage(normDepthBufferFromNormView, u, v) {
  const m = normDepthBufferFromNormView;
  return { u: m[0] * u + m[4] * v + m[12], v: m[1] * u + m[5] * v + m[13] };
}
