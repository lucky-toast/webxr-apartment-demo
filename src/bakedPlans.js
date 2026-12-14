import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { planSignature } from './plans.js';

// Written by `npm run bake` (tools/bake.mjs): Blender's copy of the plan geometry with lightmap UVs,
// a Cycles-baked lightmap, and metadata tying both to the plan they were baked from.
export const BAKED_DIRECTORY = 'baked';
// Tileable surface textures shared by every baked plan (tools/textures.py), listed in textures.json.
export const TEXTURE_DIRECTORY = `${BAKED_DIRECTORY}/textures`;

// The baked models are Draco-compressed; the decoder comes from the same three.js release the import map loads.
const DRACO_DECODER_PATH = 'https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/libs/draco/gltf/';

const loads = new Map();
let gltfLoader = null;
let surfaceLoad = null;

function modelLoader() {
  if (!gltfLoader) {
    const draco = new DRACOLoader().setDecoderPath(DRACO_DECODER_PATH);
    gltfLoader = new GLTFLoader().setDRACOLoader(draco);
  }
  return gltfLoader;
}

async function fetchSurfaces() {
  const response = await fetch(`${TEXTURE_DIRECTORY}/textures.json`);
  if (!response.ok) return new Map();
  const index = await response.json();
  const loader = new THREE.TextureLoader();
  const load = async (name, colorSpace) => {
    const texture = await loader.loadAsync(`${TEXTURE_DIRECTORY}/${name}.webp`);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = colorSpace;
    texture.anisotropy = 8;
    texture.userData.shared = true;
    return texture;
  };
  const entries = await Promise.all(Object.entries(index).map(async ([set, { roughness }]) => {
    const [map, normalMap, roughnessMap] = await Promise.all([
      load(`${set}-color`, THREE.SRGBColorSpace),
      load(`${set}-normal`, THREE.NoColorSpace),
      roughness ? load(`${set}-roughness`, THREE.NoColorSpace) : null
    ]);
    return [set, { map, normalMap, roughnessMap }];
  }));
  return new Map(entries);
}

// Surface textures by set name. Shared by every plan; missing textures leave the materials plain.
function loadSurfaces() {
  surfaceLoad ??= fetchSurfaces().catch(error => {
    console.warn(`Could not load surface textures: ${error.message}`);
    return new Map();
  });
  return surfaceLoad;
}

async function fetchBakedPlan(plan) {
  const response = await fetch(`${BAKED_DIRECTORY}/${plan.id}.json`);
  if (!response.ok) return null;
  const meta = await response.json();
  if (meta.signature !== planSignature(plan)) {
    console.warn(`Baked lighting for "${plan.id}" is out of date: run npm run bake. Using real-time lighting.`);
    return null;
  }
  const [gltf, lightMap, surfaces] = await Promise.all([
    modelLoader().loadAsync(`${BAKED_DIRECTORY}/${meta.model}`),
    new THREE.TextureLoader().loadAsync(`${BAKED_DIRECTORY}/${meta.lightMap}`),
    loadSurfaces()
  ]);
  lightMap.flipY = false;
  lightMap.channel = 1;
  lightMap.colorSpace = THREE.SRGBColorSpace;
  lightMap.anisotropy = 4;
  return { scene: gltf.scene, lightMap, intensity: meta.lightMapIntensity, surfaces };
}

// Resolves to the baked assets, or null when the plan has no current bake (the caller then lights it in real time).
export function loadBakedPlan(plan) {
  if (!loads.has(plan.id)) {
    loads.set(
      plan.id,
      fetchBakedPlan(plan).catch(error => {
        console.warn(`Could not load baked lighting for "${plan.id}": ${error.message}`);
        return null;
      })
    );
  }
  return loads.get(plan.id);
}
