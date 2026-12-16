import * as THREE from 'three';

// Experimental: hides the plans behind anything real that is closer to the phone (a hand, a mug, the
// table's edge), using the depth the phone measures for each point of the camera view (WebXR depth
// sensing, ARCore Depth on Android). Before the scene draws, a full-screen pass writes those real
// distances into the depth buffer, so plan pixels farther away than the real world are not drawn.

export const OCCLUSION_QUERY = 'occlusion';
// Real surfaces are pushed back by this much, so the table a plan stands on does not cut into its floor.
const SURFACE_BIAS = 0.03;
// A missed depth frame keeps using the last one for this long instead of flickering.
const STALE_DEPTH_MS = 200;

export function depthOcclusionRequest() {
  const value = new URLSearchParams(location.search).get(OCCLUSION_QUERY);
  return value === 'depth' || value === 'depth-debug' ? { debug: value === 'depth-debug' } : null;
}

// What to add to requestSession. Only 'cpu-optimized' is asked for: three.js handles 'gpu-optimized'
// itself in a way that only fits Meta Quest's depth format.
export const DEPTH_SESSION_OPTIONS = {
  depthSensing: { usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'] }
};

export function depthSupportProblem(session) {
  if (!session.enabledFeatures?.includes('depth-sensing')) return 'Depth: not available on this phone';
  if (session.depthUsage !== 'cpu-optimized') return 'Depth: unsupported format';
  if (!['luminance-alpha', 'float32'].includes(session.depthDataFormat)) return 'Depth: unsupported format';
  return null;
}

const vertexShader = 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }';

const fragmentShader = `
  uniform sampler2D depthImage;
  uniform bool packedDepth;
  uniform float rawToMeters;
  uniform mat4 viewToDepthImage;
  uniform vec4 viewport;
  uniform float projectionZ;
  uniform float projectionW;
  uniform float surfaceBias;
  uniform bool debug;

  vec3 debugColor(float meters) {
    float t = clamp((meters - 0.2) / 1.8, 0.0, 1.0);
    return mix(vec3(1.0, 0.25, 0.1), vec3(0.1, 0.4, 1.0), t);
  }

  void main() {
    vec2 view = (gl_FragCoord.xy - viewport.xy) / viewport.zw;
    view.y = 1.0 - view.y;
    vec2 uv = (viewToDepthImage * vec4(view, 0.0, 1.0)).xy;
    vec4 texel = texture2D(depthImage, uv);
    float raw = packedDepth ? dot(texel.rg, vec2(255.0, 65280.0)) : texel.r;
    float meters = raw * rawToMeters;
    if (meters <= 0.0 || uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      gl_FragDepth = 1.0;
      gl_FragColor = vec4(0.0);
      return;
    }
    float z = meters + surfaceBias;
    float ndc = (projectionZ * -z + projectionW) / z;
    gl_FragDepth = clamp(ndc * 0.5 + 0.5, 0.0, 1.0);
    gl_FragColor = debug ? vec4(debugColor(meters), 0.4) : vec4(0.0);
  }
`;

export function createDepthOcclusion({ scene, format, debug = false }) {
  const packed = format === 'luminance-alpha';
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      depthImage: { value: null },
      packedDepth: { value: packed },
      rawToMeters: { value: 0.001 },
      viewToDepthImage: { value: new THREE.Matrix4() },
      viewport: { value: new THREE.Vector4(0, 0, 1, 1) },
      projectionZ: { value: -1 },
      projectionW: { value: -0.2 },
      surfaceBias: { value: SURFACE_BIAS },
      debug: { value: debug }
    },
    // WebGL writes depth only while the depth test is on: always pass it instead of switching it off.
    depthTest: true,
    depthFunc: THREE.AlwaysDepth,
    depthWrite: true,
    colorWrite: debug,
    // Custom blending applies even to an opaque material, which must stay opaque to draw before the scene.
    blending: debug ? THREE.CustomBlending : THREE.NoBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  quad.renderOrder = -10;
  quad.visible = false;
  scene.add(quad);

  let texture = null;
  let lastDepthAt = -Infinity;
  let framesWithDepth = 0;

  function upload(depth) {
    const { width, height, data } = depth;
    if (texture?.image.width !== width || texture?.image.height !== height) {
      texture?.dispose();
      texture = packed
        ? new THREE.DataTexture(new Uint8Array(width * height * 2), width, height, THREE.RGFormat, THREE.UnsignedByteType)
        : new THREE.DataTexture(new Float32Array(width * height), width, height, THREE.RedFormat, THREE.FloatType);
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.unpackAlignment = 1;
      material.uniforms.depthImage.value = texture;
    }
    // The depth data is only valid during this frame: copy it.
    texture.image.data.set(packed ? new Uint8Array(data, 0, width * height * 2) : new Float32Array(data, 0, width * height));
    texture.needsUpdate = true;
  }

  return {
    get framesWithDepth() {
      return framesWithDepth;
    },

    // Call each XR frame before rendering, with the view and its viewport ({ x, y, width, height }).
    update(time, frame, view, viewport) {
      let depth = null;
      try {
        depth = view ? frame.getDepthInformation(view) : null;
      } catch {
        depth = null;
      }
      if (depth) {
        upload(depth);
        const uniforms = material.uniforms;
        uniforms.rawToMeters.value = depth.rawValueToMeters;
        uniforms.viewToDepthImage.value.fromArray(depth.normDepthBufferFromNormView.matrix);
        uniforms.viewport.value.set(viewport.x, viewport.y, viewport.width, viewport.height);
        uniforms.projectionZ.value = view.projectionMatrix[10];
        uniforms.projectionW.value = view.projectionMatrix[14];
        lastDepthAt = time;
        framesWithDepth += 1;
      }
      quad.visible = Boolean(texture) && time - lastDepthAt < STALE_DEPTH_MS;
    },

    dispose() {
      scene.remove(quad);
      quad.geometry.dispose();
      material.dispose();
      texture?.dispose();
    }
  };
}
