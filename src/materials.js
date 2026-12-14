import * as THREE from 'three';

const TEXTURE_SIZE = 512;
const WOOD_TILE_METERS = 1.2;
const TILE_TILE_METERS = 1.2;
const SHADOW_TEXTURE_SIZE = 128;

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(draw, size = TEXTURE_SIZE) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

function drawWood(context, size) {
  const random = seededRandom(7);
  const plankCount = 8;
  const plankWidth = size / plankCount;
  for (let plank = 0; plank < plankCount; plank += 1) {
    const offset = random() * size;
    for (const start of [offset - size, offset]) {
      const lightness = 64 + random() * 8;
      context.fillStyle = `hsl(32 38% ${lightness}%)`;
      context.fillRect(plank * plankWidth, start, plankWidth, size);
      context.strokeStyle = 'rgb(90 60 35 / 10%)';
      context.lineWidth = 1;
      for (let grain = 0; grain < 6; grain += 1) {
        const x = plank * plankWidth + random() * plankWidth;
        context.beginPath();
        context.moveTo(x, start);
        context.bezierCurveTo(x + 3, start + size * 0.3, x - 3, start + size * 0.6, x + 1, start + size);
        context.stroke();
      }
      context.fillStyle = 'rgb(70 45 25 / 35%)';
      context.fillRect(plank * plankWidth, start, plankWidth, 2);
    }
    context.fillStyle = 'rgb(70 45 25 / 40%)';
    context.fillRect(plank * plankWidth, 0, 2, size);
  }
}

function drawTile(baseHue, baseLightness) {
  return (context, size) => {
    const random = seededRandom(11);
    const tileCount = 4;
    const tile = size / tileCount;
    context.fillStyle = `hsl(${baseHue} 8% ${baseLightness - 14}%)`;
    context.fillRect(0, 0, size, size);
    for (let row = 0; row < tileCount; row += 1) {
      for (let column = 0; column < tileCount; column += 1) {
        context.fillStyle = `hsl(${baseHue} 8% ${baseLightness + (random() - 0.5) * 3}%)`;
        context.fillRect(column * tile + 3, row * tile + 3, tile - 6, tile - 6);
      }
    }
  };
}

function drawSoftShadow(context, size) {
  const margin = size * 0.2;
  context.fillStyle = '#000';
  context.fillRect(0, 0, size, size);
  context.filter = `blur(${size * 0.09}px)`;
  context.fillStyle = '#fff';
  context.fillRect(margin, margin, size - margin * 2, size - margin * 2);
}

// `surface` names a tileable texture set from tools/textures.py and its tile size in meters. The bake lays out
// texture UVs in tiles of that size, so only baked plans (bakedPlans.js) show the texture.
export function createMaterial(role, color, { opacity = 1, roughness = 0.85, metalness = 0, map = null, bumpMap = null, bumpScale = 1, depthWrite, sheen = 0, surface = null } = {}) {
  const transparent = opacity < 1;
  const options = {
    color,
    roughness,
    metalness,
    map,
    bumpMap,
    bumpScale,
    transparent,
    opacity,
    depthWrite: depthWrite ?? !transparent,
    side: role === 'glass' ? THREE.DoubleSide : THREE.FrontSide
  };
  const material = sheen > 0
    ? new THREE.MeshPhysicalMaterial({ ...options, sheen, sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35), sheenRoughness: 0.55 })
    : new THREE.MeshStandardMaterial(options);
  material.userData = { role, baseColor: color, baseOpacity: opacity, baseDepthWrite: material.depthWrite, bakeColor: new THREE.Color(color), surface };
  return material;
}

