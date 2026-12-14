"""Furniture models for the light bake, built in Blender to each fixture's size.

tools/bake_lightmap.py calls build_furniture() once per fixture that src/planMesh.js lists. Kinds match
furnitureKind() in src/furniture.js, which keeps simpler stand-ins for plans that have no bake.

Each model is built in its own frame: meters, z up, x along the wall it backs onto, the back at +y and the
front at -y, the floor at z = 0. Parts use the site's palette material names (src/materials.js) so the site
can swap its own materials back in.
"""

import math
from contextlib import contextmanager

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


class Workshop:
    """Makes the parts of one model as separate objects; finish() places, applies modifiers, and returns them."""

    def __init__(self, material_for):
        self.material_for = material_for
        self.parts = []
        self.cutters = []
        self.frames = [Matrix.Identity(4)]

    @contextmanager
    def frame(self, location=(0, 0, 0), yaw=0.0):
        """Builds a sub-assembly (a chair, a lamp) in its own frame."""
        self.frames.append(self.frames[-1] @ Matrix.LocRotScale(Vector(location), Euler((0, 0, yaw)), None))
        try:
            yield
        finally:
            self.frames.pop()

    def _place(self, obj, location, rotation):
        bpy.context.scene.collection.objects.link(obj)
        obj.matrix_world = self.frames[-1] @ Matrix.LocRotScale(Vector(location), Euler(rotation), None)
        self.parts.append(obj)
        return obj

    def _mesh(self, name, bm, material, location, rotation, smooth=True):
        mesh = bpy.data.meshes.new(name)
        bm.normal_update()
        bm.to_mesh(mesh)
        bm.free()
        mesh.materials.append(self.material_for(material))
        if smooth:
            mesh.shade_smooth()
        else:
            mesh.shade_flat()
        return self._place(bpy.data.objects.new(name, mesh), location, rotation)

    @staticmethod
    def bevel(obj, width, segments=3, angle=40):
        modifier = obj.modifiers.new("Bevel", "BEVEL")
        modifier.width = width
        modifier.segments = segments
        modifier.limit_method = "ANGLE"
        modifier.angle_limit = math.radians(angle)
        modifier.harden_normals = True
        return obj

    # Primitives. `location` is the center unless a docstring says otherwise.

    def box(self, material, size, location, rotation=(0, 0, 0), bevel=0.004, segments=2):
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
        obj = self._mesh("box", bm, material, location, rotation)
        if bevel > 0:
            self.bevel(obj, min(bevel, min(size) * 0.45), segments)
        return obj

    def soft(self, material, size, location, rotation=(0, 0, 0), radius=0.03, bulge=(0, 0, 0), cuts=10, round_steps=3):
        """A rounded box with even curvature, optionally puffed out on each axis like a cushion.

        Each edge of a subdivided cube keeps `round_steps` segments at both ends for the rounding and spreads
        the rest over the flat part, so long and short boxes get equally smooth edges."""
        half = [s / 2 for s in size]
        radius = min(radius, *(h * 0.98 for h in half))
        inner = [h - radius for h in half]
        segments = cuts + 1
        steps = min(round_steps, (segments - 1) // 2)
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=2.0)
        bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=cuts, use_grid_fill=True)
        for vert in bm.verts:
            p = []
            for axis in range(3):
                index = round((vert.co[axis] + 1) / 2 * segments)
                if index < steps:
                    p.append(-(inner[axis] + (steps - index) / steps * radius))
                elif index > segments - steps:
                    p.append(inner[axis] + (index - (segments - steps)) / steps * radius)
                else:
                    p.append(-inner[axis] + (index - steps) / (segments - 2 * steps) * 2 * inner[axis])
            p = Vector(p)
            core = Vector([max(-inner[a], min(inner[a], p[a])) for a in range(3)])
            offset = p - core
            if offset.length > 1e-9:
                p = core + offset.normalized() * radius
            u = [p[a] / half[a] for a in range(3)]
            for axis in range(3):
                if bulge[axis]:
                    others = [max(0.0, 1 - u[o] ** 2) for o in range(3) if o != axis]
                    p[axis] += math.copysign(bulge[axis] * half[axis] * others[0] * others[1], p[axis])
            vert.co = p
        return self._mesh("soft", bm, material, location, rotation)

    def pillow(self, material, size, location, rotation=(0, 0, 0), steps=18, pinch=0.08):
        """A stuffed pillow: two puffed panels sewn at a seam, with concave sides and pointed corners."""
        width, depth, thickness = size
        bm = bmesh.new()
        top = {}
        bottom = {}
        for i in range(steps + 1):
            for j in range(steps + 1):
                u = -1 + 2 * i / steps
                v = -1 + 2 * j / steps
                x = u * width / 2 * (1 - pinch * (1 - v * v))
                y = v * depth / 2 * (1 - pinch * (1 - u * u))
                fill = max(0.0, (1 - u * u) * (1 - v * v)) ** 0.55
                edge = i in (0, steps) or j in (0, steps)
                top[i, j] = bm.verts.new((x, y, thickness / 2 * fill))
                bottom[i, j] = top[i, j] if edge else bm.verts.new((x, y, -thickness / 2 * fill))
        for i in range(steps):
            for j in range(steps):
                bm.faces.new((top[i, j], top[i + 1, j], top[i + 1, j + 1], top[i, j + 1]))
                bm.faces.new((bottom[i, j + 1], bottom[i + 1, j + 1], bottom[i + 1, j], bottom[i, j]))
        return self._mesh("pillow", bm, material, location, rotation)

    def lathe(self, material, profile, location, rotation=(0, 0, 0), segments=32, scale=(1, 1), closed=False, smooth=True):
        """Spins (radius, height) points around z. Going up the outside and down the inside keeps normals outward."""
        bm = bmesh.new()
        rings = []
        for radius, height in profile:
            if radius < 1e-6:
                rings.append([bm.verts.new((0, 0, height))])
                continue
            rings.append([
                bm.verts.new((radius * scale[0] * math.cos(a), radius * scale[1] * math.sin(a), height))
                for a in (2 * math.pi * k / segments for k in range(segments))
            ])
        pairs = list(zip(rings, rings[1:]))
        if closed:
            pairs.append((rings[-1], rings[0]))
        for lower, upper in pairs:
            for k in range(segments):
                k2 = (k + 1) % segments
                if len(lower) == 1 and len(upper) == 1:
                    continue
                if len(lower) == 1:
                    bm.faces.new((lower[0], upper[k2], upper[k]))
                elif len(upper) == 1:
                    bm.faces.new((lower[k], lower[k2], upper[0]))
                else:
                    bm.faces.new((lower[k], lower[k2], upper[k2], upper[k]))
        return self._mesh("lathe", bm, material, location, rotation, smooth)

    def cone(self, material, bottom_radius, top_radius, height, location, rotation=(0, 0, 0), segments=20, bevel=0.002, scale=(1, 1)):
        """A tapered cylinder standing on `location`."""
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=segments, radius1=bottom_radius, radius2=top_radius, depth=height)
        bmesh.ops.translate(bm, vec=(0, 0, height / 2), verts=bm.verts)
        bmesh.ops.scale(bm, vec=(scale[0], scale[1], 1), verts=bm.verts)
        obj = self._mesh("cone", bm, material, location, rotation)
        if bevel > 0:
            self.bevel(obj, min(bevel, bottom_radius * 0.4, top_radius * 0.4 if top_radius else bevel), 2)
        return obj

    def tube(self, material, points, radius, resolution=3):
        """A round rod through `points` (in the current frame), capped at both ends."""
        curve = bpy.data.curves.new("tube", "CURVE")
        curve.dimensions = "3D"
        curve.bevel_depth = radius
        curve.bevel_resolution = resolution
        curve.use_fill_caps = True
        spline = curve.splines.new("POLY")
        spline.points.add(len(points) - 1)
        for point, co in zip(spline.points, points):
            point.co = (*co, 1.0)
        spline.use_smooth = True
        curve.materials.append(self.material_for(material))
        return self._place(bpy.data.objects.new("tube", curve), (0, 0, 0), (0, 0, 0))

    def sheet(self, material, size, location, rotation=(0, 0, 0), segments=(40, 30)):
        """A flat grid, for cloth to drape or a board to bend. Its 0..1 UVs follow the cloth through any folds."""
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=segments[0], y_segments=segments[1], size=1.0, calc_uvs=True)
        xs = [v.co.x for v in bm.verts]
        ys = [v.co.y for v in bm.verts]
        span_x, span_y = max(xs) - min(xs), max(ys) - min(ys)
        bmesh.ops.scale(bm, vec=(size[0] / span_x, size[1] / span_y, 1), verts=bm.verts)
        obj = self._mesh("sheet", bm, material, location, rotation)
        obj["uv_size"] = tuple(size)  # tools/bake_lightmap.py scales the UVs to texture tiles
        return obj

    def cutter(self, obj):
        """Turns a part into a boolean cutter: it shapes other parts and is then removed."""
        self.parts.remove(obj)
        self.cutters.append(obj)
        obj.display_type = "WIRE"
        obj.hide_render = True
        return obj

    @staticmethod
    def cut(target, cutter):
        modifier = target.modifiers.new("Cut", "BOOLEAN")
        modifier.operation = "DIFFERENCE"
        modifier.solver = "EXACT"
        modifier.object = cutter

    @staticmethod
    def thicken(obj, thickness, subdivide=0):
        solidify = obj.modifiers.new("Thickness", "SOLIDIFY")
        solidify.thickness = thickness
        solidify.offset = 0
        if subdivide:
            subdivision = obj.modifiers.new("Smooth", "SUBSURF")
            subdivision.levels = subdivide
            subdivision.render_levels = subdivide

    def drape(self, cloth, colliders, frames=45, stiffness=6, bending=0.3, thickness=0.0, floor=False):
        """Drops `cloth` onto `colliders` with Blender's cloth simulation and freezes the result.

        `thickness` is what thicken() will give the cloth afterwards: its folds are kept at least that far
        apart so the thickened layers do not pass through each other. `floor` adds the frame's floor as a
        collider for the duration of the drape.
        """
        scene = bpy.context.scene
        colliders = list(colliders)
        ground = None
        if floor:
            bm = bmesh.new()
            bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=3.0)
            ground = bpy.data.objects.new("ground", bpy.data.meshes.new("ground"))
            bm.to_mesh(ground.data)
            bm.free()
            scene.collection.objects.link(ground)
            ground.matrix_world = self.frames[-1]
            colliders.append(ground)
        for collider in colliders:
            collider.modifiers.new("Collision", "COLLISION")
            collider.collision.thickness_outer = 0.006
            collider.collision.cloth_friction = 8
        modifier = cloth.modifiers.new("Cloth", "CLOTH")
        settings = modifier.settings
        settings.quality = 8
        settings.mass = 0.4
        settings.tension_stiffness = stiffness
        settings.compression_stiffness = stiffness
        settings.shear_stiffness = stiffness
        settings.bending_stiffness = bending
        modifier.collision_settings.distance_min = 0.006
        modifier.collision_settings.use_self_collision = True
        modifier.collision_settings.self_distance_min = max(0.004, thickness)
        modifier.point_cache.frame_start = 1
        modifier.point_cache.frame_end = frames
        for frame in range(1, frames + 1):
            scene.frame_set(frame)
        with bpy.context.temp_override(object=cloth, active_object=cloth, selected_objects=[cloth]):
            bpy.ops.object.modifier_apply(modifier=modifier.name)
        for collider in colliders:
            collider.modifiers.remove(collider.modifiers["Collision"])
        if ground is not None:
            bpy.data.meshes.remove(ground.data)
        scene.frame_set(1)
        heights = [v.co.z for v in cloth.data.vertices]
        print(f"Draped {cloth.name}: z {min(heights):.3f}..{max(heights):.3f}")

    def finish(self, placement):
        for obj in self.parts + self.cutters:
            obj.matrix_world = placement @ obj.matrix_world
        bpy.ops.object.select_all(action="DESELECT")
        for obj in self.parts:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = self.parts[0]
        bpy.ops.object.convert(target="MESH")
        for cutter in self.cutters:
            bpy.data.objects.remove(cutter, do_unlink=True)
        return list(bpy.context.selected_objects)


