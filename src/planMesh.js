import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { findWallOpenings, splitWall } from './wallSplit.js';
import { describePlan } from './plans.js';
import { doorSwing, fixtureFrame } from './layout.js';
import { buildFurniture } from './furniture.js';
import { createFloorMaterial, createPalette, createShadowMaterial } from './materials.js';

export { splitWall };

const FLOOR_THICKNESS = 0.06;
const WALL_CAP_HEIGHT = 0.02;
const GLASS_THICKNESS = 0.02;
const FRAME_SIZE = 0.05;
const DOOR_THICKNESS = 0.04;
const DOOR_OPEN_ANGLE = (75 * Math.PI) / 180;
const DOOR_HINGE_GAP = 0.03;
const FURNITURE_SHADOW_MARGIN = 0.18;
const FURNITURE_SHADOW_OPACITY = 0.4;
const PLAN_SHADOW_MARGIN = 1.2;
const PLAN_SHADOW_OPACITY = 0.5;
const SHADOW_LIFT = 0.004;
const GHOST_OPACITY = 0.4;
const BLOCKED_TINT = new THREE.Color(0xff3b30);
const BLOCKED_TINT_STRENGTH = 0.75;
const SELECTED_EMISSIVE = 0x153f8a;
const BLOCKED_EMISSIVE = 0x3d0e0a;
const LABEL_WIDTH = 3.6;
const LABEL_HEIGHT_ABOVE_CEILING = 1.1;
const CORNER_EPSILON = 1e-6;
const COUNTER_PATTERN = /counter/i;

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_PLANE = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

function addBox(parent, material, { x, y, z, width, height, depth, yaw = 0 }) {
  const mesh = new THREE.Mesh(UNIT_BOX, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(width, height, depth);
  mesh.rotation.y = yaw;
  parent.add(mesh);
  return mesh;
}

function addShadow(parent, material, { x, y, z, width, depth, yaw = 0 }) {
  const mesh = new THREE.Mesh(UNIT_PLANE, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(width, 1, depth);
  mesh.rotation.y = yaw;
  parent.add(mesh);
}

const samePoint = (first, second) => Math.hypot(first[0] - second[0], first[1] - second[1]) < CORNER_EPSILON;

function endsAtCorner(point, wall, walls) {
  return walls.some(other => other !== wall && (samePoint(other.a, point) || samePoint(other.b, point)));
}

function wallDirection(wall) {
  const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
  return [(wall.b[0] - wall.a[0]) / length, (wall.b[1] - wall.a[1]) / length];
}

function extendedPiece(piece, wall, walls, thickness) {
  const direction = wallDirection(wall);
  const growth = thickness / 2;
  const start = [...piece.start];
  const end = [...piece.end];
  if (samePoint(piece.start, wall.a) && endsAtCorner(wall.a, wall, walls)) {
    start[0] -= direction[0] * growth;
    start[1] -= direction[1] * growth;
  }
  if (samePoint(piece.end, wall.b) && endsAtCorner(wall.b, wall, walls)) {
    end[0] += direction[0] * growth;
    end[1] += direction[1] * growth;
  }
  return { ...piece, start, end };
}

const yawOf = ([directionX, directionZ]) => Math.atan2(-directionZ, directionX);

function createLabelSprite(plan) {
  const { title } = describePlan(plan);
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 200;
  const context = canvas.getContext('2d');
  context.fillStyle = 'rgb(255 255 255 / 92%)';
  context.beginPath();
  context.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 36);
  context.fill();
  context.fillStyle = '#25302b';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '700 80px system-ui, sans-serif';
  context.fillText(title, canvas.width / 2, 78);
  context.fillStyle = '#55645c';
  context.font = '500 52px system-ui, sans-serif';
  context.fillText(`${Math.round(plan.areaSqFt ?? 0)} sq ft`, canvas.width / 2, 148);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false });
  material.userData = { role: 'label' };
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(LABEL_WIDTH, (LABEL_WIDTH * canvas.height) / canvas.width, 1);
  sprite.position.y = plan.ceilingHeight + LABEL_HEIGHT_ABOVE_CEILING;
  return sprite;
}

function addFloors(content, plan, toLocal) {
  for (const room of plan.rooms) {
    const [x, z] = toLocal([room.x + room.w / 2, room.z + room.d / 2]);
    addBox(content, createFloorMaterial(room), { x, y: -FLOOR_THICKNESS / 2, z, width: room.w, height: FLOOR_THICKNESS, depth: room.d });
  }
}

