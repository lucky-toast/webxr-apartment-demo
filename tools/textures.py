"""Tileable surface textures for the baked plans, written to baked/textures/ by `npm run bake` with a textures.json index.

Run as: blender --background --factory-startup --python tools/textures.py -- <output directory>

Every texture repeats seamlessly (all noise is periodic over the tile) and is grayscale detail: the site
multiplies it with each material's own color, so one wood texture serves oak, walnut, and the doors.
Each set has <set>-color.webp (sRGB), <set>-normal.webp (tangent space, +y up), and for some sets
<set>-roughness.webp (green channel scales the material's roughness). Tile sizes in meters live with
the materials in src/materials.js. Rows run along v, so wood grain and other "long" detail follow v.
"""

import json
import os
import sys

import bpy
import numpy as np

SIZE = 512


def periodic_noise(period_x, period_y, seed):
    """Smooth value noise that wraps every SIZE pixels: period_x by period_y random lattice cells."""
    rng = np.random.default_rng(seed)
    lattice = rng.random((period_y, period_x))

    def axis(period):
        position = np.arange(SIZE) / SIZE * period
        start = np.floor(position).astype(int)
        t = position - start
        return start % period, (start + 1) % period, t * t * (3 - 2 * t)

    x0, x1, sx = axis(period_x)
    y0, y1, sy = axis(period_y)
    top = lattice[np.ix_(y0, x0)] + (lattice[np.ix_(y0, x1)] - lattice[np.ix_(y0, x0)]) * sx[None, :]
    bottom = lattice[np.ix_(y1, x0)] + (lattice[np.ix_(y1, x1)] - lattice[np.ix_(y1, x0)]) * sx[None, :]
    return top + (bottom - top) * sy[:, None]


def fbm(period_x, period_y=None, octaves=4, seed=0, gain=0.5):
    """Layered periodic noise, normalized to 0..1."""
    period_y = period_x if period_y is None else period_y
    total = np.zeros((SIZE, SIZE))
    amplitude = 1.0
    for octave in range(octaves):
        scale = 2 ** octave
        total += amplitude * periodic_noise(period_x * scale, period_y * scale, seed * 101 + octave)
        amplitude *= gain
    total -= total.min()
    return total / total.max()


def smoothstep(edge0, edge1, x):
    t = np.clip((x - edge0) / (edge1 - edge0), 0, 1)
    return t * t * (3 - 2 * t)


def grid():
    y, x = np.mgrid[0:SIZE, 0:SIZE]
    return x, y


def wood():
    """Flat-sawn grain running along v: warped growth rings, long fibers, and open pores."""
    warp = 0.8 * fbm(1, 1, octaves=2, seed=11) + 0.2 * fbm(3, 1, octaves=2, seed=14)
    fibers = fbm(64, 4, octaves=2, seed=12)
    pores = fbm(128, 16, octaves=1, seed=13)
    u = (np.arange(SIZE) / SIZE)[None, :]
    # Uneven ring spacing: a periodic wobble in u that does not change along the board.
    spacing = fbm(3, 1, octaves=2, seed=15)
    band = 0.5 + 0.5 * np.cos(2 * np.pi * (u * 16 + warp * 2.2 + spacing * 2.0))
    line = band ** 10
    open_pores = np.clip((pores - 0.62) * 3, 0, 1)
    shade = 0.985 - 0.06 * band ** 3 - 0.06 * line + 0.07 * (fibers - 0.5) - 0.05 * open_pores
    height = 0.5 - 0.2 * line + 0.25 * (fibers - 0.5) - 0.25 * open_pores
    roughness = 0.82 + 0.18 * np.maximum(line, open_pores)
    return shade, height, 1.5, roughness