# Shared details


def shaker_door(ws, material, width, height, center_x, bottom, front_y, frame=0.055, thickness=0.02, recess=0.007):
    """A shaker cabinet door: rails and stiles around a recessed panel, its face at `front_y`."""
    y = front_y + thickness / 2
    z_mid = bottom + height / 2
    ws.box(material, (width - 2 * frame + 0.004, thickness - recess, height - 2 * frame + 0.004), (center_x, y + recess / 2, z_mid), bevel=0.001)
    for side in (-1, 1):
        ws.box(material, (frame, thickness, height), (center_x + side * (width - frame) / 2, y, z_mid), bevel=0.0025)
    for z in (bottom + frame / 2, bottom + height - frame / 2):
        ws.box(material, (width - 2 * frame, thickness, frame), (center_x, y, z), bevel=0.0025)


def bar_pull(ws, material, center, length, vertical=False, reach=0.03, radius=0.006):
    """A bar handle on two posts, sticking out toward -y from `center` on the face."""
    x, y, z = center
    ends = [(x, z - length / 2 + 0.02), (x, z + length / 2 - 0.02)] if vertical else [(x - length / 2 + 0.02, z), (x + length / 2 - 0.02, z)]
    for ex, ez in ends:
        ws.tube(material, [(ex, y, ez), (ex, y - reach, ez)], radius * 0.8)
    if vertical:
        ws.tube(material, [(x, y - reach, z - length / 2), (x, y - reach, z + length / 2)], radius)
    else:
        ws.tube(material, [(x - length / 2, y - reach, z), (x + length / 2, y - reach, z)], radius)


