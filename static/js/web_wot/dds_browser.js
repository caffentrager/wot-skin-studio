/**
 * Pure-browser DDS header inspector, DXT1/DXT3/DXT5/RGBA decoder (WoT PBS maps),
 * and non-blocking Web Worker DXT1/DXT5 encoder with full mipmap chain generation.
 */

const ascii = new TextDecoder('ascii');

export function parseDdsHeader(bytes) {
  if (!bytes || bytes.length < 128 || bytes[0] !== 0x44 || bytes[1] !== 0x44 || bytes[2] !== 0x53 || bytes[3] !== 0x20) {
    throw new Error('Invalid DDS header');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const height = dv.getUint32(12, true);
  const width = dv.getUint32(16, true);
  const mipCount = Math.max(1, dv.getUint32(28, true));
  const fourcc = ascii.decode(bytes.subarray(84, 88)).replace(/\0/g, '') || 'RGBA';
  let dxgiFormat = null;
  if (fourcc === 'DX10' && bytes.length >= 132) {
    dxgiFormat = dv.getUint32(128, true);
  }
  return { width, height, mip_count: mipCount, fourcc, dxgi_format: dxgiFormat };
}

function rgb565ToRgb(c, out, off) {
  const r = (c >>> 11) & 31;
  const g = (c >>> 5) & 63;
  const b = c & 31;
  out[off] = (r << 3) | (r >>> 2);
  out[off + 1] = (g << 2) | (g >>> 4);
  out[off + 2] = (b << 3) | (b >>> 2);
}

function decodeDxt1(src, width, height) {
  const out = new Uint8Array(width * height * 4);
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const bw = Math.max(1, (width + 3) >> 2);
  const bh = Math.max(1, (height + 3) >> 2);
  const pal = new Uint8Array(16); // 4 * RGBA

  let off = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (off + 8 > src.length) break;
      const c0 = dv.getUint16(off, true);
      const c1 = dv.getUint16(off + 2, true);
      const bits = dv.getUint32(off + 4, true);
      off += 8;

      rgb565ToRgb(c0, pal, 0); pal[3] = 255;
      rgb565ToRgb(c1, pal, 4); pal[7] = 255;

      if (c0 > c1) {
        pal[8] = (2 * pal[0] + pal[4] + 1) / 3;
        pal[9] = (2 * pal[1] + pal[5] + 1) / 3;
        pal[10] = (2 * pal[2] + pal[6] + 1) / 3;
        pal[11] = 255;
        pal[12] = (pal[0] + 2 * pal[4] + 1) / 3;
        pal[13] = (pal[1] + 2 * pal[5] + 1) / 3;
        pal[14] = (pal[2] + 2 * pal[6] + 1) / 3;
        pal[15] = 255;
      } else {
        pal[8] = (pal[0] + pal[4]) >> 1;
        pal[9] = (pal[1] + pal[5]) >> 1;
        pal[10] = (pal[2] + pal[6]) >> 1;
        pal[11] = 255;
        pal[12] = 0; pal[13] = 0; pal[14] = 0; pal[15] = 0;
      }

      for (let py = 0; py < 4; py++) {
        const dy = by * 4 + py;
        if (dy >= height) continue;
        for (let px = 0; px < 4; px++) {
          const dx = bx * 4 + px;
          if (dx >= width) continue;
          const ci = ((bits >>> ((py * 4 + px) * 2)) & 3) * 4;
          const di = (dy * width + dx) * 4;
          out[di] = pal[ci];
          out[di + 1] = pal[ci + 1];
          out[di + 2] = pal[ci + 2];
          out[di + 3] = pal[ci + 3];
        }
      }
    }
  }
  return out;
}

