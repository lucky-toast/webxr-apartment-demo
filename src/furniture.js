import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const BOX = new THREE.BoxGeometry(1, 1, 1);
const CYLINDER = new THREE.CylinderGeometry(0.5, 0.5, 1, 24);
const DISC = new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
const roundedBoxes = new Map();

function roundedBox(radius) {
  const key = radius.toFixed(3);
  if (!roundedBoxes.has(key)) roundedBoxes.set(key, new RoundedBoxGeometry(1, 1, 1, 3, radius));
  return roundedBoxes.get(key);
}

function createBuilder(group) {
  const place = (geometry, material, [x, y, z], [width, height, depth], rotation = [0, 0, 0]) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(width, height, depth);
    mesh.rotation.set(...rotation);
    group.add(mesh);
    return mesh;
  };
  return {
    box: (material, position, size, rotation) => place(BOX, material, position, size, rotation),
    soft: (material, position, size, rotation, roundness = 0.12) => place(roundedBox(roundness), material, position, size, rotation),
    cylinder: (material, position, diameter, height, depthDiameter = diameter) =>
      place(CYLINDER, material, position, [diameter, height, depthDiameter]),
    disc: (material, position, diameter, thickness, rotation) => place(DISC, material, position, [diameter, thickness, diameter], rotation)
  };
}

function legs(build, material, { width, depth, height, inset, thickness, x = 0, z = 0 }) {
  for (const sideX of [-1, 1]) {
    for (const sideZ of [-1, 1]) {
      build.cylinder(material, [x + sideX * (width / 2 - inset), height / 2, z + sideZ * (depth / 2 - inset)], thickness, height);
    }
  }
}

function bed(build, { width, depth, height }, palette) {
  const baseTop = 0.3;
  build.box(palette.walnut, [0, 0.18, 0.02], [width, 0.24, depth - 0.04]);
  legs(build, palette.walnut, { width, depth, height: 0.06, inset: 0.06, thickness: 0.05 });
  build.soft(palette.fabricDark, [0, 0.55, -depth / 2 + 0.04], [width + 0.06, 1.1, 0.08], undefined, 0.2);
  build.soft(palette.bedding, [0, (baseTop + height) / 2, 0.03], [width - 0.04, height - baseTop, depth - 0.1], undefined, 0.15);
  for (const side of [-1, 1]) {
    build.soft(palette.bedding, [side * width * 0.24, height + 0.06, -depth / 2 + 0.32], [width * 0.42, 0.14, 0.4], [0.18, 0, 0], 0.45);
  }
  const duvetDepth = depth * 0.64;
  build.soft(palette.duvet, [0, height + 0.02, depth / 2 - duvetDepth / 2 + 0.01], [width + 0.04, 0.08, duvetDepth], undefined, 0.4);
  build.soft(palette.bedding, [0, height + 0.05, depth / 2 - duvetDepth + 0.1], [width + 0.05, 0.08, 0.2], undefined, 0.4);
  for (const side of [-1, 1]) {
    const x = side * (width / 2 + 0.28);
    const z = -depth / 2 + 0.24;
    build.box(palette.oak, [x, 0.26, z], [0.44, 0.52, 0.4]);
    build.box(palette.darkTrim, [x, 0.36, z + 0.201], [0.36, 0.004, 0.004]);
    build.cylinder(palette.walnut, [x, 0.6, z], 0.1, 0.16);
    build.cylinder(palette.lampShade, [x, 0.76, z], 0.24, 0.18);
  }
}