def knob(ws, material, center, radius=0.016):
    x, y, z = center
    ws.lathe(material, [(0, 0), (radius * 0.45, 0), (radius * 0.4, radius * 0.9), (radius, radius * 1.5), (radius * 0.9, radius * 2), (0, radius * 2.1)], (x, y, z), (math.pi / 2, 0, 0), segments=16)


def tapered_legs(ws, material, width, depth, height, inset, bottom_radius, top_radius, splay=0.0, x=0.0, y=0.0, square=False):
    for sx in (-1, 1):
        for sy in (-1, 1):
            ws.cone(
                material, bottom_radius, top_radius, height,
                (x + sx * (width / 2 - inset), y + sy * (depth / 2 - inset), 0),
                (sy * splay, -sx * splay, math.pi / 4 if square else 0),
                segments=4 if square else 16,
                bevel=0.002,
            )


def faucet(ws, material, base, reach, height, spout_drop=0.06, radius=0.011):
    """A gooseneck faucet rising at `base` and arching toward -y by `reach`."""
    x, y, z = base
    ws.cone(material, 0.026, 0.022, 0.05, (x, y, z), bevel=0.003)
    arc_radius = reach / 2
    points = [(x, y, z + 0.04), (x, y, z + height - arc_radius)]
    for step in range(1, 13):
        angle = math.pi * step / 12
        points.append((x, y - arc_radius + arc_radius * math.cos(angle), z + height - arc_radius + arc_radius * math.sin(angle)))
    points.append((x, y - reach, z + height - arc_radius - spout_drop))
    ws.tube(material, points, radius, resolution=4)
    ws.box(material, (0.012, 0.07, 0.012), (x + 0.03, y + 0.015, z + 0.075), rotation=(0.35, 0, 0), bevel=0.004)