function decodeDxt3(src, width, height) {
  const out = new Uint8Array(width * height * 4);
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const bw = Math.max(1, (width + 3) >> 2);
  const bh = Math.max(1, (height + 3) >> 2);
  const pal = new Uint8Array(12);

  let off = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (off + 16 > src.length) break;
      const aOff = off;
      const c0 = dv.getUint16(off + 8, true);
      const c1 = dv.getUint16(off + 10, true);
      const bits = dv.getUint32(off + 12, true);
      off += 16;

      rgb565ToRgb(c0, pal, 0);
      rgb565ToRgb(c1, pal, 3);
      pal[6] = (2 * pal[0] + pal[3] + 1) / 3;
      pal[7] = (2 * pal[1] + pal[4] + 1) / 3;
      pal[8] = (2 * pal[2] + pal[5] + 1) / 3;
      pal[9] = (pal[0] + 2 * pal[3] + 1) / 3;
      pal[10] = (pal[1] + 2 * pal[4] + 1) / 3;
      pal[11] = (pal[2] + 2 * pal[5] + 1) / 3;

      for (let py = 0; py < 4; py++) {
        const dy = by * 4 + py;
        if (dy >= height) continue;
        const aRow = dv.getUint16(aOff + py * 2, true);
        for (let px = 0; px < 4; px++) {
          const dx = bx * 4 + px;
          if (dx >= width) continue;
          const ci = ((bits >>> ((py * 4 + px) * 2)) & 3) * 3;
          const a4 = (aRow >>> (px * 4)) & 0xf;
          const di = (dy * width + dx) * 4;
          out[di] = pal[ci];
          out[di + 1] = pal[ci + 1];
          out[di + 2] = pal[ci + 2];
          out[di + 3] = (a4 << 4) | a4;
        }
      }
    }
  }
  return out;
}

function decodeDxt5(src, width, height) {
  const out = new Uint8Array(width * height * 4);
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const bw = Math.max(1, (width + 3) >> 2);
  const bh = Math.max(1, (height + 3) >> 2);
  const pal = new Uint8Array(12);
  const aPal = new Uint8Array(8);

  let off = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (off + 16 > src.length) break;
      const a0 = src[off];
      const a1 = src[off + 1];
      aPal[0] = a0;
      aPal[1] = a1;
      if (a0 > a1) {
        aPal[2] = (6 * a0 + 1 * a1) / 7;
        aPal[3] = (5 * a0 + 2 * a1) / 7;
        aPal[4] = (4 * a0 + 3 * a1) / 7;
        aPal[5] = (3 * a0 + 4 * a1) / 7;
        aPal[6] = (2 * a0 + 5 * a1) / 7;
        aPal[7] = (1 * a0 + 6 * a1) / 7;
      } else {
        aPal[2] = (4 * a0 + 1 * a1) / 5;
        aPal[3] = (3 * a0 + 2 * a1) / 5;
        aPal[4] = (2 * a0 + 3 * a1) / 5;
        aPal[5] = (1 * a0 + 4 * a1) / 5;
        aPal[6] = 0;
        aPal[7] = 255;
      }

      const aLo = src[off + 2] | (src[off + 3] << 8) | (src[off + 4] << 16);
      const aHi = src[off + 5] | (src[off + 6] << 8) | (src[off + 7] << 16);

      const c0 = dv.getUint16(off + 8, true);
      const c1 = dv.getUint16(off + 10, true);
      const bits = dv.getUint32(off + 12, true);
      off += 16;

      rgb565ToRgb(c0, pal, 0);
      rgb565ToRgb(c1, pal, 3);
      pal[6] = (2 * pal[0] + pal[3] + 1) / 3;
      pal[7] = (2 * pal[1] + pal[4] + 1) / 3;
      pal[8] = (2 * pal[2] + pal[5] + 1) / 3;
      pal[9] = (pal[0] + 2 * pal[3] + 1) / 3;
      pal[10] = (pal[1] + 2 * pal[4] + 1) / 3;
      pal[11] = (pal[2] + 2 * pal[5] + 1) / 3;

      for (let py = 0; py < 4; py++) {
        const dy = by * 4 + py;
        if (dy >= height) continue;
        for (let px = 0; px < 4; px++) {
          const dx = bx * 4 + px;
          if (dx >= width) continue;
          const idx = py * 4 + px;
          const ci = ((bits >>> (idx * 2)) & 3) * 3;
          const bp = idx * 3;
          const ai = bp < 24 ? ((aLo >>> bp) & 7) : ((aHi >>> (bp - 24)) & 7);
          const di = (dy * width + dx) * 4;
          out[di] = pal[ci];
          out[di + 1] = pal[ci + 1];
          out[di + 2] = pal[ci + 2];
          out[di + 3] = aPal[ai];
        }
      }
    }
  }
  return out;
}

/**
 * Decode DDS bytes to { width, height, rgba: Uint8Array }, or null for unsupported DX10 (e.g. BC7).
 */
