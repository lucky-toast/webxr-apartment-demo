// Bakes global illumination for each floor plan with Blender Cycles.
//
//   npm run bake                       every plan
//   npm run bake -- studio             one plan
//   npm run bake -- --samples 256      quicker, noisier draft
//
// Builds the plan geometry with the site's own code (src/planMesh.js), hands it to Blender as OBJ,
// and writes baked/<id>.glb (geometry with texture and lightmap UVs), baked/<id>-lightmap.webp, and baked/<id>.json.
// It also regenerates the shared surface textures in baked/textures/ (tools/textures.py).
// Set BLENDER to Blender's executable if `blender` is not on your PATH.
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Canvas textures are irrelevant to the bake (materials go over as flat colors), so stub the DOM they draw into.
const noopContext = new Proxy({}, { get: () => () => {}, set: () => true });
globalThis.document ??= { createElement: () => ({ getContext: () => noopContext }) };

const { PLAN_URLS, planSignature, validatePlan, withArea } = await import('../src/plans.js');
const { buildBakeSource } = await import('../src/planMesh.js');
const { SUN_DIRECTION } = await import('../src/lighting.js');
const { BAKED_DIRECTORY, TEXTURE_DIRECTORY } = await import('../src/bakedPlans.js');
const THREE = await import('three');
const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js');
const { mergeVertices } = await import('three/addons/utils/BufferGeometryUtils.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDirectory = path.join(root, '.bake-cache');
const outputDirectory = path.join(root, BAKED_DIRECTORY);
const bakeScript = path.join(root, 'tools', 'bake_lightmap.py');
const textureScript = path.join(root, 'tools', 'textures.py');

function parseArguments(argv) {
  const options = { planIds: [], resolution: 2048, samples: 1024, blender: process.env.BLENDER || 'blender' };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--resolution') options.resolution = Number(argv[++index]);
    else if (argument === '--samples') options.samples = Number(argv[++index]);
    else if (argument === '--blender') options.blender = argv[++index];
    else options.planIds.push(argument);
  }
  return options;
}

async function readPlans() {
  return Promise.all(PLAN_URLS.map(async url => withArea(validatePlan(JSON.parse(await readFile(path.join(root, url), 'utf8'))))));
}

function exportSource(plan) {
  const { meshes, furniture, materials: { byName } } = buildBakeSource(plan);
  const group = new THREE.Group();
  for (const mesh of meshes) {
    if (mesh.material.userData.role === 'shadow') continue;
    // Weld shared corners so Blender unwraps whole faces as islands, not loose triangles.
    mesh.geometry = mergeVertices(mesh.geometry, 1e-5);
    mesh.name = mesh.material.name;
    group.add(mesh);
  }
  const materials = {};
  for (const [name, material] of byName) {
    materials[name] = {
      color: material.userData.bakeColor.toArray(),
      roughness: material.roughness,
      metalness: material.metalness,
      glass: material.userData.role === 'glass',
      surface: material.userData.surface
    };
  }
  return { obj: new OBJExporter().parse(group), furniture, materials };
}

function runBlender(blender, script, argument) {
  const result = spawnSync(blender, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', argument], { stdio: 'inherit' });
  if (result.error) throw new Error(`Could not run Blender (${blender}): ${result.error.message}. Set BLENDER to its executable.`);
  if (result.status !== 0) throw new Error(`Blender exited with status ${result.status}`);
}

async function bakePlan(plan, options) {
  const work = path.join(cacheDirectory, plan.id);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const { obj, furniture, materials } = exportSource(plan);
  const job = {
    obj: path.join(work, `${plan.id}.obj`),
    furniture,
    materials,
    sunDirection: SUN_DIRECTION,
    resolution: options.resolution,
    samples: options.samples,
    model: path.join(outputDirectory, `${plan.id}.glb`),
    lightMap: path.join(outputDirectory, `${plan.id}-lightmap.webp`),
    result: path.join(work, 'result.json'),
    log: path.join(work, 'blender.log')
  };
  await writeFile(job.obj, obj);
  const jobPath = path.join(work, 'job.json');
  await writeFile(jobPath, JSON.stringify(job, null, 2));

  const started = Date.now();
  try {
    runBlender(options.blender, bakeScript, jobPath);
  } catch (error) {
    throw new Error(`${error.message}. Blender's log: ${job.log}`);
  }
  const result = JSON.parse(await readFile(job.result, 'utf8'));
  const meta = {
    signature: planSignature(plan),
    model: path.basename(job.model),
    lightMap: path.basename(job.lightMap),
    lightMapIntensity: result.lightMapIntensity,
    resolution: options.resolution,
    samples: options.samples,
    blender: result.blenderVersion
  };
  await writeFile(path.join(outputDirectory, `${plan.id}.json`), `${JSON.stringify(meta, null, 2)}\n`);
  console.log(`Baked ${plan.id} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

const options = parseArguments(process.argv.slice(2));
const plans = (await readPlans()).filter(plan => options.planIds.length === 0 || options.planIds.includes(plan.id));
if (plans.length === 0) throw new Error(`No plans match ${options.planIds.join(', ')}`);
await mkdir(outputDirectory, { recursive: true });
runBlender(options.blender, textureScript, path.join(root, TEXTURE_DIRECTORY));
for (const plan of plans) await bakePlan(plan, options);
