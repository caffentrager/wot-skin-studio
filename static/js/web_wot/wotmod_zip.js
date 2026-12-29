/**
 * Pure-browser uncompressed ZIP_STORED (.wotmod) archive builder with IEEE CRC-32.
 * WoT requires .wotmod archives to use STORE (method 0) with files under res/...
 */

const utf8Enc = new TextEncoder();

// Precompute IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build a valid ZIP_STORED Blob from entries: [{ name: string, data: Uint8Array }]
 */
export function buildStoredZipBlob(entries) {
  const parts = [];
  const centralDir = [];
  let offset = 0;

  // DOS timestamp (fixed clean date or current time)
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBytes = utf8Enc.encode(entry.name.replace(/\\/g, '/').replace(/^\/+/, ''));
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const crc = crc32(data);
    const size = data.byteLength;

    // Local File Header (30 bytes + filename)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lfh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);          // version needed
    ldv.setUint16(6, 0x0800, true);      // UTF-8 flag
    ldv.setUint16(8, 0, true);           // method 0 = STORE
    ldv.setUint16(10, dosTime, true);
    ldv.setUint16(12, dosDate, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, size, true);
    ldv.setUint32(22, size, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    parts.push(lfh, data);

    // Central Directory Header (46 bytes + filename)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cdh.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);          // version made by
    cdv.setUint16(6, 20, true);          // version needed
    cdv.setUint16(8, 0x0800, true);      // UTF-8 flag
    cdv.setUint16(10, 0, true);          // method 0 = STORE
    cdv.setUint16(12, dosTime, true);
    cdv.setUint16(14, dosDate, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);     // local header offset
    cdh.set(nameBytes, 46);
    centralDir.push(cdh);

    offset += lfh.byteLength + size;
  }

  let cdSize = 0;
  for (const c of centralDir) {
    parts.push(c);
    cdSize += c.byteLength;
  }

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);
  parts.push(eocd);

  return new Blob(parts, { type: 'application/octet-stream' });
}

function xmlEscape(str) {
  return String(str || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export function safeAsciiSlug(str, fallback = 'custom') {
  const raw = String(str || '').trim();
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '');
  const hasNonAscii = /[^\x00-\x7f]/.test(raw);
  if (!cleaned) {
    if (!raw) return fallback;
    const h = crc32(utf8Enc.encode(raw)).toString(16).padStart(8, '0');
    return `${fallback}_${h}`;
  }
  if (hasNonAscii) {
    const h = crc32(utf8Enc.encode(raw)).toString(16).padStart(6, '0').slice(0, 6);
    return `${cleaned}_${h}`;
  }
  return cleaned;
}

export function buildWotmodBlob(skinName, tankId, ddsFiles) {
  const modId = `skin.${safeAsciiSlug(tankId, 'tank')}.${safeAsciiSlug(skinName, 'custom')}`;
  const metaXml =
    '<root>\n' +
    `    <id>${xmlEscape(modId)}</id>\n` +
    '    <version>1.0.0</version>\n' +
    `    <name>${xmlEscape(skinName)}</name>\n` +
    '    <description>Created with WoT Skin Studio (Web)</description>\n' +
    '</root>\n';

  const entries = [{ name: 'meta.xml', data: utf8Enc.encode(metaXml) }];
  for (const f of ddsFiles) {
    const rel = f.path.replace(/\\/g, '/').replace(/^\/+/, '');
    entries.push({ name: `res/${rel}`, data: f.bytes });
  }
  return buildStoredZipBlob(entries);
}