export function decodeDdsToRgba(bytes) {
  const info = parseDdsHeader(bytes);
  const dataOff = info.fourcc === 'DX10' ? 148 : 128;
  const payload = bytes.subarray(dataOff);

  if (info.fourcc === 'DXT1') {
    return { width: info.width, height: info.height, rgba: decodeDxt1(payload, info.width, info.height) };
  }
  if (info.fourcc === 'DXT3') {
    return { width: info.width, height: info.height, rgba: decodeDxt3(payload, info.width, info.height) };
  }
  if (info.fourcc === 'DXT5') {
    return { width: info.width, height: info.height, rgba: decodeDxt5(payload, info.width, info.height) };
  }
  if (info.fourcc === 'RGBA' && payload.length >= info.width * info.height * 4) {
    return { width: info.width, height: info.height, rgba: new Uint8Array(payload.subarray(0, info.width * info.height * 4)) };
  }
  // DX10 BC7 (dxgi=98) on a few Tier XI auxiliary maps: return null so caller falls back cleanly
  return null;
}

function rgbaToCanvas(rgba, width, height, maxSize = 2048) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const img = new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height);
  ctx.putImageData(img, 0, 0);

  if (maxSize && Math.max(width, height) > maxSize) {
    const scale = maxSize / Math.max(width, height);
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(width * scale));
    out.height = Math.max(1, Math.round(height * scale));
    const octx = out.getContext('2d');
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(c, 0, 0, out.width, out.height);
    return out;
  }
  return c;
}

export function decodeWotAlbedoCanvas(ddsBytes, maxSize = 2048) {
  const dec = decodeDdsToRgba(ddsBytes);
  if (!dec) return null;
  return rgbaToCanvas(dec.rgba, dec.width, dec.height, maxSize);
}

export function decodeWotNormalCanvas(ddsBytes, maxSize = 1024) {
  const dec = decodeDdsToRgba(ddsBytes);
  if (!dec) return null;
  const { width, height, rgba } = dec;
  const nPx = width * height;

  // Detect whether A channel carries X (WoT DXT5nm) or R carries X (legacy DXT1).
  // Sample an interior 2D grid (never a power-of-two linear stride that aliases onto column x=0!)
  let aMean = 0, rMean = 0, cnt = 0;
  const gx = Math.min(32, width);
  const gy = Math.min(32, height);
  for (let iy = 0; iy < gy; iy++) {
    const y = Math.floor(((iy + 0.5) * height) / gy);
    for (let ix = 0; ix < gx; ix++) {
      const x = Math.floor(((ix + 0.5) * width) / gx);
      const k = (y * width + x) * 4;
      rMean += rgba[k];
      aMean += rgba[k + 3];
      cnt++;
    }
  }
  aMean /= Math.max(1, cnt);
  rMean /= Math.max(1, cnt);
  let aVar = 0, rVar = 0;
  for (let iy = 0; iy < gy; iy++) {
    const y = Math.floor(((iy + 0.5) * height) / gy);
    for (let ix = 0; ix < gx; ix++) {
      const x = Math.floor(((ix + 0.5) * width) / gx);
      const k = (y * width + x) * 4;
      const dr = rgba[k] - rMean;
      const da = rgba[k + 3] - aMean;
      rVar += dr * dr;
      aVar += da * da;
    }
  }
  const aStd = Math.sqrt(aVar / Math.max(1, cnt));
  const rStd = Math.sqrt(rVar / Math.max(1, cnt));
  // Default to WoT DXT5nm (Alpha=X); only fall back to Red=X if Alpha is flat AND Red actually varies
  const useAlphaX = !(aStd < 0.5 && rStd > 2.5);

  const out = new Uint8Array(nPx * 4);
  for (let i = 0; i < nPx; i++) {
    const k = i * 4;
    const nx = ((useAlphaX ? rgba[k + 3] : rgba[k]) / 255.0) * 2.0 - 1.0;
    const ny = (rgba[k + 1] / 255.0) * 2.0 - 1.0;
    const nz = Math.sqrt(Math.max(0, 1.0 - nx * nx - ny * ny));
    out[k] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
    out[k + 1] = Math.max(0, Math.min(255, Math.round((-ny * 0.5 + 0.5) * 255)));
    out[k + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
    out[k + 3] = 255;
  }
  return rgbaToCanvas(out, width, height, maxSize);
}

export function decodeWotPbrCanvas(gmmBytes, aoBytes, maxSize = 1024) {
  const gmmDec = gmmBytes ? decodeDdsToRgba(gmmBytes) : null;
  const aoDec = aoBytes ? decodeDdsToRgba(aoBytes) : null;
  if (!gmmDec && !aoDec) return null;

  const width = gmmDec ? gmmDec.width : aoDec.width;
  const height = gmmDec ? gmmDec.height : aoDec.height;
  const out = new Uint8Array(width * height * 4);

  // Resample AO in straight-alpha space (never 2D canvas drawImage, which premultiplies & wipes AO.G where AO.A==0!)
  let aoRgba = null;
  if (aoDec) {
    aoRgba = (aoDec.width === width && aoDec.height === height)
      ? aoDec.rgba
      : resizeStraightRgba(aoDec.rgba, aoDec.width, aoDec.height, width, height);
  }

  for (let i = 0; i < width * height; i++) {
    const k = i * 4;
    out[k] = aoRgba ? aoRgba[k + 1] : 255;                // R = AO (WoT _AO.G)
    out[k + 1] = gmmDec ? (255 - gmmDec.rgba[k]) : 180;   // G = Roughness (1 - Gloss)
    out[k + 2] = gmmDec ? gmmDec.rgba[k + 1] : 30;        // B = Metalness
    out[k + 3] = 255;
  }
  return rgbaToCanvas(out, width, height, maxSize);
}

export function decodeWotExcludeCanvas(aoBytes, maxSize = 2048) {
  const aoDec = aoBytes ? decodeDdsToRgba(aoBytes) : null;
  if (!aoDec) return null;
  const { width, height, rgba } = aoDec;
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const k = i * 4;
    const ex = rgba[k]; // WoT _AO.R = official Camo/Decal Exclude Mask
    out[k] = ex;
    out[k + 1] = ex;
    out[k + 2] = ex;
    out[k + 3] = 255;
  }
  return rgbaToCanvas(out, width, height, maxSize);
}

