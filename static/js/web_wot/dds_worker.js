/**
 * Web Worker for non-blocking DXT1 (BC1) and DXT5 (BC3) DDS encoding.
 * Receives mipmap level RGBA buffers and returns a WoT-compatible DirectX 9 DDS Uint8Array.
 */

function encodeDxt1Level(rgba, width, height) {
  const bw = Math.max(1, (width + 3) >> 2);
  const bh = Math.max(1, (height + 3) >> 2);
  const out = new Uint8Array(bw * bh * 8);
  const dv = new DataView(out.buffer);
  const blk = new Uint8Array(64); // 16 * RGBA

  let dst = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let minR = 255, minG = 255, minB = 255;
      let maxR = 0, maxG = 0, maxB = 0;

      for (let py = 0; py < 4; py++) {
        const sy = Math.min(height - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const sx = Math.min(width - 1, bx * 4 + px);
          const si = (sy * width + sx) * 4;
          const r = rgba[si], g = rgba[si + 1], b = rgba[si + 2];
          const bi = (py * 4 + px) * 4;
          blk[bi] = r; blk[bi + 1] = g; blk[bi + 2] = b;
          if (r < minR) minR = r; if (r > maxR) maxR = r;
          if (g < minG) minG = g; if (g > maxG) maxG = g;
          if (b < minB) minB = b; if (b > maxB) maxB = b;
        }
      }

      // 1/16 bounding-box inset improves color fidelity significantly (standard real-time DXT trick)
      const insR = (maxR - minR) >> 4;
      const insG = (maxG - minG) >> 4;
      const insB = (maxB - minB) >> 4;
      const c0r = Math.max(0, maxR - insR);
      const c0g = Math.max(0, maxG - insG);
      const c0b = Math.max(0, maxB - insB);
      const c1r = Math.min(255, minR + insR);
      const c1g = Math.min(255, minG + insG);
      const c1b = Math.min(255, minB + insB);

      let q0 = ((c0r >> 3) << 11) | ((c0g >> 2) << 5) | (c0b >> 3);
      let q1 = ((c1r >> 3) << 11) | ((c1g >> 2) << 5) | (c1b >> 3);
      if (q0 < q1) {
        const t = q0; q0 = q1; q1 = t;
      }

      const p0r = ((q0 >> 11) & 31) * 255 / 31;
      const p0g = ((q0 >> 5) & 63) * 255 / 63;
      const p0b = (q0 & 31) * 255 / 31;
      const p1r = ((q1 >> 11) & 31) * 255 / 31;
      const p1g = ((q1 >> 5) & 63) * 255 / 63;
      const p1b = (q1 & 31) * 255 / 31;

      const p2r = (2 * p0r + p1r) / 3, p2g = (2 * p0g + p1g) / 3, p2b = (2 * p0b + p1b) / 3;
      const p3r = (p0r + 2 * p1r) / 3, p3g = (p0g + 2 * p1g) / 3, p3b = (p0b + 2 * p1b) / 3;

      let bits = 0;
      if (q0 !== q1) {
        for (let i = 0; i < 16; i++) {
          const bi = i * 4;
          const r = blk[bi], g = blk[bi + 1], b = blk[bi + 2];
          const d0 = (r - p0r) ** 2 + (g - p0g) ** 2 + (b - p0b) ** 2;
          const d1 = (r - p1r) ** 2 + (g - p1g) ** 2 + (b - p1b) ** 2;
          const d2 = (r - p2r) ** 2 + (g - p2g) ** 2 + (b - p2b) ** 2;
          const d3 = (r - p3r) ** 2 + (g - p3g) ** 2 + (b - p3b) ** 2;
          let best = 0, bestD = d0;
          if (d1 < bestD) { bestD = d1; best = 1; }
          if (d2 < bestD) { bestD = d2; best = 2; }
          if (d3 < bestD) { best = 3; }
          bits |= (best << (i * 2));
        }
      }
      // When q0 === q1, DXT1 enters 3-color+alpha mode where index 3 is transparent black;
      // keeping bits = 0 ensures every texel stays solidly opaque p0!

      dv.setUint16(dst, q0, true);
      dv.setUint16(dst + 2, q1, true);
      dv.setUint32(dst + 4, bits >>> 0, true);
      dst += 8;
    }
  }
  return out;
}

