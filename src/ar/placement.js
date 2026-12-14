import * as THREE from 'three';

export function createPlacement({ scene, plans, referenceSpace, initialPlanId }) {
  const reticle = new THREE.Mesh(
    new THREE.RingGeometry(0.035, 0.05, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  reticle.visible = false;
  scene.add(reticle);

  const armedPlan = plans.find(plan => plan.id === initialPlanId) ?? plans[0];
  let status = 'searching';

  return {
    get status() {
      return status;
    },
    get armedPlan() {
      return armedPlan;
    },
    update(_frame, { hitResult, canPlace }) {
      const pose = hitResult?.getPose(referenceSpace);
      reticle.visible = Boolean(pose);
      if (pose) reticle.position.set(pose.transform.position.x, pose.transform.position.y + 0.001, pose.transform.position.z);
      status = pose && canPlace ? 'ready' : 'searching';
    },
    handleSelect() {},
    dispose() {
      scene.remove(reticle);
      reticle.geometry.dispose();
      reticle.material.dispose();
    }
  };
}
