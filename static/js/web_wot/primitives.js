/**
 * Pure-browser BigWorld .primitives_processed (0x42a14e65) parser.
 * Supports BPVT set3/xyznuvtbpc, set3/xyznuviiiwwtbpc, legacy formats, list/list32,
 * BlendBone world transforms (Z-reflection on guns/chassis), and RH CCW winding normalization.
 */

const asciiDecoder = new TextDecoder('ascii');

function readCString(bytes, start, maxLen) {
  let end = start;
  const limit = Math.min(bytes.length, start + maxLen);
  while (end < limit && bytes[end] !== 0) end++;
  return asciiDecoder.decode(bytes.subarray(start, end));
}

export function parseBinSection(bytes) {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x65 ||
    bytes[1] !== 0x4e ||
    bytes[2] !== 0xa1 ||
    bytes[3] !== 0x42
  ) {
    throw new Error('Invalid BinSection magic in primitives_processed');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const indexTableLen = dv.getUint32(bytes.length - 4, true);
  let pos = bytes.length - 4 - indexTableLen;
  const end = bytes.length - 4;
  let dataOff = 4;
  const sections = new Map();

  while (pos < end) {
    const secLen = dv.getUint32(pos, true);
    pos += 20;
    const nameLen = dv.getUint32(pos, true);
    pos += 4;
    const name = asciiDecoder.decode(bytes.subarray(pos, pos + nameLen));
    pos += nameLen;
    if (pos % 4 !== 0) pos += 4 - (pos % 4);

    sections.set(name, bytes.subarray(dataOff, dataOff + secLen));
    dataOff += secLen;
    if (dataOff % 4 !== 0) dataOff += 4 - (dataOff % 4);
  }
  return sections;
}

export function parseIndices(raw) {
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const fmt = readCString(raw, 0, 64);
  const nIndices = dv.getUint32(64, true);
  const nGroups = dv.getUint32(68, true);

  const is32 = fmt === 'list32';
  const indices = new Uint32Array(nIndices);
  let off = 72;
  if (is32) {
    for (let i = 0; i < nIndices; i++) {
      indices[i] = dv.getUint32(off, true);
      off += 4;
    }
  } else {
    for (let i = 0; i < nIndices; i++) {
      indices[i] = dv.getUint16(off, true);
      off += 2;
    }
  }

  const groups = [];
  for (let g = 0; g < nGroups; g++) {
    groups.push({
      startIndex: dv.getUint32(off, true),
      nPrimitives: dv.getUint32(off + 4, true),
      startVertex: dv.getUint32(off + 8, true),
      nVertices: dv.getUint32(off + 12, true),
    });
    off += 16;
  }
  return { indices, groups };
}

function unpackNormal11_11_10(n, out, idx) {
  let x = n & 0x7ff;
  let y = (n >>> 11) & 0x7ff;
  let z = (n >>> 22) & 0x3ff;
  if (x >= 1024) x -= 2048;
  if (y >= 1024) y -= 2048;
  if (z >= 512) z -= 1024;
  const fx = x / 1023.0;
  const fy = y / 1023.0;
  const fz = z / 511.0;
  const l = Math.hypot(fx, fy, fz) || 1.0;
  out[idx] = fx / l;
  out[idx + 1] = fy / l;
  out[idx + 2] = fz / l;
}

