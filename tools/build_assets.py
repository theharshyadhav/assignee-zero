# Reproduces dispatcher/public/models/*.glb from the Sketchfab source downloads (see CREDITS.md).
# Requires: pip install bpy trimesh pycollada. Unzip the downloads into RAW, convert shelf00.dae to
# shelf_raw.glb with trimesh first (see function shelf), then: python tools/build_assets.py
"""Converts the Sketchfab downloads into web-ready GLBs for the Assignee Zero 3D view.
Each asset: import → rebuild PBR material from its texture files → real-world scale →
origin at floor centre → textures capped at 1024 px → GLB."""
import os
import sys

import bpy
import mathutils

RAW = '/home/claude/assets-raw/'
OUT = '/home/claude/assets-work/out/'
os.makedirs(OUT, exist_ok=True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def meshes():
    return [o for o in bpy.context.scene.objects if o.type == 'MESH']


def bbox():
    mn = mathutils.Vector((1e9,) * 3)
    mx = -mn
    for o in meshes():
        for c in o.bound_box:
            w = o.matrix_world @ mathutils.Vector(c)
            mn = mathutils.Vector(map(min, mn, w))
            mx = mathutils.Vector(map(max, mx, w))
    return mn, mx


def load_img(path, colour=True, max_px=1024):
    img = bpy.data.images.load(path, check_existing=True)
    if not colour:
        img.colorspace_settings.name = 'Non-Color'
    w, h = img.size
    if max(w, h) > max_px:
        s = max_px / max(w, h)
        img.scale(max(1, int(w * s)), max(1, int(h * s)))
    return img


def pbr(name, base=None, normal=None, rough=None, metal=None, emissive=None, base_colour=None, rough_value=None, metal_value=None, normal_directx=False):
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf is None:
        bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
        out = nt.nodes.get('Material Output') or nt.nodes.new('ShaderNodeOutputMaterial')
        nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])

    def tex(path, colour=True):
        n = nt.nodes.new('ShaderNodeTexImage')
        n.image = load_img(path, colour)
        return n

    if base:
        nt.links.new(tex(base).outputs['Color'], bsdf.inputs['Base Color'])
    elif base_colour:
        bsdf.inputs['Base Color'].default_value = base_colour
    if rough:
        nt.links.new(tex(rough, False).outputs['Color'], bsdf.inputs['Roughness'])
    elif rough_value is not None:
        bsdf.inputs['Roughness'].default_value = rough_value
    if metal:
        nt.links.new(tex(metal, False).outputs['Color'], bsdf.inputs['Metallic'])
    elif metal_value is not None:
        bsdf.inputs['Metallic'].default_value = metal_value
    if normal:
        nm = nt.nodes.new('ShaderNodeNormalMap')
        src = tex(normal, False).outputs['Color']
        if normal_directx:  # flip green channel for DirectX-style maps
            sep = nt.nodes.new('ShaderNodeSeparateColor')
            comb = nt.nodes.new('ShaderNodeCombineColor')
            inv = nt.nodes.new('ShaderNodeMath')
            inv.operation = 'SUBTRACT'
            inv.inputs[0].default_value = 1.0
            nt.links.new(src, sep.inputs['Color'])
            nt.links.new(sep.outputs['Green'], inv.inputs[1])
            nt.links.new(sep.outputs['Red'], comb.inputs['Red'])
            nt.links.new(inv.outputs['Value'], comb.inputs['Green'])
            nt.links.new(sep.outputs['Blue'], comb.inputs['Blue'])
            src = comb.outputs['Color']
        nt.links.new(src, nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    if emissive:
        nt.links.new(tex(emissive).outputs['Color'], bsdf.inputs['Emission Color'])
        bsdf.inputs['Emission Strength'].default_value = 1.5
    return mat


def assign(mat, objs=None):
    for o in objs or meshes():
        o.data.materials.clear()
        o.data.materials.append(mat)


def normalise(target, axis='height', rotate_z=0.0, rotate_x=0.0):
    """Join meshes, rotate, scale so `axis` == target metres, origin at floor centre."""
    objs = meshes()
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.parent = None
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    o.rotation_mode = "XYZ"
    o.rotation_euler = (rotate_x, 0, rotate_z)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    mn, mx = bbox()
    d = mx - mn
    size = {'height': d.z, 'length': max(d.x, d.y), 'x': d.x, 'y': d.y}[axis]
    s = target / size
    o.scale = (s, s, s)
    bpy.ops.object.transform_apply(scale=True)
    mn, mx = bbox()
    centre = mathutils.Vector(((mn.x + mx.x) / 2, (mn.y + mx.y) / 2, mn.z))
    for v in o.data.vertices:
        v.co -= centre
    o.location = (0, 0, 0)
    mn, mx = bbox()
    print(f'  final size {mx.x - mn.x:.2f} x {mx.y - mn.y:.2f} x {mx.z - mn.z:.2f} m, {len(o.data.polygons)} faces')
    return o


def export(name):
    path = OUT + name + '.glb'
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        export_image_format='JPEG',
        export_jpeg_quality=85,
        export_apply=True,
        export_yup=True,
    )
    print(f'  → {name}.glb {os.path.getsize(path) / 1e6:.2f} MB')