// ---------------- Web Worker DXT1/DXT5 Encoder ----------------

let _worker = null;
let _reqId = 1;
const _pending = new Map();

function getDdsWorker() {
  if (!_worker) {
    _worker = new Worker(new URL('./dds_worker.js', import.meta.url));
    _worker.onmessage = (e) => {
      const { id, ok, buffer, error } = e.data;
      const p = _pending.get(id);
      if (!p) return;
      _pending.delete(id);
      if (ok) p.resolve(new Uint8Array(buffer));
      else p.reject(new Error(error || 'DDS worker error'));
    };
    _worker.onerror = (err) => {
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
    };
  }
  return _worker;
}

function buildMipLevels(sourceImg, targetW, targetH, generateMips) {
  const levels = [];
  let cw = targetW;
  let ch = targetH;

  let prevCanvas = document.createElement('canvas');
  prevCanvas.width = cw;
  prevCanvas.height = ch;
  const pctx = prevCanvas.getContext('2d', { willReadFrequently: true });
  pctx.imageSmoothingEnabled = true;
  pctx.imageSmoothingQuality = 'high';
  pctx.drawImage(sourceImg, 0, 0, cw, ch);

  const img0 = pctx.getImageData(0, 0, cw, ch);
  levels.push({ width: cw, height: ch, buffer: img0.data.buffer.slice(0) });

  if (generateMips) {
    while (cw > 1 || ch > 1) {
      cw = Math.max(1, cw >> 1);
      ch = Math.max(1, ch >> 1);
      const nextCanvas = document.createElement('canvas');
      nextCanvas.width = cw;
      nextCanvas.height = ch;
      const nctx = nextCanvas.getContext('2d', { willReadFrequently: true });
      nctx.imageSmoothingEnabled = true;
      nctx.imageSmoothingQuality = 'high';
      nctx.drawImage(prevCanvas, 0, 0, cw, ch);
      const im = nctx.getImageData(0, 0, cw, ch);
      levels.push({ width: cw, height: ch, buffer: im.data.buffer.slice(0) });
      prevCanvas = nextCanvas;
    }
  }
  return levels;
}