# Models


def bed(ws, w, d, h, options):
    base_top = 0.30
    base = ws.box("walnut", (w, d - 0.04, 0.22), (0, -0.02, 0.19), bevel=0.012, segments=3)
    tapered_legs(ws, "walnut", w, d - 0.04, 0.08, 0.08, 0.025, 0.02, y=-0.02)
    # Channel-tufted headboard.
    head_y = d / 2 - 0.04
    ws.box("fabricDark", (w + 0.06, 0.05, 1.04), (0, head_y + 0.015, 0.54), bevel=0.02, segments=3)
    channels = max(4, round((w + 0.06) / 0.24))
    channel_width = (w + 0.06) / channels
    for index in range(channels):
        x = -(w + 0.06) / 2 + channel_width * (index + 0.5)
        ws.soft("fabricDark", (channel_width - 0.004, 0.08, 0.98), (x, head_y - 0.02, 0.6), radius=0.035, bulge=(0, 0.25, 0.02), cuts=8)
    mattress = ws.soft("bedding", (w - 0.04, d - 0.12, h - base_top + 0.02), (0, -0.04, (base_top + h) / 2), radius=0.06, bulge=(0.02, 0.01, 0.08), cuts=12)
    pillows = []
    for side in (-1, 1):
        pillows.append(ws.pillow("linen", (min(0.68, w * 0.44), 0.46, 0.17), (side * w * 0.235, d / 2 - 0.32, h + 0.13), (0.55, 0, side * 0.04)))
    pillows.append(ws.pillow("accent", (0.42, 0.3, 0.13), (0, d / 2 - 0.48, h + 0.12), (0.75, 0, 0)))
    # Duvet up to just below the pillows, then a throw across the foot, both dropped as cloth.
    cover = d * 0.8
    duvet = ws.sheet("duvet", (w + 0.62, cover + 0.3), (0, -d / 2 + cover / 2 - 0.12, h + 0.06), segments=(56, 40))
    duvet_thickness = 0.015
    ws.drape(duvet, [mattress, *pillows, base], frames=50, stiffness=8, bending=0.5, thickness=duvet_thickness, floor=True)
    ws.thicken(duvet, duvet_thickness, subdivide=1)
    throw = ws.sheet("throw", (w + 0.36, 0.55), (0, -d / 2 + 0.42, h + 0.16), segments=(44, 18))
    ws.drape(throw, [duvet, mattress, base], frames=40, stiffness=5, bending=0.15, thickness=0.012, floor=True)
    ws.thicken(throw, 0.012, subdivide=1)
    for side in (-1, 1):
        nightstand_and_lamp(ws, side * (w / 2 + 0.28), d / 2 - 0.24)


def nightstand_and_lamp(ws, x, y):
    with ws.frame((x, y, 0)):
        tapered_legs(ws, "walnut", 0.44, 0.38, 0.1, 0.04, 0.016, 0.012)
        ws.box("oak", (0.44, 0.38, 0.42), (0, 0, 0.31), bevel=0.008, segments=3)
        for z in (0.205, 0.415):
            ws.box("oak", (0.4, 0.016, 0.18), (0, -0.196, z), bevel=0.003)
            knob(ws, "brass", (0, -0.204, z))
        ws.lathe("ceramic", [(0, 0.52), (0.055, 0.52), (0.07, 0.55), (0.085, 0.61), (0.08, 0.67), (0.05, 0.71), (0.018, 0.73), (0.016, 0.76), (0, 0.765)], (0, 0.02, 0), segments=28)
        ws.cone("brass", 0.006, 0.006, 0.14, (0, 0.02, 0.76), bevel=0)
        ws.lathe("lampShade", [(0.15, 0.82), (0.11, 1.0), (0.106, 1.0), (0.146, 0.82)], (0, 0.02, 0), segments=36, closed=True)