def build(name, fn):
    print(f'\n[{name}]')
    reset()
    fn()
    export(name)


# --- assets -------------------------------------------------------------------

def robot():
    d = RAW + 'space-maintenance-robot/source/x/export 3/'
    bpy.ops.wm.obj_import(filepath=d + 'low 2 .obj')
    t = d + 'textures/defaultMat.001_'
    assign(pbr('Robot', base=t + 'albedo.jpg', normal=t + 'normal.jpg', rough=t + 'roughness.jpg', metal=t + 'metallic.jpg', emissive=t + 'emissive.jpg'))
    normalise(0.9, 'height')


def forklift():
    d = RAW + 'forklift-low-poly/source/x/'
    bpy.ops.import_scene.fbx(filepath=d + 'Loader_car.fbx')
    p = d + 'Loader_car_Material_'
    assign(pbr('Forklift', base=p + 'Base_Color.png', normal=p + 'Normal_OpenGL1.png', rough=p + 'Roughness.png', metal=p + 'Metallic.png'))
    normalise(3.2, 'length')


def pallet():
    d = RAW + 'game-ready-asset-wood-pallet/source/x/'
    bpy.ops.import_scene.fbx(filepath=d + 'wood_pallet_low.fbx')
    p = d + 'DefaultMaterial_'
    assign(pbr('Pallet', base=p + 'baseColor.jpg', normal=p + 'normal.png', rough=p + 'roughness.jpg', metal=p + 'metallic.jpg'))
    normalise(1.2, 'length')


def damaged_box():
    d = RAW + 'damaged-cardboard-box-3d-scan/'
    bpy.ops.import_scene.fbx(filepath=d + 'source/damaged_box.fbx')
    # The scan's colour lives in the large texture; the small one is a secondary map.
    assign(pbr('DamagedBox', base=d + 'textures/damaged_box2.png', rough_value=0.9, metal_value=0.0))
    normalise(0.55, 'length')


def shelf():
    bpy.ops.import_scene.gltf(filepath='/home/claude/assets-work/shelf_raw.glb')
    # Shelf was authored Z-up but written as glTF Y-up by the DAE converter: stand it up.
    mn, mx = bbox()
    d = mx - mn
    print(f'  imported dims {d.x:.2f} x {d.y:.2f} x {d.z:.2f}')
    rot_x = 0.0 if d.z >= max(d.x, d.y) else 1.5708
    for o in meshes():  # bake the importer's transforms so our rotation is absolute
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes()[0]
    bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    mn, mx = bbox(); d = mx - mn
    print(f'  baked dims {d.x:.2f} x {d.y:.2f} x {d.z:.2f}')
    rot_x = 0.0 if d.z >= max(d.x, d.y) else 1.5708
    for o in meshes():
        for slot in o.material_slots:
            m = slot.material
            if m and m.node_tree:
                b = m.node_tree.nodes.get('Principled BSDF')
                if b:
                    b.inputs['Roughness'].default_value = 0.7
    normalise(2.2, 'height', rotate_x=rot_x)


def warehouse():
    d = RAW + 'warehouse-fbx-model-free/'
    bpy.ops.import_scene.fbx(filepath=d + 'source/Warehouse.fbx')
    t = d + 'textures/'
    concrete = pbr('WetConcrete', base=t + 'WetConcrete_Base_color.png', normal=t + 'WetConcrete_Normal_DirectX.png', normal_directx=True, rough_value=0.35, metal_value=0.0)
    metal = pbr('Metal', base_colour=(0.32, 0.34, 0.37, 1), rough_value=0.45, metal_value=0.85)
    light = bpy.data.materials.new('Emissive')
    b = light.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (1, 1, 1, 1)
    b.inputs['Emission Color'].default_value = (1, 0.97, 0.9, 1)
    b.inputs['Emission Strength'].default_value = 6.0
    by_name = {'WetConcrete': concrete, 'Metal': metal, 'Emissive': light}
    for o in meshes():
        for slot in o.material_slots:
            if slot.material and slot.material.name.split('.')[0] in by_name:
                slot.material = by_name[slot.material.name.split('.')[0]]
    normalise(16.0, 'x')


ALL = {'robot': robot, 'forklift': forklift, 'pallet': pallet, 'damaged-box': damaged_box, 'shelf': shelf, 'warehouse': warehouse}
for name in sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else ALL:
    build(name, ALL[name])
