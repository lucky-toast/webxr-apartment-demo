import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const ENVIRONMENT_INTENSITY = 0.55;
const BAKED_ENVIRONMENT_INTENSITY = 0.8;
const EXPOSURE = 1.0;
// Shared with tools/bake_lightmap.py, which converts it to Blender's z-up axes for the baked sun.
export const SUN_DIRECTION = [1.5, 4, 2];
const environmentByRenderer = new WeakMap();

function environmentFor(renderer) {
  if (!environmentByRenderer.has(renderer)) {
    const generator = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    environmentByRenderer.set(renderer, generator.fromScene(room, 0.04).texture);
    room.dispose();
    generator.dispose();
  }
  return environmentByRenderer.get(renderer);
}

export function configureRenderer(renderer) {
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
}

// With baked plans the lightmap carries all diffuse light (sun, sky, bounce, contact shadows);
// the environment map only adds reflections. Without a bake, a hemisphere and sun light stand in.
export function addLighting(scene, renderer, { baked = false } = {}) {
  scene.environment = environmentFor(renderer);
  scene.environmentIntensity = baked ? BAKED_ENVIRONMENT_INTENSITY : ENVIRONMENT_INTENSITY;
  if (baked) return;
  scene.add(new THREE.HemisphereLight(0xfffaf0, 0xb4bec8, 1.4));
  const sun = new THREE.DirectionalLight(0xfff4e5, 1.3);
  sun.position.set(...SUN_DIRECTION);
  scene.add(sun);
}