function sofa(build, { width, depth, height }, palette) {
  const armWidth = 0.18;
  const seatTop = 0.44;
  const backDepth = 0.2;
  const legHeight = 0.08;
  legs(build, palette.walnut, { width, depth, height: legHeight, inset: 0.08, thickness: 0.04 });
  build.soft(palette.fabric, [0, legHeight + 0.16, 0], [width, 0.32, depth], undefined, 0.08);
  for (const side of [-1, 1]) {
    build.soft(palette.fabric, [side * (width / 2 - armWidth / 2), legHeight + 0.27, 0], [armWidth, 0.54, depth], undefined, 0.2);
  }
  build.soft(palette.fabric, [0, (legHeight + height) / 2 + 0.05, -depth / 2 + backDepth / 2], [width - armWidth * 2, height - legHeight - 0.1, backDepth], undefined, 0.15);

  const innerWidth = width - armWidth * 2;
  const cushionCount = innerWidth > 1.5 ? 3 : 2;
  const cushionWidth = innerWidth / cushionCount;
  const cushionDepth = depth - backDepth - 0.04;
  for (let index = 0; index < cushionCount; index += 1) {
    const x = -innerWidth / 2 + cushionWidth * (index + 0.5);
    build.soft(palette.fabric, [x, seatTop - 0.02, -depth / 2 + backDepth + cushionDepth / 2], [cushionWidth - 0.015, 0.14, cushionDepth], undefined, 0.3);
    build.soft(palette.fabric, [x, seatTop + 0.2, -depth / 2 + backDepth + 0.08], [cushionWidth - 0.02, 0.36, 0.14], [-0.2, 0, 0], 0.35);
  }
  for (const side of [-1, 1]) {
    build.soft(palette.accent, [side * (innerWidth / 2 - 0.2), seatTop + 0.17, -depth / 2 + backDepth + 0.2], [0.36, 0.34, 0.12], [-0.25, side * 0.3, side * 0.1], 0.45);
  }

  const rugDepth = 1.5;
  const rugFront = depth / 2 + 0.1;
  build.box(palette.rug, [0, 0.006, rugFront + rugDepth / 2], [Math.min(width, 2.2), 0.012, rugDepth]);
  const tableZ = rugFront + 0.65;
  const tableWidth = Math.min(1.0, width * 0.5);
  build.soft(palette.oak, [0, 0.41, tableZ], [tableWidth, 0.04, 0.5], undefined, 0.3);
  legs(build, palette.walnut, { width: tableWidth, depth: 0.5, height: 0.39, inset: 0.06, thickness: 0.035, z: tableZ });

  const plantX = width / 2 + 0.25;
  build.cylinder(palette.planter, [plantX, 0.17, -depth / 2 + 0.25], 0.28, 0.34);
  build.soft(palette.leaf, [plantX, 0.62, -depth / 2 + 0.25], [0.46, 0.6, 0.46], [0, 0.6, 0], 0.48);
}

function counter(build, { width, depth, height }, palette, { sink = true, cooktop = true } = {}) {
  const kick = 0.1;
  const topThickness = 0.04;
  const bodyHeight = height - kick - topThickness;
  const front = depth / 2 - 0.02;
  build.box(palette.darkTrim, [0, kick / 2, -0.04], [width, kick, depth - 0.08]);
  build.box(palette.cabinet, [0, kick + bodyHeight / 2, -0.01], [width, bodyHeight, depth - 0.02]);
  build.box(palette.countertop, [0, height - topThickness / 2, 0.01], [width, topThickness, depth + 0.02]);

  const doorCount = Math.max(1, Math.round(width / 0.6));
  const doorWidth = width / doorCount;
  for (let index = 1; index < doorCount; index += 1) {
    build.box(palette.darkTrim, [-width / 2 + doorWidth * index, kick + bodyHeight / 2, front], [0.006, bodyHeight - 0.02, 0.006]);
  }
  build.box(palette.darkTrim, [0, height - topThickness - 0.18, front], [width, 0.006, 0.006]);
  for (let index = 0; index < doorCount; index += 1) {
    const x = -width / 2 + doorWidth * (index + 0.5);
    build.box(palette.chrome, [x, height - topThickness - 0.1, front + 0.015], [0.16, 0.015, 0.02]);
  }

  const both = sink && cooktop;
  if (cooktop) {
    const x = both ? -width / 4 : 0;
    build.box(palette.blackGlass, [x, height + 0.004, 0], [0.6, 0.008, 0.5]);
    for (const [bx, bz, size] of [[-0.14, -0.11, 0.18], [0.14, -0.11, 0.14], [-0.14, 0.11, 0.14], [0.14, 0.11, 0.18]]) {
      build.disc(palette.darkTrim, [x + bx, height + 0.009, bz], size, 0.003);
    }
  }
  if (sink) {
    const x = both ? width / 4 : 0;
    build.box(palette.stainless, [x, height + 0.003, 0.02], [0.62, 0.006, 0.44]);
    build.box(palette.darkTrim, [x, height + 0.005, 0.03], [0.54, 0.004, 0.36]);
    build.cylinder(palette.chrome, [x, height + 0.15, -depth / 2 + 0.08], 0.035, 0.3);
    build.box(palette.chrome, [x, height + 0.29, -depth / 2 + 0.16], [0.03, 0.03, 0.18]);
  }
}

