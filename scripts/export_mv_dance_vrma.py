"""Export Mocap_06_真人动捕优雅旋转舞 & Mocap_07_真人动捕元气节奏舞 from DeepSeek_MV_Stage_Master_v5.blend to VRM 1.0 (.vrma)."""
import json
import math
import struct
from pathlib import Path
import bpy
import numpy as np

VRM_PATH = Path(r"d:\Gemini\动漫mv\DeepSeek_DesktopPet\characters\deepseek-maid\DeepSeek_Maid_v1.0.vrm")
OUT_DIR = Path(r"d:\Gemini\动漫mv\DeepSeek_DesktopPet\public\vrma")
OUT_DIR.mkdir(parents=True, exist_ok=True)

# Exact mapping: (Blender bone name, VRM humanoid bone name, parent Blender bone name)
BONE_MAP = [
    ("pelvis", "hips", None),
    ("spine", "spine", "pelvis"),
    ("chest", "chest", "spine"),
    ("neck", "neck", "chest"),
    ("head", "head", "neck"),
    ("clavicle.L", "leftShoulder", "chest"),
    ("upper_arm.L", "leftUpperArm", "clavicle.L"),
    ("forearm.L", "leftLowerArm", "upper_arm.L"),
    ("hand.L", "leftHand", "forearm.L"),
    ("clavicle.R", "rightShoulder", "chest"),
    ("upper_arm.R", "rightUpperArm", "clavicle.R"),
    ("forearm.R", "rightLowerArm", "upper_arm.R"),
    ("hand.R", "rightHand", "forearm.R"),
    ("thigh.L", "leftUpperLeg", "pelvis"),
    ("shin.L", "leftLowerLeg", "thigh.L"),
    ("foot.L", "leftFoot", "shin.L"),
    ("toe.L", "leftToes", "foot.L"),
    ("thigh.R", "rightUpperLeg", "pelvis"),
    ("shin.R", "rightLowerLeg", "thigh.R"),
    ("foot.R", "rightFoot", "shin.R"),
    ("toe.R", "rightToes", "foot.R"),
]

# Blender Z-up (+X left, -Y forward, +Z up) -> glTF/VRM Y-up (+X left, +Y up, +Z forward)
C_B2V = np.array([
    [1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, -1.0, 0.0],
], dtype=float)


def quat_xyzw_to_mat(q):
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=float)


def mat_to_quat_xyzw(R):
    tr = R[0, 0] + R[1, 1] + R[2, 2]
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (R[2, 1] - R[1, 2]) / s
        y = (R[0, 2] - R[2, 0]) / s
        z = (R[1, 0] - R[0, 1]) / s
    elif R[0, 0] > R[1, 1] and R[0, 0] > R[2, 2]:
        s = math.sqrt(1.0 + R[0, 0] - R[1, 1] - R[2, 2]) * 2.0
        w = (R[2, 1] - R[1, 2]) / s
        x = 0.25 * s
        y = (R[0, 1] + R[1, 0]) / s
        z = (R[0, 2] + R[2, 0]) / s
    elif R[1, 1] > R[2, 2]:
        s = math.sqrt(1.0 + R[1, 1] - R[0, 0] - R[2, 2]) * 2.0
        w = (R[0, 2] - R[2, 0]) / s
        x = (R[0, 1] + R[1, 0]) / s
        y = 0.25 * s
        z = (R[1, 2] + R[2, 1]) / s
    else:
        s = math.sqrt(1.0 + R[2, 2] - R[0, 0] - R[1, 1]) * 2.0
        w = (R[1, 0] - R[0, 1]) / s
        x = (R[0, 2] + R[2, 0]) / s
        y = (R[1, 2] + R[2, 1]) / s
        z = 0.25 * s
    q = np.array([x, y, z, w], dtype=float)
    return q / max(np.linalg.norm(q), 1e-12)


def load_vrm_rest_world():
    data = VRM_PATH.read_bytes()
    jlen, = struct.unpack_from("<I", data, 12)
    g = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    nodes = g["nodes"]
    parent_of = {}
    for pi, n in enumerate(nodes):
        for ci in n.get("children", []):
            parent_of[ci] = pi
    world_rot = {}
    world_pos = {}

    def compute(ni):
        if ni in world_rot:
            return world_rot[ni], world_pos[ni]
        n = nodes[ni]
        rl = quat_xyzw_to_mat(n.get("rotation", [0.0, 0.0, 0.0, 1.0]))
        tl = np.array(n.get("translation", [0.0, 0.0, 0.0]), dtype=float)
        if ni in parent_of:
            pr, pp = compute(parent_of[ni])
            rw = pr @ rl
            pw = pp + pr @ tl
        else:
            rw = rl
            pw = tl
        world_rot[ni] = rw
        world_pos[ni] = pw
        return rw, pw

    hb = g["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"]
    rest_rot = {}
    rest_pos = {}
    for b_name, v_name, _ in BONE_MAP:
        ni = hb[v_name]["node"]
        rw, pw = compute(ni)
        rest_rot[b_name] = rw
        rest_pos[b_name] = pw
    return rest_rot, rest_pos