def sofa(ws, w, d, h, options):
    arm = 0.18
    leg = 0.1
    seat_top = 0.46
    back_depth = 0.2
    tapered_legs(ws, "walnut", w, d, leg + 0.01, 0.09, 0.022, 0.014, splay=0.06)
    ws.soft("fabric", (w - 0.02, d - 0.02, 0.24), (0, 0, leg + 0.12), radius=0.04, cuts=10)
    for side in (-1, 1):
        ws.soft("fabric", (arm, d, 0.56), (side * (w / 2 - arm / 2), 0, leg + 0.28), radius=0.07, bulge=(0.06, 0, 0.04), cuts=10)
    ws.soft("fabric", (w - 2 * arm + 0.04, back_depth, h - leg - 0.04), (0, d / 2 - back_depth / 2, (leg + h - 0.04) / 2 + 0.01), radius=0.06, cuts=10)
    inner = w - 2 * arm
    count = 3 if inner > 1.5 else 2
    width = inner / count
    seat_depth = d - back_depth - 0.03
    for index in range(count):
        x = -inner / 2 + width * (index + 0.5)
        ws.soft("fabric", (width - 0.012, seat_depth, 0.15), (x, d / 2 - back_depth - seat_depth / 2, seat_top - 0.075 + 0.02), radius=0.045, bulge=(0.03, 0.02, 0.22), cuts=10)
        ws.soft("fabric", (width - 0.02, 0.17, 0.42), (x, d / 2 - back_depth - 0.05, seat_top + 0.23), (-0.2, 0, 0), radius=0.06, bulge=(0.02, 0.3, 0.02), cuts=10)
    # Throw pillows stand in the corners: top leaning back onto the back cushion and out toward the arm,
    # face turned a little toward the middle of the seat.
    for side in (-1, 1):
        ws.pillow("accent", (0.44, 0.44, 0.15), (side * (inner / 2 - 0.22), d / 2 - back_depth - 0.21, seat_top + 0.25), (1.27, side * 0.1, -side * 0.25))
    # Rug, coffee table, and plant in front of and beside the sofa.
    rug_depth = 1.5
    rug_front = d / 2 + 0.1
    rug_width = min(w, 2.2)
    rug_y = -(rug_front + rug_depth / 2)
    ws.box("fabricDark", (rug_width, rug_depth, 0.01), (0, rug_y, 0.005), bevel=0.004)
    ws.box("rug", (rug_width - 0.12, rug_depth - 0.12, 0.012), (0, rug_y, 0.006), bevel=0.003)
    table_y = -(rug_front + 0.65)
    table_width = min(1.0, w * 0.5)
    top = ws.cone("oak", 0.5, 0.5, 0.035, (0, table_y, 0.38), segments=48, bevel=0.012, scale=(table_width, 0.55))
    tapered_legs(ws, "walnut", table_width * 0.78, 0.34, 0.385, 0.0, 0.016, 0.011, splay=0.08, y=table_y)
    ws.box("duvet", (0.22, 0.16, 0.03), (0.12, table_y + 0.02, 0.43), (0, 0, 0.12), bevel=0.003)
    ws.box("darkTrim", (0.2, 0.14, 0.025), (0.13, table_y + 0.02, 0.457), (0, 0, 0.3), bevel=0.003)
    ws.lathe("ceramic", [(0, 0.415), (0.05, 0.415), (0.075, 0.44), (0.08, 0.46), (0.076, 0.462), (0.07, 0.445), (0.045, 0.425), (0, 0.423)], (-0.2, table_y, 0), segments=32)
    plant(ws, w / 2 + 0.25, d / 2 - 0.25)


def plant(ws, x, y):
    """A potted fiddle-leaf fig."""
    with ws.frame((x, y, 0)):
        ws.lathe("planter", [(0, 0), (0.1, 0), (0.12, 0.02), (0.145, 0.3), (0.15, 0.34), (0.138, 0.34), (0.13, 0.31), (0.12, 0.25), (0, 0.25)], (0, 0, 0), segments=36)
        ws.lathe("soil", [(0, 0.305), (0.131, 0.3), (0, 0.31)], (0, 0, 0), segments=36, closed=True)
        trunk = [(0.01 * math.sin(t * 3), 0.008 * t, 0.3 + 0.75 * t) for t in (k / 10 for k in range(11))]
        ws.tube("walnut", trunk, 0.011)
        golden = math.radians(137.5)
        for index in range(26):
            t = 0.3 + 0.7 * index / 25
            attach = (0.01 * math.sin(t * 3), 0.008 * t, 0.3 + 0.75 * t)
            leaf(ws, attach, yaw=index * golden, pitch=math.radians(55 - 30 * t), length=0.22 + 0.08 * math.sin(math.pi * t), width=0.15)