function fridge(build, { width, depth, height }, palette) {
  const split = height * 0.38;
  const front = depth / 2 - 0.01;
  build.soft(palette.stainless, [0, height / 2, 0], [width - 0.02, height, depth - 0.02], undefined, 0.04);
  build.box(palette.darkTrim, [0, split, front], [width - 0.04, 0.008, 0.01]);
  build.box(palette.chrome, [width / 2 - 0.1, split + 0.45, front + 0.025], [0.025, 0.55, 0.03]);
  build.box(palette.chrome, [0, split - 0.08, front + 0.025], [width * 0.5, 0.025, 0.03]);
}

function chair(build, palette, { x, z, yaw }) {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const at = (localX, y, localZ) => [x + localX * cos + localZ * sin, y, z - localX * sin + localZ * cos];
  build.soft(palette.oak, at(0, 0.45, 0), [0.42, 0.04, 0.42], [0, yaw, 0], 0.3);
  build.soft(palette.oak, at(0, 0.7, -0.2), [0.4, 0.3, 0.03], [0, yaw, 0], 0.3);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) build.cylinder(palette.walnut, at(sx * 0.17, 0.22, sz * 0.17), 0.03, 0.44);
  }
}

function diningTable(build, { width, depth, height }, palette) {
  build.soft(palette.oak, [0, height - 0.02, 0], [width, 0.04, depth], undefined, 0.3);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      build.box(palette.walnut, [sx * (width / 2 - 0.07), (height - 0.04) / 2, sz * (depth / 2 - 0.07)], [0.05, height - 0.04, 0.05]);
    }
  }
  const longAlongX = width >= depth;
  const span = longAlongX ? width : depth;
  const reach = (longAlongX ? depth : width) / 2 + 0.12;
  for (const offset of [-span / 4, span / 4]) {
    for (const side of [-1, 1]) {
      if (longAlongX) chair(build, palette, { x: offset, z: side * reach, yaw: side > 0 ? Math.PI : 0 });
      else chair(build, palette, { x: side * reach, z: offset, yaw: side > 0 ? -Math.PI / 2 : Math.PI / 2 });
    }
  }
}

function wardrobe(build, { width, depth, height }, palette) {
  const front = depth / 2;
  build.box(palette.painted, [0, height / 2, 0], [width - 0.02, height, depth]);
  build.box(palette.darkTrim, [0, height / 2, front], [0.006, height - 0.06, 0.006]);
  for (const side of [-1, 1]) build.box(palette.chrome, [side * 0.05, height * 0.55, front + 0.015], [0.02, 0.4, 0.025]);
}

function tub(build, { width, depth, height }, palette) {
  const wall = 0.08;
  build.box(palette.porcelain, [0, 0.05, 0], [width, 0.1, depth]);
  build.soft(palette.porcelain, [0, height / 2, -depth / 2 + wall / 2], [width, height, wall], undefined, 0.3);
  build.soft(palette.porcelain, [0, height / 2, depth / 2 - wall / 2], [width, height, wall], undefined, 0.3);
  for (const side of [-1, 1]) {
    build.soft(palette.porcelain, [side * (width / 2 - wall / 2), height / 2, 0], [wall, height, depth], undefined, 0.3);
  }
  build.box(palette.porcelain, [0, 0.12, 0], [width - wall * 2, 0.02, depth - wall * 2]);
  build.cylinder(palette.chrome, [-width / 2 + 0.05, height + 0.12, -depth / 2 + 0.05], 0.03, 0.24);
  build.box(palette.chrome, [-width / 2 + 0.13, height + 0.22, -depth / 2 + 0.05], [0.16, 0.03, 0.03]);
}