export function createPalette() {
  const solid = (color, options) => createMaterial('furniture', color, options);
  const cloth = (color, options) => solid(color, { roughness: 0.95, sheen: 1, ...options });
  const surface = (set, tile) => ({ set, tile });
  const upholstery = surface('upholstery', 0.25);
  const linen = surface('linen', 0.35);
  const palette = {
    wall: createMaterial('wall', 0xf4f1ea, { roughness: 0.92, surface: surface('plaster', 1.5) }),
    wallCap: createMaterial('wall', 0x59615c, { roughness: 0.9 }),
    glass: createMaterial('glass', 0xbfe1f7, { opacity: 0.22, roughness: 0.02 }),
    frame: solid(0x3a403d, { roughness: 0.45, metalness: 0.4 }),
    doorLeaf: solid(0xc4a27f, { roughness: 0.6, surface: surface('wood', 1) }),
    oak: solid(0xb88a5e, { roughness: 0.55, surface: surface('wood', 0.8) }),
    walnut: solid(0x7a5638, { roughness: 0.5, surface: surface('wood', 0.8) }),
    painted: solid(0xeeeae2, { roughness: 0.7 }),
    cabinet: solid(0xf5f3ee, { roughness: 0.45 }),
    countertop: solid(0xd8d4cc, { roughness: 0.22, surface: surface('stone', 0.9) }),
    fabric: cloth(0x8b9a7c, { surface: upholstery }),
    fabricDark: cloth(0x5f6e66, { surface: upholstery }),
    accent: cloth(0xd2a24c, { surface: upholstery }),
    bedding: cloth(0xf6f3ec, { surface: linen }),
    duvet: cloth(0x9db3c9, { surface: linen }),
    rug: cloth(0xcdb89c, { roughness: 1, surface: surface('rug', 1) }),
    lampShade: solid(0xf3e7cf, { roughness: 1, surface: linen }),
    porcelain: solid(0xfbfbf9, { roughness: 0.12 }),
    stainless: solid(0xc7cbcd, { roughness: 0.28, metalness: 0.9 }),
    chrome: solid(0xe3e6e8, { roughness: 0.08, metalness: 1 }),
    blackGlass: solid(0x1e2122, { roughness: 0.08 }),
    darkTrim: solid(0x3b3e3f, { roughness: 0.6 }),
    mirror: solid(0xdde6ea, { roughness: 0.02, metalness: 1 }),
    leaf: cloth(0x5d8a57, { roughness: 0.8, sheen: 0.4 }),
    planter: solid(0xb7694a, { roughness: 0.75, surface: surface('terracotta', 0.5) }),
    // Used only by the Blender-modeled furniture (tools/furniture.py).
    brass: solid(0xc9a46a, { roughness: 0.3, metalness: 1 }),
    ceramic: solid(0xe8e1d4, { roughness: 0.35 }),
    soil: solid(0x3b2a1e, { roughness: 1 }),
    cooktopPrint: solid(0x77797a, { roughness: 0.3 }),
    throw: cloth(0xb5654a, { surface: linen }),
    linen: cloth(0xe9e3d6, { surface: linen })
  };
  for (const [name, material] of Object.entries(palette)) material.name = name;
  return palette;
}

const WET_ROOM = /bath|laundry|powder/i;
const TILED_ROOM = /kitchen/i;

function drawWoodBump(context, size) {
  const random = seededRandom(7);
  const plankCount = 8;
  const plankWidth = size / plankCount;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, size, size);
  for (let plank = 0; plank < plankCount; plank += 1) {
    const offset = random() * size;
    for (const start of [offset - size, offset]) {
      for (let grain = 0; grain < 6; grain += 1) random();
      context.fillStyle = '#555';
      context.fillRect(plank * plankWidth, start, plankWidth, 2);
    }
    context.fillStyle = '#444';
    context.fillRect(plank * plankWidth, 0, 2, size);
  }
}

function drawTileBump(context, size) {
  const tile = size / 4;
  context.fillStyle = '#333';
  context.fillRect(0, 0, size, size);
  context.fillStyle = '#fff';
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) context.fillRect(column * tile + 3, row * tile + 3, tile - 6, tile - 6);
  }
}

const FLOOR_STYLES = {
  wood: { draw: drawWood, bump: drawWoodBump, tileMeters: WOOD_TILE_METERS, roughness: 0.55, bakeColor: () => new THREE.Color().setHSL(32 / 360, 0.38, 0.66, THREE.SRGBColorSpace) },
  bathTile: { draw: drawTile(200, 88), bump: drawTileBump, tileMeters: TILE_TILE_METERS, roughness: 0.25, bakeColor: () => new THREE.Color().setHSL(200 / 360, 0.08, 0.86, THREE.SRGBColorSpace) },
  kitchenTile: { draw: drawTile(35, 80), bump: drawTileBump, tileMeters: TILE_TILE_METERS, roughness: 0.3, bakeColor: () => new THREE.Color().setHSL(35 / 360, 0.08, 0.78, THREE.SRGBColorSpace) }
};

export function floorStyleFor(room) {
  if (WET_ROOM.test(room.name)) return 'bathTile';
  if (TILED_ROOM.test(room.name)) return 'kitchenTile';
  return 'wood';
}

export function createFloorMaterial(room, name = 'floor') {
  const style = FLOOR_STYLES[floorStyleFor(room)];
  const texture = canvasTexture(style.draw);
  const bump = canvasTexture(style.bump);
  bump.colorSpace = THREE.NoColorSpace;
  for (const map of [texture, bump]) {
    map.repeat.set(room.w / style.tileMeters, room.d / style.tileMeters);
    map.anisotropy = 8;
  }
  const material = createMaterial('floor', 0xffffff, { map: texture, bumpMap: bump, bumpScale: 1.5, roughness: style.roughness });
  material.name = name;
  material.userData.bakeColor = style.bakeColor();
  return material;
}

export function createShadowMaterial(opacity) {
  const material = new THREE.MeshBasicMaterial({
    color: 0x000000,
    alphaMap: canvasTexture(drawSoftShadow, SHADOW_TEXTURE_SIZE),
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
  material.name = 'shadow';
  material.userData = { role: 'shadow', baseOpacity: opacity };
  return material;
}
