"""FastAPI server for WoT 3D Decal Skin Studio."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import re
import struct
import subprocess
import threading
from collections import OrderedDict
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .dds_codec import (
    DdsInfo,
    TEXCONV_EXE,
    decode_wot_albedo_png,
    decode_wot_exclude_mask_png,
    decode_wot_normal_png,
    decode_wot_pbr_png,
    export_wot_texture_pair,
    strip_dds_alpha_lossless,
    strip_dds_blue_lossless,
)
from .wot_vfs import NATION_LABELS, WoTVFS, _hd_variant, _validate_rel_path
from .wotmod_exporter import (
    _WIN_RESERVED,
    _safe_name,
    _wotmod_filename,
    install_to_res_mods,
    install_wotmod_to_mods,
    write_dds_folder,
    write_wotmod,
)

MAX_UPLOAD_BYTES = 32 * 1024 * 1024  # 32 MB per uploaded image

APP_ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = APP_ROOT / "static"
PROJECTS_DIR = APP_ROOT / "projects"
DECAL_LIB_DIR = PROJECTS_DIR / "_decals"
EXPORTS_DIR = APP_ROOT / "exports"
CONFIG_FILE = APP_ROOT / "config.json"

for _d in (PROJECTS_DIR, DECAL_LIB_DIR, EXPORTS_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def _detect_default_wot_path() -> str:
    if CONFIG_FILE.exists():
        try:
            cfg = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            p = cfg.get("wotPath", "")
            if p and (Path(p) / "res" / "packages").exists():
                return p
        except Exception:
            pass
    candidates = [
        r"G:\Wargaming.net\World_of_Tanks_ASIA",
        r"C:\Games\World_of_Tanks_ASIA",
        r"C:\Games\World_of_Tanks",
        r"D:\Games\World_of_Tanks_ASIA",
        r"D:\Games\World_of_Tanks",
        r"G:\Games\World_of_Tanks_ASIA",
        r"C:\Program Files (x86)\Steam\steamapps\common\World of Tanks",
    ]
    for c in candidates:
        if (Path(c) / "res" / "packages").exists():
            return c
    return ""


class TextureCache:
    """Thread-safe bounded LRU cache for decoded PNG textures."""

    def __init__(self, max_items: int = 96):
        self._max = max_items
        self._data: OrderedDict[str, bytes] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> Optional[bytes]:
        with self._lock:
            val = self._data.get(key)
            if val is not None:
                self._data.move_to_end(key)
            return val

    def put(self, key: str, val: bytes) -> None:
        with self._lock:
            self._data[key] = val
            self._data.move_to_end(key)
            while len(self._data) > self._max:
                self._data.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()


class AppState:
    def __init__(self) -> None:
        self.vfs: Optional[WoTVFS] = None
        self.vfs_gen: int = 0
        self.wot_path: str = _detect_default_wot_path()
        self.tex_cache = TextureCache(max_items=96)
        self.lock = threading.Lock()
        if self.wot_path:
            self.load_wot(self.wot_path)

    def load_wot(self, path: str) -> None:
        p = Path(path)
        if not (p / "res" / "packages").exists():
            raise FileNotFoundError(f"유효한 월탱 설치 폴더가 아닙니다: {path}")
        # Build new VFS outside swap so failures preserve the active VFS
        new_vfs = WoTVFS(str(p))
        with self.lock:
            old_vfs = self.vfs
            self.vfs = new_vfs
            self.vfs_gen += 1
            self.wot_path = str(p)
            self.tex_cache.clear()
            CONFIG_FILE.write_text(
                json.dumps({"wotPath": self.wot_path}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        if old_vfs is not None:
            old_vfs.close()


state = AppState()
app = FastAPI(title="WoT 3D Decal Skin Studio")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/decals", StaticFiles(directory=str(DECAL_LIB_DIR)), name="decals")


def _require_vfs() -> WoTVFS:
    if state.vfs is None:
        raise HTTPException(status_code=503, detail="월탱 설치 경로가 설정되지 않았습니다.")
    return state.vfs


@app.get("/")
def index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/status")
def api_status() -> Dict[str, Any]:
    vfs = state.vfs
    return {
        "ready": vfs is not None,
        "wotPath": state.wot_path,
        "gameVersion": vfs.game_version if vfs else "",
        "tankCount": len(vfs._tanks) if vfs else 0,
        "vfsGen": state.vfs_gen,
        "hasTexconv": TEXCONV_EXE.exists(),
        "exportsDir": str(EXPORTS_DIR),
        "nations": NATION_LABELS,
    }


@app.post("/api/config/wot-path")
def api_set_wot_path(payload: Dict[str, str]) -> Dict[str, Any]:
    path = (payload.get("wotPath") or "").strip()
    try:
        state.load_wot(path)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return api_status()


@app.get("/api/tanks")
def api_tanks(
    q: str = "",
    nation: str = "",
    tier: Optional[int] = None,
    vclass: str = "",
    include_special: bool = False,
) -> Dict[str, Any]:
    vfs = _require_vfs()
    items = vfs.list_tanks(
        query=q, nation=nation, tier=tier, vclass=vclass, include_special=include_special
    )
    return {"total": len(items), "items": items}


@app.get("/api/tanks/{tank_key}/config")
def api_tank_config(tank_key: str) -> Dict[str, Any]:
    vfs = _require_vfs()
    try:
        return vfs.get_tank_config(tank_key)
    except Exception as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/tanks/{tank_key}/assembly")
def api_tank_assembly(
    tank_key: str,
    chassis_idx: int = 0,
    turret_idx: int = 0,
    gun_idx: int = 0,
) -> Response:
    """Return packed binary payload: [u32 header_len][UTF-8 JSON header][mesh float32/uint32 buffers]."""
    vfs = _require_vfs()
    try:
        cfg = vfs.get_tank_config(tank_key)
    except Exception as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    all_descs: List[Dict[str, Any]] = []
    all_chunks: List[bytes] = []

    chassis_list = cfg["chassis"]
    hull_offset = [0.0, 0.0, 0.0]
    if chassis_list:
        c = chassis_list[max(0, min(chassis_idx, len(chassis_list) - 1))]
        hull_offset = c["hullPosition"]
        d, ch = vfs.load_part_meshes("chassis", c["model"], [0.0, 0.0, 0.0])
        all_descs.extend(d)
        all_chunks.extend(ch)

    hull_cfg = cfg["hull"]
    if hull_cfg["model"]:
        d, ch = vfs.load_part_meshes("hull", hull_cfg["model"], hull_offset)
        all_descs.extend(d)
        all_chunks.extend(ch)

    tp = hull_cfg["turretPosition"]
    turret_offset = [hull_offset[i] + tp[i] for i in range(3)]
    turrets = cfg["turrets"]
    if turrets:
        t = turrets[max(0, min(turret_idx, len(turrets) - 1))]
        if t["model"]:
            d, ch = vfs.load_part_meshes("turret", t["model"], turret_offset)
            all_descs.extend(d)
            all_chunks.extend(ch)
        gp = t["gunPosition"]
        gun_offset = [turret_offset[i] + gp[i] for i in range(3)]
        guns = t["guns"]
        if guns:
            g = guns[max(0, min(gun_idx, len(guns) - 1))]
            if g["model"]:
                d, ch = vfs.load_part_meshes("gun", g["model"], gun_offset)
                all_descs.extend(d)
                all_chunks.extend(ch)

    # Group unique diffuse texture slots across all loaded meshes
    slots: Dict[str, Dict[str, Any]] = {}
    for desc in all_descs:
        diff = desc["diffuseMap"]
        slot_key = diff.lower()
        desc["slotKey"] = slot_key
        if slot_key not in slots:
            meta = vfs.inspect_dds_meta(diff)
            meta["slotKey"] = slot_key
            meta["label"] = Path(meta["sdPath"]).stem
            meta["normalMap"] = desc["normalMap"]
            meta["gmmMap"] = desc["gmmMap"]
            meta["aoMap"] = desc["aoMap"]
            meta["partRoles"] = [desc["partRole"]]
            slots[slot_key] = meta
        else:
            if desc["partRole"] not in slots[slot_key]["partRoles"]:
                slots[slot_key]["partRoles"].append(desc["partRole"])

    header_obj = {
        "config": cfg,
        "selected": {
            "chassisIdx": chassis_idx,
            "turretIdx": turret_idx,
            "gunIdx": gun_idx,
        },
        "pivotOffsets": {
            "hull": hull_offset,
            "turret": turret_offset,
        },
        "meshes": all_descs,
        "textureSlots": slots,
    }
    header_bytes = json.dumps(header_obj, ensure_ascii=False).encode("utf-8")
    # Pad header to 4-byte alignment so Float32Array views can map directly with zero copy!
    pad = (4 - (len(header_bytes) % 4)) % 4
    header_padded = header_bytes + (b" " * pad)
    payload = struct.pack("<I", len(header_padded)) + header_padded + b"".join(all_chunks)
    return Response(content=payload, media_type="application/octet-stream")


@app.get("/api/texture")
def api_texture(
    path: str = Query(...),
    kind: str = Query("albedo"),
    gmm: str = Query(""),
    ao: str = Query(""),
    max_size: int = Query(2048),
) -> Response:
    vfs = _require_vfs()
    max_size = max(16, min(int(max_size), 8192))
    cache_key = f"{state.vfs_gen}|{kind}|{path.lower()}|{gmm.lower()}|{ao.lower()}|{max_size}"
    cached = state.tex_cache.get(cache_key)
    if cached is not None:
        return Response(content=cached, media_type="image/png", headers={"Cache-Control": "max-age=3600"})

    def read_hd_or_sd(p: str) -> Optional[bytes]:
        if not p or not _validate_rel_path(p):
            return None
        hd = _hd_variant(p)
        if hd != p and vfs.exists(hd):
            b = vfs.read_bytes(hd)
            if b:
                return b
        return vfs.read_bytes(p)

    try:
        if kind == "albedo":
            raw = read_hd_or_sd(path)
            if not raw:
                raise HTTPException(status_code=404, detail=f"Texture not found: {path}")
            png = decode_wot_albedo_png(raw, max_size=max_size)
        elif kind == "normal":
            raw = read_hd_or_sd(path)
            if not raw:
                raise HTTPException(status_code=404, detail=f"Normal map not found: {path}")
            png = decode_wot_normal_png(raw, max_size=max_size)
        elif kind == "pbr":
            gmm_raw = read_hd_or_sd(gmm) if gmm else None
            ao_raw = read_hd_or_sd(ao) if ao else None
            png = decode_wot_pbr_png(gmm_raw, ao_raw, max_size=max_size)
        elif kind == "exclude":
            ao_raw = read_hd_or_sd(ao or path) if (ao or path) else None
            png = decode_wot_exclude_mask_png(ao_raw, max_size=max_size)
        else:
            raise HTTPException(status_code=400, detail=f"Unknown kind: {kind}")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Texture decode failed ({path}): {exc}")

    state.tex_cache.put(cache_key, png)
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "max-age=3600"})


# ---------------- Decal Library ----------------

@app.post("/api/decals/upload")
async def api_upload_decal(file: UploadFile = File(...)) -> Dict[str, Any]:
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=400, detail="Empty file")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="파일 크기가 32MB를 초과했습니다.")

    def _process_upload(data: bytes, orig_name: str) -> Dict[str, Any]:
        try:
            img = Image.open(io.BytesIO(data)).convert("RGBA")
        except Exception as exc:
            raise ValueError(f"지원하지 않는 이미지 형식입니다: {exc}")
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        png_bytes = buf.getvalue()
        digest = hashlib.sha1(png_bytes).hexdigest()[:12]
        stem = re.sub(r"[^a-zA-Z0-9가-힣._-]+", "_", Path(orig_name or "decal").stem)[:40].strip("._") or "decal"
        if stem.split(".")[0].upper() in _WIN_RESERVED:
            stem = f"_{stem}"
        fname = f"{stem}_{digest}.png"
        dest = DECAL_LIB_DIR / fname
        if not dest.exists():
            dest.write_bytes(png_bytes)
        return {
            "id": fname,
            "name": Path(orig_name or fname).stem,
            "url": f"/decals/{fname}",
            "width": img.width,
            "height": img.height,
        }

    try:
        return await asyncio.to_thread(_process_upload, raw, file.filename or "decal")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/decals/library")
def api_decal_library() -> Dict[str, Any]:
    items = []
    for p in sorted(DECAL_LIB_DIR.glob("*.png"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            with Image.open(p) as im:
                w, h = im.size
        except Exception:
            w, h = 512, 512
        items.append({
            "id": p.name,
            "name": re.sub(r"_[0-9a-f]{12}$", "", p.stem),
            "url": f"/decals/{p.name}",
            "width": w,
            "height": h,
        })
    return {"items": items}


@app.delete("/api/decals/library/{filename}")
def api_delete_decal(filename: str) -> Dict[str, Any]:
    target = (DECAL_LIB_DIR / Path(filename).name).resolve()
    if target.parent != DECAL_LIB_DIR.resolve():
        raise HTTPException(status_code=400, detail="Invalid filename")
    if target.exists():
        target.unlink()
    return {"ok": True}


# ---------------- Projects ----------------

@app.get("/api/projects")
def api_list_projects() -> Dict[str, Any]:
    items = []
    for p in sorted(PROJECTS_DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            items.append({
                "id": p.stem,
                "name": data.get("name", p.stem),
                "tankKey": data.get("tankKey", ""),
                "tankName": data.get("tankName", ""),
                "decalCount": len(data.get("decals", [])),
                "updatedAt": data.get("updatedAt", ""),
            })
        except Exception:
            continue
    return {"items": items}


@app.post("/api/projects/save")
def api_save_project(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_name = (payload.get("name") or payload.get("tankName") or "untitled").strip()
    pid = re.sub(r"[^a-zA-Z0-9가-힣._-]+", "_", raw_name)[:60].strip("._") or "project"
    if pid.split(".")[0].upper() in _WIN_RESERVED:
        pid = f"_{pid}"
    payload["id"] = pid
    payload["updatedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    dest = (PROJECTS_DIR / f"{pid}.json").resolve()
    if dest.parent != PROJECTS_DIR.resolve():
        raise HTTPException(status_code=400, detail="잘못된 프로젝트 이름입니다.")
    dest.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True, "id": pid, "path": str(dest)}


@app.get("/api/projects/{project_id}")
def api_load_project(project_id: str) -> Dict[str, Any]:
    target = (PROJECTS_DIR / f"{Path(project_id).name}.json").resolve()
    if target.parent != PROJECTS_DIR.resolve() or not target.exists():
        raise HTTPException(status_code=404, detail="프로젝트를 찾을 수 없습니다.")
    return json.loads(target.read_text(encoding="utf-8"))


@app.delete("/api/projects/{project_id}")
def api_delete_project(project_id: str) -> Dict[str, Any]:
    target = (PROJECTS_DIR / f"{Path(project_id).name}.json").resolve()
    if target.parent == PROJECTS_DIR.resolve() and target.exists():
        target.unlink()
    return {"ok": True}


# ---------------- Export Pipeline ----------------

@app.post("/api/export")
async def api_export(
    metadata: str = Form(...),
    files: List[UploadFile] = File(...),
) -> Dict[str, Any]:
    vfs = _require_vfs()
    try:
        meta = json.loads(metadata)
    except Exception:
        raise HTTPException(status_code=400, detail="잘못된 메타데이터 JSON입니다.")

    skin_name = (meta.get("skinName") or "custom_skin").strip()
    tank_id = (meta.get("vehicleId") or "tank").strip()
    mode = meta.get("mode", "wotmod_export")
    include_png = bool(meta.get("includePngBackup", False))
    hide_camo = bool(meta.get("hideInGameCamo", False))

    slots_list = meta.get("slots", [])
    by_file_key: Dict[str, Dict[str, Any]] = {}
    by_slot_key: Dict[str, Dict[str, Any]] = {}
    for s in slots_list:
        if s.get("fileKey"):
            by_file_key[str(s["fileKey"])] = s
        if s.get("slotKey"):
            by_slot_key[str(s["slotKey"])] = s

    # Read uploaded files asynchronously with size cap
    uploaded_items: List[tuple[Dict[str, Any], bytes]] = []
    for f in files:
        fname = f.filename or ""
        smeta = by_file_key.get(fname) or by_slot_key.get(fname.replace(".png", ""))
        if not smeta:
            continue
        raw_sd = str(smeta.get("sdPath") or "")
        safe_sd = _validate_rel_path(raw_sd)
        if not safe_sd or not safe_sd.lower().startswith("vehicles/") or not vfs.exists(safe_sd):
            raise HTTPException(status_code=400, detail=f"허용되지 않거나 존재하지 않는 전차 텍스처 경로입니다: {raw_sd}")
        png_bytes = await f.read(MAX_UPLOAD_BYTES + 1)
        if not png_bytes:
            continue
        if len(png_bytes) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail=f"슬롯 이미지가 32MB를 초과했습니다: {fname}")
        uploaded_items.append((smeta, png_bytes))

    if not uploaded_items:
        raise HTTPException(status_code=400, detail="내보낼 텍스처가 없습니다.")

    def _run_export() -> Dict[str, Any]:
        dds_outputs: List[tuple[str, bytes]] = []
        png_backups: Dict[str, bytes] = {}
        report_files: List[Dict[str, Any]] = []
        seen_paths: set[str] = set()

        for smeta, png_bytes in uploaded_items:
            sd_path = smeta["sdPath"]
            live_meta = vfs.inspect_dds_meta(sd_path)
            sd_info = DdsInfo(**live_meta["sdInfo"]) if live_meta["sdInfo"] else None
            hd_info = DdsInfo(**live_meta["hdInfo"]) if live_meta["hdInfo"] else None
            hd_path = live_meta["hdPath"]

            pair = export_wot_texture_pair(
                baked_png_bytes=png_bytes,
                sd_info=sd_info,
                hd_info=hd_info,
                sd_rel_path=live_meta["sdPath"],
                hd_rel_path=hd_path,
            )
            for rel, b in pair:
                seen_paths.add(rel.lower())
                dds_outputs.append((rel, b))
                report_files.append({
                    "path": rel,
                    "sizeKB": round(len(b) / 1024.0, 1),
                })
            if include_png:
                png_backups[Path(live_meta["sdPath"]).stem + ".png"] = png_bytes

            # Optionally patch _AO (A=0) and _GMM (B=0) losslessly so in-game camo/2D styles/paints
            # never cover the custom skin while preserving server-side concealment bonus & AO/PBR!
            if hide_camo:
                for raw_map, patch_fn in (
                    (str(smeta.get("aoPath") or ""), strip_dds_alpha_lossless),
                    (str(smeta.get("gmmPath") or ""), strip_dds_blue_lossless),
                ):
                    safe_map = _validate_rel_path(raw_map)
                    if not safe_map or not safe_map.lower().startswith("vehicles/"):
                        continue
                    for cand in (_hd_variant(safe_map), safe_map):
                        if not cand or not vfs.exists(cand):
                            continue
                        canon = vfs.canonical_path(cand)
                        if canon.lower() in seen_paths:
                            continue
                        orig_bytes = vfs.read_bytes(canon)
                        if not orig_bytes:
                            continue
                        patched = patch_fn(orig_bytes)
                        if not patched:
                            continue
                        seen_paths.add(canon.lower())
                        dds_outputs.append((canon, patched))
                        report_files.append({
                            "path": canon,
                            "sizeKB": round(len(patched) / 1024.0, 1),
                        })

        result: Dict[str, Any] = {
            "ok": True,
            "mode": mode,
            "files": report_files,
            "gameVersion": vfs.game_version,
        }

        safe_skin = _safe_name(skin_name)
        safe_tank = _safe_name(tank_id)

        if mode == "wotmod_install":
            installed = install_wotmod_to_mods(
                vfs.wot_root, vfs.game_version, skin_name, tank_id, dds_outputs
            )
            export_copy = EXPORTS_DIR / installed.name
            export_copy.write_bytes(installed.read_bytes())
            result["outputPath"] = str(installed)
            result["openFolder"] = str(installed.parent)
            result["downloadUrl"] = f"/api/exports/download/{export_copy.name}"
            result["message"] = f"월탱 mods/{vfs.game_version}/ 폴더에 바로 설치 완료! ({installed.name})"

        elif mode == "wotmod_export":
            fname = _wotmod_filename(tank_id, skin_name)
            dest = write_wotmod(EXPORTS_DIR / fname, skin_name, tank_id, dds_outputs)
            result["outputPath"] = str(dest)
            result["openFolder"] = str(EXPORTS_DIR)
            result["downloadUrl"] = f"/api/exports/download/{dest.name}"
            result["message"] = f".wotmod 패키지 생성 완료! ({dest.name})"

        elif mode == "res_mods":
            written = install_to_res_mods(vfs.wot_root, vfs.game_version, dds_outputs)
            folder = str(vfs.wot_root / "res_mods" / vfs.game_version)
            result["outputPath"] = folder
            result["openFolder"] = str(Path(written[0]).parent) if written else folder
            result["message"] = f"res_mods/{vfs.game_version}/ 에 {len(written)}개 DDS 직접 설치 완료!"

        elif mode == "dds_folder":
            folder = write_dds_folder(
                EXPORTS_DIR, f"{safe_tank}_{safe_skin}", dds_outputs, png_previews=png_backups if include_png else None
            )
            result["outputPath"] = str(folder)
            result["openFolder"] = str(folder)
            result["message"] = f"DDS 폴더 저장 완료! ({len(dds_outputs)}개 파일)"

        else:
            raise ValueError(f"Unknown export mode: {mode}")

        return result

    try:
        return await asyncio.to_thread(_run_export)
    except PermissionError as exc:
        raise HTTPException(
            status_code=409,
            detail=f"파일이 다른 프로그램(월탱 클라이언트 등)에서 사용 중입니다: {exc}",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"파일 쓰기 오류: {exc}")


@app.get("/api/exports/download/{filename}")
def api_download_export(filename: str) -> FileResponse:
    target = (EXPORTS_DIR / Path(filename).name).resolve()
    if target.parent != EXPORTS_DIR.resolve() or not target.exists():
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없습니다.")
    return FileResponse(str(target), filename=target.name, media_type="application/octet-stream")


@app.post("/api/exports/open-folder")
def api_open_folder(payload: Dict[str, str]) -> Dict[str, Any]:
    raw_path = (payload.get("path") or str(EXPORTS_DIR)).strip()
    try:
        folder = Path(raw_path).resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="잘못된 경로입니다.")
    if folder.is_file():
        folder = folder.parent

    allowed_roots = [EXPORTS_DIR.resolve()]
    if state.vfs is not None:
        allowed_roots.append((state.vfs.wot_root / "mods").resolve())
        allowed_roots.append((state.vfs.wot_root / "res_mods").resolve())

    if not any(folder.is_relative_to(r) for r in allowed_roots):
        raise HTTPException(status_code=403, detail="허용된 내보내기/모드 폴더만 열 수 있습니다.")

    if folder.exists():
        subprocess.Popen(["explorer", str(folder)])
        return {"ok": True}
    return {"ok": False, "detail": "Folder does not exist"}