function resizeStraightRgba(srcRgba, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) {
    return srcRgba.slice();
  }
  const out = new Uint8Array(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  // Exact 2x box filter when halving dimensions (fast & zero premultiply halo on DXT5 cutouts)
  if (dstW * 2 === srcW && dstH * 2 === srcH) {
    for (let y = 0; y < dstH; y++) {
      const sy0 = (y * 2) * srcW;
      const sy1 = (y * 2 + 1) * srcW;
      for (let x = 0; x < dstW; x++) {
        const sx0 = x * 2;
        const sx1 = sx0 + 1;
        const i00 = (sy0 + sx0) * 4;
        const i10 = (sy0 + sx1) * 4;
        const i01 = (sy1 + sx0) * 4;
        const i11 = (sy1 + sx1) * 4;
        const di = (y * dstW + x) * 4;
        out[di] = (srcRgba[i00] + srcRgba[i10] + srcRgba[i01] + srcRgba[i11] + 2) >> 2;
        out[di + 1] = (srcRgba[i00 + 1] + srcRgba[i10 + 1] + srcRgba[i01 + 1] + srcRgba[i11 + 1] + 2) >> 2;
        out[di + 2] = (srcRgba[i00 + 2] + srcRgba[i10 + 2] + srcRgba[i01 + 2] + srcRgba[i11 + 2] + 2) >> 2;
        out[di + 3] = (srcRgba[i00 + 3] + srcRgba[i10 + 3] + srcRgba[i01 + 3] + srcRgba[i11 + 3] + 2) >> 2;
      }
    }
    return out;
  }

  // Bilinear resample keeping RGB and Alpha straight (non-premultiplied)
  for (let y = 0; y < dstH; y++) {
    const fy = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
    const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
    const wy = Math.max(0, fy - y0);
    for (let x = 0; x < dstW; x++) {
      const fx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
      const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
      const wx = Math.max(0, fx - x0);
      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      const di = (y * dstW + x) * 4;
      for (let c = 0; c < 4; c++) {
        out[di + c] = Math.round(
          srcRgba[i00 + c] * w00 +
          srcRgba[i10 + c] * w10 +
          srcRgba[i01 + c] * w01 +
          srcRgba[i11 + c] * w11
        );
      }
    }
  }
  return out;
}

function buildMipLevelsFromRgba(srcRgba, srcW, srcH, targetW, targetH, generateMips) {
  const levels = [];
  let cw = targetW;
  let ch = targetH;
  let cur = resizeStraightRgba(srcRgba, srcW, srcH, cw, ch);
  levels.push({ width: cw, height: ch, buffer: cur.buffer.slice(0) });

  if (generateMips) {
    while (cw > 1 || ch > 1) {
      const nw = Math.max(1, cw >> 1);
      const nh = Math.max(1, ch >> 1);
      cur = resizeStraightRgba(cur, cw, ch, nw, nh);
      cw = nw;
      ch = nh;
      levels.push({ width: cw, height: ch, buffer: cur.buffer.slice(0) });
    }
  }
  return levels;
}

export async function encodeRgbaDdsInWorker(rgba, srcW, srcH, width, height, fourcc = 'DXT1', mipCount = 1) {
  const levels = buildMipLevelsFromRgba(rgba, srcW, srcH, width, height, mipCount !== 1);
  const transfers = levels.map((lv) => lv.buffer);
  const id = _reqId++;
  const worker = getDdsWorker();
  return new Promise((resolve, reject) => {
    _pending.set(id, { resolve, reject });
    worker.postMessage({ id, fourcc, levels }, transfers);
  });
}

export async function encodeDdsInWorker(sourceImg, width, height, fourcc = 'DXT1', mipCount = 1) {
  const levels = buildMipLevels(sourceImg, width, height, mipCount !== 1);
  const transfers = levels.map((lv) => lv.buffer);
  const id = _reqId++;
  const worker = getDdsWorker();
  return new Promise((resolve, reject) => {
    _pending.set(id, { resolve, reject });
    worker.postMessage({ id, fourcc, levels }, transfers);
  });
}

export async function exportWotTexturePairFromRgbaBrowser(rgba, srcW, srcH, slotMeta) {
  const outputs = [];
  if (slotMeta.hdPath && slotMeta.hdInfo) {
    const bytes = await encodeRgbaDdsInWorker(
      rgba, srcW, srcH,
      slotMeta.hdInfo.width,
      slotMeta.hdInfo.height,
      slotMeta.hdInfo.fourcc || 'DXT1',
      slotMeta.hdInfo.mip_count ?? 1
    );
    outputs.push({ path: slotMeta.hdPath, bytes });
  }
  if (slotMeta.sdInfo) {
    const bytes = await encodeRgbaDdsInWorker(
      rgba, srcW, srcH,
      slotMeta.sdInfo.width,
      slotMeta.sdInfo.height,
      slotMeta.sdInfo.fourcc || 'DXT1',
      slotMeta.sdInfo.mip_count ?? 0
    );
    outputs.push({ path: slotMeta.sdPath, bytes });
  } else if (outputs.length === 0) {
    const bytes = await encodeRgbaDdsInWorker(rgba, srcW, srcH, slotMeta.width || 1024, slotMeta.height || 1024, 'DXT1', 0);
    outputs.push({ path: slotMeta.sdPath, bytes });
  }
  return outputs;
}