def leaf(ws, attach, yaw, pitch, length, width, steps=(10, 6)):
    bm = bmesh.new()
    grid = {}
    along, across = steps
    for i in range(along + 1):
        t = i / along
        half_width = width / 2 * (math.sin(math.pi * min(1.0, t * 1.08)) ** 0.75) * (0.75 + 0.35 * t)
        for j in range(across + 1):
            s = -1 + 2 * j / across
            x = 0.03 + t * length
            y = s * half_width
            z = -0.35 * length * t * t + 0.25 * abs(y) + 0.01 * math.sin(t * 9) * abs(s)
            grid[i, j] = bm.verts.new((x, y, z))
    for i in range(along):
        for j in range(across):
            bm.faces.new((grid[i, j], grid[i + 1, j], grid[i + 1, j + 1], grid[i, j + 1]))
    obj = ws._mesh("leaf", bm, "leaf", attach, (0, -pitch, yaw))
    ws.thicken(obj, 0.003)
    ws.tube("leaf", [attach, (attach[0] + 0.03 * math.cos(yaw), attach[1] + 0.03 * math.sin(yaw), attach[2] + 0.03 * math.sin(pitch))], 0.003, resolution=1)


def counter(ws, w, d, h, options):
    sink = options.get("sink", True)
    cooktop = options.get("cooktop", True)
    kick = 0.1
    top_thickness = 0.04
    body_top = h - top_thickness
    front = -d / 2 + 0.04
    ws.box("darkTrim", (w, d - 0.1, kick), (0, 0.05, kick / 2), bevel=0.002)
    carcass = ws.box("cabinet", (w, d - 0.04, body_top - kick), (0, 0.02, (kick + body_top) / 2), bevel=0.002)
    countertop = ws.box("countertop", (w, d + 0.02, top_thickness), (0, -0.01, h - top_thickness / 2), bevel=0.006, segments=3)
    ws.box("countertop", (w, 0.015, 0.1), (0, d / 2 - 0.0075, h + 0.05), bevel=0.003)
    columns = max(1, round(w / 0.6))
    column = w / columns
    drawer = 0.16
    for index in range(columns):
        x = -w / 2 + column * (index + 0.5)
        ws.box("cabinet", (column - 0.006, 0.02, drawer - 0.006), (x, front - 0.01, body_top - drawer / 2), bevel=0.003)
        bar_pull(ws, "chrome", (x, front - 0.02, body_top - drawer / 2), min(0.18, column * 0.4))
        shaker_door(ws, "cabinet", column - 0.006, body_top - kick - drawer - 0.009, x, kick + 0.003, front - 0.02)
        bar_pull(ws, "chrome", (x + column / 2 - 0.06, front - 0.02, body_top - drawer - 0.12), 0.14, vertical=True)
    both = sink and cooktop
    if cooktop:
        x = -w / 4 if both else 0
        ws.box("blackGlass", (0.6, 0.52, 0.008), (x, 0, h + 0.004), bevel=0.003)
        for bx, by, radius in ((-0.14, 0.11, 0.1), (0.14, 0.11, 0.075), (-0.14, -0.12, 0.075), (0.14, -0.12, 0.1)):
            ws.lathe("cooktopPrint", [(radius - 0.004, h + 0.0081), (radius, h + 0.0081), (radius, h + 0.0085), (radius - 0.004, h + 0.0085)], (x + bx, by, 0), segments=40, closed=True, smooth=False)
        ws.box("cooktopPrint", (0.2, 0.03, 0.0006), (x, -0.23, h + 0.0083), bevel=0)
    if sink:
        x = w / 4 if both else 0
        bowl = ws.cutter(ws.soft("stainless", (0.52, 0.38, 0.34), (x, 0.0, h - 0.06), radius=0.05, cuts=8))
        basin = ws.box("stainless", (0.56, 0.42, 0.2), (x, 0.0, h - top_thickness - 0.1), bevel=0)
        for part in (countertop, carcass, basin):
            ws.cut(part, bowl)
        ws.lathe("chrome", [(0, h - 0.231), (0.035, h - 0.231), (0.035, h - 0.226), (0, h - 0.226)], (x, 0.0, 0), segments=24, closed=True)
        faucet(ws, "chrome", (x, d / 2 - 0.08, h), reach=0.24, height=0.34)


def fridge(ws, w, d, h, options):
    split = h * 0.38
    gap = 0.006
    door_thickness = 0.05
    body_depth = d - 0.06 - door_thickness
    front = d / 2 - 0.02 - body_depth
    ws.box("stainless", (w - 0.02, body_depth, h - 0.02), (0, d / 2 - 0.02 - body_depth / 2, (h - 0.02) / 2 + 0.01), bevel=0.01, segments=3)
    ws.box("darkTrim", (w - 0.06, 0.02, 0.07), (0, front - 0.005, 0.045), bevel=0.003)
    ws.box("stainless", (w - 0.02, door_thickness, split - 0.08 - gap / 2), (0, front - door_thickness / 2, (0.08 + split - gap / 2) / 2), bevel=0.012, segments=3)
    ws.box("stainless", (w - 0.02, door_thickness, h - split - gap / 2 - 0.01), (0, front - door_thickness / 2, (split + gap / 2 + h - 0.01) / 2), bevel=0.012, segments=3)
    bar_pull(ws, "chrome", (w / 2 - 0.08, front - door_thickness, split + 0.5), 0.7, vertical=True, reach=0.045, radius=0.011)
    bar_pull(ws, "chrome", (0, front - door_thickness, split - 0.1), w * 0.55, reach=0.045, radius=0.011)


