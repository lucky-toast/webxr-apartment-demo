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

export function createMaterial(role, color, { opacity = 1, roughness = 0.85, metalness = 0, map = null, depthWrite } = {}) {
  const transparent = opacity < 1;
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    map,
    transparent,
    opacity,
    depthWrite: depthWrite ?? !transparent,
    side: role === 'glass' ? THREE.DoubleSide : THREE.FrontSide
  });
  material.userData = { role, baseColor: color, baseOpacity: opacity, baseDepthWrite: material.depthWrite };
  return material;
}

export function createPalette() {
  const solid = (color, options) => createMaterial('furniture', color, options);
  return {
    wall: createMaterial('wall', 0xf4f1ea, { roughness: 0.95 }),
    wallCap: createMaterial('wall', 0x59615c, { roughness: 0.9 }),
    glass: createMaterial('glass', 0xbfe1f7, { opacity: 0.3, roughness: 0.05 }),
    frame: solid(0x3a403d, { roughness: 0.6 }),
    doorLeaf: solid(0xc4a27f, { roughness: 0.7 }),
    oak: solid(0xb88a5e, { roughness: 0.7 }),
    walnut: solid(0x7a5638, { roughness: 0.65 }),
    painted: solid(0xeeeae2, { roughness: 0.8 }),
    cabinet: solid(0xf5f3ee, { roughness: 0.6 }),
    countertop: solid(0xd8d4cc, { roughness: 0.35 }),
    fabric: solid(0x8b9a7c, { roughness: 1 }),
    fabricDark: solid(0x5f6e66, { roughness: 1 }),
    accent: solid(0xd2a24c, { roughness: 1 }),
    bedding: solid(0xf6f3ec, { roughness: 1 }),
    duvet: solid(0x9db3c9, { roughness: 1 }),
    rug: solid(0xcdb89c, { roughness: 1 }),
    lampShade: solid(0xf3e7cf, { roughness: 1 }),
    porcelain: solid(0xfbfbf9, { roughness: 0.2 }),
    stainless: solid(0xc7cbcd, { roughness: 0.3, metalness: 0.7 }),
    chrome: solid(0xe3e6e8, { roughness: 0.15, metalness: 1 }),
    blackGlass: solid(0x1e2122, { roughness: 0.15 }),
    darkTrim: solid(0x3b3e3f, { roughness: 0.7 }),
    mirror: solid(0xdde6ea, { roughness: 0.05, metalness: 1 }),
    leaf: solid(0x5d8a57, { roughness: 0.9 }),
    planter: solid(0xb7694a, { roughness: 0.8 })
  };
}

const WET_ROOM = /bath|laundry|powder/i;
const TILED_ROOM = /kitchen/i;

export function createFloorMaterial(room) {
  const tiled = WET_ROOM.test(room.name) || TILED_ROOM.test(room.name);
  const draw = WET_ROOM.test(room.name) ? drawTile(200, 88) : TILED_ROOM.test(room.name) ? drawTile(35, 80) : drawWood;
  const tileMeters = tiled ? TILE_TILE_METERS : WOOD_TILE_METERS;
  const texture = canvasTexture(draw);
  texture.repeat.set(room.w / tileMeters, room.d / tileMeters);
  return createMaterial('floor', 0xffffff, { map: texture, roughness: tiled ? 0.4 : 0.75 });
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
  material.userData = { role: 'shadow', baseOpacity: opacity };
  return material;
}