export function parseVertices(raw) {
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const isBpvt =
    raw.length >= 136 &&
    raw[0] === 0x42 &&
    raw[1] === 0x50 &&
    raw[2] === 0x56 &&
    raw[3] === 0x54;

  let count = 0;
  let dataOff = 0;
  let mode = 'set3'; // 'set3' | 'legacy11' | 'float3'

  if (isBpvt) {
    const packedFmt = readCString(raw, 68, 64);
    count = dv.getUint32(132, true);
    dataOff = 136;
    mode = packedFmt.includes('set3/') ? 'set3' : 'legacy11';
  } else {
    const fmt = readCString(raw, 0, 64);
    count = dv.getUint32(64, true);
    dataOff = 68;
    const strideGuess = count > 0 ? Math.floor((raw.length - dataOff) / count) : 32;
    mode = strideGuess >= 32 && fmt.includes('tb') && (strideGuess === 32 || strideGuess === 37 || strideGuess === 40)
      ? 'set3'
      : 'float3';
  }

  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  if (count === 0) return { positions, normals, uvs };

  const stride = Math.floor((raw.length - dataOff) / count);

  for (let i = 0; i < count; i++) {
    const o = dataOff + i * stride;
    const p3 = i * 3;
    const u2 = i * 2;
    positions[p3] = dv.getFloat32(o, true);
    positions[p3 + 1] = dv.getFloat32(o + 4, true);
    positions[p3 + 2] = dv.getFloat32(o + 8, true);

    if (mode === 'set3') {
      const nx = (raw[o + 12] - 127.5) / 127.5;
      const ny = (raw[o + 13] - 127.5) / 127.5;
      const nz = (raw[o + 14] - 127.5) / 127.5;
      const l = Math.hypot(nx, ny, nz) || 1.0;
      normals[p3] = nx / l;
      normals[p3 + 1] = ny / l;
      normals[p3 + 2] = nz / l;
      uvs[u2] = dv.getFloat32(o + 16, true);
      uvs[u2 + 1] = 1.0 - dv.getFloat32(o + 20, true);
    } else if (mode === 'legacy11') {
      unpackNormal11_11_10(dv.getUint32(o + 12, true), normals, p3);
      uvs[u2] = dv.getFloat32(o + 16, true);
      uvs[u2 + 1] = 1.0 - dv.getFloat32(o + 20, true);
    } else {
      normals[p3] = dv.getFloat32(o + 12, true);
      normals[p3 + 1] = dv.getFloat32(o + 16, true);
      normals[p3 + 2] = dv.getFloat32(o + 20, true);
      uvs[u2] = dv.getFloat32(o + 24, true);
      uvs[u2 + 1] = 1.0 - dv.getFloat32(o + 28, true);
    }
  }

  return { positions, normals, uvs };
}

/**
 * Multiply two 4x4 row-major matrices (BigWorld row-vector convention: v' = v * A * B).
 */
export function mulMat4Row(a, b) {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) {
    const r4 = r * 4;
    for (let c = 0; c < 4; c++) {
      out[r4 + c] =
        a[r4] * b[c] +
        a[r4 + 1] * b[4 + c] +
        a[r4 + 2] * b[8 + c] +
        a[r4 + 3] * b[12 + c];
    }
  }
  return out;
}