function addWalls(content, plan, toLocal, palette) {
  for (const wall of plan.walls) {
    for (const rawPiece of splitWall(wall, plan.openings, plan.ceilingHeight)) {
      const piece = extendedPiece(rawPiece, wall, plan.walls, plan.wallThickness);
      const [startX, startZ] = toLocal(piece.start);
      const [endX, endZ] = toLocal(piece.end);
      const placement = {
        x: (startX + endX) / 2,
        z: (startZ + endZ) / 2,
        width: Math.hypot(endX - startX, endZ - startZ),
        depth: plan.wallThickness,
        yaw: Math.atan2(-(endZ - startZ), endX - startX)
      };
      addBox(content, palette.wall, { ...placement, y: (piece.bottom + piece.top) / 2, height: piece.top - piece.bottom });
      if (piece.top >= plan.ceilingHeight - CORNER_EPSILON) {
        addBox(content, palette.wallCap, { ...placement, y: piece.top + WALL_CAP_HEIGHT / 2, height: WALL_CAP_HEIGHT, depth: plan.wallThickness + 0.004 });
      }
    }
  }
}

function addWindows(content, plan, toLocal, palette) {
  for (const wall of plan.walls) {
    const direction = wallDirection(wall);
    const yaw = yawOf(direction);
    const depth = plan.wallThickness + 0.02;
    for (const { opening, start, end } of findWallOpenings(wall, plan.openings)) {
      if (opening.type !== 'window') continue;
      const width = end - start;
      const along = distance => toLocal([wall.a[0] + direction[0] * distance, wall.a[1] + direction[1] * distance]);
      const [x, z] = along((start + end) / 2);
      const top = opening.sill + opening.height;
      addBox(content, palette.glass, { x, y: opening.sill + opening.height / 2, z, width, height: opening.height, depth: GLASS_THICKNESS, yaw });
      addBox(content, palette.frame, { x, y: top - FRAME_SIZE / 2, z, width, height: FRAME_SIZE, depth, yaw });
      addBox(content, palette.frame, { x, y: opening.sill + FRAME_SIZE / 2, z, width, height: FRAME_SIZE, depth: depth + 0.06, yaw });
      for (const edge of [start + FRAME_SIZE / 2, end - FRAME_SIZE / 2]) {
        const [edgeX, edgeZ] = along(edge);
        addBox(content, palette.frame, { x: edgeX, y: opening.sill + opening.height / 2, z: edgeZ, width: FRAME_SIZE, height: opening.height, depth, yaw });
      }
      if (width > 1.2) {
        addBox(content, palette.frame, { x, y: opening.sill + opening.height / 2, z, width: FRAME_SIZE * 0.6, height: opening.height, depth: depth * 0.6, yaw });
      }
    }
  }
}

function addDoors(content, plan, toLocal, palette) {
  for (const opening of plan.openings) {
    if (opening.type !== 'door') continue;
    const { hinge, along, into, width } = doorSwing(opening, plan.rooms);
    const leafWidth = width - DOOR_HINGE_GAP * 2;
    const swing = [
      along[0] * Math.cos(DOOR_OPEN_ANGLE) + into[0] * Math.sin(DOOR_OPEN_ANGLE),
      along[1] * Math.cos(DOOR_OPEN_ANGLE) + into[1] * Math.sin(DOOR_OPEN_ANGLE)
    ];
    const pivot = [hinge[0] + along[0] * DOOR_HINGE_GAP + into[0] * plan.wallThickness / 2, hinge[1] + along[1] * DOOR_HINGE_GAP + into[1] * plan.wallThickness / 2];
    const [x, z] = toLocal([pivot[0] + swing[0] * leafWidth / 2, pivot[1] + swing[1] * leafWidth / 2]);
    const height = opening.height - 0.01;
    const yaw = yawOf(swing);
    addBox(content, palette.doorLeaf, { x, y: height / 2, z, width: leafWidth, height, depth: DOOR_THICKNESS, yaw });
    const [knobX, knobZ] = toLocal([pivot[0] + swing[0] * (leafWidth - 0.07), pivot[1] + swing[1] * (leafWidth - 0.07)]);
    addBox(content, palette.chrome, { x: knobX, y: 1.0, z: knobZ, width: 0.03, height: 0.03, depth: DOOR_THICKNESS + 0.08, yaw });
  }
}

function counterOptions(fixture, counters) {
  if (counters.length === 1) return { sink: true, cooktop: true };
  return { cooktop: fixture === counters[0], sink: fixture === counters[counters.length - 1] };
}

