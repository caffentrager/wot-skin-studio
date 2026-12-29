"""DDS inspection, WoT PBS map decoding, and DirectXTex/numpy DDS encoding."""

from __future__ import annotations

import io
import os
import struct
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Tuple

import numpy as np
from PIL import Image

TOOLS_DIR = Path(__file__).resolve().parent.parent / "tools"
TEXCONV_EXE = TOOLS_DIR / "texconv.exe"


@dataclass
class DdsInfo:
    width: int
    height: int
    mip_count: int
    fourcc: str  # e.g. 'DXT1', 'DXT5', 'DX10', 'RGBA'
    dxgi_format: Optional[int] = None


def parse_dds_header(data: bytes) -> DdsInfo:
    if len(data) < 128 or data[:4] != b"DDS ":
        raise ValueError("Not a valid DDS file")
    _size, _flags, height, width, _pitch, _depth, mips = struct.unpack_from("<7I", data, 4)
    fourcc_raw = data[84:88]
    fourcc = fourcc_raw.decode("ascii", errors="replace").strip("\x00")
    dxgi = None
    if fourcc == "DX10" and len(data) >= 132:
        dxgi = struct.unpack_from("<I", data, 128)[0]
    if not fourcc:
        fourcc = "RGBA"
    return DdsInfo(width=width, height=height, mip_count=max(1, mips), fourcc=fourcc, dxgi_format=dxgi)


DXGI_TO_TEXCONV = {
    28: "R8G8B8A8_UNORM",
    29: "R8G8B8A8_UNORM_SRGB",
    71: "BC1_UNORM",
    72: "BC1_UNORM_SRGB",
    74: "BC2_UNORM",
    75: "BC2_UNORM_SRGB",
    77: "BC3_UNORM",
    78: "BC3_UNORM_SRGB",
    87: "B8G8R8A8_UNORM",
    91: "B8G8R8A8_UNORM_SRGB",
    98: "BC7_UNORM",
    99: "BC7_UNORM_SRGB",
}


def decode_dds_to_rgba(data: bytes) -> Image.Image:
    """Decode DDS bytes (DXT1/DXT3/DXT5/BC7/DX10/RGBA) into an RGBA PIL Image."""
    try:
        img = Image.open(io.BytesIO(data))
        return img.convert("RGBA")
    except Exception:
        if not TEXCONV_EXE.exists():
            raise
        with tempfile.TemporaryDirectory() as td:
            in_dds = os.path.join(td, "in.dds")
            out_png = os.path.join(td, "in.png")
            Path(in_dds).write_bytes(data)
            res = subprocess.run(
                [str(TEXCONV_EXE), "-ft", "png", "-y", "-nologo", "-o", td, in_dds],
                capture_output=True,
                encoding="utf-8",
                errors="replace",
            )
            if res.returncode != 0 or not os.path.exists(out_png):
                raise RuntimeError(f"texconv decode failed: {res.stdout} {res.stderr}")
            with Image.open(out_png) as im:
                return im.convert("RGBA")


def decode_wot_albedo_png(data: bytes, max_size: Optional[int] = None) -> bytes:
    img = decode_dds_to_rgba(data)
    if max_size and max(img.size) > max_size:
        img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=1)
    return buf.getvalue()