function encodeDxt5Level(rgba, width, height) {
  const bw = Math.max(1, (width + 3) >> 2);
  const bh = Math.max(1, (height + 3) >> 2);
  const out = new Uint8Array(bw * bh * 16);
  const dv = new DataView(out.buffer);
  const blk = new Uint8Array(64);
  const aPal = new Float32Array(8);

  let dst = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let minR = 255, minG = 255, minB = 255, minA = 255;
      let maxR = 0, maxG = 0, maxB = 0, maxA = 0;

      for (let py = 0; py < 4; py++) {
        const sy = Math.min(height - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const sx = Math.min(width - 1, bx * 4 + px);
          const si = (sy * width + sx) * 4;
          const r = rgba[si], g = rgba[si + 1], b = rgba[si + 2], a = rgba[si + 3];
          const bi = (py * 4 + px) * 4;
          blk[bi] = r; blk[bi + 1] = g; blk[bi + 2] = b; blk[bi + 3] = a;
          if (r < minR) minR = r; if (r > maxR) maxR = r;
          if (g < minG) minG = g; if (g > maxG) maxG = g;
          if (b < minB) minB = b; if (b > maxB) maxB = b;
          if (a < minA) minA = a; if (a > maxA) maxA = a;
        }
      }

      // Alpha block (8 bytes): 8-value interpolation (a0 > a1)
      let a0 = maxA;
      let a1 = minA;
      if (a0 === a1) {
        out[dst] = a0;
        out[dst + 1] = a1;
        out[dst + 2] = 0; out[dst + 3] = 0; out[dst + 4] = 0;
        out[dst + 5] = 0; out[dst + 6] = 0; out[dst + 7] = 0;
      } else {
        aPal[0] = a0;
        aPal[1] = a1;
        for (let k = 1; k <= 6; k++) {
          aPal[k + 1] = ((7 - k) * a0 + k * a1) / 7;
        }
        out[dst] = a0;
        out[dst + 1] = a1;
        // Pack 16 x 3-bit indices = 48 bits into 6 bytes
        let lo = 0, hi = 0;
        for (let i = 0; i < 16; i++) {
          const av = blk[i * 4 + 3];
          let best = 0, bestD = 999999;
          for (let k = 0; k < 8; k++) {
            const d = Math.abs(av - aPal[k]);
            if (d < bestD) { bestD = d; best = k; }
          }
          const bitPos = i * 3;
          if (bitPos < 24) {
            lo |= (best << bitPos);
          } else {
            hi |= (best << (bitPos - 24));
          }
        }
        out[dst + 2] = lo & 0xff;
        out[dst + 3] = (lo >>> 8) & 0xff;
        out[dst + 4] = (lo >>> 16) & 0xff;
        out[dst + 5] = hi & 0xff;
        out[dst + 6] = (hi >>> 8) & 0xff;
        out[dst + 7] = (hi >>> 16) & 0xff;
      }

      // Color block (8 bytes)
      const insR = (maxR - minR) >> 4;
      const insG = (maxG - minG) >> 4;
      const insB = (maxB - minB) >> 4;
      const c0r = Math.max(0, maxR - insR);
      const c0g = Math.max(0, maxG - insG);
      const c0b = Math.max(0, maxB - insB);
      const c1r = Math.min(255, minR + insR);
      const c1g = Math.min(255, minG + insG);
      const c1b = Math.min(255, minB + insB);

      let q0 = ((c0r >> 3) << 11) | ((c0g >> 2) << 5) | (c0b >> 3);
      let q1 = ((c1r >> 3) << 11) | ((c1g >> 2) << 5) | (c1b >> 3);
      if (q0 < q1) { const t = q0; q0 = q1; q1 = t; }

      const p0r = ((q0 >> 11) & 31) * 255 / 31;
      const p0g = ((q0 >> 5) & 63) * 255 / 63;
      const p0b = (q0 & 31) * 255 / 31;
      const p1r = ((q1 >> 11) & 31) * 255 / 31;
      const p1g = ((q1 >> 5) & 63) * 255 / 63;
      const p1b = (q1 & 31) * 255 / 31;
      const p2r = (2 * p0r + p1r) / 3, p2g = (2 * p0g + p1g) / 3, p2b = (2 * p0b + p1b) / 3;
      const p3r = (p0r + 2 * p1r) / 3, p3g = (p0g + 2 * p1g) / 3, p3b = (p0b + 2 * p1b) / 3;

      let bits = 0;
      if (q0 !== q1) {
        for (let i = 0; i < 16; i++) {
          const bi = i * 4;
          const r = blk[bi], g = blk[bi + 1], b = blk[bi + 2];
          const d0 = (r - p0r) ** 2 + (g - p0g) ** 2 + (b - p0b) ** 2;
          const d1 = (r - p1r) ** 2 + (g - p1g) ** 2 + (b - p1b) ** 2;
          const d2 = (r - p2r) ** 2 + (g - p2g) ** 2 + (b - p2b) ** 2;
          const d3 = (r - p3r) ** 2 + (g - p3g) ** 2 + (b - p3b) ** 2;
          let best = 0, bestD = d0;
          if (d1 < bestD) { bestD = d1; best = 1; }
          if (d2 < bestD) { bestD = d2; best = 2; }
          if (d3 < bestD) { best = 3; }
          bits |= (best << (i * 2));
        }
      }
      // When q0 === q1, DXT1 enters 3-color+alpha mode where index 3 is transparent black;
      // keeping bits = 0 ensures every texel stays solidly opaque p0!

      dv.setUint16(dst + 8, q0, true);
      dv.setUint16(dst + 10, q1, true);
      dv.setUint32(dst + 12, bits >>> 0, true);
      dst += 16;
    }
  }
  return out;
}

