/**
 * Pure-browser BigWorld PackedSection (0x62a14e45) binary XML parser + plain XML fallback.
 * 1:1 port of backend/packed_xml.py for GitHub Pages zero-server mode.
 */

const textDecoder = new TextDecoder('utf-8');

export class XmlNode {
  constructor(tag, value = '', children = []) {
    this.tag = tag;
    this.value = value;
    this.children = children;
  }

  find(tag) {
    for (let i = 0; i < this.children.length; i++) {
      if (this.children[i].tag === tag) return this.children[i];
    }
    return null;
  }

  findall(tag) {
    const out = [];
    for (let i = 0; i < this.children.length; i++) {
      if (this.children[i].tag === tag) out.push(this.children[i]);
    }
    return out;
  }

  findPath(path) {
    let cur = this;
    for (const part of path.split('/')) {
      if (!cur) return null;
      cur = cur.find(part);
    }
    return cur;
  }

  text(def = '') {
    if (this.value === null || this.value === undefined) return def;
    if (Array.isArray(this.value)) return this.value.join(' ');
    if (typeof this.value === 'boolean') return this.value ? 'true' : 'false';
    return String(this.value).trim();
  }

  childText(tag, def = '') {
    const c = this.find(tag);
    return c ? c.text(def) : def;
  }

  floats(expected = 3) {
    if (Array.isArray(this.value)) {
      return this.value.length >= expected ? this.value.map(Number) : null;
    }
    if (typeof this.value === 'number') {
      return expected === 1 ? [this.value] : null;
    }
    const s = this.text();
    if (!s) return null;
    const parts = s.split(/\s+/).map(Number);
    if (parts.length < expected || parts.some(Number.isNaN)) return null;
    return parts;
  }

  childFloats(tag, expected = 3) {
    const c = this.find(tag);
    return c ? c.floats(expected) : null;
  }
}

function readPackedValue(dtype, bytes, dv, start, end) {
  const len = end - start;
  if (dtype === 1) {
    return textDecoder.decode(bytes.subarray(start, end)).trim();
  }
  if (dtype === 2) {
    if (len === 0) return 0;
    if (len === 1) return dv.getInt8(start);
    if (len === 2) return dv.getInt16(start, true);
    if (len === 4) return dv.getInt32(start, true);
    if (len === 8) return Number(dv.getBigInt64(start, true));
    return 0;
  }
  if (dtype === 3) {
    const n = len >> 2;
    if (n === 0) return 0.0;
    if (n === 1) return dv.getFloat32(start, true);
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = dv.getFloat32(start + i * 4, true);
    return out;
  }
  if (dtype === 4) {
    return len > 0 && bytes[start] !== 0;
  }
  if (dtype === 5) {
    // BigWorld PackedSection encodes valid Base64-like strings (including "vertices"!) as dtype=5 blobs.
    // Re-encode raw bytes to standard Base64 to match Python base64.b64encode identically.
    let bin = '';
    for (let i = start; i < end; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }
  return textDecoder.decode(bytes.subarray(start, end)).trim();
}

function parsePacked(bytes, rootTag = 'root') {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 5;
  const strings = [];
  const total = bytes.length;
  while (pos < total) {
    let end = pos;
    while (end < total && bytes[end] !== 0) end++;
    if (end === pos) {
      pos++;
      break;
    }
    strings.push(textDecoder.decode(bytes.subarray(pos, end)));
    pos = end + 1;
  }

  function readElem(off, tag) {
    const nChildren = dv.getUint16(off, true);
    off += 2;
    const selfDesc = dv.getUint32(off, true);
    off += 4;
    const selfEnd = selfDesc & 0x0fffffff;
    const selfType = selfDesc >>> 28;

    const metaNames = new Array(nChildren);
    const metaEnds = new Uint32Array(nChildren);
    const metaTypes = new Uint8Array(nChildren);

    for (let i = 0; i < nChildren; i++) {
      const nameIdx = dv.getUint16(off, true);
      const cdesc = dv.getUint32(off + 2, true);
      off += 6;
      metaNames[i] = nameIdx < strings.length ? strings[nameIdx] : `_${nameIdx}`;
      metaEnds[i] = cdesc & 0x0fffffff;
      metaTypes[i] = cdesc >>> 28;
    }

    const dataStart = off;
    const selfVal = readPackedValue(selfType, bytes, dv, dataStart, dataStart + selfEnd);
    let prevEnd = selfEnd;
    const children = new Array(nChildren);
    for (let i = 0; i < nChildren; i++) {
      const s = dataStart + prevEnd;
      const e = dataStart + metaEnds[i];
      if (metaTypes[i] === 0) {
        children[i] = readElem(s, metaNames[i]);
      } else {
        children[i] = new XmlNode(metaNames[i], readPackedValue(metaTypes[i], bytes, dv, s, e));
      }
      prevEnd = metaEnds[i];
    }
    return new XmlNode(tag, selfVal, children);
  }

  return readElem(pos, rootTag);
}

function fromDomElement(el) {
  const children = [];
  let textVal = '';
  for (const ch of el.childNodes) {
    if (ch.nodeType === 1) {
      children.push(fromDomElement(ch));
    } else if (ch.nodeType === 3) {
      textVal += ch.nodeValue || '';
    }
  }
  return new XmlNode(el.tagName, textVal.trim(), children);
}

export function parseXml(bytes, rootTag = 'root') {
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x45 &&
    bytes[1] === 0x4e &&
    bytes[2] === 0xa1 &&
    bytes[3] === 0x62
  ) {
    return parsePacked(bytes, rootTag);
  }
  const txt = textDecoder.decode(bytes).replace(/^\ufeff/, '').trim();
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(txt, 'application/xml');
    if (doc.documentElement && !doc.querySelector('parsererror')) {
      return fromDomElement(doc.documentElement);
    }
  } catch (_) {}
  return new XmlNode(rootTag, txt, []);
}
