import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const ENVIRONMENT_INTENSITY = 0.55;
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

export function addLighting(scene, renderer) {
  scene.environment = environmentFor(renderer);
  scene.environmentIntensity = ENVIRONMENT_INTENSITY;
  scene.add(new THREE.HemisphereLight(0xfffaf0, 0xb4bec8, 1.4));
  const sun = new THREE.DirectionalLight(0xfff4e5, 1.3);
  sun.position.set(1.5, 4, 2);
  scene.add(sun);
}