function buildDdsHeader(width, height, mipCount, fourcc) {
  const hdr = new Uint8Array(128);
  const dv = new DataView(hdr.buffer);
  const isDxt5 = fourcc === 'DXT5';
  const blockSize = isDxt5 ? 16 : 8;
  const linearSize = Math.max(1, (width + 3) >> 2) * Math.max(1, (height + 3) >> 2) * blockSize;

  // 'DDS '
  hdr[0] = 0x44; hdr[1] = 0x44; hdr[2] = 0x53; hdr[3] = 0x20;
  dv.setUint32(4, 124, true); // dwSize
  let flags = 0x1 | 0x2 | 0x4 | 0x1000 | 0x80000; // CAPS|HEIGHT|WIDTH|PIXELFORMAT|LINEARSIZE
  let caps = 0x1000; // TEXTURE
  if (mipCount > 1) {
    flags |= 0x20000; // MIPMAPCOUNT
    caps |= 0x8 | 0x400000; // COMPLEX|MIPMAP
  }
  dv.setUint32(8, flags, true);
  dv.setUint32(12, height, true);
  dv.setUint32(16, width, true);
  dv.setUint32(20, linearSize, true);
  dv.setUint32(24, 0, true);
  dv.setUint32(28, mipCount, true);

  // PixelFormat at offset 76
  dv.setUint32(76, 32, true); // pfSize
  dv.setUint32(80, 0x4, true); // DDPF_FOURCC
  const fc = isDxt5 ? 'DXT5' : 'DXT1';
  hdr[84] = fc.charCodeAt(0);
  hdr[85] = fc.charCodeAt(1);
  hdr[86] = fc.charCodeAt(2);
  hdr[87] = fc.charCodeAt(3);

  dv.setUint32(108, caps, true);
  return hdr;
}

self.onmessage = (e) => {
  const { id, fourcc, levels } = e.data;
  try {
    const isDxt5 = String(fourcc || 'DXT1').toUpperCase() === 'DXT5';
    const encodedLevels = [];
    let payloadLen = 0;
    for (const lv of levels) {
      const rgba = new Uint8Array(lv.buffer);
      const blk = isDxt5
        ? encodeDxt5Level(rgba, lv.width, lv.height)
        : encodeDxt1Level(rgba, lv.width, lv.height);
      encodedLevels.push(blk);
      payloadLen += blk.byteLength;
    }

    const header = buildDdsHeader(levels[0].width, levels[0].height, levels.length, isDxt5 ? 'DXT5' : 'DXT1');
    const out = new Uint8Array(128 + payloadLen);
    out.set(header, 0);
    let off = 128;
    for (const blk of encodedLevels) {
      out.set(blk, off);
      off += blk.byteLength;
    }
    self.postMessage({ id, ok: true, buffer: out.buffer }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
