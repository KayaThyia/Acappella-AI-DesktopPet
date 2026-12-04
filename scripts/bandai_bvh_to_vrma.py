"""Convert Bandai Namco Research Motion Dataset (CC BY-NC 4.0) BVH clips to VRM 1.0 (.vrma)."""
import json
import math
import struct
from pathlib import Path
import numpy as np

BVH_DIR = Path(r"d:\Gemini\动漫mv\DeepSeek_DesktopPet\.local\bandai_bvh")
OUT_DIR = Path(r"d:\Gemini\动漫mv\DeepSeek_DesktopPet\public\vrma")
OUT_DIR.mkdir(parents=True, exist_ok=True)

# Exact VRM 1.0 humanoid bone map (BVH name -> VRM humanoid name)
BONE_MAP = [
    ("Hips", "hips", None),
    ("Spine", "spine", "Hips"),
    ("Chest", "chest", "Spine"),
    ("Neck", "neck", "Chest"),
    ("Head", "head", "Neck"),
    ("Shoulder_L", "leftShoulder", "Chest"),
    ("UpperArm_L", "leftUpperArm", "Shoulder_L"),
    ("LowerArm_L", "leftLowerArm", "UpperArm_L"),
    ("Hand_L", "leftHand", "LowerArm_L"),
    ("Shoulder_R", "rightShoulder", "Chest"),
    ("UpperArm_R", "rightUpperArm", "Shoulder_R"),
    ("LowerArm_R", "rightLowerArm", "UpperArm_R"),
    ("Hand_R", "rightHand", "LowerArm_R"),
    ("UpperLeg_L", "leftUpperLeg", "Hips"),
    ("LowerLeg_L", "leftLowerLeg", "UpperLeg_L"),
    ("Foot_L", "leftFoot", "LowerLeg_L"),
    ("Toes_L", "leftToes", "Foot_L"),
    ("UpperLeg_R", "rightUpperLeg", "Hips"),
    ("LowerLeg_R", "rightLowerLeg", "UpperLeg_R"),
    ("Foot_R", "rightFoot", "LowerLeg_R"),
    ("Toes_R", "rightToes", "Foot_R"),
]

# Verified exact T-pose signed permutation matrices (columns = world axes of Bandai local X,Y,Z; det = +1)
R_TPOSE = {
    "Hips": np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]], float),
    "Spine": np.array([[0, 0, 1], [1, 0, 0], [0, 1, 0]], float),
    "Chest": np.array([[0, 0, 1], [1, 0, 0], [0, 1, 0]], float),
    "Neck": np.array([[0, 0, 1], [1, 0, 0], [0, 1, 0]], float),
    "Head": np.array([[0, 0, 1], [1, 0, 0], [0, 1, 0]], float),
    "Shoulder_L": np.eye(3, dtype=float),
    "UpperArm_L": np.eye(3, dtype=float),
    "LowerArm_L": np.eye(3, dtype=float),
    "Hand_L": np.eye(3, dtype=float),
    "Shoulder_R": np.diag([1.0, -1.0, -1.0]),
    "UpperArm_R": np.diag([1.0, -1.0, -1.0]),
    "LowerArm_R": np.diag([1.0, -1.0, -1.0]),
    "Hand_R": np.diag([1.0, -1.0, -1.0]),
    "UpperLeg_L": np.array([[0, 1, 0], [-1, 0, 0], [0, 0, 1]], float),
    "LowerLeg_L": np.array([[0, 1, 0], [-1, 0, 0], [0, 0, 1]], float),
    "Foot_L": np.array([[0, 1, 0], [-1, 0, 0], [0, 0, 1]], float),
    "Toes_L": np.array([[0, 1, 0], [-1, 0, 0], [0, 0, 1]], float),
    "UpperLeg_R": np.array([[0, 1, 0], [1, 0, 0], [0, 0, -1]], float),
    "LowerLeg_R": np.array([[0, 1, 0], [1, 0, 0], [0, 0, -1]], float),
    "Foot_R": np.array([[0, 1, 0], [1, 0, 0], [0, 0, -1]], float),
    "Toes_R": np.array([[0, 1, 0], [1, 0, 0], [0, 0, -1]], float),
}