def write_vrma(out_path: Path, dt: float, local_quats: dict, hips_pos: np.ndarray, rest_offsets: dict):
    n = len(hips_pos)
    times = np.arange(n, dtype=np.float32) * float(dt)

    nodes = []
    children_map = {b: [] for b, _, _ in BONE_MAP}
    for idx, (b_name, _, p_name) in enumerate(BONE_MAP):
        if p_name is not None:
            children_map[p_name].append(idx)

    human_bones = {}
    for idx, (b_name, v_name, _) in enumerate(BONE_MAP):
        node = {"name": v_name, "translation": [float(x) for x in rest_offsets[b_name]]}
        if children_map[b_name]:
            node["children"] = children_map[b_name]
        nodes.append(node)
        human_bones[v_name] = {"node": idx}

    bin_chunks, buffer_views, accessors = [], [], []
    byte_offset = 0

    def add_accessor(arr: np.ndarray, acc_type: str):
        nonlocal byte_offset
        arr32 = np.ascontiguousarray(arr, dtype=np.float32)
        raw = arr32.tobytes()
        pad = (4 - (len(raw) % 4)) % 4
        bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": byte_offset, "byteLength": len(raw)})
        acc = {"bufferView": bv_idx, "componentType": 5126, "count": int(arr32.shape[0]), "type": acc_type}
        if acc_type == "SCALAR":
            acc["min"] = [float(arr32.min())]
            acc["max"] = [float(arr32.max())]
        elif acc_type == "VEC3":
            acc["min"] = [float(x) for x in arr32.min(axis=0)]
            acc["max"] = [float(x) for x in arr32.max(axis=0)]
        acc_idx = len(accessors)
        accessors.append(acc)
        bin_chunks.append(raw + b"\x00" * pad)
        byte_offset += len(raw) + pad
        return acc_idx

    time_acc = add_accessor(times, "SCALAR")
    samplers, channels = [], []

    pos_acc = add_accessor(hips_pos, "VEC3")
    samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": pos_acc})
    channels.append({"sampler": len(samplers) - 1, "target": {"node": 0, "path": "translation"}})

    for idx, (b_name, _, _) in enumerate(BONE_MAP):
        rot_acc = add_accessor(local_quats[b_name], "VEC4")
        samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": rot_acc})
        channels.append({"sampler": len(samplers) - 1, "target": {"node": idx, "path": "rotation"}})

    bin_blob = b"".join(bin_chunks)
    gltf = {
        "asset": {"version": "2.0", "generator": "export_mv_dance_vrma.py"},
        "extensionsUsed": ["VRMC_vrm_animation"],
        "extensions": {"VRMC_vrm_animation": {"specVersion": "1.0", "humanoid": {"humanBones": human_bones}}},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "animations": [{"name": out_path.stem, "channels": channels, "samplers": samplers}],
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_bytes += b" " * ((4 - (len(json_bytes) % 4)) % 4)
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    header = struct.pack("<III", 0x46546C67, 2, total_len)
    c0 = struct.pack("<II", len(json_bytes), 0x4E4F534A)
    c1 = struct.pack("<II", len(bin_blob), 0x004E4942)
    out_path.write_bytes(header + c0 + json_bytes + c1 + bin_blob)


def export_action(arm, act_name: str, out_name: str, rest_rot: dict, rest_pos: dict, mute_ik: bool = True, loop_close: bool = False):
    act = bpy.data.actions[act_name]
    arm.animation_data_create()
    arm.animation_data.action = act
    # Ensure action slot assigned in Blender 5.x if present
    if hasattr(arm.animation_data, "action_slot") and hasattr(act, "slots") and len(act.slots) > 0:
        arm.animation_data.action_slot = act.slots[0]

    # Mute IK & CopyRotation leg constraints when the action drives FK leg bones (Mocap_06 / Mocap_04),
    # otherwise stationary IK.Foot targets glue the lower body to the floor!
    saved_mute = []
    if mute_ik:
        for pb in arm.pose.bones:
            for c in pb.constraints:
                if c.type in ("IK", "COPY_ROTATION", "COPY_LOCATION", "LIMIT_ROTATION"):
                    saved_mute.append((c, c.mute))
                    c.mute = True

    scene = bpy.context.scene
    fps = scene.render.fps / max(1e-6, scene.render.fps_base)
    dt = 1.0 / fps
    f_start = int(round(act.frame_range[0]))
    f_end = int(round(act.frame_range[1]))
    n = f_end - f_start + 1

    # Compute VRM T-pose rest local offsets for VRMA skeleton
    rest_offsets = {}
    for b_name, _, p_name in BONE_MAP:
        if p_name is None:
            rest_offsets[b_name] = rest_pos[b_name].copy()
        else:
            rest_offsets[b_name] = rest_pos[b_name] - rest_pos[p_name]

    vrm_world = {b: np.zeros((n, 3, 3), dtype=float) for b, _, _ in BONE_MAP}
    hips_pos = np.zeros((n, 3), dtype=float)

    arm_world = np.array(arm.matrix_world.to_3x3(), dtype=float)
    for k, f in enumerate(range(f_start, f_end + 1)):
        scene.frame_set(f)
        bpy.context.view_layer.update()
        # Hips position in VRM Y-up
        p_b = np.array(arm.matrix_world @ arm.pose.bones["pelvis"].head, dtype=float)
        hips_pos[k] = C_B2V @ p_b
        for b_name, _, _ in BONE_MAP:
            pb = arm.pose.bones[b_name]
            R_b = arm_world @ np.array(pb.matrix.to_3x3(), dtype=float)
            # Exact VRM 1.0 normalized world rotation: C @ R_pose_blender @ R_vrm_rest^T
            R_vrm = (C_B2V @ R_b) @ rest_rot[b_name].T
            u, _, vt = np.linalg.svd(R_vrm)
            R_vrm = u @ vt
            if np.linalg.det(R_vrm) < 0:
                u[:, -1] *= -1
                R_vrm = u @ vt
            vrm_world[b_name][k] = R_vrm

    for c, m in saved_mute:
        c.mute = m

    # Keep horizontal hips centered around frame 0 (and gentle vertical motion anchored to rest hips height)
    hips_pos[:, 0] -= hips_pos[0, 0]
    hips_pos[:, 2] -= hips_pos[0, 2]
    hips_pos[:, 1] = rest_pos["pelvis"][1] + (hips_pos[:, 1] - hips_pos[0, 1])

    local_quats = {}
    for b_name, _, p_name in BONE_MAP:
        qs = np.zeros((n, 4), dtype=float)
        for k in range(n):
            if p_name is None:
                Rl = vrm_world[b_name][k]
            else:
                Rl = vrm_world[p_name][k].T @ vrm_world[b_name][k]
            q = mat_to_quat_xyzw(Rl)
            if k > 0 and np.dot(q, qs[k - 1]) < 0:
                q = -q
            qs[k] = q
        if loop_close and n > 2:
            # Make last frame smoothly match frame 0 for seamless looping idle
            q0 = qs[0]
            q_end = qs[-1] if np.dot(qs[-1], q0) >= 0 else -qs[-1]
            for k in range(n):
                u = k / (n - 1)
                # Gentle end-only closure over final 15% if slight mismatch
                if u > 0.85:
                    t = (u - 0.85) / 0.15
                    q_interp = qs[k] * (1 - t) + q0 * t
                    qs[k] = q_interp / max(np.linalg.norm(q_interp), 1e-12)
        local_quats[b_name] = qs

    out_path = OUT_DIR / out_name
    write_vrma(out_path, dt, local_quats, hips_pos, rest_offsets)
    yaws = [math.degrees(math.atan2(vrm_world["pelvis"][k][0, 2], vrm_world["pelvis"][k][2, 2])) for k in range(n)]
    leg_l = [math.degrees(math.acos(max(-1.0, min(1.0, float(np.trace(vrm_world["thigh.L"][k]) - 1) * 0.5)))) for k in range(n)]
    print(f"EXPORTED {out_name}: {n}f ({(n-1)*dt:.2f}s), size={out_path.stat().st_size}B, yaw=[{min(yaws):.1f},{max(yaws):.1f}], thighL_max={max(leg_l):.1f}deg")


rest_rot, rest_pos = load_vrm_rest_world()
arm = bpy.data.objects["DeepSeek · 行走骨架"]
export_action(arm, "Mocap_06_真人动捕优雅旋转舞", "mv-spin-dance.vrma", rest_rot, rest_pos, mute_ik=True)
export_action(arm, "Mocap_04_真人动捕优雅舞步", "mv-grace-dance.vrma", rest_rot, rest_pos, mute_ik=True)
export_action(arm, "Action_01_Idle_优雅叉腰呼吸", "mv-idle-akimbo.vrma", rest_rot, rest_pos, mute_ik=False, loop_close=True)
print("MV_DANCE_EXPORT_DONE")