function toilet(build, { width, depth, height }, palette) {
  const tankDepth = 0.18;
  build.soft(palette.porcelain, [0, height - 0.16, -depth / 2 + tankDepth / 2], [Math.min(width, 0.44), 0.32, tankDepth], undefined, 0.2);
  build.cylinder(palette.porcelain, [0, 0.14, 0.06], 0.24, 0.28, 0.3);
  build.cylinder(palette.porcelain, [0, 0.34, 0.08], 0.38, 0.14, 0.46);
  build.cylinder(palette.porcelain, [0, 0.42, 0.08], 0.39, 0.025, 0.47);
  build.box(palette.chrome, [0.12, height - 0.02, -depth / 2 + 0.06], [0.05, 0.015, 0.02]);
}

function vanity(build, { width, depth, height }, palette) {
  const kick = 0.08;
  const front = depth / 2 - 0.01;
  build.box(palette.darkTrim, [0, kick / 2, -0.03], [width, kick, depth - 0.06]);
  build.box(palette.oak, [0, kick + (height - kick - 0.03) / 2, 0], [width, height - kick - 0.03, depth - 0.02]);
  build.box(palette.countertop, [0, height - 0.015, 0.005], [width + 0.02, 0.03, depth]);
  build.box(palette.darkTrim, [0, (height + kick) / 2, front], [0.006, height - kick - 0.08, 0.006]);
  build.disc(palette.porcelain, [0, height + 0.05, 0.03], Math.min(width, depth) * 0.75, 0.1);
  build.disc(palette.darkTrim, [0, height + 0.101, 0.03], Math.min(width, depth) * 0.6, 0.002);
  build.cylinder(palette.chrome, [0, height + 0.13, -depth / 2 + 0.07], 0.03, 0.26);
  build.box(palette.mirror, [0, 1.55, -depth / 2 + 0.01], [Math.min(width * 0.9, 0.9), 0.75, 0.02]);
}

function washerDryer(build, { width, depth, height }, palette) {
  const unitHeight = height / 2 - 0.01;
  const front = depth / 2 - 0.01;
  for (const index of [0, 1]) {
    const bottom = index * (unitHeight + 0.02);
    build.soft(palette.porcelain, [0, bottom + unitHeight / 2, 0], [width - 0.02, unitHeight, depth - 0.02], undefined, 0.05);
    build.box(palette.darkTrim, [0, bottom + unitHeight - 0.08, front], [width - 0.08, 0.08, 0.01]);
    build.disc(palette.chrome, [0, bottom + unitHeight * 0.45, front], width * 0.6, 0.02, [Math.PI / 2, 0, 0]);
    build.disc(palette.blackGlass, [0, bottom + unitHeight * 0.45, front + 0.012], width * 0.48, 0.01, [Math.PI / 2, 0, 0]);
  }
}

function genericFixture(build, { width, depth, height }, palette) {
  build.soft(palette.painted, [0, height / 2, 0], [width, height, depth], undefined, 0.1);
}

// Kind names are shared with tools/furniture.py, which models the same kinds in Blender for the bake.
const BUILDERS = [
  ['bed', /bed/i, bed],
  ['sofa', /sofa|couch/i, sofa],
  ['counter', /counter/i, counter],
  ['fridge', /fridge|refrigerator/i, fridge],
  ['diningTable', /table/i, diningTable],
  ['wardrobe', /wardrobe|closet|dresser/i, wardrobe],
  ['tub', /tub|bath/i, tub],
  ['toilet', /toilet|wc/i, toilet],
  ['vanity', /vanity|sink/i, vanity],
  ['washerDryer', /washer|dryer|laundry/i, washerDryer]
];

const builderFor = name => BUILDERS.find(([, pattern]) => pattern.test(name));

export const furnitureKind = name => builderFor(name)?.[0] ?? 'generic';

export function buildFurniture(fixture, frame, palette, options) {
  const group = new THREE.Group();
  group.name = fixture.name;
  const build = createBuilder(group);
  const size = { width: frame.width, depth: frame.depth, height: fixture.h };
  const builder = builderFor(fixture.name)?.[2] ?? genericFixture;
  builder(build, size, palette, options);
  return group;
}
