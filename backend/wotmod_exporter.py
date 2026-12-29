"""Export baked tank skin textures to DDS folder, res_mods, or .wotmod package."""

from __future__ import annotations

import hashlib
import re
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from xml.sax.saxutils import escape as xml_escape

_WIN_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}


def _safe_name(name: str) -> str:
    raw = (name or "").strip()
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", raw).strip("._")
    has_non_ascii = any(ord(c) > 127 for c in raw)
    if not cleaned:
        digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8] if raw else ""
        cleaned = f"custom_skin_{digest}" if digest else "custom_skin"
    elif has_non_ascii:
        digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:6]
        cleaned = f"{cleaned}_{digest}"
    if cleaned.split(".")[0].upper() in _WIN_RESERVED:
        cleaned = f"_{cleaned}"
    return cleaned


def _validate_subpath(root: Path, rel_path: str) -> Tuple[Path, str]:
    """Ensure rel_path is a safe relative path confined inside root."""
    if not rel_path or "\x00" in rel_path or rel_path.startswith(("\\\\", "//")):
        raise ValueError(f"Invalid relative path: {rel_path!r}")
    s = rel_path.replace("\\", "/")
    if re.match(r"^[a-zA-Z]:", s):
        raise ValueError(f"Drive-qualified path not allowed: {rel_path!r}")
    parts = [seg for seg in s.split("/") if seg]
    if not parts or any(seg in (".", "..") or ":" in seg for seg in parts):
        raise ValueError(f"Path traversal not allowed: {rel_path!r}")
    clean_rel = "/".join(parts)
    root_res = root.resolve()
    dest = (root_res / clean_rel).resolve()
    if not dest.is_relative_to(root_res):
        raise ValueError(f"Path escapes destination root: {rel_path!r}")
    return dest, clean_rel


def _validate_version(game_version: str) -> str:
    gv = (game_version or "").strip()
    if not re.fullmatch(r"[0-9][0-9a-zA-Z._-]*", gv) or ".." in gv:
        raise ValueError(f"Invalid game version: {game_version!r}")
    return gv


def _build_meta_xml(mod_id: str, name: str, version: str = "1.0.0") -> bytes:
    xml = (
        "<root>\n"
        f"    <id>{xml_escape(mod_id)}</id>\n"
        f"    <version>{xml_escape(version)}</version>\n"
        f"    <name>{xml_escape(name)}</name>\n"
        "    <description>Created with WoT 3D Skin Studio</description>\n"
        "</root>\n"
    )
    return xml.encode("utf-8")


def write_dds_folder(
    output_root: Path,
    skin_name: str,
    files: List[Tuple[str, bytes]],
    png_previews: Optional[Dict[str, bytes]] = None,
) -> Path:
    """Save DDS files preserving WoT vehicles/... directory structure."""
    folder = (output_root.resolve() / _safe_name(skin_name)).resolve()
    if not folder.is_relative_to(output_root.resolve()):
        raise ValueError("Invalid skin folder name")
    folder.mkdir(parents=True, exist_ok=True)
    for rel_path, data in files:
        dest, _ = _validate_subpath(folder, rel_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    if png_previews:
        prev_dir = folder / "_png_backup"
        prev_dir.mkdir(parents=True, exist_ok=True)
        for fname, pbytes in png_previews.items():
            dest, _ = _validate_subpath(prev_dir, Path(fname).name)
            dest.write_bytes(pbytes)
    return folder


def write_wotmod(
    dest_path: Path,
    skin_name: str,
    tank_id: str,
    files: List[Tuple[str, bytes]],
) -> Path:
    """Build a WoT-compliant .wotmod archive (ZIP_STORED, files under res/...)."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    mod_id = f"skin.{_safe_name(tank_id)}.{_safe_name(skin_name)}"
    # WoT requires uncompressed (ZIP_STORED) .wotmod packages!
    with zipfile.ZipFile(dest_path, "w", compression=zipfile.ZIP_STORED) as z:
        z.writestr("meta.xml", _build_meta_xml(mod_id, skin_name))
        for rel_path, data in files:
            _, clean_rel = _validate_subpath(dest_path.parent, rel_path)
            arc_name = "res/" + clean_rel
            z.writestr(arc_name, data)
    return dest_path


def install_to_res_mods(
    wot_root: Path,
    game_version: str,
    files: List[Tuple[str, bytes]],
) -> List[str]:
    """Install DDS files directly into <wot_root>/res_mods/<game_version>/."""
    gv = _validate_version(game_version)
    base = (wot_root / "res_mods" / gv).resolve()
    written: List[str] = []
    for rel_path, data in files:
        dest, _ = _validate_subpath(base, rel_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        written.append(str(dest))
    return written


def _wotmod_filename(tank_id: str, skin_name: str) -> str:
    st = _safe_name(tank_id)
    ss = _safe_name(skin_name)
    if ss.lower().startswith(st.lower()):
        return f"skin.{ss}.wotmod"
    return f"skin.{st}_{ss}.wotmod"


def install_wotmod_to_mods(
    wot_root: Path,
    game_version: str,
    skin_name: str,
    tank_id: str,
    files: List[Tuple[str, bytes]],
) -> Path:
    """Build and install a .wotmod directly into <wot_root>/mods/<game_version>/."""
    gv = _validate_version(game_version)
    fname = _wotmod_filename(tank_id, skin_name)
    dest = wot_root / "mods" / gv / fname
    return write_wotmod(dest, skin_name=skin_name, tank_id=tank_id, files=files)