# Standard VRM T-pose rest offsets (metres, Y-up, +Z forward, +X left)
REST_POS = {
    "Hips": [0.0, 0.90, 0.0],
    "Spine": [0.0, 0.14, 0.0],
    "Chest": [0.0, 0.12, 0.0],
    "Neck": [0.0, 0.16, 0.0],
    "Head": [0.0, 0.08, 0.0],
    "Shoulder_L": [0.05, 0.12, 0.0],
    "UpperArm_L": [0.08, 0.0, 0.0],
    "LowerArm_L": [0.24, 0.0, 0.0],
    "Hand_L": [0.22, 0.0, 0.0],
    "Shoulder_R": [-0.05, 0.12, 0.0],
    "UpperArm_R": [-0.08, 0.0, 0.0],
    "LowerArm_R": [-0.24, 0.0, 0.0],
    "Hand_R": [-0.22, 0.0, 0.0],
    "UpperLeg_L": [0.08, -0.05, 0.0],
    "LowerLeg_L": [0.0, -0.40, 0.0],
    "Foot_L": [0.0, -0.40, 0.0],
    "Toes_L": [0.0, -0.05, 0.11],
    "UpperLeg_R": [-0.08, -0.05, 0.0],
    "LowerLeg_R": [0.0, -0.40, 0.0],
    "Foot_R": [0.0, -0.40, 0.0],
    "Toes_R": [0.0, -0.05, 0.11],
}


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]], float)


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], float)


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], float)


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
    q = np.array([x, y, z, w], float)
    return q / max(np.linalg.norm(q), 1e-12)


def q_mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ], float)


def q_conj(q):
    return np.array([-q[0], -q[1], -q[2], q[3]], float)


def q_slerp(q0, q1, t):
    d = float(np.dot(q0, q1))
    if d < 0.0:
        q1 = -q1
        d = -d
    if d > 0.9995:
        q = q0 + t * (q1 - q0)
        return q / np.linalg.norm(q)
    th = math.acos(max(-1.0, min(1.0, d)))
    s = math.sin(th)
    return (math.sin((1.0 - t) * th) * q0 + math.sin(t * th) * q1) / s


def parse_bvh(path: Path):
    lines = path.read_text(encoding="utf-8").splitlines()
    joints, stack, i = [], [], 0
    while i < len(lines):
        s = lines[i].strip()
        if s.startswith(("ROOT", "JOINT")):
            joints.append({"name": s.split()[-1], "parent": stack[-1] if stack else -1, "offset": np.zeros(3), "ch": []})
            stack.append(len(joints) - 1)
        elif s.startswith("End Site"):
            stack.append(-2)
        elif s.startswith("OFFSET") and stack and stack[-1] >= 0:
            joints[stack[-1]]["offset"] = np.array([float(x) for x in s.split()[1:4]])
        elif s.startswith("CHANNELS") and stack and stack[-1] >= 0:
            joints[stack[-1]]["ch"] = s.split()[2:]
        elif s == "}":
            stack.pop()
        elif s == "MOTION":
            break
        i += 1
    n_frames = int(lines[i + 1].split()[-1])
    dt = float(lines[i + 2].split()[-1])
    frames = np.array([[float(x) for x in l.split()] for l in lines[i + 3 : i + 3 + n_frames]], float)
    return joints, dt, frames


