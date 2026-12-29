/**
 * 2D UV Inspector & Overlapping-UV Heatmap viewer.
 * Supports both single-slot enlarged view AND simultaneous multi-slot live strip view
 * using GPU-downsampled previews so all tank textures update smoothly in real time.
 */

export class UVInspector {
  constructor(singleCanvas) {
    this.canvas = singleCanvas;
    this.showWireframe = true;
    this.showOverlap = true;
  }

  /**
   * Render a single slot onto the given target <canvas> at up to `maxDim` pixels.
   * Returns overlap statistics { overlapPixels, totalUvPixels, pct }.
   */
  renderToCanvas(targetCanvas, bakeEngine, slotKey, slotMeshes, maxDim = 320) {
    const ctx = targetCanvas.getContext('2d');
    if (!slotKey || !bakeEngine.slots.has(slotKey)) {
      ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
      return null;
    }

    const data = bakeEngine.readSlotPreviewPixels(slotKey, maxDim);
    if (!data) return null;

    const { width, height, color, mask } = data;
    if (targetCanvas.width !== width || targetCanvas.height !== height) {
      targetCanvas.width = width;
      targetCanvas.height = height;
    }

    const img = ctx.createImageData(width, height);
    const out = img.data;

    let overlapPx = 0;
    let totalUvPx = 0;
    const rowBytes = width * 4;

    for (let y = 0; y < height; y++) {
      const srcRow = (height - 1 - y) * rowBytes;
      const dstRow = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const si = srcRow + x * 4;
        const di = dstRow + x * 4;
        let r = color[si];
        let g = color[si + 1];
        let b = color[si + 2];

        const m = mask[si]; // ~64 = 1 tri, >=110 = 2+ overlapping tris
        if (m >= 36) totalUvPx++;
        if (m >= 105) {
          overlapPx++;
          if (this.showOverlap) {
            r = Math.min(255, Math.round(r * 0.48 + 235 * 0.52));
            g = Math.round(g * 0.38 + 60 * 0.52);
            b = Math.round(b * 0.38 + 70 * 0.52);
          }
        }
        out[di] = r;
        out[di + 1] = g;
        out[di + 2] = b;
        out[di + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Optional UV Wireframe overlay
    if (this.showWireframe && slotMeshes && slotMeshes.length > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(200, 225, 255, 0.22)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (const m of slotMeshes) {
        const uvAttr = m.geometry.getAttribute('uv');
        const idxAttr = m.geometry.getIndex();
        if (!uvAttr || !idxAttr) continue;
        const arr = idxAttr.array;
        const triCount = arr.length / 3;
        const step = triCount > 14000 ? 3 : (triCount > 6000 ? 2 : 1);
        for (let t = 0; t < triCount; t += step) {
          const i0 = arr[t * 3];
          const i1 = arr[t * 3 + 1];
          const i2 = arr[t * 3 + 2];
          const u0 = uvAttr.getX(i0), v0 = uvAttr.getY(i0);
          const u1 = uvAttr.getX(i1), v1 = uvAttr.getY(i1);
          const u2 = uvAttr.getX(i2), v2 = uvAttr.getY(i2);
          // Shift out-of-[0,1] UDIM/tiled UVs (e.g. T95, ELC AMX) coherently per triangle
          const du = Math.floor(Math.min(u0, u1, u2) + 1e-4);
          const dv = Math.floor(Math.min(v0, v1, v2) + 1e-4);
          const x0 = (u0 - du) * width;
          const y0 = (1.0 - (v0 - dv)) * height;
          const x1 = (u1 - du) * width;
          const y1 = (1.0 - (v1 - dv)) * height;
          const x2 = (u2 - du) * width;
          const y2 = (1.0 - (v2 - dv)) * height;
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.lineTo(x0, y0);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    const pct = totalUvPx > 0 ? (overlapPx / totalUvPx) * 100 : 0;
    return { overlapPixels: overlapPx, totalUvPixels: totalUvPx, pct };
  }

  clear() {
    if (!this.canvas) return;
    const ctx = this.canvas.getContext('2d');
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  render(bakeEngine, slotKey, slotMeshes) {
    return this.renderToCanvas(this.canvas, bakeEngine, slotKey, slotMeshes, 384);
  }
}
