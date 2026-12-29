/**
 * Lightweight 2D UV Touch-up Engine (Brush, Original Restore, Eraser, Eyedropper, Zoom/Pan).
 *
 * Maintains lazy per-slot offscreen Paint & Restore canvases synced to Three.js CanvasTextures
 * so strokes appear live on both the 2D UV canvas and the 3D tank model, and bake non-destructively
 * into final HD/SD DDS and .wotmod exports.
 */

import * as THREE from 'three';

function hexToRgb(hex) {
  const clean = String(hex || '#ffffff').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, 'f');
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [255, 255, 255];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r, g, b) {
  const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export class UVTouchupController {
  constructor(wrapEl, canvasEl, cursorEl, callbacks = {}) {
    this.wrapEl = wrapEl;
    this.canvasEl = canvasEl;
    this.cursorEl = cursorEl;
    this.cb = callbacks;

    // Active tool & brush parameters
    this.tool = 'view';        // 'view' | 'restore' | 'brush' | 'eraser' | 'eyedropper'
    this.color = '#d8dde6';
    this.size = 28;            // diameter in native slot pixels (at 1024 base scale)
    this.hardness = 0.65;      // 0..1 (0 = soft airbrush, 1 = hard circle)
    this.opacity = 1.0;        // 0.05..1.0

    // Viewport zoom & pan for #uv-canvas inside .uv-canvas-wrap
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;

    // Per-slot offscreen paint/restore canvases: slotKey -> TouchupSlot
    this.slots = new Map();

    // Revision store for unified Undo/Redo (revId -> Map<slotKey, { w, h, paint, restore }>)
    this._revSeq = 0;
    this.currentRev = 0;
    this._revisions = new Map();
    this._revisions.set(0, new Map());

    // Pointer interaction state
    this._activeSlotKey = null;
    this._isPainting = false;
    this._isPanning = false;
    this._panStart = { x: 0, y: 0, panX: 0, panY: 0 };
    this._lastUv = null;       // last stamped UV in current stroke
    this._lastCommitUv = null; // last stroke end UV for Shift+click straight lines
    this._lastCommitSlot = null;
    this._strokeDirty = false;
    this._rafPending = false;
    this._lastPointerClient = null;

    this._bindEvents();
  }

  setActiveSlot(slotKey) {
    if (this._activeSlotKey !== slotKey) {
      this._activeSlotKey = slotKey;
      this.resetView();
      this._lastCommitUv = null;
      this._lastCommitSlot = null;
    }
  }

  setTool(tool) {
    this.tool = tool || 'view';
    this._updateCursorStyle();
    if (this._lastPointerClient) {
      this._updateBrushCursor(this._lastPointerClient.x, this._lastPointerClient.y);
    }
  }

  setColor(hex) {
    this.color = hex || '#ffffff';
  }

  setSize(px) {
    this.size = Math.max(2, Math.min(200, Number(px) || 28));
    if (this._lastPointerClient) {
      this._updateBrushCursor(this._lastPointerClient.x, this._lastPointerClient.y);
    }
  }

  setHardness(h) {
    this.hardness = Math.max(0, Math.min(1, Number(h)));
  }

  setOpacity(o) {
    this.opacity = Math.max(0.05, Math.min(1, Number(o)));
  }

  resetView() {
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;
    this._applyCanvasTransform();
    if (this.cb.onZoomChanged) this.cb.onZoomChanged(this.zoom);
  }

  _applyCanvasTransform() {
    if (!this.canvasEl) return;
    if (this.zoom <= 1.001) {
      this.zoom = 1.0;
      this.panX = 0;
      this.panY = 0;
      this.canvasEl.style.transform = '';
    } else {
      // Clamp pan so image never leaves the frame entirely
      const w = this.canvasEl.offsetWidth || 320;
      const h = this.canvasEl.offsetHeight || 320;
      const maxPanX = (w * (this.zoom - 1)) * 0.5 + 40;
      const maxPanY = (h * (this.zoom - 1)) * 0.5 + 40;
      this.panX = Math.max(-maxPanX, Math.min(maxPanX, this.panX));
      this.panY = Math.max(-maxPanY, Math.min(maxPanY, this.panY));
      this.canvasEl.style.transform = `translate(${this.panX.toFixed(1)}px, ${this.panY.toFixed(1)}px) scale(${this.zoom.toFixed(3)})`;
    }
    this._updateCursorStyle();
  }

  _updateCursorStyle() {
    if (!this.wrapEl) return;
    if (this._isPanning) {
      this.wrapEl.style.cursor = 'grabbing';
    } else if (this.tool === 'view') {
      this.wrapEl.style.cursor = this.zoom > 1.01 ? 'grab' : 'default';
    } else if (this.tool === 'eyedropper') {
      this.wrapEl.style.cursor = 'crosshair';
    } else {
      this.wrapEl.style.cursor = 'none';
    }
    if (this.cursorEl) {
      const showRing = !this._isPanning && (this.tool === 'brush' || this.tool === 'restore' || this.tool === 'eraser');
      this.cursorEl.classList.toggle('hidden', !showRing || !this._lastPointerClient);
      this.cursorEl.dataset.tool = this.tool;
    }
  }

  /**
   * Ensure offscreen Paint + Restore canvases & Three.js CanvasTextures exist for a slot.
   */
  _ensureSlot(slotKey) {
    let st = this.slots.get(slotKey);
    if (st) return st;

    const dims = this.cb.getSlotDimensions ? this.cb.getSlotDimensions(slotKey) : { width: 1024, height: 1024 };
    const w = Math.max(64, Math.min(2048, dims.width || 1024));
    const h = Math.max(64, Math.min(2048, dims.height || 1024));

    const makeLayer = () => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = true;
      tex.colorSpace = THREE.NoColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      return { canvas, ctx, tex };
    };

    const paint = makeLayer();
    const restore = makeLayer();
    st = {
      slotKey,
      width: w,
      height: h,
      paintCanvas: paint.canvas,
      paintCtx: paint.ctx,
      paintTex: paint.tex,
      restoreCanvas: restore.canvas,
      restoreCtx: restore.ctx,
      restoreTex: restore.tex,
      hasContent: false,
    };
    this.slots.set(slotKey, st);
    return st;
  }

  /**
   * Return GPU textures for UVBakeEngine if this slot has active 2D touch-ups.
   */
  getSlotTouchup(slotKey) {
    const st = this.slots.get(slotKey);
    if (!st || !st.hasContent) return null;
    return st;
  }

  hasAnyTouchup(slotKey = null) {
    if (slotKey) return Boolean(this.slots.get(slotKey)?.hasContent);
    for (const st of this.slots.values()) {
      if (st.hasContent) return true;
    }
    return false;
  }

  /**
   * Convert pointer client coordinates to exact normalized image coordinates [0..1] (top-down y).
   */
  _clientToCanvasUv(clientX, clientY) {
    const rect = this.canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const u = (clientX - rect.left) / rect.width;
    const vTop = (clientY - rect.top) / rect.height;
    return { u, vTop, rect };
  }

  _updateBrushCursor(clientX, clientY) {
    if (!this.cursorEl || !this.wrapEl) return;
    const showRing = !this._isPanning && (this.tool === 'brush' || this.tool === 'restore' || this.tool === 'eraser');
    if (!showRing) {
      this.cursorEl.classList.add('hidden');
      return;
    }
    const wrapRect = this.wrapEl.getBoundingClientRect();
    const canvasRect = this.canvasEl.getBoundingClientRect();
    if (
      clientX < wrapRect.left || clientX > wrapRect.right ||
      clientY < wrapRect.top || clientY > wrapRect.bottom
    ) {
      this.cursorEl.classList.add('hidden');
      return;
    }

    // Brush diameter scales proportionally with displayed canvas size & zoom (1024-px baseline)
    const canvasMaxPx = Math.max(canvasRect.width, canvasRect.height);
    const dPx = Math.max(6, (this.size / 1024) * canvasMaxPx);

    this.cursorEl.style.width = `${dPx.toFixed(1)}px`;
    this.cursorEl.style.height = `${dPx.toFixed(1)}px`;
    this.cursorEl.style.left = `${(clientX - wrapRect.left).toFixed(1)}px`;
    this.cursorEl.style.top = `${(clientY - wrapRect.top).toFixed(1)}px`;
    this.cursorEl.dataset.tool = this.tool;
    this.cursorEl.classList.remove('hidden');
  }

  _stampAt(st, u, vTop) {
    const cx = u * st.width;
    const cy = vTop * st.height;
    // Scale brush size relative to max dimension (1024 baseline so 20px feels consistent on 1024 and 2048 slots)
    const radius = Math.max(1, (this.size * 0.5) * (Math.max(st.width, st.height) / 1024));
    const innerR = radius * Math.min(0.98, this.hardness * 0.92);

    const drawStamp = (ctx, compOp, r, g, b, alpha) => {
      ctx.save();
      ctx.globalCompositeOperation = compOp;
      const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, radius);
      grad.addColorStop(0, `rgba(${r},${g},${b},${alpha})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    if (this.tool === 'brush') {
      const [r, g, b] = hexToRgb(this.color);
      // Paint color on paintCanvas AND clear restore mask under this stroke
      drawStamp(st.paintCtx, 'source-over', r, g, b, this.opacity);
      drawStamp(st.restoreCtx, 'destination-out', 255, 255, 255, this.opacity);
    } else if (this.tool === 'restore') {
      // Mark restore mask AND clear paint strokes under this stroke
      drawStamp(st.restoreCtx, 'source-over', 255, 255, 255, this.opacity);
      drawStamp(st.paintCtx, 'destination-out', 255, 255, 255, this.opacity);
    } else if (this.tool === 'eraser') {
      // Erase BOTH 2D paint and restore mask so 3D decals appear cleanly again
      drawStamp(st.paintCtx, 'destination-out', 255, 255, 255, this.opacity);
      drawStamp(st.restoreCtx, 'destination-out', 255, 255, 255, this.opacity);
    }

    st.hasContent = true;
    st.paintTex.needsUpdate = true;
    st.restoreTex.needsUpdate = true;
  }

  _strokeSegment(st, u0, v0, u1, v1) {
    const dx = (u1 - u0) * st.width;
    const dy = (v1 - v0) * st.height;
    const dist = Math.hypot(dx, dy);
    const radius = Math.max(1, (this.size * 0.5) * (Math.max(st.width, st.height) / 1024));
    const step = Math.max(1, radius * 0.25);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this._stampAt(st, u0 + (u1 - u0) * t, v0 + (v1 - v0) * t);
    }
  }

  _scheduleLiveUpdate(slotKey) {
    if (this._rafPending) return;
    this._rafPending = true;
    requestAnimationFrame(() => {
      this._rafPending = false;
      if (this.cb.onLiveStroke) this.cb.onLiveStroke(slotKey);
    });
  }

  _pickEyedropper(u, vTop) {
    if (u < 0 || u > 1 || vTop < 0 || vTop > 1) return;
    let rgb = null;
    if (this.cb.sampleBakedRgb) {
      rgb = this.cb.sampleBakedRgb(this._activeSlotKey, u, vTop);
    }
    if (!rgb) {
      const ctx = this.canvasEl.getContext('2d');
      const px = Math.max(0, Math.min(this.canvasEl.width - 1, Math.floor(u * this.canvasEl.width)));
      const py = Math.max(0, Math.min(this.canvasEl.height - 1, Math.floor(vTop * this.canvasEl.height)));
      const d = ctx.getImageData(px, py, 1, 1).data;
      rgb = [d[0], d[1], d[2]];
    }
    const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
    this.color = hex;
    if (this.cb.onColorPicked) this.cb.onColorPicked(hex);
  }

  _bindEvents() {
    if (!this.wrapEl || !this.canvasEl) return;

    this.wrapEl.addEventListener('contextmenu', (e) => e.preventDefault());

    // Wheel zoom centered around cursor
    this.wrapEl.addEventListener('wheel', (e) => {
      if (!this._activeSlotKey) return;
      e.preventDefault();
      const prevZoom = this.zoom;
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      const nextZoom = Math.max(1.0, Math.min(8.0, prevZoom * factor));
      if (Math.abs(nextZoom - prevZoom) < 0.001) return;

      const wrapRect = this.wrapEl.getBoundingClientRect();
      const cx = e.clientX - (wrapRect.left + wrapRect.width * 0.5);
      const cy = e.clientY - (wrapRect.top + wrapRect.height * 0.5);
      const ratio = nextZoom / prevZoom;
      this.panX = cx - (cx - this.panX) * ratio;
      this.panY = cy - (cy - this.panY) * ratio;
      this.zoom = nextZoom;
      this._applyCanvasTransform();
      if (this.cb.onZoomChanged) this.cb.onZoomChanged(this.zoom);
      this._updateBrushCursor(e.clientX, e.clientY);
    }, { passive: false });

    this.wrapEl.addEventListener('pointerdown', (e) => {
      if (!this._activeSlotKey) return;
      // Middle-click, right-click, or left-click in 'view' mode pans when zoomed
      if (e.button === 1 || e.button === 2 || (e.button === 0 && this.tool === 'view')) {
        if (this.zoom > 1.01) {
          this._isPanning = true;
          this._panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
          this.wrapEl.setPointerCapture(e.pointerId);
          this._updateCursorStyle();
        }
        return;
      }

      if (e.button !== 0) return;
      const pos = this._clientToCanvasUv(e.clientX, e.clientY);
      if (!pos) return;

      if (this.tool === 'eyedropper') {
        this._pickEyedropper(pos.u, pos.vTop);
        return;
      }

      if (this.tool === 'brush' || this.tool === 'restore' || this.tool === 'eraser') {
        const st = this._ensureSlot(this._activeSlotKey);
        this._isPainting = true;
        this._strokeDirty = true;
        this.wrapEl.setPointerCapture(e.pointerId);

        if (e.shiftKey && this._lastCommitUv && this._lastCommitSlot === this._activeSlotKey) {
          this._strokeSegment(st, this._lastCommitUv.u, this._lastCommitUv.vTop, pos.u, pos.vTop);
        } else {
          this._stampAt(st, pos.u, pos.vTop);
        }
        this._lastUv = { u: pos.u, vTop: pos.vTop };
        this._scheduleLiveUpdate(this._activeSlotKey);
      }
    });

    this.wrapEl.addEventListener('pointermove', (e) => {
      this._lastPointerClient = { x: e.clientX, y: e.clientY };
      if (this._isPanning) {
        this.panX = this._panStart.panX + (e.clientX - this._panStart.x);
        this.panY = this._panStart.panY + (e.clientY - this._panStart.y);
        this._applyCanvasTransform();
        return;
      }
      this._updateBrushCursor(e.clientX, e.clientY);
      if (!this._isPainting || !this._activeSlotKey) return;

      const pos = this._clientToCanvasUv(e.clientX, e.clientY);
      if (!pos) return;
      const st = this._ensureSlot(this._activeSlotKey);
      if (this._lastUv) {
        this._strokeSegment(st, this._lastUv.u, this._lastUv.vTop, pos.u, pos.vTop);
      } else {
        this._stampAt(st, pos.u, pos.vTop);
      }
      this._lastUv = { u: pos.u, vTop: pos.vTop };
      this._scheduleLiveUpdate(this._activeSlotKey);
    });

    const endInteraction = (e) => {
      if (this._isPanning) {
        this._isPanning = false;
        if (e?.pointerId !== undefined) {
          try { this.wrapEl.releasePointerCapture(e.pointerId); } catch (_) {}
        }
        this._updateCursorStyle();
      }
      if (this._isPainting) {
        this._isPainting = false;
        if (e?.pointerId !== undefined) {
          try { this.wrapEl.releasePointerCapture(e.pointerId); } catch (_) {}
        }
        if (this._strokeDirty && this._activeSlotKey) {
          this._strokeDirty = false;
          this._lastCommitUv = this._lastUv;
          this._lastCommitSlot = this._activeSlotKey;
          this._lastUv = null;
          this.commitRevision();
          if (this.cb.onStrokeCommit) this.cb.onStrokeCommit(this._activeSlotKey);
        }
      }
    };

    this.wrapEl.addEventListener('pointerup', endInteraction);
    this.wrapEl.addEventListener('pointercancel', endInteraction);
    this.wrapEl.addEventListener('pointerleave', () => {
      if (!this._isPainting && !this._isPanning) {
        this._lastPointerClient = null;
        this.cursorEl?.classList.add('hidden');
      }
    });
    window.addEventListener('blur', () => endInteraction());
  }

  // ---------------- Clear & Unified Revision History ----------------

  clearSlot(slotKey) {
    const st = this.slots.get(slotKey);
    if (!st || !st.hasContent) return false;
    st.paintCtx.clearRect(0, 0, st.width, st.height);
    st.restoreCtx.clearRect(0, 0, st.width, st.height);
    st.hasContent = false;
    st.paintTex.needsUpdate = true;
    st.restoreTex.needsUpdate = true;
    this.commitRevision();
    return true;
  }

  commitRevision() {
    const revId = ++this._revSeq;
    const snap = new Map();
    for (const [sk, st] of this.slots.entries()) {
      if (!st.hasContent) continue;
      snap.set(sk, {
        width: st.width,
        height: st.height,
        paint: new Uint8ClampedArray(st.paintCtx.getImageData(0, 0, st.width, st.height).data),
        restore: new Uint8ClampedArray(st.restoreCtx.getImageData(0, 0, st.width, st.height).data),
      });
    }
    this._revisions.set(revId, snap);
    this.currentRev = revId;
    return revId;
  }

  restoreRevision(revId) {
    const targetId = revId ?? 0;
    const snap = this._revisions.get(targetId);
    if (!snap) return;

    // Clear slots not in this revision
    for (const [sk, st] of this.slots.entries()) {
      if (!snap.has(sk)) {
        if (st.hasContent) {
          st.paintCtx.clearRect(0, 0, st.width, st.height);
          st.restoreCtx.clearRect(0, 0, st.width, st.height);
          st.hasContent = false;
          st.paintTex.needsUpdate = true;
          st.restoreTex.needsUpdate = true;
        }
      }
    }

    // Restore slots present in this revision
    for (const [sk, data] of snap.entries()) {
      const st = this._ensureSlot(sk);
      if (st.width === data.width && st.height === data.height) {
        st.paintCtx.putImageData(new ImageData(new Uint8ClampedArray(data.paint), data.width, data.height), 0, 0);
        st.restoreCtx.putImageData(new ImageData(new Uint8ClampedArray(data.restore), data.width, data.height), 0, 0);
        st.hasContent = true;
        st.paintTex.needsUpdate = true;
        st.restoreTex.needsUpdate = true;
      }
    }
    this.currentRev = targetId;
  }

  pruneRevisions(validRevIds) {
    for (const id of Array.from(this._revisions.keys())) {
      if (id !== 0 && !validRevIds.has(id)) {
        this._revisions.delete(id);
      }
    }
  }

  // ---------------- Project Save / Load Serialization ----------------

  exportToDataUrls() {
    const out = {};
    for (const [sk, st] of this.slots.entries()) {
      if (!st.hasContent) continue;
      out[sk] = {
        width: st.width,
        height: st.height,
        paint: st.paintCanvas.toDataURL('image/png'),
        restore: st.restoreCanvas.toDataURL('image/png'),
      };
    }
    return out;
  }

  async importFromDataUrls(obj) {
    this.disposeAll();
    if (!obj || typeof obj !== 'object') return;
    const loadImg = (src) => new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = src;
    });
    for (const [sk, rec] of Object.entries(obj)) {
      if (!rec) continue;
      try {
        const st = this._ensureSlot(sk);
        if (rec.paint) {
          const im = await loadImg(rec.paint);
          st.paintCtx.clearRect(0, 0, st.width, st.height);
          st.paintCtx.drawImage(im, 0, 0, st.width, st.height);
          st.paintTex.needsUpdate = true;
        }
        if (rec.restore) {
          const im = await loadImg(rec.restore);
          st.restoreCtx.clearRect(0, 0, st.width, st.height);
          st.restoreCtx.drawImage(im, 0, 0, st.width, st.height);
          st.restoreTex.needsUpdate = true;
        }
        st.hasContent = true;
      } catch (_) {}
    }
    this.commitRevision();
  }

  disposeAll() {
    for (const st of this.slots.values()) {
      st.paintTex.dispose();
      st.restoreTex.dispose();
    }
    this.slots.clear();
    this._revisions.clear();
    this._revisions.set(0, new Map());
    this._revSeq = 0;
    this.currentRev = 0;
    this._lastUv = null;
    this._lastCommitUv = null;
    this._lastCommitSlot = null;
    this.resetView();
  }
}
