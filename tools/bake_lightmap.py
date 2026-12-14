"""Blender side of `npm run bake` (see tools/bake.mjs).

Run as: blender --background --factory-startup --python tools/bake_lightmap.py -- job.json

Imports the room shell as OBJ, models the furniture (tools/furniture.py), lays out texture UVs in tiles of each
material's surface texture (src/materials.js), unwraps a second "Lightmap" UV set, path-traces sun + sky light with Cycles
into that UV set (direct and bounced light, without surface color), and exports the geometry as GLB
plus the lightmap as WebP. Glass stays out of the bake so light reaches the rooms through the windows.
"""

import json
import math
import os
import random
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from furniture import build_furniture  # noqa: E402

SUN_STRENGTH = 3.2
SUN_COLOR = (1.0, 0.95, 0.88)
SUN_ANGLE_DEGREES = 3.0
SKY_COLOR = (0.82, 0.87, 0.95)
GROUND_COLOR = (0.22, 0.2, 0.18)
SKY_STRENGTH = 1.1
# Floor slabs are 6 cm thick (FLOOR_THICKNESS in src/planMesh.js); faces facing down at or below their top rest on something.
RESTING_HEIGHT = 0.061
# Pixel values above this percentile clip; the rest of the range goes to the 8-bit image.
EXPOSURE_PERCENTILE = 99.7
UV_MARGIN_PIXELS = 6
# The first UV set: three.js reads it for the surface textures (and the floors' own UVs from the site arrive in it).
TEXTURE_UVS = "UVMap"
BAKE_MARGIN_PIXELS = 8


def load_job():
    return json.load(open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8"))


def use_gpu(scene):
    preferences = bpy.context.preferences.addons["cycles"].preferences
    for device_type in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
        try:
            preferences.compute_device_type = device_type
        except TypeError:
            continue
        preferences.get_devices()
        gpus = [device for device in preferences.devices if device.type == device_type]
        if gpus:
            for device in preferences.devices:
                device.use = device.type == device_type
            scene.cycles.device = "GPU"
            print(f"Baking on {device_type}: {', '.join(device.name for device in gpus)}")
            return
    print("No GPU found: baking on the CPU")


def principled(material):
    material.use_nodes = True
    nodes = material.node_tree.nodes
    return next((node for node in nodes if node.type == "BSDF_PRINCIPLED"), None) or nodes.new("ShaderNodeBsdfPrincipled")


def setup_material(material, spec):
    bsdf = principled(material)
    bsdf.inputs["Base Color"].default_value = (*spec["color"], 1.0)
    bsdf.inputs["Roughness"].default_value = spec["roughness"]
    # Metals still get a lightmap value: the site uses it for whatever diffuse share they have.
    bsdf.inputs["Metallic"].default_value = 0.0


def setup_materials(specs):
    for material in bpy.data.materials:
        if material.name in specs:
            setup_material(material, specs[material.name])


def material_lookup(specs):
    """Palette materials by name, made on first use for the ones the room shell does not use."""
    def material_for(name):
        material = bpy.data.materials.get(name)
        if material is None:
            material = bpy.data.materials.new(name)
            setup_material(material, specs[name])
        return material
    return material_for


def is_glass(obj, specs):
    return any(specs.get(slot.material.name, {}).get("glass") for slot in obj.material_slots if slot.material)


def texture_uvs(obj, specs, world, seed):
    """Box-projects the first UV set in tiles of the material's surface texture.

    Room shell (world=True): world axes, with the texture's v running up walls and doors. Furniture parts
    (world=False): the part's own axes, with v along its longest side so wood grain runs the length of each
    board. Each part gets its own offset into the tile so matching boards do not show matching grain.
    """
    mesh = obj.data
    layer = mesh.uv_layers.get(TEXTURE_UVS) or mesh.uv_layers.new(name=TEXTURE_UVS)
    surface = specs.get(obj.material_slots[0].material.name, {}).get("surface") if obj.material_slots else None
    if not surface:
        return
    tile = surface["tile"]
    if "uv_size" in obj:
        width, depth = obj["uv_size"]
        for loop_uv in layer.data:
            loop_uv.uv = (loop_uv.uv[0] * width / tile, loop_uv.uv[1] * depth / tile)
        return

    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv = bm.loops.layers.uv[TEXTURE_UVS]
    if world:
        to_space = obj.matrix_world
        priority = (0, 1, 2)
    else:
        to_space = Matrix.Identity(4)
        priority = tuple(max(v.co[i] for v in bm.verts) - min(v.co[i] for v in bm.verts) for i in range(3))
    rotation = to_space.to_3x3()
    shift = random.Random(seed)
    offset = (shift.random(), shift.random())
    for face in bm.faces:
        normal = rotation @ face.normal
        axis = max(range(3), key=lambda i: abs(normal[i]))
        across, along = [i for i in range(3) if i != axis]
        if priority[across] > priority[along]:
            across, along = along, across
        for loop in face.loops:
            point = to_space @ loop.vert.co
            loop[uv].uv = (point[across] / tile + offset[0], point[along] / tile + offset[1])
    bm.to_mesh(mesh)
    bm.free()


def select_only(objects):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]