function addFurniture(content, plan, toLocal, palette, shadowMaterial) {
  const counters = plan.fixtures.filter(fixture => COUNTER_PATTERN.test(fixture.name));
  for (const fixture of plan.fixtures) {
    const frame = fixtureFrame(fixture, plan.walls, plan.wallThickness);
    const [x, z] = toLocal(frame.center);
    const options = COUNTER_PATTERN.test(fixture.name) ? counterOptions(fixture, counters) : undefined;
    const piece = buildFurniture(fixture, frame, palette, options);
    piece.position.set(x, 0, z);
    piece.rotation.y = frame.yaw;
    content.add(piece);
    addShadow(content, shadowMaterial, {
      x,
      y: SHADOW_LIFT,
      z,
      width: frame.width + FURNITURE_SHADOW_MARGIN,
      depth: frame.depth + FURNITURE_SHADOW_MARGIN,
      yaw: frame.yaw
    });
  }
}

function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const buckets = new Map();
  root.traverse(object => {
    if (!object.isMesh) return;
    let geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
    if (geometry.index) geometry = geometry.toNonIndexed();
    for (const name of Object.keys(geometry.attributes)) {
      if (!['position', 'normal', 'uv'].includes(name)) geometry.deleteAttribute(name);
    }
    if (!buckets.has(object.material)) buckets.set(object.material, []);
    buckets.get(object.material).push(geometry);
  });
  return [...buckets].map(([material, geometries]) => {
    const merged = mergeGeometries(geometries);
    geometries.forEach(geometry => geometry.dispose());
    const mesh = new THREE.Mesh(merged, material);
    mesh.renderOrder = material.userData.role === 'shadow' ? -1 : 0;
    return mesh;
  });
}

export function buildPlanGroup(plan) {
  const group = new THREE.Group();
  group.name = plan.id;
  group.userData = { planId: plan.id };

  const offsetX = plan.footprint.w / 2;
  const offsetZ = plan.footprint.d / 2;
  const toLocal = ([x, z]) => [x - offsetX, z - offsetZ];
  const palette = createPalette();
  const furnitureShadow = createShadowMaterial(FURNITURE_SHADOW_OPACITY);
  const planShadow = createShadowMaterial(PLAN_SHADOW_OPACITY);

  const content = new THREE.Group();
  content.position.y = FLOOR_THICKNESS;
  addShadow(content, planShadow, {
    x: 0,
    y: -FLOOR_THICKNESS + 0.001,
    z: 0,
    width: plan.footprint.w + PLAN_SHADOW_MARGIN,
    depth: plan.footprint.d + PLAN_SHADOW_MARGIN
  });
  addFloors(content, plan, toLocal);
  addWalls(content, plan, toLocal, palette);
  addWindows(content, plan, toLocal, palette);
  addDoors(content, plan, toLocal, palette);
  addFurniture(content, plan, toLocal, palette, furnitureShadow);

  group.add(...mergeByMaterial(content));
  group.add(createLabelSprite(plan));
  return group;
}

export function cloneGroupWithOwnMaterials(group) {
  const clone = group.clone();
  const copies = new Map();
  clone.traverse(object => {
    if (!object.material) return;
    if (!copies.has(object.material)) copies.set(object.material, object.material.clone());
    object.material = copies.get(object.material);
  });
  return clone;
}

function applyVisualState(material, state) {
  const { role, baseColor, baseOpacity, baseDepthWrite } = material.userData;
  const isGhost = state === 'ghost' || state === 'blocked';

  if (role === 'shadow') {
    material.opacity = isGhost ? baseOpacity * 0.5 : baseOpacity;
    return;
  }
  material.color.setHex(baseColor);
  if (state === 'blocked') material.color.lerp(BLOCKED_TINT, BLOCKED_TINT_STRENGTH);
  material.emissive.setHex(state === 'selected' ? SELECTED_EMISSIVE : state === 'blocked' ? BLOCKED_EMISSIVE : 0x000000);
  material.opacity = isGhost ? Math.min(baseOpacity, GHOST_OPACITY) : baseOpacity;
  material.transparent = isGhost || baseOpacity < 1;
  material.depthWrite = !isGhost && baseDepthWrite;
}

export function setVisualState(group, state) {
  group.traverse(object => {
    const material = object.material;
    if (!material?.userData.role || material.userData.role === 'label') return;
    applyVisualState(material, state);
  });
}

export function disposeGroupMaterials(group) {
  group.traverse(object => {
    object.material?.map?.dispose();
    object.material?.alphaMap?.dispose();
    object.material?.dispose();
  });
}