def weave(threads, slubs, seed):
    """Plain weave: threads over and under in a checker, each thread a little uneven along its length."""
    x, y = grid()
    cell = SIZE // threads
    over = ((x // cell + y // cell) % 2) == 0
    across_x = (x % cell + 0.5) / cell
    across_y = (y % cell + 0.5) / cell
    across = np.where(over, across_x, across_y)
    along = np.where(over, across_y, across_x)
    thread = np.sin(np.pi * across) * (0.7 + 0.3 * np.sin(np.pi * along))
    slub = np.where(over, fbm(threads, 6, octaves=2, seed=seed), fbm(6, threads, octaves=2, seed=seed + 1))
    mottle = fbm(4, octaves=3, seed=seed + 2)
    shade = 0.94 + 0.07 * thread - 0.12 * slubs * (slub - 0.5) + 0.07 * (mottle - 0.5)
    height = thread * (0.85 + 0.5 * slubs * (slub - 0.5))
    return shade, height, 3.0, None


def upholstery():
    return weave(threads=64, slubs=0.5, seed=21)


def linen():
    return weave(threads=80, slubs=1.0, seed=31)


def rug():
    """Loop pile in rows, with a diamond lattice woven in."""
    x, y = grid()
    cell = 8
    loops = (np.sin(np.pi * (x % cell + 0.5) / cell) * np.sin(np.pi * (y % cell + 0.5) / cell)) ** 0.7
    u = x / SIZE
    v = y / SIZE
    rising = np.abs(((u + v) * 4) % 1 - 0.5)
    falling = np.abs(((u - v) * 4) % 1 - 0.5)
    lattice = 1 - smoothstep(0.035, 0.06, np.minimum(rising, falling))
    mottle = fbm(6, octaves=3, seed=41)
    shade = 0.97 - 0.16 * lattice + 0.06 * (loops - 0.5) + 0.06 * (mottle - 0.5)
    height = loops * 0.8 + 0.2 * fbm(64, octaves=2, seed=42) - 0.35 * lattice
    return shade, height, 2.0, None


def stone():
    """Engineered quartz: soft clouding, fine flecks, and a few faint veins."""
    cloud = fbm(4, octaves=5, seed=51)
    flecks = fbm(96, octaves=1, seed=52)
    u = (np.arange(SIZE) / SIZE)[None, :]
    veins = 1 - smoothstep(0.0, 0.05, np.abs(np.sin(np.pi * (u * 2 + fbm(3, octaves=4, seed=53) * 2.5))))
    dark = (flecks > 0.8).astype(float)
    light = (flecks < 0.18).astype(float)
    shade = 0.975 + 0.04 * (cloud - 0.5) - 0.06 * veins - 0.12 * dark + 0.03 * light
    height = 0.5 + 0.1 * (cloud - 0.5) + 0.05 * dark
    roughness = 0.8 + 0.2 * (1 - dark) - 0.15 * light
    return shade, height, 1.0, roughness


def terracotta():
    base = fbm(6, octaves=4, seed=61)
    grains = fbm(128, octaves=1, seed=62)
    shade = 0.95 + 0.08 * (base - 0.5) - 0.1 * (grains > 0.8)
    height = fbm(32, octaves=3, seed=63)
    return shade, height, 1.5, None


def plaster():
    height = 0.7 * fbm(12, octaves=5, seed=71) + 0.3 * fbm(64, octaves=2, seed=72)
    shade = 0.985 + 0.03 * (height - 0.5)
    return shade, height, 1.2, None


SETS = {
    "wood": wood,
    "upholstery": upholstery,
    "linen": linen,
    "rug": rug,
    "stone": stone,
    "terracotta": terracotta,
    "plaster": plaster,
}


def normals(height, strength):
    """Tangent-space normals from a height field: rows are +v, columns +u, wrapping at the edges."""
    du = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
    dv = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
    n = np.stack([-du * strength, -dv * strength, np.ones_like(height)], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n * 0.5 + 0.5


def save(rgb, path):
    """Writes rows bottom-up, which Blender stores first: row 0 is v = 0 once three.js flips the image."""
    image = bpy.data.images.new(os.path.basename(path), SIZE, SIZE, alpha=False)
    rgba = np.concatenate([np.clip(rgb, 0, 1), np.ones((SIZE, SIZE, 1))], axis=2).astype(np.float32)
    image.pixels.foreach_set(rgba.ravel())
    image.file_format = "WEBP"
    image.save(filepath=path, quality=92)
    bpy.data.images.remove(image)


def main():
    output = sys.argv[sys.argv.index("--") + 1]
    os.makedirs(output, exist_ok=True)
    index = {}
    for name, make in SETS.items():
        shade, height, strength, roughness = make()
        save(np.repeat(np.clip(shade, 0, 1)[:, :, None], 3, axis=2), os.path.join(output, f"{name}-color.webp"))
        save(normals(height, strength), os.path.join(output, f"{name}-normal.webp"))
        if roughness is not None:
            zeros = np.zeros_like(roughness)
            save(np.stack([zeros, np.clip(roughness, 0, 1), zeros], axis=2), os.path.join(output, f"{name}-roughness.webp"))
        index[name] = {"roughness": roughness is not None}
    with open(os.path.join(output, "textures.json"), "w", encoding="utf-8") as file:
        json.dump(index, file, indent=2)
        file.write("\n")


main()
