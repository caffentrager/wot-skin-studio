"""BigWorld .primitives_processed binary mesh parser.

Converts BigWorld Left-Handed Y-up (+X right, +Y up, +Z forward) with DirectX UVs
(v=0 top) into Three.js Right-Handed Y-up (-X right, +Y up, +Z forward) with OpenGL
UVs (v=0 bottom) and flipped triangle winding so left/right matches in-game exactly.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass
from typing import Dict, List, Tuple

import numpy as np

BINSECTION_MAGIC = b"\x65\x4e\xa1\x42"


@dataclass
class PrimitiveGroup:
    start_index: int
    n_primitives: int
    start_vertex: int
    n_vertices: int


@dataclass
class IndexBuffer:
    indices: np.ndarray  # uint32, shape (N,)
    groups: List[PrimitiveGroup]


@dataclass
class VertexBuffer:
    positions: np.ndarray  # float32, shape (V, 3) in Three.js RH coords
    normals: np.ndarray    # float32, shape (V, 3) normalized in Three.js RH coords
    uvs: np.ndarray        # float32, shape (V, 2) in OpenGL UV space (v flipped)


def parse_binsection(data: bytes) -> Dict[str, bytes]:
    """Read BigWorld BinSection container into {section_name: raw_bytes}."""
    if len(data) < 8 or data[:4] != BINSECTION_MAGIC:
        raise ValueError("Invalid BinSection magic in primitives_processed")

    index_table_len = struct.unpack_from("<I", data, len(data) - 4)[0]
    pos = len(data) - 4 - index_table_len
    end = len(data) - 4
    data_off = 4
    sections: Dict[str, bytes] = {}

    while pos < end:
        sec_len = struct.unpack_from("<I", data, pos)[0]
        pos += 20  # 4B len + 16B reserved/padding
        name_len = struct.unpack_from("<I", data, pos)[0]
        pos += 4
        name = data[pos : pos + name_len].decode("ascii", errors="replace")
        pos += name_len
        if pos % 4:
            pos += 4 - (pos % 4)
        sections[name] = data[data_off : data_off + sec_len]
        data_off += sec_len
        if data_off % 4:
            data_off += 4 - (data_off % 4)

    return sections


def parse_indices(raw: bytes) -> IndexBuffer:
    fmt = raw[:64].split(b"\x00", 1)[0].decode("ascii", errors="replace")
    n_indices, n_groups = struct.unpack_from("<II", raw, 64)

    if fmt == "list32":
        idx_dtype = np.dtype("<u4")
        idx_bytes = n_indices * 4
    else:
        idx_dtype = np.dtype("<u2")
        idx_bytes = n_indices * 2

    indices = np.frombuffer(raw, dtype=idx_dtype, count=n_indices, offset=72).astype(np.uint32)
    groups: List[PrimitiveGroup] = []
    grp_off = 72 + idx_bytes
    for g in range(n_groups):
        si, np_, sv, nv = struct.unpack_from("<4I", raw, grp_off + g * 16)
        groups.append(PrimitiveGroup(si, np_, sv, nv))

    return IndexBuffer(indices=indices, groups=groups)


def _unpack_packed_normal_u8(packed_bytes: np.ndarray) -> np.ndarray:
    """Unpack WoT set3 UBYTE4N normal: bytes (0..255) -> (-1..+1), normalized."""
    n = (packed_bytes[:, :3].astype(np.float32) - 127.5) / 127.5
    lengths = np.linalg.norm(n, axis=1, keepdims=True)
    lengths = np.where(lengths < 1e-6, 1.0, lengths)
    return n / lengths


def _unpack_packed_normal_11_11_10(packed_u32: np.ndarray) -> np.ndarray:
    """Fallback for legacy BigWorld 11-11-10 signed packed normals."""
    x = (packed_u32 & 0x7FF).astype(np.int32)
    y = ((packed_u32 >> 11) & 0x7FF).astype(np.int32)
    z = ((packed_u32 >> 22) & 0x3FF).astype(np.int32)
    x = np.where(x >= 1024, x - 2048, x).astype(np.float32) / 1023.0
    y = np.where(y >= 1024, y - 2048, y).astype(np.float32) / 1023.0
    z = np.where(z >= 512, z - 1024, z).astype(np.float32) / 511.0
    n = np.stack([x, y, z], axis=1)
    lengths = np.linalg.norm(n, axis=1, keepdims=True)
    lengths = np.where(lengths < 1e-6, 1.0, lengths)
    return n / lengths


def parse_vertices(raw: bytes) -> VertexBuffer:
    """Parse WoT BPVT (set3) or legacy vertex buffer in raw BigWorld LH space (UV v already GL-flipped)."""
    if raw[:4] == b"BPVT":
        orig_fmt = raw[4:68].split(b"\x00", 1)[0].decode("ascii", errors="replace")
        packed_fmt = raw[68:132].split(b"\x00", 1)[0].decode("ascii", errors="replace")
        count = struct.unpack_from("<I", raw, 132)[0]
        data_off = 136
        if count == 0:
            return VertexBuffer(
                np.zeros((0, 3), np.float32),
                np.zeros((0, 3), np.float32),
                np.zeros((0, 2), np.float32),
            )
        stride = (len(raw) - data_off) // count
        buf = np.frombuffer(raw, dtype=np.uint8, count=count * stride, offset=data_off).reshape(count, stride)

        pos = buf[:, 0:12].copy().view("<f4").reshape(count, 3)
        if "set3/" in packed_fmt:
            nrm = _unpack_packed_normal_u8(buf[:, 12:16])
        else:
            n_u32 = buf[:, 12:16].copy().view("<u4").reshape(count)
            nrm = _unpack_packed_normal_11_11_10(n_u32)
        uv = buf[:, 16:24].copy().view("<f4").reshape(count, 2)
    else:
        fmt = raw[:64].split(b"\x00", 1)[0].decode("ascii", errors="replace")
        count = struct.unpack_from("<I", raw, 64)[0]
        data_off = 68
        if count == 0:
            return VertexBuffer(
                np.zeros((0, 3), np.float32),
                np.zeros((0, 3), np.float32),
                np.zeros((0, 2), np.float32),
            )
        stride = (len(raw) - data_off) // count
        buf = np.frombuffer(raw, dtype=np.uint8, count=count * stride, offset=data_off).reshape(count, stride)
        pos = buf[:, 0:12].copy().view("<f4").reshape(count, 3)
        if stride >= 32 and "tb" in fmt and stride in (32, 37, 40):
            nrm = _unpack_packed_normal_u8(buf[:, 12:16])
            uv = buf[:, 16:24].copy().view("<f4").reshape(count, 2)
        else:
            nrm = buf[:, 12:24].copy().view("<f4").reshape(count, 3)
            uv = buf[:, 24:32].copy().view("<f4").reshape(count, 2)

    # Convert DirectX UV (v=0 top) -> OpenGL/Three.js UV (v=0 bottom)
    uv[:, 1] = 1.0 - uv[:, 1]

    return VertexBuffer(positions=pos, normals=nrm, uvs=uv)


def extract_submesh(
    sections: Dict[str, bytes],
    vertices_name: str,
    primitive_name: str,
    group_index: int,
    bone_world_matrix: np.ndarray | None = None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Extract a single primitiveGroup's (positions, normals, uvs, indices) in Three.js RH space.

    Applies the renderSet's BigWorld node/BlendBone world matrix first (critical for skinned
    guns and chassis whose BlendBones carry a Z-reflection diag(1,1,-1)), then converts
    BigWorld LH -> Three.js RH (negate X) and ensures CCW front-facing triangle winding.
    """
    if vertices_name not in sections or primitive_name not in sections:
        raise KeyError(f"Missing section {vertices_name} or {primitive_name} in primitives")

    vbuf = parse_vertices(sections[vertices_name])
    ibuf = parse_indices(sections[primitive_name])

    if group_index < 0 or group_index >= len(ibuf.groups):
        raise IndexError(f"Primitive group {group_index} out of range ({len(ibuf.groups)})")

    grp = ibuf.groups[group_index]
    tri_end = min(len(ibuf.indices), grp.start_index + grp.n_primitives * 3)
    tri_indices = ibuf.indices[grp.start_index : tri_end]
    v_start = max(0, min(grp.start_vertex, len(vbuf.positions)))
    v_end = max(v_start, min(grp.start_vertex + grp.n_vertices, len(vbuf.positions)))
    v_count = v_end - v_start
    if v_count <= 0 or len(tri_indices) < 3:
        return (
            np.zeros((0, 3), np.float32),
            np.zeros((0, 3), np.float32),
            np.zeros((0, 2), np.float32),
            np.zeros((0,), np.uint32),
        )

    pos = np.array(vbuf.positions[v_start:v_end], dtype=np.float32, copy=True)
    nrm = np.array(vbuf.normals[v_start:v_end], dtype=np.float32, copy=True)
    uv = np.ascontiguousarray(vbuf.uvs[v_start:v_end], dtype=np.float32)

    # 1. Apply BigWorld node/BlendBone world transform (row-vector convention)
    if bone_world_matrix is not None:
        rot = bone_world_matrix[:3, :3]
        trans = bone_world_matrix[3, :3]
        pos = pos @ rot + trans
        # Normals transform by inverse-transpose of 3x3 (for orthogonal/reflection matrices, same as rot)
        nrm = nrm @ rot
        lens = np.linalg.norm(nrm, axis=1, keepdims=True)
        nrm = nrm / np.where(lens < 1e-6, 1.0, lens)

    # 2. Convert BigWorld LH (+X right, +Y up, +Z fwd) -> Three.js RH (-X right, +Y up, +Z fwd)
    pos[:, 0] = -pos[:, 0]
    nrm[:, 0] = -nrm[:, 0]
    pos = np.ascontiguousarray(pos, dtype=np.float32)
    nrm = np.ascontiguousarray(nrm, dtype=np.float32)

    # 3. Rebase indices with bounds validation and guarantee CCW front-facing winding matching vertex normals
    n_tri_full = (len(tri_indices) // 3) * 3
    raw_tris = tri_indices[:n_tri_full].reshape(-1, 3).astype(np.int64) - int(v_start)
    valid_mask = np.all((raw_tris >= 0) & (raw_tris < v_count), axis=1)
    tris = raw_tris[valid_mask].astype(np.uint32)
    if len(tris) > 0:
        sample = tris[: min(len(tris), 2048)]
        v0, v1, v2 = pos[sample[:, 0]], pos[sample[:, 1]], pos[sample[:, 2]]
        cross = np.cross(v1 - v0, v2 - v0)
        tn = nrm[sample[:, 0]] + nrm[sample[:, 1]] + nrm[sample[:, 2]]
        dots = np.sum(cross * tn, axis=1)
        if int(np.sum(dots < 0)) > int(np.sum(dots > 0)):
            tris = tris[:, [0, 2, 1]]

    out_idx = np.ascontiguousarray(tris.reshape(-1), dtype=np.uint32)
    return pos, nrm, uv, out_idx