def unwrap_lightmap(obj, resolution):
    mesh = obj.data
    lightmap = mesh.uv_layers.new(name="Lightmap")
    mesh.uv_layers.active = lightmap
    select_only([obj])
    bpy.context.scene.tool_settings.use_uv_select_sync = True
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=UV_MARGIN_PIXELS / resolution)
    bpy.ops.object.mode_set(mode="OBJECT")
    return lightmap


def remove_resting_faces(obj):
    """Deletes downward faces at floor level (slab, wall, and furniture bottoms): never seen, so not worth lightmap space."""
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    # The OBJ importer keeps three.js' y-up data and rotates the object, so test in world space.
    to_world = obj.matrix_world
    rotation = to_world.to_3x3()
    resting = [
        face for face in bm.faces
        if (rotation @ face.normal).normalized().z < -0.99 and (to_world @ face.calc_center_median()).z < RESTING_HEIGHT
    ]
    bmesh.ops.delete(bm, geom=resting, context="FACES")
    bm.to_mesh(mesh)
    bm.free()
    print(f"Removed {len(resting)} resting faces")


def setup_world(scene, sun_direction):
    world = bpy.data.worlds.new("Sky")
    world.use_nodes = True
    tree = world.node_tree
    # Sky above the horizon, a darker ground below it.
    direction = tree.nodes.new("ShaderNodeTexCoord")
    split = tree.nodes.new("ShaderNodeSeparateXYZ")
    ramp = tree.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.45
    ramp.color_ramp.elements[0].color = (*GROUND_COLOR, 1.0)
    ramp.color_ramp.elements[1].position = 0.6
    ramp.color_ramp.elements[1].color = (*SKY_COLOR, 1.0)
    remap = tree.nodes.new("ShaderNodeMapRange")
    remap.inputs["From Min"].default_value = -1.0
    remap.inputs["From Max"].default_value = 1.0
    background = tree.nodes["Background"]
    tree.links.new(direction.outputs["Generated"], split.inputs["Vector"])
    tree.links.new(split.outputs["Z"], remap.inputs["Value"])
    tree.links.new(remap.outputs["Result"], ramp.inputs["Fac"])
    tree.links.new(ramp.outputs["Color"], background.inputs["Color"])
    background.inputs["Strength"].default_value = SKY_STRENGTH
    scene.world = world

    sun = bpy.data.lights.new("Sun", type="SUN")
    sun.energy = SUN_STRENGTH
    sun.color = SUN_COLOR
    sun.angle = math.radians(SUN_ANGLE_DEGREES)
    sun_object = bpy.data.objects.new("Sun", sun)
    x, y, z = sun_direction
    # three.js is y-up; Blender is z-up with three's +z pointing to Blender's -y.
    toward_sun = Vector((x, -z, y)).normalized()
    sun_object.rotation_euler = toward_sun.to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(sun_object)