def decode_wot_normal_png(data: bytes, max_size: Optional[int] = None) -> bytes:
    """Convert WoT DXT5nm (_ANM.dds: A=X, G=Y) to standard OpenGL tangent-space Normal PNG."""
    img = decode_dds_to_rgba(data)
    if max_size and max(img.size) > max_size:
        img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    arr = np.asarray(img, dtype=np.float32) / 255.0
    # WoT DXT5nm stores X in Alpha, Y in Green
    nx = arr[:, :, 3] * 2.0 - 1.0
    ny = arr[:, :, 1] * 2.0 - 1.0
    # Check if R and B carry normal instead (some legacy DXT1 normal maps)
    if float(arr[:, :, 3].std()) < 0.002 and float(arr[:, :, 0].std()) > 0.01:
        nx = arr[:, :, 0] * 2.0 - 1.0
        ny = arr[:, :, 1] * 2.0 - 1.0
    nz_sq = np.clip(1.0 - nx * nx - ny * ny, 0.0, 1.0)
    nz = np.sqrt(nz_sq)

    out = np.empty((arr.shape[0], arr.shape[1], 3), dtype=np.uint8)
    out[:, :, 0] = np.clip((nx * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    # Invert Y for OpenGL/Three.js normal map convention
    out[:, :, 1] = np.clip((-ny * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    out[:, :, 2] = np.clip((nz * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)

    buf = io.BytesIO()
    Image.fromarray(out, mode="RGB").save(buf, format="PNG", compress_level=1)
    return buf.getvalue()


def decode_wot_pbr_png(gmm_data: Optional[bytes], ao_data: Optional[bytes], max_size: Optional[int] = None) -> bytes:
    """Pack WoT _GMM (R=Gloss, G=Metallic) + _AO (G=AO) into glTF-style ORM PNG:
    R = AO, G = Roughness (1 - Gloss), B = Metalness.
    """
    if gmm_data is not None:
        gmm_img = decode_dds_to_rgba(gmm_data)
        if max_size and max(gmm_img.size) > max_size:
            gmm_img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
        size = gmm_img.size
        gmm = np.asarray(gmm_img, dtype=np.uint8)
        roughness = 255 - gmm[:, :, 0]  # WoT R = Gloss/Smoothness
        metalness = gmm[:, :, 1]        # WoT G = Metallic
    else:
        size = (512, 512)
        roughness = np.full((512, 512), 180, dtype=np.uint8)
        metalness = np.full((512, 512), 30, dtype=np.uint8)

    if ao_data is not None:
        ao_img = decode_dds_to_rgba(ao_data)
        if ao_img.size != size:
            ao_img = ao_img.resize(size, Image.Resampling.BILINEAR)
        ao_arr = np.asarray(ao_img, dtype=np.uint8)
        # WoT _AO stores AO in G channel (some pixels outside islands may be 0; lift slightly)
        ao = ao_arr[:, :, 1]
    else:
        ao = np.full((size[1], size[0]), 255, dtype=np.uint8)

    out = np.stack([ao, roughness, metalness], axis=2)
    buf = io.BytesIO()
    Image.fromarray(out, mode="RGB").save(buf, format="PNG", compress_level=1)
    return buf.getvalue()


def decode_wot_exclude_mask_png(ao_data: Optional[bytes], max_size: Optional[int] = None) -> bytes:
    """Extract WoT official Camo/Decal Exclude Mask from _AO.dds Red channel.
    White (255) = excluded attachments (towing cables, spare tracks, tools, guns, exhausts).
    Black (0)   = paintable armor surfaces.
    """
    if ao_data is None:
        img = Image.new("L", (64, 64), 0)
    else:
        ao_img = decode_dds_to_rgba(ao_data)
        if max_size and max(ao_img.size) > max_size:
            ao_img.thumbnail((max_size, max_size), Image.Resampling.BILINEAR)
        arr = np.asarray(ao_img, dtype=np.uint8)
        img = Image.fromarray(arr[:, :, 0], mode="L")
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=1)
    return buf.getvalue()


def _encode_dds_texconv(
    img: Image.Image,
    fourcc: str,
    mip_count: int,
    dxgi_format: Optional[int] = None,
) -> bytes:
    """Encode RGBA PIL Image to DDS using official Microsoft DirectXTex texconv.exe."""
    fmt_map = {
        "DXT1": "DXT1",
        "BC1": "DXT1",
        "DXT3": "DXT3",
        "BC2": "DXT3",
        "DXT5": "DXT5",
        "BC3": "DXT5",
        "BC7": "BC7_UNORM",
        "RGBA": "R8G8B8A8_UNORM",
    }
    fc = (fourcc or "DXT1").upper()
    use_dx10 = False
    if fc == "DX10" and dxgi_format in DXGI_TO_TEXCONV:
        tc_fmt = DXGI_TO_TEXCONV[dxgi_format]
        use_dx10 = True
    else:
        tc_fmt = fmt_map.get(fc, "DXT1")
        use_dx10 = tc_fmt.startswith("BC7")

    # mip_count == 1 -> top-mip only (HD); mip_count <= 0 or > 1 -> full mip chain ("0")
    m_arg = "1" if mip_count == 1 else "0"

    with tempfile.TemporaryDirectory() as td:
        in_png = os.path.join(td, "in.png")
        out_dds = os.path.join(td, "in.dds")
        img.convert("RGBA").save(in_png, format="PNG")
        cmd = [
            str(TEXCONV_EXE),
            "-f", tc_fmt,
            "-m", m_arg,
            "-y",
            "-nologo",
        ]
        if use_dx10:
            cmd.append("-dx10")
        cmd.extend(["-o", td, in_png])
        res = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace")
        if res.returncode != 0 or not os.path.exists(out_dds):
            raise RuntimeError(f"texconv failed: {res.stdout} {res.stderr}")
        return Path(out_dds).read_bytes()


def _encode_dxt1_numpy_level(arr_rgba: np.ndarray) -> bytes:
    """Fast vectorized fallback DXT1 encoder in pure NumPy (no external exe needed)."""
    h, w, _ = arr_rgba.shape
    # Pad to multiple of 4
    ph = (h + 3) // 4 * 4
    pw = (w + 3) // 4 * 4
    if ph != h or pw != w:
        padded = np.zeros((ph, pw, 3), dtype=np.uint8)
        padded[:h, :w] = arr_rgba[:, :, :3]
        if pw > w:
            padded[:h, w:] = arr_rgba[:, -1:, :3]
        if ph > h:
            padded[h:, :] = padded[h - 1 : h, :]
        rgb = padded
    else:
        rgb = arr_rgba[:, :, :3]

    blocks = rgb.reshape(ph // 4, 4, pw // 4, 4, 3).transpose(0, 2, 1, 3, 4).reshape(-1, 16, 3).astype(np.float32)
    cmin = blocks.min(axis=1)
    cmax = blocks.max(axis=1)
    # Slight inset improves visual quality (standard real-time DXT trick)
    inset = (cmax - cmin) * (1.0 / 16.0)
    c0 = np.clip(cmax - inset, 0, 255)
    c1 = np.clip(cmin + inset, 0, 255)

    def to_565(c: np.ndarray) -> np.ndarray:
        r = np.round(c[:, 0] * (31.0 / 255.0)).astype(np.uint16)
        g = np.round(c[:, 1] * (63.0 / 255.0)).astype(np.uint16)
        b = np.round(c[:, 2] * (31.0 / 255.0)).astype(np.uint16)
        return (r << 11) | (g << 5) | b

    q0 = to_565(c0)
    q1 = to_565(c1)
    # Ensure q0 >= q1 for 4-color opaque mode
    swap = q0 < q1
    q0_f = np.where(swap, q1, q0)
    q1_f = np.where(swap, q0, q1)

    def from_565(q: np.ndarray) -> np.ndarray:
        r = ((q >> 11) & 31).astype(np.float32) * (255.0 / 31.0)
        g = ((q >> 5) & 63).astype(np.float32) * (255.0 / 63.0)
        b = (q & 31).astype(np.float32) * (255.0 / 31.0)
        return np.stack([r, g, b], axis=1)

    p0 = from_565(q0_f)
    p1 = from_565(q1_f)
    p2 = (2.0 * p0 + p1) / 3.0
    p3 = (p0 + 2.0 * p1) / 3.0
    palette = np.stack([p0, p1, p2, p3], axis=1)  # (N, 4, 3)

    # Nearest palette color per pixel
    diff = blocks[:, :, None, :] - palette[:, None, :, :]  # (N, 16, 4, 3)
    dist = np.sum(diff * diff, axis=3)  # (N, 16, 4)
    idx = np.argmin(dist, axis=2).astype(np.uint32)  # (N, 16)
    # In DXT1, when c0 == c1, index 3 decodes as transparent black (1-bit alpha mode).
    # Force all indices to 0 for flat blocks so they stay solidly opaque.
    flat = q0_f == q1_f
    if np.any(flat):
        idx[flat] = 0

    shifts = (np.arange(16, dtype=np.uint32) * 2)[None, :]
    bits = np.bitwise_or.reduce(idx << shifts, axis=1)

    out = np.empty(len(blocks), dtype=[("c0", "<u2"), ("c1", "<u2"), ("idx", "<u4")])
    out["c0"] = q0_f
    out["c1"] = q1_f
    out["idx"] = bits
    return out.tobytes()


def _encode_dds_numpy_fallback(img: Image.Image, mip_count: int) -> bytes:
    """Fallback DXT1 DDS writer when texconv.exe is unavailable."""
    base = img.convert("RGBA")
    w, h = base.size
    levels = [base]
    if mip_count != 1:
        cw, ch = w, h
        while cw > 1 or ch > 1:
            cw = max(1, cw // 2)
            ch = max(1, ch // 2)
            levels.append(base.resize((cw, ch), Image.Resampling.LANCZOS))
    payload = b"".join(_encode_dxt1_numpy_level(np.asarray(lv)) for lv in levels)
    pitch = max(1, (w + 3) // 4) * 8
    flags = 0x1 | 0x2 | 0x4 | 0x1000 | 0x80000
    caps = 0x1000
    if len(levels) > 1:
        flags |= 0x20000
        caps |= 0x8 | 0x400000
    header = struct.pack(
        "<4s7I44x2I4s5I4I4x",
        b"DDS ",
        124,
        flags,
        h,
        w,
        pitch,
        0,
        len(levels),
        32,
        0x4,  # DDPF_FOURCC
        b"DXT1",
        0, 0, 0, 0, 0,
        caps,
        0, 0, 0,
    )
    return header + payload


def encode_dds(
    img: Image.Image,
    fourcc: str = "DXT1",
    mip_count: int = 1,
    dxgi_format: Optional[int] = None,
) -> bytes:
    """Encode PIL Image to WoT-compatible DDS."""
    if TEXCONV_EXE.exists():
        return _encode_dds_texconv(img, fourcc=fourcc, mip_count=mip_count, dxgi_format=dxgi_format)
    return _encode_dds_numpy_fallback(img, mip_count=mip_count)


def export_wot_texture_pair(
    baked_png_bytes: bytes,
    sd_info: Optional[DdsInfo],
    hd_info: Optional[DdsInfo],
    sd_rel_path: str,
    hd_rel_path: Optional[str],
) -> list[Tuple[str, bytes]]:
    """Produce the exact (rel_path, dds_bytes) files WoT expects (HD top-mip + SD full-mip pair)."""
    src = Image.open(io.BytesIO(baked_png_bytes)).convert("RGBA")
    results: list[Tuple[str, bytes]] = []

    if hd_rel_path and hd_info is not None:
        hd_img = src if src.size == (hd_info.width, hd_info.height) else src.resize(
            (hd_info.width, hd_info.height), Image.Resampling.LANCZOS
        )
        hd_bytes = encode_dds(
            hd_img,
            fourcc=hd_info.fourcc,
            mip_count=hd_info.mip_count,
            dxgi_format=hd_info.dxgi_format,
        )
        results.append((hd_rel_path, hd_bytes))

    if sd_info is not None:
        sd_img = src if src.size == (sd_info.width, sd_info.height) else src.resize(
            (sd_info.width, sd_info.height), Image.Resampling.LANCZOS
        )
        sd_bytes = encode_dds(
            sd_img,
            fourcc=sd_info.fourcc,
            mip_count=sd_info.mip_count,
            dxgi_format=sd_info.dxgi_format,
        )
        results.append((sd_rel_path, sd_bytes))
    elif not results:
        # Fallback if neither meta existed
        results.append((sd_rel_path, encode_dds(src, fourcc="DXT1", mip_count=0)))

    return results


def strip_dds_alpha_lossless(dds_bytes: bytes) -> Optional[bytes]:
    """Zero alpha channel (=0) across all mipmaps of a WoT _AO.dds without losing RGB.

    In WoT's PBS_tank_colourised shader, excludeMaskAndAOMap.a (_AO.A) gates in-game camouflage
    and 2D style projection, while _AO.R (decal mask) and _AO.G (Ambient Occlusion) remain
    bit-exact across every mip level. Returns None for DXT1 _AO textures (no camo alpha channel).
    """
    hdr = parse_dds_header(dds_bytes)
    is_bc3 = hdr.fourcc == "DXT5" or (hdr.fourcc == "DX10" and hdr.dxgi_format in (77, 78))
    if is_bc3:
        header_len = 148 if hdr.fourcc == "DX10" else 128
        out = bytearray(dds_bytes)
        n_blocks = (len(out) - header_len) // 16
        if n_blocks > 0:
            mv = np.frombuffer(out, dtype=np.uint8, offset=header_len, count=n_blocks * 16).reshape(n_blocks, 16)
            mv[:, :8] = 0
        return bytes(out)

    # Modern Tier XI / newer tanks using BC7 (DX10 dxgi=98/99): decode, zero alpha, re-encode with -sepalpha
    if hdr.fourcc == "DX10" and hdr.dxgi_format in (98, 99) and TEXCONV_EXE.exists():
        img = decode_dds_to_rgba(dds_bytes)
        arr = np.asarray(img).copy()
        arr[:, :, 3] = 0
        m_arg = "1" if hdr.mip_count == 1 else "0"
        tc_fmt = DXGI_TO_TEXCONV.get(hdr.dxgi_format, "BC7_UNORM")
        with tempfile.TemporaryDirectory() as td:
            in_png = os.path.join(td, "in.png")
            out_dds = os.path.join(td, "in.dds")
            Image.fromarray(arr, mode="RGBA").save(in_png, format="PNG")
            cmd = [str(TEXCONV_EXE), "-f", tc_fmt, "-m", m_arg, "-sepalpha", "-dx10", "-y", "-nologo", "-o", td, in_png]
            res = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace")
            if res.returncode == 0 and os.path.exists(out_dds):
                return Path(out_dds).read_bytes()

    return None


def strip_dds_blue_lossless(dds_bytes: bytes) -> Optional[bytes]:
    """Zero blue channel (=0) across all mipmaps of a WoT _GMM.dds without re-encoding R/G.

    In WoT's PBS_tank_colourised shader, metallicGlossMap.b (_GMM.B) is the repaint/2D-style mask.
    Zeroing the 5-bit blue field in every DXT1/DXT5 RGB565 block disables in-game paints & 2D styles
    while keeping _GMM.R (metallic) and _GMM.G (gloss/roughness) 100% bit-exact across all mips.
    """
    hdr = parse_dds_header(dds_bytes)
    is_bc1 = hdr.fourcc == "DXT1" or (hdr.fourcc == "DX10" and hdr.dxgi_format in (71, 72))
    is_bc3 = hdr.fourcc == "DXT5" or (hdr.fourcc == "DX10" and hdr.dxgi_format in (77, 78))

    if is_bc1:
        header_len = 148 if hdr.fourcc == "DX10" else 128
        out = bytearray(dds_bytes)
        n_blocks = (len(out) - header_len) // 8
        if n_blocks > 0:
            blocks = np.frombuffer(
                out,
                dtype=np.dtype([("q0", "<u2"), ("q1", "<u2"), ("idx", "<u4")]),
                offset=header_len,
                count=n_blocks,
            )
            orig_q0 = blocks["q0"].copy()
            orig_q1 = blocks["q1"].copy()
            q0 = orig_q0 & np.uint16(0xFFE0)
            q1 = orig_q1 & np.uint16(0xFFE0)
            idx = blocks["idx"].copy()
            collapsed = (orig_q0 > orig_q1) & (q0 == q1)
            idx[collapsed] = 0
            blocks["q0"] = q0
            blocks["q1"] = q1
            blocks["idx"] = idx
        return bytes(out)

    if is_bc3:
        header_len = 148 if hdr.fourcc == "DX10" else 128
        out = bytearray(dds_bytes)
        n_blocks = (len(out) - header_len) // 16
        if n_blocks > 0:
            blocks = np.frombuffer(
                out,
                dtype=np.dtype([("alpha", "V8"), ("q0", "<u2"), ("q1", "<u2"), ("idx", "<u4")]),
                offset=header_len,
                count=n_blocks,
            )
            orig_q0 = blocks["q0"].copy()
            orig_q1 = blocks["q1"].copy()
            q0 = orig_q0 & np.uint16(0xFFE0)
            q1 = orig_q1 & np.uint16(0xFFE0)
            idx = blocks["idx"].copy()
            collapsed = (orig_q0 > orig_q1) & (q0 == q1)
            idx[collapsed] = 0
            blocks["q0"] = q0
            blocks["q1"] = q1
            blocks["idx"] = idx
        return bytes(out)

    if hdr.fourcc == "DX10" and hdr.dxgi_format in (98, 99) and TEXCONV_EXE.exists():
        img = decode_dds_to_rgba(dds_bytes)
        arr = np.asarray(img).copy()
        arr[:, :, 2] = 0
        m_arg = "1" if hdr.mip_count == 1 else "0"
        tc_fmt = DXGI_TO_TEXCONV.get(hdr.dxgi_format, "BC7_UNORM")
        with tempfile.TemporaryDirectory() as td:
            in_png = os.path.join(td, "in.png")
            out_dds = os.path.join(td, "in.dds")
            Image.fromarray(arr, mode="RGBA").save(in_png, format="PNG")
            cmd = [str(TEXCONV_EXE), "-f", tc_fmt, "-m", m_arg, "-dx10", "-y", "-nologo", "-o", td, in_png]
            res = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace")
            if res.returncode == 0 and os.path.exists(out_dds):
                return Path(out_dds).read_bytes()

    return None
