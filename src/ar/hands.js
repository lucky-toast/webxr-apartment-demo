// Poke-to-select for tracked hands: a fingertip that pushes into a placed plan selects it once.
// The tip must pull back out past a small margin before it can poke again, so a finger resting
// on a plan's edge does not fire a stream of selections.

export const POKE_JOINT = 'index-finger-tip';
export const POKE_RELEASE_MARGIN = 0.01;

// `point` is in the box's own frame: centered on x and z, floor at y = 0.
export function isInsideBox(point, { halfWidth, height, halfDepth }, margin = 0) {
  return (
    Math.abs(point.x) <= halfWidth + margin &&
    point.y >= -margin &&
    point.y <= height + margin &&
    Math.abs(point.z) <= halfDepth + margin
  );
}

export function createPokeTracker() {
  const heldByHand = new Map();

  return {
    // insideId: the target the tip is inside now, or null. stillNear(id): whether the tip is within the release margin of id.
    // Returns the id of a target that was just poked, or null.
    update(hand, { insideId, stillNear }) {
      const held = heldByHand.get(hand);
      if (held !== undefined && stillNear(held)) return null;
      heldByHand.delete(hand);
      if (insideId === null || insideId === undefined) return null;
      heldByHand.set(hand, insideId);
      return insideId;
    },
    // Hands that were not tracked this frame let go of whatever they were touching.
    retain(trackedHands) {
      for (const hand of heldByHand.keys()) if (!trackedHands.has(hand)) heldByHand.delete(hand);
    },
    forgetTarget(id) {
      for (const [hand, held] of heldByHand) if (held === id) heldByHand.delete(hand);
    }
  };
}
