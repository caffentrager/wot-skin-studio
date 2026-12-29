"""WoT client VFS indexer, tank catalog, assembly loader, and localization."""

from __future__ import annotations

import gettext
import glob
import io
import os
import re
import threading
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from .dds_codec import DdsInfo, parse_dds_header
from .packed_xml import XmlNode, parse_xml
from .primitives import extract_submesh, parse_binsection

NATION_MO_MAP = {
    "usa": "usa_vehicles.mo",
    "ussr": "ussr_vehicles.mo",
    "germany": "germany_vehicles.mo",
    "france": "france_vehicles.mo",
    "uk": "gb_vehicles.mo",
    "china": "china_vehicles.mo",
    "japan": "japan_vehicles.mo",
    "czech": "czech_vehicles.mo",
    "sweden": "sweden_vehicles.mo",
    "poland": "poland_vehicles.mo",
    "italy": "italy_vehicles.mo",
}

NATION_LABELS = {
    "usa": "미국 (USA)",
    "ussr": "소련 (USSR)",
    "germany": "독일 (Germany)",
    "france": "프랑스 (France)",
    "uk": "영국 (UK)",
    "china": "중국 (China)",
    "japan": "일본 (Japan)",
    "czech": "체코 (Czech)",
    "sweden": "스웨덴 (Sweden)",
    "poland": "폴란드 (Poland)",
    "italy": "이탈리아 (Italy)",
}

VEHICLE_CLASSES = ("heavyTank", "mediumTank", "lightTank", "AT-SPG", "SPG")


def _validate_rel_path(p: str) -> Optional[str]:
    """Validate and normalize a relative VFS path, rejecting traversal or absolute paths."""
    if not p or "\x00" in p:
        return None
    if p.startswith(("\\\\", "//")):
        return None
    s = p.replace("\\", "/")
    if re.match(r"^[a-zA-Z]:", s):
        return None
    parts = [seg for seg in s.split("/") if seg]
    if not parts:
        return None
    for seg in parts:
        if seg in (".", "..") or ":" in seg:
            return None
    return "/".join(parts)


def _norm_path(p: str) -> str:
    safe = _validate_rel_path(p)
    return safe.lower() if safe else ""


def _hd_variant(path: str) -> str:
    if path.lower().endswith(".dds") and not path.lower().endswith("_hd.dds"):
        return path[:-4] + "_hd.dds"
    return path


def _parse_vec3_rh(vals: Optional[List[float]]) -> List[float]:
    if not vals or len(vals) < 3:
        return [0.0, 0.0, 0.0]
    # BigWorld LH -> Three.js RH: negate X
    return [-float(vals[0]), float(vals[1]), float(vals[2])]


@dataclass
class TankSummary:
    key: str          # e.g. "usa:A106_M48A2_120"
    nation: str
    vehicle_id: str
    name: str
    tier: int
    vclass: str
    source: str = "standard"  # standard | collector | premium | reward | event
    role: str = ""            # assault | break | scout | sniper | support | universal | spg
    tags: List[str] = field(default_factory=list)


