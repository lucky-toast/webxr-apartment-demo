import * as THREE from 'three';
import { findWallOpenings, splitWall } from './wallSplit.js';
import { describePlan, formatArea } from './plans.js';

export { splitWall };

const COLORS = {
  floors: [0xece6da, 0xe0d8c8],
  wall: 0xf7f5f0,
  fixture: 0x9db0c4,
  glass: 0xbfe1f7
};

const FLOOR_THICKNESS = 0.06;
const GLASS_THICKNESS = 0.03;
const GLASS_OPACITY = 0.35;
const GHOST_OPACITY = 0.4;
const BLOCKED_TINT = new THREE.Color(0xff3b30);
const BLOCKED_TINT_STRENGTH = 0.75;
const SELECTED_EMISSIVE = 0x153f8a;
const BLOCKED_EMISSIVE = 0x3d0e0a;
const LABEL_WIDTH = 3.6;
const LABEL_HEIGHT_ABOVE_CEILING = 1.1;
const CORNER_EPSILON = 1e-6;

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);

function createMaterial(role, color, opacity = 1) {
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    metalness: 0,
    transparent: opacity < 1,
    opacity,
    depthWrite: role !== 'glass',
    side: role === 'glass' ? THREE.DoubleSide : THREE.FrontSide
  });
  material.userData = { role, baseColor: color, baseOpacity: opacity };
  return material;
}

function addBox(group, material, { x, y, z, width, height, depth, yaw = 0 }) {
  const mesh = new THREE.Mesh(UNIT_BOX, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(width, height, depth);
  mesh.rotation.y = yaw;
  group.add(mesh);
  return mesh;
}

const samePoint = (first, second) => Math.hypot(first[0] - second[0], first[1] - second[1]) < CORNER_EPSILON;

function endsAtCorner(point, wall, walls) {
  return walls.some(other => other !== wall && (samePoint(other.a, point) || samePoint(other.b, point)));
}

function extendedPiece(piece, wall, walls, thickness) {
  const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
  const direction = [(wall.b[0] - wall.a[0]) / length, (wall.b[1] - wall.a[1]) / length];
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

export function buildPlanGroup(plan) {
  const group = new THREE.Group();
  group.name = plan.id;
  group.userData = { planId: plan.id };

  const offsetX = plan.footprint.w / 2;
  const offsetZ = plan.footprint.d / 2;
  const toLocal = ([x, z]) => [x - offsetX, z - offsetZ];

  const floorMaterials = COLORS.floors.map(color => createMaterial('floor', color));
  const wallMaterial = createMaterial('wall', COLORS.wall);
  const fixtureMaterial = createMaterial('fixture', COLORS.fixture);
  const glassMaterial = createMaterial('glass', COLORS.glass, GLASS_OPACITY);

  plan.rooms.forEach((room, index) => {
    const [x, z] = toLocal([room.x + room.w / 2, room.z + room.d / 2]);
    addBox(group, floorMaterials[index % floorMaterials.length], {
      x, y: -FLOOR_THICKNESS / 2, z, width: room.w, height: FLOOR_THICKNESS, depth: room.d
    });
  });

  for (const wall of plan.walls) {
    for (const rawPiece of splitWall(wall, plan.openings, plan.ceilingHeight)) {
      const piece = extendedPiece(rawPiece, wall, plan.walls, plan.wallThickness);
      const [startX, startZ] = toLocal(piece.start);
      const [endX, endZ] = toLocal(piece.end);
      addBox(group, wallMaterial, {
        x: (startX + endX) / 2,
        y: (piece.bottom + piece.top) / 2,
        z: (startZ + endZ) / 2,
        width: Math.hypot(endX - startX, endZ - startZ),
        height: piece.top - piece.bottom,
        depth: plan.wallThickness,
        yaw: Math.atan2(-(endZ - startZ), endX - startX)
      });
    }

    for (const { opening, start, end } of findWallOpenings(wall, plan.openings)) {
      if (opening.type !== 'window') continue;
      const length = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
      const directionX = (wall.b[0] - wall.a[0]) / length;
      const directionZ = (wall.b[1] - wall.a[1]) / length;
      const middle = (start + end) / 2;
      const [x, z] = toLocal([wall.a[0] + directionX * middle, wall.a[1] + directionZ * middle]);
      addBox(group, glassMaterial, {
        x,
        y: opening.sill + opening.height / 2,
        z,
        width: end - start,
        height: opening.height,
        depth: GLASS_THICKNESS,
        yaw: Math.atan2(-directionZ, directionX)
      });
    }
  }

  for (const fixture of plan.fixtures) {
    const [x, z] = toLocal([fixture.x + fixture.w / 2, fixture.z + fixture.d / 2]);
    addBox(group, fixtureMaterial, { x, y: fixture.h / 2, z, width: fixture.w, height: fixture.h, depth: fixture.d });
  }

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
  const { baseColor, baseOpacity } = material.userData;
  const isGhost = state === 'ghost' || state === 'blocked';

  material.color.setHex(baseColor);
  if (state === 'blocked') material.color.lerp(BLOCKED_TINT, BLOCKED_TINT_STRENGTH);
  material.emissive.setHex(state === 'selected' ? SELECTED_EMISSIVE : state === 'blocked' ? BLOCKED_EMISSIVE : 0x000000);
  material.opacity = isGhost ? Math.min(baseOpacity, GHOST_OPACITY) : baseOpacity;
  material.transparent = isGhost || baseOpacity < 1;
  material.depthWrite = !isGhost && material.userData.role !== 'glass';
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
    object.material?.dispose();
  });
}
