"""BigWorld PackedSection binary XML parser with plain-XML fallback."""

from __future__ import annotations

import base64
import struct
import xml.etree.ElementTree as ET
from typing import Any, List, Optional, Tuple

PACKED_MAGIC = b"\x45\x4e\xa1\x62"


class XmlNode:
    """Lightweight XML node supporting duplicate child tags like BigWorld DataSection."""

    __slots__ = ("tag", "value", "children")

    def __init__(self, tag: str, value: Any = "", children: Optional[List["XmlNode"]] = None):
        self.tag = tag
        self.value = value
        self.children: List["XmlNode"] = children if children is not None else []

    def find(self, tag: str) -> Optional["XmlNode"]:
        for c in self.children:
            if c.tag == tag:
                return c
        return None

    def findall(self, tag: str) -> List["XmlNode"]:
        return [c for c in self.children if c.tag == tag]

    def find_path(self, path: str) -> Optional["XmlNode"]:
        cur: Optional[XmlNode] = self
        for part in path.split("/"):
            if cur is None:
                return None
            cur = cur.find(part)
        return cur

    def text(self, default: str = "") -> str:
        if self.value is None:
            return default
        if isinstance(self.value, list):
            return " ".join(str(x) for x in self.value)
        if isinstance(self.value, bool):
            return "true" if self.value else "false"
        return str(self.value).strip()

    def child_text(self, tag: str, default: str = "") -> str:
        c = self.find(tag)
        return c.text(default) if c is not None else default

    def floats(self, expected: int = 3) -> Optional[List[float]]:
        if isinstance(self.value, list):
            try:
                vals = [float(x) for x in self.value]
                return vals if len(vals) >= expected else None
            except (ValueError, TypeError):
                return None
        if isinstance(self.value, (int, float)):
            return [float(self.value)] if expected == 1 else None
        s = self.text()
        if not s:
            return None
        try:
            vals = [float(p) for p in s.split()]
            return vals if len(vals) >= expected else None
        except ValueError:
            return None

    def child_floats(self, tag: str, expected: int = 3) -> Optional[List[float]]:
        c = self.find(tag)
        return c.floats(expected) if c is not None else None


def _read_packed_value(dtype: int, raw: bytes) -> Any:
    if dtype == 1:  # string
        return raw.decode("utf-8", errors="replace").strip()
    if dtype == 2:  # integer
        n = len(raw)
        if n == 0:
            return 0
        if n == 1:
            return struct.unpack("<b", raw)[0]
        if n == 2:
            return struct.unpack("<h", raw)[0]
        if n == 4:
            return struct.unpack("<i", raw)[0]
        if n == 8:
            return struct.unpack("<q", raw)[0]
        return 0
    if dtype == 3:  # float / vector / matrix
        n = len(raw) // 4
        if n == 0:
            return 0.0
        vals = struct.unpack(f"<{n}f", raw[: n * 4])
        return vals[0] if n == 1 else list(vals)
    if dtype == 4:  # bool
        return len(raw) > 0 and raw[0] != 0
    if dtype == 5:  # base64 / blob
        return base64.b64encode(raw).decode("ascii")
    return raw.decode("utf-8", errors="replace").strip()


def _parse_packed(data: bytes, root_tag: str = "root") -> XmlNode:
    pos = 5  # 4-byte magic + 1-byte version(0)
    strings: List[str] = []
    data_len = len(data)
    while pos < data_len:
        end = data.index(b"\x00", pos)
        if end == pos:
            pos += 1
            break
        strings.append(data[pos:end].decode("utf-8", errors="replace"))
        pos = end + 1

    def read_elem(off: int, tag: str) -> XmlNode:
        n_children = struct.unpack_from("<H", data, off)[0]
        off += 2
        self_desc = struct.unpack_from("<I", data, off)[0]
        off += 4
        self_end = self_desc & 0x0FFFFFFF
        self_type = self_desc >> 28

        meta: List[Tuple[str, int, int]] = []
        for _ in range(n_children):
            name_idx = struct.unpack_from("<H", data, off)[0]
            cdesc = struct.unpack_from("<I", data, off + 2)[0]
            off += 6
            cname = strings[name_idx] if name_idx < len(strings) else f"_{name_idx}"
            meta.append((cname, cdesc & 0x0FFFFFFF, cdesc >> 28))

        data_start = off
        self_val = _read_packed_value(self_type, data[data_start : data_start + self_end])
        prev_end = self_end
        children: List[XmlNode] = []
        for cname, cend, ctype in meta:
            start = data_start + prev_end
            stop = data_start + cend
            if ctype == 0:
                children.append(read_elem(start, cname))
            else:
                children.append(XmlNode(cname, _read_packed_value(ctype, data[start:stop])))
            prev_end = cend
        return XmlNode(tag, self_val, children)

    return read_elem(pos, root_tag)


def _from_et(el: ET.Element) -> XmlNode:
    children = [_from_et(c) for c in el]
    val = (el.text or "").strip()
    return XmlNode(el.tag, val, children)


def parse_xml(data: bytes, root_tag: str = "root") -> XmlNode:
    """Parse either BigWorld PackedSection XML or standard plain-text XML."""
    if len(data) >= 5 and data[:4] == PACKED_MAGIC:
        return _parse_packed(data, root_tag=root_tag)
    text = data.decode("utf-8", errors="replace").lstrip("\ufeff").strip()
    # BigWorld plain XML sometimes has tags starting with digits or invalid chars; handle gracefully
    try:
        root = ET.fromstring(text)
        return _from_et(root)
    except ET.ParseError:
        return XmlNode(root_tag, text, [])