def dining_table(ws, w, d, h, options):
    ws.box("oak", (w, d, 0.035), (0, 0, h - 0.0175), bevel=0.01, segments=4)
    inset = 0.07
    for side in (-1, 1):
        ws.box("oak", (w - 2 * inset, 0.022, 0.08), (0, side * (d / 2 - inset), h - 0.075), bevel=0.003)
        ws.box("oak", (0.022, d - 2 * inset, 0.08), (side * (w / 2 - inset), 0, h - 0.075), bevel=0.003)
    tapered_legs(ws, "walnut", w, d, h - 0.03, inset, 0.032, 0.022, square=True)
    along_x = w >= d
    span = w if along_x else d
    reach = (d if along_x else w) / 2 + 0.12
    for offset in (-span / 4, span / 4):
        for side in (-1, 1):
            if along_x:
                chair(ws, (offset, -side * reach), math.pi if side > 0 else 0)
            else:
                chair(ws, (side * reach, -offset), -math.pi / 2 if side > 0 else math.pi / 2)


def chair(ws, position, yaw):
    with ws.frame((position[0], position[1], 0), yaw):
        tapered_legs(ws, "walnut", 0.4, 0.4, 0.44, 0.03, 0.017, 0.013, splay=0.05)
        ws.soft("oak", (0.44, 0.43, 0.035), (0, 0, 0.455), radius=0.015, cuts=6)
        ws.soft("fabricDark", (0.38, 0.36, 0.035), (0, -0.01, 0.485), radius=0.015, bulge=(0, 0, 0.3), cuts=8)
        for side in (-1, 1):
            ws.cone("walnut", 0.013, 0.011, 0.34, (side * 0.17, 0.19, 0.46), (-0.12, 0, 0), bevel=0.002)
        back = ws.sheet("oak", (0.42, 0.13), (0, 0.235, 0.76), (math.pi / 2 - 0.12, 0, 0), segments=(16, 2))
        for vert in back.data.vertices:
            vert.co.z += 0.18 * (vert.co.x / 0.21) ** 2 * 0.21 * 0.5
        ws.thicken(back, 0.018)
        ws.bevel(back, 0.004, 2)


def wardrobe(ws, w, d, h, options):
    plinth = 0.07
    ws.box("darkTrim", (w - 0.06, d - 0.06, plinth), (0, 0.02, plinth / 2), bevel=0.002)
    ws.box("painted", (w - 0.02, d - 0.04, h - plinth - 0.03), (0, 0.02, (plinth + h - 0.03) / 2), bevel=0.003)
    ws.box("painted", (w, d, 0.03), (0, 0, h - 0.015), bevel=0.006)
    front = -d / 2 + 0.02
    door = (w - 0.02) / 2 - 0.003
    for side in (-1, 1):
        shaker_door(ws, "painted", door, h - plinth - 0.04, side * (door / 2 + 0.003), plinth + 0.005, front - 0.02, frame=0.075)
        bar_pull(ws, "chrome", (side * 0.05, front - 0.02, h * 0.52), 0.42, vertical=True)


def tub(ws, w, d, h, options):
    shell = ws.box("porcelain", (w, d, h), (0, 0, h / 2), bevel=0)
    basin = ws.cutter(ws.soft("porcelain", (w - 0.16, d - 0.16, h), (0, 0, 0.13 + h / 2), radius=0.14, cuts=12))
    ws.cut(shell, basin)
    ws.bevel(shell, 0.025, 4)
    ws.lathe("chrome", [(0, 0.128), (0.03, 0.128), (0.03, 0.133), (0, 0.133)], (-w / 2 + 0.25, 0, 0), segments=24, closed=True)
    faucet(ws, "chrome", (-w / 2 + 0.05, d / 2 - 0.05, h), reach=0.16, height=0.26)
    ws.soft("linen", (0.32, 0.2, 0.06), (w / 2 - 0.22, d / 2 - 0.05, h + 0.03), (0, 0, 0.06), radius=0.025, bulge=(0, 0, 0.2), cuts=8)