export function identityMat4() {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

export function extractSubmesh(sections, verticesName, primitiveName, groupIndex, boneWorldMat = null) {
  const vRaw = sections.get(verticesName);
  const pRaw = sections.get(primitiveName);
  if (!vRaw || !pRaw) {
    throw new Error(`Missing section ${verticesName} or ${primitiveName}`);
  }

  const vbuf = parseVertices(vRaw);
  const ibuf = parseIndices(pRaw);
  if (groupIndex < 0 || groupIndex >= ibuf.groups.length) {
    throw new Error(`Primitive group ${groupIndex} out of range`);
  }

  const grp = ibuf.groups[groupIndex];
  const totalVerts = Math.floor(vbuf.positions.length / 3);
  const vStart = Math.max(0, Math.min(grp.startVertex, totalVerts));
  const vEnd = Math.max(vStart, Math.min(grp.startVertex + grp.nVertices, totalVerts));
  const vCount = vEnd - vStart;
  const maxIdxAvail = Math.max(0, ibuf.indices.length - grp.startIndex);
  const rawIdxCount = Math.min(grp.nPrimitives * 3, maxIdxAvail);

  if (vCount <= 0 || rawIdxCount < 3) {
    return {
      pos: new Float32Array(0),
      nrm: new Float32Array(0),
      uv: new Float32Array(0),
      idx: new Uint32Array(0),
    };
  }

  const pos = new Float32Array(vCount * 3);
  const nrm = new Float32Array(vCount * 3);
  const uv = new Float32Array(vCount * 2);

  pos.set(vbuf.positions.subarray(vStart * 3, vEnd * 3));
  nrm.set(vbuf.normals.subarray(vStart * 3, vEnd * 3));
  uv.set(vbuf.uvs.subarray(vStart * 2, vEnd * 2));

  // 1. Apply BigWorld node/BlendBone world matrix (row-vector convention)
  if (boneWorldMat) {
    const m = boneWorldMat;
    for (let i = 0; i < vCount; i++) {
      const k = i * 3;
      const x = pos[k], y = pos[k + 1], z = pos[k + 2];
      pos[k] = x * m[0] + y * m[4] + z * m[8] + m[12];
      pos[k + 1] = x * m[1] + y * m[5] + z * m[9] + m[13];
      pos[k + 2] = x * m[2] + y * m[6] + z * m[10] + m[14];

      const nx = nrm[k], ny = nrm[k + 1], nz = nrm[k + 2];
      const rnx = nx * m[0] + ny * m[4] + nz * m[8];
      const rny = nx * m[1] + ny * m[5] + nz * m[9];
      const rnz = nx * m[2] + ny * m[6] + nz * m[10];
      const l = Math.hypot(rnx, rny, rnz) || 1.0;
      nrm[k] = rnx / l;
      nrm[k + 1] = rny / l;
      nrm[k + 2] = rnz / l;
    }
  }

  // 2. Convert BigWorld LH -> Three.js RH (negate X)
  for (let i = 0; i < vCount; i++) {
    pos[i * 3] = -pos[i * 3];
    nrm[i * 3] = -nrm[i * 3];
  }

  // 3. Rebase indices with bounds validation and verify CCW front-facing triangle winding
  const rawTriCount = Math.floor(rawIdxCount / 3);
  const validIdx = new Uint32Array(rawTriCount * 3);
  const srcIdx = ibuf.indices;
  const sOff = grp.startIndex;
  let outLen = 0;
  for (let t = 0; t < rawTriCount; t++) {
    const a = srcIdx[sOff + t * 3] - vStart;
    const b = srcIdx[sOff + t * 3 + 1] - vStart;
    const c = srcIdx[sOff + t * 3 + 2] - vStart;
    if (a >= 0 && a < vCount && b >= 0 && b < vCount && c >= 0 && c < vCount) {
      validIdx[outLen++] = a;
      validIdx[outLen++] = b;
      validIdx[outLen++] = c;
    }
  }
  const idx = outLen === validIdx.length ? validIdx : validIdx.subarray(0, outLen);

  const triCount = Math.floor(idx.length / 3);
  const sampleN = Math.min(triCount, 2048);
  let negCount = 0;
  let posCount = 0;
  for (let t = 0; t < sampleN; t++) {
    const i0 = idx[t * 3] * 3;
    const i1 = idx[t * 3 + 1] * 3;
    const i2 = idx[t * 3 + 2] * 3;
    const e1x = pos[i1] - pos[i0], e1y = pos[i1 + 1] - pos[i0 + 1], e1z = pos[i1 + 2] - pos[i0 + 2];
    const e2x = pos[i2] - pos[i0], e2y = pos[i2 + 1] - pos[i0 + 1], e2z = pos[i2 + 2] - pos[i0 + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const tnx = nrm[i0] + nrm[i1] + nrm[i2];
    const tny = nrm[i0 + 1] + nrm[i1 + 1] + nrm[i2 + 1];
    const tnz = nrm[i0 + 2] + nrm[i1 + 2] + nrm[i2 + 2];
    const dot = cx * tnx + cy * tny + cz * tnz;
    if (dot < 0) negCount++;
    else if (dot > 0) posCount++;
  }

  if (negCount > posCount) {
    for (let t = 0; t < triCount; t++) {
      const tmp = idx[t * 3 + 1];
      idx[t * 3 + 1] = idx[t * 3 + 2];
      idx[t * 3 + 2] = tmp;
    }
  }

  return { pos, nrm, uv, idx };
}