def compute_vrm_tracks(path: Path, loop: bool, trim=None):
    joints, dt, frames = parse_bvh(path)
    name_to_idx = {j["name"]: idx for idx, j in enumerate(joints)}
    n = len(frames)

    # Full FK over all frames
    world_pos = np.zeros((n, len(joints), 3), float)
    world_rot = np.zeros((n, len(joints), 3, 3), float)
    for f in range(n):
        off = 0
        for idx, j in enumerate(joints):
            p = j["offset"].copy()
            R = np.eye(3)
            for ch in j["ch"]:
                v = frames[f, off]
                off += 1
                if ch == "Xposition": p[0] = v
                elif ch == "Yposition": p[1] = v
                elif ch == "Zposition": p[2] = v
                elif ch == "Zrotation": R = R @ rot_z(math.radians(v))
                elif ch == "Xrotation": R = R @ rot_x(math.radians(v))
                elif ch == "Yrotation": R = R @ rot_y(math.radians(v))
            if j["parent"] < 0:
                world_pos[f, idx] = p
                world_rot[f, idx] = R
            else:
                pr = world_rot[f, j["parent"]]
                pp = world_pos[f, j["parent"]]
                world_pos[f, idx] = pp + pr @ p
                world_rot[f, idx] = pr @ R

    # Auto-calibrate Foot_L/Foot_R/Toes rest pitch from the flattest ground-contact stance frames!
    r_tpose = {k: v.copy() for k, v in R_TPOSE.items()}
    for side in ("L", "R"):
        fi = name_to_idx[f"Foot_{side}"]
        ti = name_to_idx[f"Toes_{side}"]
        # Stance frames = lowest 20% foot height in middle segment
        mid_lo, mid_hi = int(n * 0.2), int(n * 0.8)
        fy = world_pos[mid_lo:mid_hi, fi, 1]
        flat_idx = mid_lo + np.argsort(fy)[: max(5, len(fy) // 6)]
        # Measure average ankle pitch in our base T-pose frame during flat ground contact
        pitches = []
        for f in flat_idx:
            Rv = world_rot[f, fi] @ R_TPOSE[f"Foot_{side}"].T
            # Forward vector (col 2) tilt around X: pitch = atan2(-Rv[1,2], Rv[2,2])
            pitches.append(math.atan2(-Rv[1, 2], Rv[2, 2]))
        avg_pitch = float(np.median(pitches))
        # Rotate Foot/Toes rest calibration so flat stance gives 0 pitch (soles flat on taskbar!)
        corr = rot_x(avg_pitch)
        r_tpose[f"Foot_{side}"] = corr @ R_TPOSE[f"Foot_{side}"]
        r_tpose[f"Toes_{side}"] = corr @ R_TPOSE[f"Toes_{side}"]

    # Convert to VRM world rotations & local quaternions
    vrm_world = {}
    for bvh_name, _, _ in BONE_MAP:
        idx = name_to_idx[bvh_name]
        rt_T = r_tpose[bvh_name].T
        vrm_world[bvh_name] = np.einsum("fij,jk->fik", world_rot[:, idx], rt_T)

    # For walking clips, remove average heading yaw so character walks strictly along +Z
    hips_pos_m = world_pos[:, name_to_idx["Hips"]] * 0.01  # cm -> m
    if loop and n > 60:
        d_walk = hips_pos_m[int(n * 0.75)] - hips_pos_m[int(n * 0.25)]
        heading = math.atan2(d_walk[0], d_walk[2])
        if abs(heading) > 0.02 and np.hypot(d_walk[0], d_walk[2]) > 0.3:
            R_unyaw = rot_y(-heading)
            for bvh_name in vrm_world:
                vrm_world[bvh_name] = np.einsum("ij,fjk->fik", R_unyaw, vrm_world[bvh_name])
            hips_pos_m = (hips_pos_m - hips_pos_m[0]) @ R_unyaw.T + hips_pos_m[0]

    # For non-looping one-shot slices (like dances), align starting facing direction cleanly toward +Z
    if not loop and trim is not None:
        f0_chk = max(0, min(n - 2, trim[0]))
        fwd0 = vrm_world["Hips"][f0_chk][:, 2]
        start_yaw = math.atan2(fwd0[0], fwd0[2])
        if abs(start_yaw) > 0.12:
            R_align = rot_y(-start_yaw)
            for bvh_name in vrm_world:
                vrm_world[bvh_name] = np.einsum("ij,fjk->fik", R_align, vrm_world[bvh_name])
            hips_pos_m = (hips_pos_m - hips_pos_m[f0_chk]) @ R_align.T + hips_pos_m[f0_chk]

    local_quats = {}
    for bvh_name, _, parent_name in BONE_MAP:
        qs = np.zeros((n, 4), float)
        for f in range(n):
            if parent_name is None:
                Rl = vrm_world[bvh_name][f]
            else:
                Rl = vrm_world[parent_name][f].T @ vrm_world[bvh_name][f]
            q = mat_to_quat_xyzw(Rl)
            if f > 0 and np.dot(q, qs[f - 1]) < 0:
                q = -q
            qs[f] = q
        local_quats[bvh_name] = qs

    # If looping walk, find the cleanest seamless 1-cycle (2-step) or 2-cycle (4-step) window!
    if loop:
        key_bones = ["UpperLeg_L", "LowerLeg_L", "UpperLeg_R", "LowerLeg_R", "UpperArm_L", "UpperArm_R", "Hips", "Spine"]
        feat = np.concatenate([local_quats[b] for b in key_bones], axis=1)
        lo_start = max(15, int(n * 0.16))
        hi_end = min(n - 15, int(n * 0.86))
        best = None
        for f0 in range(lo_start, hi_end - 30):
            for length in range(28, min(72, hi_end - f0)):
                f1 = f0 + length
                # Compare pose + first-order velocity so left/right phase matches identically!
                d_pos = np.linalg.norm(feat[f1] - feat[f0])
                d_vel = np.linalg.norm((feat[f1 + 1] - feat[f1 - 1]) - (feat[f0 + 1] - feat[f0 - 1]))
                score = d_pos + 0.7 * d_vel
                if best is None or score < best[0]:
                    best = (score, f0, f1)
        score, f0, f1 = best
        seg_n = f1 - f0 + 1
        # Slice & apply smooth cyclic closure over the whole loop so frame 0 == frame -1 seamlessly
        for b in local_quats:
            qs = local_quats[b][f0 : f1 + 1].copy()
            # Ensure continuity
            for k in range(1, seg_n):
                if np.dot(qs[k], qs[k - 1]) < 0:
                    qs[k] = -qs[k]
            q_err = q_mul(q_conj(qs[-1]), qs[0])
            if q_err[3] < 0:
                q_err = -q_err
            ident = np.array([0.0, 0.0, 0.0, 1.0])
            for k in range(seg_n):
                u = k / max(1, seg_n - 1)
                qs[k] = q_mul(qs[k], q_slerp(ident, q_err, u))
            local_quats[b] = qs
        hp = hips_pos_m[f0 : f1 + 1].copy()
        # Keep only natural vertical Y bob centered around rest 0.90m; lock X/Z to 0
        hp[:, 0] = 0.0
        hp[:, 2] = 0.0
        y_err = hp[0, 1] - hp[-1, 1]
        for k in range(seg_n):
            hp[k, 1] += y_err * (k / max(1, seg_n - 1))
        hp[:, 1] = 0.90 + (hp[:, 1] - np.mean(hp[:, 1]))
        hips_pos_m = hp
        print(f"  LOOP {path.name}: frames {f0}..{f1} ({seg_n}f = {(seg_n-1)*dt:.2f}s, match_score={score:.3f})")
    else:
        # Non-looping one-shot (bow / bye): optionally trim dead lead-in / tail frames
        f0, f1 = trim if trim else (0, n - 1)
        f0 = max(0, min(n - 2, f0))
        f1 = max(f0 + 1, min(n - 1, f1))
        for b in local_quats:
            local_quats[b] = local_quats[b][f0 : f1 + 1].copy()
        hp = hips_pos_m[f0 : f1 + 1].copy()
        hp[:, 0] -= hp[0, 0]
        hp[:, 2] -= hp[0, 2]
        hp[:, 1] = 0.90 + (hp[:, 1] - hp[0, 1])
        hips_pos_m = hp
        seg_n = len(hp)
        print(f"  SHOT {path.name}: frames {f0}..{f1} ({seg_n}f = {(seg_n-1)*dt:.2f}s)")

    return dt, local_quats, hips_pos_m


def write_vrma(out_path: Path, dt: float, local_quats: dict, hips_pos: np.ndarray):
    n = len(hips_pos)
    times = (np.arange(n, dtype=np.float32) * float(dt))

    # Build glTF nodes hierarchy
    nodes = []
    bvh_to_node = {}
    children_map = {b: [] for b, _, _ in BONE_MAP}
    for idx, (bvh_name, vrm_name, parent_name) in enumerate(BONE_MAP):
        bvh_to_node[bvh_name] = idx
        if parent_name is not None:
            children_map[parent_name].append(idx)

    human_bones = {}
    for idx, (bvh_name, vrm_name, _) in enumerate(BONE_MAP):
        node = {
            "name": vrm_name,
            "translation": REST_POS[bvh_name],
        }
        if children_map[bvh_name]:
            node["children"] = children_map[bvh_name]
        nodes.append(node)
        human_bones[vrm_name] = {"node": idx}

    # Pack binary buffer
    bin_chunks = []
    buffer_views = []
    accessors = []
    byte_offset = 0

    def add_accessor(arr: np.ndarray, acc_type: str):
        nonlocal byte_offset
        arr32 = np.ascontiguousarray(arr, dtype=np.float32)
        raw = arr32.tobytes()
        pad = (4 - (len(raw) % 4)) % 4
        bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": byte_offset, "byteLength": len(raw)})
        acc = {
            "bufferView": bv_idx,
            "componentType": 5126,
            "count": int(arr32.shape[0]),
            "type": acc_type,
        }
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
    samplers = []
    channels = []

    # Hips translation
    pos_acc = add_accessor(hips_pos, "VEC3")
    samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": pos_acc})
    channels.append({"sampler": len(samplers) - 1, "target": {"node": 0, "path": "translation"}})

    # All 21 bone rotations
    for idx, (bvh_name, _, _) in enumerate(BONE_MAP):
        rot_acc = add_accessor(local_quats[bvh_name], "VEC4")
        samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": rot_acc})
        channels.append({"sampler": len(samplers) - 1, "target": {"node": idx, "path": "rotation"}})

    bin_blob = b"".join(bin_chunks)
    gltf = {
        "asset": {"version": "2.0", "generator": "bandai_bvh_to_vrma.py (CC BY-NC 4.0 Bandai Namco Research)"},
        "extensionsUsed": ["VRMC_vrm_animation"],
        "extensions": {
            "VRMC_vrm_animation": {
                "specVersion": "1.0",
                "humanoid": {"humanBones": human_bones},
            }
        },
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "animations": [{"name": out_path.stem, "channels": channels, "samplers": samplers}],
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * json_pad
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    header = struct.pack("<III", 0x46546C67, 2, total_len)
    c0 = struct.pack("<II", len(json_bytes), 0x4E4F534A)
    c1 = struct.pack("<II", len(bin_blob), 0x004E4942)
    out_path.write_bytes(header + c0 + json_bytes + c1 + bin_blob)


JOBS = [
    ("dataset-1_walk_feminine_001.bvh", "bandai-walk-feminine.vrma", True, None),
    ("dataset-1_walk_happy_001.bvh", "bandai-walk-happy.vrma", True, None),
    ("dataset-1_walk_childish_001.bvh", "bandai-walk-childish.vrma", True, None),
    ("dataset-1_walk_musical_001.bvh", "bandai-walk-musical.vrma", True, None),
    ("dataset-1_walk_not-confident_001.bvh", "bandai-walk-shy.vrma", True, None),
    ("dataset-1_bow_feminine_001.bvh", "bandai-bow-feminine.vrma", False, (12, 160)),
    ("dataset-1_bye_feminine_001.bvh", "bandai-bye-feminine.vrma", False, (16, 258)),
    ("dataset-1_guide_feminine_001.bvh", "bandai-guide-feminine.vrma", False, (20, 225)),
    ("dataset-2_raise-up-both-hands_feminine_001.bvh", "bandai-raise-hands.vrma", False, (0, 70)),
    ("dataset-2_wave-both-hands_feminine_001.bvh", "bandai-wave-both.vrma", False, (10, 195)),
    ("dataset-1_dance-long_normal_001.bvh", "bandai-dance.vrma", False, (2220, 2430)),
    ("dataset-1_dance-short_normal_001.bvh", "bandai-dance-idol.vrma", False, (375, 585)),
    ("dataset-1_dance-long_normal_001.bvh", "bandai-dance-stage.vrma", False, (3840, 4050)),
    ("dataset-1_dance-long_normal_001.bvh", "bandai-dance-gentle.vrma", False, (3525, 3735)),
]

if __name__ == "__main__":
    for src, dst, is_loop, trim in JOBS:
        dt, lq, hp = compute_vrm_tracks(BVH_DIR / src, is_loop, trim)
        out = OUT_DIR / dst
        write_vrma(out, dt, lq, hp)
        print(f"  WROTE {dst} ({out.stat().st_size} bytes)")
    print("ALL_BANDAI_VRMA_DONE")