def bake(scene, obj, lightmap, resolution, samples):
    image = bpy.data.images.new("Lightmap", resolution, resolution, alpha=False, float_buffer=True)
    for slot in obj.material_slots:
        tree = slot.material.node_tree
        target = tree.nodes.new("ShaderNodeTexImage")
        target.image = image
        tree.nodes.active = target
    lightmap.active_render = True

    scene.render.engine = "CYCLES"
    use_gpu(scene)
    scene.cycles.samples = samples
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 6
    scene.render.bake.margin = BAKE_MARGIN_PIXELS
    scene.render.bake.margin_type = "EXTEND"
    select_only([obj])
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, use_clear=True, margin=BAKE_MARGIN_PIXELS)

    for slot in obj.material_slots:
        tree = slot.material.node_tree
        for node in [node for node in tree.nodes if node.type == "TEX_IMAGE"]:
            tree.nodes.remove(node)
    obj.data.uv_layers[0].active_render = True
    obj.data.uv_layers.active = obj.data.uv_layers[0]
    return image


def save_lightmap(image, resolution, path):
    """Scales the baked light into 0..1, encodes it as sRGB, and writes it; returns the scale to undo."""
    pixels = np.empty(resolution * resolution * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    light = pixels.reshape(-1, 4)[:, :3]
    brightest = light.max(axis=1)
    scale = float(np.percentile(brightest[brightest > 1e-4], EXPOSURE_PERCENTILE))
    linear = np.clip(light / scale, 0.0, 1.0)
    encoded = np.where(linear <= 0.0031308, linear * 12.92, 1.055 * np.power(linear, 1 / 2.4) - 0.055)

    output = bpy.data.images.new("LightmapOut", resolution, resolution, alpha=False)
    rgba = np.concatenate([encoded, np.ones((encoded.shape[0], 1), dtype=np.float32)], axis=1)
    output.pixels.foreach_set(rgba.astype(np.float32).ravel())
    output.file_format = "WEBP"
    output.save(filepath=path, quality=90)
    print(f"Lightmap scale {scale:.4f}, mean encoded {float(encoded.mean()):.4f}")
    return scale


def export_model(objects, path):
    select_only(objects)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="NONE",
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        # Draco shrinks the furniture-heavy meshes several times over; the site decodes it with three's DRACOLoader.
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=7,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
    )


def main():
    job = load_job()
    # Some Blender launchers (the Microsoft Store one) drop console output, so keep a log beside the job.
    sys.stdout = open(job["log"], "w", encoding="utf-8", buffering=1)
    specs = job["materials"]
    resolution = job["resolution"]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    bpy.ops.wm.obj_import(filepath=job["obj"], forward_axis="NEGATIVE_Z", up_axis="Y")
    imported = [obj for obj in scene.objects if obj.type == "MESH"]
    setup_materials(specs)
    glass = [obj for obj in imported if is_glass(obj, specs)]
    opaque = [obj for obj in imported if obj not in glass]
    for obj in glass:
        obj.hide_render = True

    for obj in opaque:
        texture_uvs(obj, specs, world=True, seed=0)

    material_for = material_lookup(specs)
    for fixture in job["furniture"]:
        parts = build_furniture(fixture, material_for)
        for index, part in enumerate(parts):
            texture_uvs(part, specs, world=False, seed=f"{fixture['name']}-{index}")
        opaque.extend(parts)
        print(f"Modeled {fixture['name']} ({fixture['kind']})")

    select_only(opaque)
    bpy.ops.object.join()
    plan = bpy.context.view_layer.objects.active
    plan.name = "Plan"
    remove_resting_faces(plan)

    lightmap = unwrap_lightmap(plan, resolution)
    setup_world(scene, job["sunDirection"])
    image = bake(scene, plan, lightmap, resolution, job["samples"])
    scale = save_lightmap(image, resolution, job["lightMap"])
    export_model([plan, *glass], job["model"])

    # The site multiplies the lightmap by this; three.js divides diffuse light by pi where Cycles' bake does not.
    result = {"lightMapIntensity": scale * math.pi, "blenderVersion": bpy.app.version_string}
    json.dump(result, open(job["result"], "w", encoding="utf-8"))


main()
