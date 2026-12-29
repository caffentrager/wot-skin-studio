/**
 * Lightweight GNU gettext .mo binary catalog parser for localized WoT vehicle names.
 */

const utf8 = new TextDecoder('utf-8');

export function parseMoCatalog(bytes) {
  const map = new Map();
  if (!bytes || bytes.length < 28) return map;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  let le = true;
  if (magic === 0x950412de) {
    le = true;
  } else if (magic === 0xde120495) {
    le = false;
  } else {
    return map;
  }

  const count = dv.getUint32(8, le);
  const origTableOff = dv.getUint32(12, le);
  const transTableOff = dv.getUint32(16, le);

  for (let i = 0; i < count; i++) {
    const oLen = dv.getUint32(origTableOff + i * 8, le);
    const oOff = dv.getUint32(origTableOff + i * 8 + 4, le);
    const tLen = dv.getUint32(transTableOff + i * 8, le);
    const tOff = dv.getUint32(transTableOff + i * 8 + 4, le);
    if (oLen === 0 || oOff + oLen > bytes.length || tOff + tLen > bytes.length) continue;
    const key = utf8.decode(bytes.subarray(oOff, oOff + oLen));
    const val = utf8.decode(bytes.subarray(tOff, tOff + tLen));
    map.set(key, val);
  }
  return map;
}