def toilet(ws, w, d, h, options):
    tank_depth = 0.18
    tank_width = min(w, 0.44)
    ws.soft("porcelain", (tank_width, tank_depth, 0.36), (0, d / 2 - tank_depth / 2, h - 0.18), radius=0.03, cuts=8)
    ws.lathe("chrome", [(0, h + 0.001), (0.022, h + 0.001), (0.02, h + 0.006), (0, h + 0.007)], (0, d / 2 - tank_depth / 2, 0), segments=20)
    bowl = [(0.11, 0.0), (0.1, 0.06), (0.11, 0.2), (0.165, 0.33), (0.19, 0.385), (0.185, 0.4), (0.165, 0.395), (0.12, 0.33), (0.06, 0.24), (0, 0.22)]
    ws.lathe("porcelain", bowl, (0, d / 2 - tank_depth - 0.14, 0), segments=40, scale=(1, 1.3))
    ws.lathe("porcelain", [(0, 0.4), (0.195, 0.4), (0.2, 0.41), (0.19, 0.428), (0, 0.432)], (0, d / 2 - tank_depth - 0.14, 0), segments=40, scale=(1, 1.3))


def vanity(ws, w, d, h, options):
    kick = 0.08
    top = 0.03
    front = -d / 2 + 0.02
    ws.box("darkTrim", (w, d - 0.08, kick), (0, 0.04, kick / 2), bevel=0.002)
    ws.box("oak", (w, d - 0.02, h - kick - top), (0, 0.01, (kick + h - top) / 2), bevel=0.003)
    ws.box("countertop", (w + 0.02, d, top), (0, 0, h - top / 2), bevel=0.005, segments=3)
    doors = max(1, round(w / 0.5))
    door = w / doors
    for index in range(doors):
        x = -w / 2 + door * (index + 0.5)
        shaker_door(ws, "oak", door - 0.006, h - kick - top - 0.01, x, kick + 0.003, front - 0.02, frame=0.05)
        knob(ws, "brass", (x + (door / 2 - 0.05) * (1 if index % 2 == 0 else -1), front - 0.02, h - top - 0.08))
    radius = min(w, d) * 0.36
    ws.lathe("porcelain", [(0, h), (radius * 0.5, h), (radius * 0.9, h + 0.04), (radius, h + 0.12), (radius * 0.97, h + 0.125), (radius * 0.86, h + 0.05), (radius * 0.45, h + 0.012), (0, h + 0.01)], (0, -0.02, 0), segments=40)
    faucet(ws, "chrome", (0, d / 2 - 0.06, h), reach=0.17, height=0.3)
    mirror_width = min(w * 0.9, 0.8)
    ws.box("darkTrim", (mirror_width + 0.04, 0.02, 0.8), (0, d / 2 - 0.01, 1.55), bevel=0.006, segments=3)
    ws.box("mirror", (mirror_width, 0.01, 0.76), (0, d / 2 - 0.022, 1.55), bevel=0.002)


def washer_dryer(ws, w, d, h, options):
    unit = h / 2 - 0.01
    front = -d / 2 + 0.01
    for index in (0, 1):
        bottom = index * (unit + 0.02)
        ws.soft("porcelain", (w - 0.02, d - 0.02, unit), (0, 0, bottom + unit / 2), radius=0.025, cuts=8)
        ws.box("painted", (w - 0.06, 0.01, 0.09), (0, front - 0.002, bottom + unit - 0.065), bevel=0.003)
        ws.box("blackGlass", (0.12, 0.012, 0.04), (0.1, front - 0.004, bottom + unit - 0.065), bevel=0.002)
        knob(ws, "chrome", (-w / 2 + 0.12, front - 0.006, bottom + unit - 0.065), radius=0.02)
        center = (0, front, bottom + unit * 0.43)
        ring = w * 0.3
        ws.lathe("chrome", [(ring - 0.035, 0), (ring, 0), (ring + 0.004, 0.02), (ring - 0.03, 0.028)], center, (math.pi / 2, 0, 0), segments=48, closed=True)
        ws.lathe("blackGlass", [(0, 0.01), (ring - 0.03, 0.01), (ring - 0.03, 0.022), (0, 0.035)], center, (math.pi / 2, 0, 0), segments=48, closed=True)


def generic(ws, w, d, h, options):
    ws.soft("painted", (w, d, h), (0, 0, h / 2), radius=0.03)


MODELS = {
    "bed": bed,
    "sofa": sofa,
    "counter": counter,
    "fridge": fridge,
    "diningTable": dining_table,
    "wardrobe": wardrobe,
    "tub": tub,
    "toilet": toilet,
    "vanity": vanity,
    "washerDryer": washer_dryer,
    "generic": generic,
}


def three_to_blender(position, yaw):
    """The placement of a fixture given in three.js plan coordinates (y up), as a Blender matrix (z up)."""
    x, y, z = position
    return Matrix.LocRotScale(Vector((x, -z, y)), Euler((0, 0, yaw)), None)


def build_furniture(fixture, material_for):
    """Models one fixture from src/planMesh.js buildBakeSource(); returns its mesh objects, placed."""
    ws = Workshop(material_for)
    size = fixture["size"]
    model = MODELS.get(fixture["kind"], generic)
    model(ws, size["width"], size["depth"], size["height"], fixture.get("options") or {})
    return ws.finish(three_to_blender(fixture["position"], fixture["yaw"]))