class WoTVFS:
    """Virtual File System over WoT res/packages/*.pkg + res/ loose files."""

    def __init__(self, wot_root: str):
        self.wot_root = Path(wot_root)
        self.game_version = self._detect_version()
        # lowercase path -> (pkg_path, original_zip_entry_name)
        self._pkg_index: Dict[str, Tuple[str, str]] = {}
        self._zip_handles: Dict[str, zipfile.ZipFile] = {}
        self._zip_locks: Dict[str, threading.Lock] = {}
        self._global_lock = threading.Lock()
        self._closed = False
        self._translations: Dict[str, gettext.GNUTranslations] = {}
        self._tanks: List[TankSummary] = []
        self._tank_map: Dict[str, TankSummary] = {}
        self._build_index()
        self._load_translations()
        self._load_tank_catalog()

    def close(self) -> None:
        with self._global_lock:
            self._closed = True
            items = list(self._zip_handles.items())
            locks = dict(self._zip_locks)
            self._zip_handles.clear()
            self._zip_locks.clear()
        for pkg_path, z in items:
            lk = locks.get(pkg_path)
            if lk is not None:
                with lk:
                    try:
                        z.close()
                    except Exception:
                        pass
            else:
                try:
                    z.close()
                except Exception:
                    pass

    def _detect_version(self) -> str:
        paths_xml = self.wot_root / "paths.xml"
        if paths_xml.exists():
            txt = paths_xml.read_text(encoding="utf-8", errors="ignore")
            txt = re.sub(r"<!--.*?-->", "", txt, flags=re.S)
            m = re.search(r"res_mods/([0-9][0-9a-zA-Z._-]+)", txt)
            if m:
                return m.group(1)
        ver_xml = self.wot_root / "version.xml"
        if ver_xml.exists():
            txt = ver_xml.read_text(encoding="utf-8", errors="ignore")
            txt = re.sub(r"<!--.*?-->", "", txt, flags=re.S)
            m = re.search(r"v\.([0-9.]+)", txt)
            if m:
                return m.group(1)
        return "2.4.2.2"

    def _build_index(self) -> None:
        pkg_dir = self.wot_root / "res" / "packages"
        if not pkg_dir.exists():
            raise FileNotFoundError(f"WoT packages directory not found: {pkg_dir}")

        # Collect ALL packages referenced in paths.xml (plus any extra *.pkg in res/packages)
        # because Wargaming occasionally packs vehicle visuals/primitives into non-obvious pkgs
        # like particles-part1/2.pkg (e.g. G42_Maus/normal/lod0/Hull.visual_processed)!
        ordered_pkgs: List[str] = []
        seen: set[str] = set()

        def _add_pkg(path_obj: Path) -> None:
            if path_obj.exists() and path_obj.is_file():
                key = str(path_obj.resolve()).lower()
                if key not in seen:
                    seen.add(key)
                    ordered_pkgs.append(str(path_obj))

        # Parse paths.xml order (earlier <Package> entries have higher priority in WoT).
        # Because later _pkg_index assignments overwrite earlier ones, index stray *.pkg first
        # and reversed(xml_pkgs) last so the highest-priority paths.xml entries always win!
        paths_xml = self.wot_root / "paths.xml"
        xml_pkgs: List[Path] = []
        if paths_xml.exists():
            txt = paths_xml.read_text(encoding="utf-8", errors="ignore")
            txt = re.sub(r"<!--.*?-->", "", txt, flags=re.S)
            for m in re.finditer(r"<Package[^>]*>\s*([^<]+?)\s*</Package>", txt):
                rel = m.group(1).strip().lstrip("./").lstrip(".\\")
                xml_pkgs.append(self.wot_root / rel)

        xml_resolved = {str(p.resolve()).lower() for p in xml_pkgs if p.exists() and p.is_file()}
        for p in sorted(pkg_dir.glob("*.pkg")):
            if str(p.resolve()).lower() not in xml_resolved:
                _add_pkg(p)
        for p in reversed(xml_pkgs):
            _add_pkg(p)

        # Skip pure audio/map/gui archives that never hold vehicles or vehicle scripts,
        # OR simply read central directory of all non-audioww/non-gui pkgs and keep vehicles/ + scripts/item_defs/vehicles/
        for p in ordered_pkgs:
            bname = os.path.basename(p).lower()
            if bname.startswith("audioww") or bname.startswith("gui-"):
                continue
            try:
                with zipfile.ZipFile(p, "r") as z:
                    for name in z.namelist():
                        if name.endswith("/"):
                            continue
                        nl = name.lower()
                        if nl.startswith("vehicles/") or nl.startswith("scripts/item_defs/vehicles/"):
                            self._pkg_index[nl] = (p, name)
            except zipfile.BadZipFile:
                continue

    def _get_zip(self, pkg_path: str) -> Tuple[zipfile.ZipFile, threading.Lock]:
        with self._global_lock:
            if self._closed:
                raise RuntimeError("WoTVFS is closed")
            z = self._zip_handles.get(pkg_path)
            lock = self._zip_locks.get(pkg_path)
            if z is None:
                z = zipfile.ZipFile(pkg_path, "r")
                lock = threading.Lock()
                self._zip_handles[pkg_path] = z
                self._zip_locks[pkg_path] = lock
            return z, lock

    def _resolve_loose(self, safe_key: str) -> Optional[Path]:
        res_root = (self.wot_root / "res").resolve()
        candidate = (res_root / safe_key).resolve()
        try:
            if not candidate.is_relative_to(res_root):
                return None
        except ValueError:
            return None
        return candidate

    def exists(self, rel_path: str) -> bool:
        key = _norm_path(rel_path)
        if not key:
            return False
        if key in self._pkg_index:
            return True
        loose = self._resolve_loose(key)
        return bool(loose and loose.exists() and loose.is_file())

    def canonical_path(self, rel_path: str) -> str:
        """Return original-cased relative path inside WoT res/."""
        safe = _validate_rel_path(rel_path)
        if not safe:
            raise ValueError(f"Invalid VFS path: {rel_path}")
        entry = self._pkg_index.get(safe.lower())
        if entry:
            return entry[1]
        return safe

    def read_bytes(self, rel_path: str) -> Optional[bytes]:
        key = _norm_path(rel_path)
        if not key:
            return None
        loose = self._resolve_loose(key)
        if loose and loose.exists() and loose.is_file():
            return loose.read_bytes()
        entry = self._pkg_index.get(key)
        if not entry:
            return None
        pkg_path, orig_name = entry
        z, lock = self._get_zip(pkg_path)
        with lock:
            return z.read(orig_name)

    def _load_translations(self) -> None:
        lc_dir = self.wot_root / "res" / "text" / "lc_messages"
        if not lc_dir.exists():
            return
        for nation, mo_name in NATION_MO_MAP.items():
            mo_path = lc_dir / mo_name
            if mo_path.exists():
                try:
                    with open(mo_path, "rb") as f:
                        self._translations[nation] = gettext.GNUTranslations(f)
                except Exception:
                    pass

    def _localize(self, user_string: str, fallback: str) -> str:
        # Format: "#usa_vehicles:A106_M48A2_120" or "#gb_vehicles:..."
        if not user_string or not user_string.startswith("#"):
            return user_string or fallback
        if ":" not in user_string:
            return fallback
        domain, msgid = user_string[1:].split(":", 1)
        # Try matching translation by domain prefix
        for nation, mo_name in NATION_MO_MAP.items():
            if mo_name.startswith(domain):
                tr = self._translations.get(nation)
                if tr:
                    val = tr.gettext(msgid)
                    if val and val != msgid:
                        return val
        return fallback

    def _load_tank_catalog(self) -> None:
        tanks: List[TankSummary] = []
        for nation in NATION_MO_MAP:
            list_path = f"scripts/item_defs/vehicles/{nation}/list.xml"
            raw = self.read_bytes(list_path)
            if not raw:
                continue
            doc = parse_xml(raw)
            for node in doc.children:
                vid = node.tag
                # Skip special event/training clones if they lack xml
                veh_xml_path = f"scripts/item_defs/vehicles/{nation}/{vid}.xml"
                if not self.exists(veh_xml_path):
                    continue
                tags_str = node.child_text("tags", "")
                tags = tags_str.split() if tags_str else []
                # Skip secret/bot/event clutter only if clearly not normal, or keep all searchable
                vclass = "other"
                for vc in VEHICLE_CLASSES:
                    if vc in tags:
                        vclass = vc
                        break
                level_str = node.child_text("level", "1")
                try:
                    tier = int(float(level_str))
                except ValueError:
                    tier = 1
                ustr = node.child_text("userString", "")
                short_ustr = node.child_text("shortUserString", "")
                display = self._localize(ustr, "") or self._localize(short_ustr, vid)

                # Classify Source (standard / collector / premium / reward / event)
                tset = set(tags)
                price_node = node.find("price")
                is_gold = price_node is not None and price_node.find("gold") is not None
                event_suffixes = (
                    "_IGR", "_MapsTraining", "_bootcamp", "_SH", "_bot", "_Event", "_BR",
                    "_StoryMode", "_7x7", "_FL", "_CL", "_WO", "_fallout", "_HW", "_WT", "_BB", "_NY",
                )
                event_tags = {
                    "observer", "battle_royale", "comp7", "premiumIGR",
                    "epic_battles", "event_battles", "maps_training", "story_mode",
                }
                if any(x in vid for x in event_suffixes) or (tset & event_tags) or ("private" in tset and "cannot_be_sold" in tset):
                    source = "event"
                elif "collectorVehicle" in tset:
                    source = "collector"
                elif "special" in tset:
                    source = "reward"
                elif is_gold:
                    source = "premium"
                else:
                    source = "standard"

                # Classify Role (assault / break / scout / sniper / support / universal / spg)
                role = ""
                for tg in tags:
                    if tg == "role_SPG":
                        role = "spg"
                        break
                    if tg.startswith("role_"):
                        suffix = tg.rsplit("_", 1)[-1]
                        if suffix in ("assault", "break", "scout", "sniper", "support", "universal"):
                            role = suffix
                            break
                if not role and vclass == "SPG":
                    role = "spg"

                summary = TankSummary(
                    key=f"{nation}:{vid}",
                    nation=nation,
                    vehicle_id=vid,
                    name=display,
                    tier=tier,
                    vclass=vclass,
                    source=source,
                    role=role,
                    tags=tags,
                )
                tanks.append(summary)

        tanks.sort(key=lambda t: (-t.tier, t.nation, t.name))
        self._tanks = tanks
        self._tank_map = {t.key: t for t in tanks}

    def list_tanks(
        self,
        query: str = "",
        nation: str = "",
        tier: Optional[int] = None,
        vclass: str = "",
        include_special: bool = False,
    ) -> List[Dict[str, Any]]:
        q = query.strip().lower()
        out = []
        for t in self._tanks:
            if not include_special and t.source == "event":
                continue
            if nation and t.nation != nation:
                continue
            if tier is not None and t.tier != tier:
                continue
            if vclass and t.vclass != vclass:
                continue
            if q and (q not in t.name.lower() and q not in t.vehicle_id.lower()):
                continue
            out.append({
                "key": t.key,
                "nation": t.nation,
                "nationLabel": NATION_LABELS.get(t.nation, t.nation),
                "vehicleId": t.vehicle_id,
                "name": t.name,
                "tier": t.tier,
                "vclass": t.vclass,
                "source": t.source,
                "role": t.role,
            })
        return out

    def get_tank_config(self, tank_key: str) -> Dict[str, Any]:
        """Parse vehicle XML to list chassis, hull, turrets, guns, and assembly offsets."""
        if ":" not in tank_key:
            raise ValueError(f"Invalid tank key: {tank_key}")
        nation, vid = tank_key.split(":", 1)
        if nation not in NATION_MO_MAP or not re.fullmatch(r"[A-Za-z0-9._-]+", vid):
            raise ValueError(f"Invalid tank key: {tank_key}")
        raw = self.read_bytes(f"scripts/item_defs/vehicles/{nation}/{vid}.xml")
        if not raw:
            raise FileNotFoundError(f"Vehicle XML not found: {tank_key}")
        doc = parse_xml(raw)

        # Chassis options
        chassis_list = []
        chassis_node = doc.find("chassis")
        if chassis_node:
            for c in chassis_node.children:
                mdl = c.find_path("models/undamaged")
                if not mdl:
                    continue
                hull_pos = _parse_vec3_rh(c.child_floats("hullPosition", 3))
                chassis_list.append({
                    "id": c.tag,
                    "name": self._localize(c.child_text("userString"), c.tag),
                    "model": mdl.text(),
                    "hullPosition": hull_pos,
                })

        # Hull
        hull_node = doc.find("hull")
        hull_model = ""
        turret_pos = [0.0, 0.0, 0.0]
        if hull_node:
            hm = hull_node.find_path("models/undamaged")
            if hm:
                hull_model = hm.text()
            tp_node = hull_node.find("turretPositions")
            if tp_node and tp_node.children:
                turret_pos = _parse_vec3_rh(tp_node.children[0].floats(3))

        # Turrets & their guns
        turrets_list = []
        turrets_node = doc.find("turrets0")
        if turrets_node:
            for t in turrets_node.children:
                tmdl = t.find_path("models/undamaged")
                gun_pos = _parse_vec3_rh(t.child_floats("gunPosition", 3))
                guns_list = []
                guns_node = t.find("guns")
                if guns_node:
                    for g in guns_node.children:
                        gmdl = g.find_path("models/undamaged")
                        if gmdl and gmdl.text():
                            # Extract real pitch limits (WoT: negative=elevation, positive=depression)
                            elev_max = 20.0
                            depr_max = 8.0
                            pl = g.find("pitchLimits")
                            if pl:
                                mp = pl.child_floats("minPitch", 2)
                                xp = pl.child_floats("maxPitch", 2)
                                if mp:
                                    vals = [mp[i] for i in range(1, len(mp), 2)]
                                    if vals:
                                        elev_max = max(5.0, min(85.0, -min(vals)))
                                if xp:
                                    vals = [xp[i] for i in range(1, len(xp), 2)]
                                    if vals:
                                        depr_max = max(1.0, min(30.0, max(vals)))
                            # Extract yaw limits for turretless TDs / restricted turrets
                            yaw_lim = [-180.0, 180.0]
                            yl = g.child_floats("turretYawLimits", 2) or t.child_floats("yawLimits", 2)
                            if yl and len(yl) >= 2:
                                yaw_lim = [float(yl[0]), float(yl[1])]

                            guns_list.append({
                                "id": g.tag,
                                "name": self._localize(g.child_text("userString"), g.tag),
                                "model": gmdl.text(),
                                "pitchLimits": [-round(depr_max, 1), round(elev_max, 1)],
                                "yawLimits": [round(yaw_lim[0], 1), round(yaw_lim[1], 1)],
                            })
                turrets_list.append({
                    "id": t.tag,
                    "name": self._localize(t.child_text("userString"), t.tag),
                    "model": tmdl.text() if tmdl else "",
                    "gunPosition": gun_pos,
                    "guns": guns_list,
                })

        summary = self._tank_map.get(tank_key)
        return {
            "key": tank_key,
            "nation": nation,
            "vehicleId": vid,
            "name": summary.name if summary else vid,
            "tier": summary.tier if summary else 1,
            "vclass": summary.vclass if summary else "other",
            "chassis": chassis_list,
            "hull": {
                "model": hull_model,
                "turretPosition": turret_pos,
            },
            "turrets": turrets_list,
        }

    def resolve_model_visual(self, model_path: str) -> Tuple[str, str]:
        """Given '.../Hull.model', return (visual_processed_path, primitives_processed_path)."""
        base = model_path.strip()
        if base.lower().endswith(".model"):
            base = base[:-6]
        # Sometimes .model redirects via <nodefullVisual> or <nodelessVisual>
        raw_model = self.read_bytes(model_path)
        if raw_model:
            mdoc = parse_xml(raw_model)
            for tag in ("nodefullVisual", "nodelessVisual"):
                v = mdoc.child_text(tag)
                if v:
                    base = v
                    break
        vis_path = base + ".visual_processed"
        if not self.exists(vis_path):
            vis_path = base + ".visual"
        prim_path = base + ".primitives_processed"
        if not self.exists(prim_path):
            prim_path = base + ".primitives"
        return vis_path, prim_path

    def inspect_dds_meta(self, diffuse_path: str) -> Dict[str, Any]:
        """Return SD/HD canonical paths and DDS metadata for a diffuse texture."""
        sd_canon = self.canonical_path(diffuse_path)
        hd_candidate = _hd_variant(sd_canon)
        has_hd = self.exists(hd_candidate) and _norm_path(hd_candidate) != _norm_path(sd_canon)
        hd_canon = self.canonical_path(hd_candidate) if has_hd else None

        sd_info: Optional[DdsInfo] = None
        hd_info: Optional[DdsInfo] = None

        sd_raw = self.read_bytes(sd_canon)
        if sd_raw and len(sd_raw) >= 128 and sd_raw[:4] == b"DDS ":
            sd_info = parse_dds_header(sd_raw)

        if hd_canon:
            hd_raw = self.read_bytes(hd_canon)
            if hd_raw and len(hd_raw) >= 128 and hd_raw[:4] == b"DDS ":
                hd_info = parse_dds_header(hd_raw)

        eff = hd_info or sd_info
        return {
            "sdPath": sd_canon,
            "hdPath": hd_canon,
            "hasHd": bool(hd_canon and hd_info),
            "width": eff.width if eff else 1024,
            "height": eff.height if eff else 1024,
            "sdInfo": sd_info.__dict__ if sd_info else None,
            "hdInfo": hd_info.__dict__ if hd_info else None,
            "isSharedTrack": "/tracks/" in sd_canon.lower() or "/common/" in sd_canon.lower(),
        }

    def load_part_meshes(
        self,
        part_role: str,
        model_path: str,
        offset: List[float],
    ) -> Tuple[List[Dict[str, Any]], List[bytes]]:
        """Load all renderSet primitiveGroups for a tank part (chassis/hull/turret/gun).

        Returns (mesh_descriptors, binary_chunks) ready to pack into a single binary response.
        """
        if not model_path:
            return [], []
        vis_path, prim_path = self.resolve_model_visual(model_path)
        vis_raw = self.read_bytes(vis_path)
        prim_raw = self.read_bytes(prim_path)
        if not vis_raw or not prim_raw:
            return [], []

        vis_doc = parse_xml(vis_raw)
        sections = parse_binsection(prim_raw)

        # Parse node hierarchy world transforms (handles BlendBone Z-reflections on Gun/Chassis!)
        node_worlds: Dict[str, np.ndarray] = {}

        def _walk_nodes(node: XmlNode, parent_m: np.ndarray) -> None:
            for c in node.findall("node"):
                ident = c.child_text("identifier")
                tf = c.child_floats("transform", 12)
                m = np.eye(4, dtype=np.float32)
                if tf:
                    m[0, :3] = tf[0:3]
                    m[1, :3] = tf[3:6]
                    m[2, :3] = tf[6:9]
                    m[3, :3] = tf[9:12]
                w = m @ parent_m
                if ident:
                    node_worlds[ident] = w
                _walk_nodes(c, w)

        _walk_nodes(vis_doc, np.eye(4, dtype=np.float32))

        descriptors: List[Dict[str, Any]] = []
        chunks: List[bytes] = []

        for rs_idx, rs in enumerate(vis_doc.findall("renderSet")):
            geom = rs.find("geometry")
            if geom is None:
                continue
            v_name = geom.child_text("vertices")
            p_name = geom.child_text("primitive")
            if not v_name or not p_name:
                continue

            # Resolve bone/node world transform for this renderSet
            rs_nodes = [n.text() for n in rs.findall("node")]
            bone_world: Optional[np.ndarray] = None
            for rn in rs_nodes:
                if rn in node_worlds:
                    bone_world = node_worlds[rn]
                    break

            for pg in geom.findall("primitiveGroup"):
                try:
                    pg_idx = int(pg.text("0") or "0")
                except ValueError:
                    pg_idx = 0

                mat = pg.find("material")
                mat_id = mat.child_text("identifier", f"{part_role}_{rs_idx}_{pg_idx}") if mat else f"{part_role}_{rs_idx}_{pg_idx}"
                textures: Dict[str, str] = {}
                alpha_test = False
                double_sided = False
                if mat:
                    for prop in mat.findall("property"):
                        pname = prop.text()
                        tex = prop.child_text("Texture")
                        if tex:
                            try:
                                textures[pname] = self.canonical_path(tex)
                            except ValueError:
                                pass
                        if pname == "alphaTestEnable":
                            bval = prop.child_text("Bool", "false").lower()
                            alpha_test = bval in ("true", "1")
                        elif pname == "doubleSided":
                            bval = prop.child_text("Bool", "false").lower()
                            double_sided = bval in ("true", "1")

                diffuse = textures.get("diffuseMap", "")
                if not diffuse:
                    continue

                try:
                    pos, nrm, uv, idx = extract_submesh(
                        sections, v_name, p_name, pg_idx, bone_world_matrix=bone_world
                    )
                except Exception:
                    continue

                if len(idx) == 0 or len(pos) == 0:
                    continue

                # Bake assembly offset directly? Keep separate so frontend can rotate turret/gun too!
                pos_b = pos.tobytes()
                nrm_b = nrm.tobytes()
                uv_b = uv.tobytes()
                idx_b = idx.tobytes()

                descriptors.append({
                    "partRole": part_role,
                    "materialId": mat_id,
                    "offset": offset,
                    "vertexCount": int(pos.shape[0]),
                    "indexCount": int(idx.shape[0]),
                    "alphaTest": alpha_test,
                    "doubleSided": double_sided,
                    "diffuseMap": diffuse,
                    "normalMap": textures.get("normalMap", ""),
                    "gmmMap": textures.get("metallicGlossMap", ""),
                    "aoMap": textures.get("excludeMaskAndAOMap", ""),
                    "byteLengths": [len(pos_b), len(nrm_b), len(uv_b), len(idx_b)],
                })
                chunks.extend([pos_b, nrm_b, uv_b, idx_b])

        return descriptors, chunks