export async function exportWotTexturePairBrowser(bakedPngBlob, slotMeta) {
  const bmp = await createImageBitmap(bakedPngBlob);
  const outputs = [];
  try {
    if (slotMeta.hdPath && slotMeta.hdInfo) {
      const bytes = await encodeDdsInWorker(
        bmp,
        slotMeta.hdInfo.width,
        slotMeta.hdInfo.height,
        slotMeta.hdInfo.fourcc || 'DXT1',
        slotMeta.hdInfo.mip_count ?? 1
      );
      outputs.push({ path: slotMeta.hdPath, bytes });
    }
    if (slotMeta.sdInfo) {
      const bytes = await encodeDdsInWorker(
        bmp,
        slotMeta.sdInfo.width,
        slotMeta.sdInfo.height,
        slotMeta.sdInfo.fourcc || 'DXT1',
        slotMeta.sdInfo.mip_count ?? 0
      );
      outputs.push({ path: slotMeta.sdPath, bytes });
    } else if (outputs.length === 0) {
      const bytes = await encodeDdsInWorker(bmp, slotMeta.width || 1024, slotMeta.height || 1024, 'DXT1', 0);
      outputs.push({ path: slotMeta.sdPath, bytes });
    }
  } finally {
    bmp.close();
  }
  return outputs;
}

/**
 * Losslessly zero alpha channel (=0) across all mipmaps of a WoT _AO.dds (DXT5 / DX10 BC3).
 * Hides in-game camouflage & 2D styles while keeping _AO.R (decal mask) & _AO.G (AO) bit-exact.
 * Returns null for DXT1 _AO textures (non-camo parts like chassis/tracks).
 */
export function stripDdsAlphaLossless(ddsBytes) {
  const hdr = parseDdsHeader(ddsBytes);
  if (!hdr) return null;
  const isBc3 = hdr.fourcc === 'DXT5' || (hdr.fourcc === 'DX10' && (hdr.dxgi_format === 77 || hdr.dxgi_format === 78));
  if (!isBc3) return null;
  const headerLen = hdr.fourcc === 'DX10' ? 148 : 128;
  const out = new Uint8Array(ddsBytes);
  const nBlocks = Math.floor((out.byteLength - headerLen) / 16);
  for (let i = 0; i < nBlocks; i++) {
    const off = headerLen + i * 16;
    out[off] = 0; out[off + 1] = 0; out[off + 2] = 0; out[off + 3] = 0;
    out[off + 4] = 0; out[off + 5] = 0; out[off + 6] = 0; out[off + 7] = 0;
  }
  return out;
}

/**
 * Losslessly zero blue channel (=0) across all mipmaps of a WoT _GMM.dds (DXT1/DXT5/DX10 BC1/BC3).
 * Hides in-game paints & 2D styles while keeping _GMM.R (metallic) & _GMM.G (gloss) bit-exact.
 */
export function stripDdsBlueLossless(ddsBytes) {
  const hdr = parseDdsHeader(ddsBytes);
  if (!hdr) return null;
  const isBc1 = hdr.fourcc === 'DXT1' || (hdr.fourcc === 'DX10' && (hdr.dxgi_format === 71 || hdr.dxgi_format === 72));
  const isBc3 = hdr.fourcc === 'DXT5' || (hdr.fourcc === 'DX10' && (hdr.dxgi_format === 77 || hdr.dxgi_format === 78));
  if (!isBc1 && !isBc3) return null;

  const headerLen = hdr.fourcc === 'DX10' ? 148 : 128;
  const out = new Uint8Array(ddsBytes);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const stride = isBc3 ? 16 : 8;
  const colorOff = isBc3 ? 8 : 0;
  const nBlocks = Math.floor((out.byteLength - headerLen) / stride);
  for (let i = 0; i < nBlocks; i++) {
    const off = headerLen + i * stride + colorOff;
    const origQ0 = dv.getUint16(off, true);
    const origQ1 = dv.getUint16(off + 2, true);
    const q0 = origQ0 & 0xffe0;
    const q1 = origQ1 & 0xffe0;
    dv.setUint16(off, q0, true);
    dv.setUint16(off + 2, q1, true);
    if (origQ0 > origQ1 && q0 === q1) {
      dv.setUint32(off + 4, 0, true);
    }
  }
  return out;
}
