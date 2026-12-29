/**
 * Unified DataProvider abstracting Local Python Server mode vs. GitHub Pages Pure-Browser mode.
 * Both modes share the exact same 3D viewport, GPU UV baker, and Studio UI codebase.
 */

import * as THREE from 'three';
import { BrowserWoTVFS, hdVariant } from './web_wot/zip_vfs.js?v=5';
import {
  decodeWotAlbedoCanvas,
  decodeWotExcludeCanvas,
  decodeWotNormalCanvas,
  decodeWotPbrCanvas,
  exportWotTexturePairBrowser,
  exportWotTexturePairFromRgbaBrowser,
  stripDdsAlphaLossless,
  stripDdsBlueLossless,
} from './web_wot/dds_browser.js?v=7';
import { buildStoredZipBlob, buildWotmodBlob, safeAsciiSlug } from './web_wot/wotmod_zip.js';
import { idbStore } from './web_wot/idb_store.js';

async function readJsonSafe(resp, fallbackMsg) {
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {}
  if (!resp.ok) {
    throw new Error((data && (data.detail || data.message)) || text.slice(0, 200) || `${fallbackMsg} (HTTP ${resp.status})`);
  }
  return data ?? {};
}

function loadImageTexture(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const tex = new THREE.Texture(img);
      tex.flipY = true;
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      resolve(tex);
    };
    img.onerror = reject;
    img.src = url;
  });
}

function canvasToTexture(canvas) {
  if (!canvas) return null;
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return url;
}

function safeName(s, fallback = 'custom') {
  return safeAsciiSlug(s, fallback);
}

// =========================================================================
// 1. Local FastAPI Server Provider
// =========================================================================
export class ServerProvider {
  constructor(initialStatus) {
    this.mode = 'server';
    this._status = initialStatus;
  }

  async getStatus() {
    this._status = await fetch('/api/status').then((r) => r.json());
    return { ...this._status, mode: 'server' };
  }

  async setWoTPath(wotPath) {
    const resp = await fetch('/api/config/wot-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wotPath }),
    });
    const data = await readJsonSafe(resp, '경로 설정 실패');
    this._status = data;
    return { ...data, mode: 'server' };
  }

  async listTanks(includeSpecial = false) {
    const url = includeSpecial ? '/api/tanks?include_special=true' : '/api/tanks';
    const resp = await fetch(url);
    const res = await readJsonSafe(resp, '전차 목록 조회 실패');
    return res.items || [];
  }

  async loadTankAssemblyBuffer(tankKey, chassisIdx, turretIdx, gunIdx) {
    const url = `/api/tanks/${encodeURIComponent(tankKey)}/assembly?chassis_idx=${chassisIdx}&turret_idx=${turretIdx}&gun_idx=${gunIdx}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(await resp.text());
    return resp.arrayBuffer();
  }

  async loadSlotTexture(meta, kind) {
    const v = this._status?.vfsGen || 0;
    if (kind === 'albedo') {
      const url = `/api/texture?path=${encodeURIComponent(meta.sdPath)}&kind=albedo&max_size=${Math.max(meta.width, meta.height)}&v=${v}`;
      return loadImageTexture(url);
    }
    if (kind === 'normal') {
      if (!meta.normalMap) return null;
      const url = `/api/texture?path=${encodeURIComponent(meta.normalMap)}&kind=normal&max_size=1024&v=${v}`;
      return loadImageTexture(url).catch(() => null);
    }
    if (kind === 'pbr') {
      if (!meta.gmmMap && !meta.aoMap) return null;
      const url = `/api/texture?path=${encodeURIComponent(meta.sdPath)}&kind=pbr&gmm=${encodeURIComponent(meta.gmmMap || '')}&ao=${encodeURIComponent(meta.aoMap || '')}&max_size=1024&v=${v}`;
      return loadImageTexture(url).catch(() => null);
    }
    if (kind === 'exclude') {
      if (!meta.aoMap) return null;
      const url = `/api/texture?path=${encodeURIComponent(meta.aoMap)}&kind=exclude&ao=${encodeURIComponent(meta.aoMap)}&max_size=${Math.max(meta.width, meta.height)}&v=${v}`;
      return loadImageTexture(url).catch(() => null);
    }
    return null;
  }

  async listDecals() {
    const res = await fetch('/api/decals/library').then((r) => r.json());
    return res.items || [];
  }

  async uploadDecal(file) {
    const fd = new FormData();
    fd.append('file', file);
    const resp = await fetch('/api/decals/upload', { method: 'POST', body: fd });
    return readJsonSafe(resp, '업로드 실패');
  }

  async deleteDecal(id) {
    await fetch(`/api/decals/library/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async listProjects() {
    const res = await fetch('/api/projects').then((r) => r.json());
    return res.items || [];
  }

  async saveProject(project) {
    const resp = await fetch('/api/projects/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(project),
    });
    return readJsonSafe(resp, '프로젝트 저장 실패');
  }

  async loadProject(id) {
    const resp = await fetch(`/api/projects/${encodeURIComponent(id)}`);
    return readJsonSafe(resp, '프로젝트 불러오기 실패');
  }

  async deleteProject(id) {
    await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async exportSkin(payload, slotBlobs) {
    const fd = new FormData();
    const fileKeyBySlot = new Map();
    slotBlobs.forEach(({ slotKey, blob }, idx) => {
      const fileKey = `slot_${idx}.png`;
      fileKeyBySlot.set(slotKey, fileKey);
      fd.append('files', blob, fileKey);
    });
    const metaPayload = {
      ...payload,
      slots: (payload.slots || []).map((s) => ({
        ...s,
        fileKey: fileKeyBySlot.get(s.slotKey) || '',
      })),
    };
    fd.append('metadata', JSON.stringify(metaPayload));
    const resp = await fetch('/api/export', { method: 'POST', body: fd });
    return readJsonSafe(resp, '내보내기 실패');
  }

  async openExportFolder(path) {
    await fetch('/api/exports/open-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
  }

  async ensureWritePermission() {
    return true;
  }
}

// =========================================================================
// 2. GitHub Pages 100% Pure-Browser Provider (File System Access API + IndexedDB)
// =========================================================================
export class BrowserProvider {
  constructor() {
    this.mode = 'browser';
    this.vfs = new BrowserWoTVFS();
    this._decalObjectUrls = new Map(); // decal id -> objectURL
    this._cachedHandle = null;
    this._lastExportUrl = null;
  }

  _makeExportUrl(blob) {
    if (this._lastExportUrl) {
      URL.revokeObjectURL(this._lastExportUrl);
    }
    this._lastExportUrl = URL.createObjectURL(blob);
    return this._lastExportUrl;
  }

  supportsDirectoryPicker() {
    return typeof window.showDirectoryPicker === 'function';
  }

  supportsDirectInstall() {
    return this.supportsDirectoryPicker();
  }

  async ensureWritePermission(mode) {
    if (mode !== 'wotmod_install' && mode !== 'res_mods') return true;
    const h = this.vfs.rootHandle;
    if (!h) {
      throw new Error('먼저 World of Tanks 설치 폴더를 연결해 주세요.');
    }
    if (!this.vfs.isWoTRoot) {
      throw new Error(
        '하위 폴더(res/packages)가 연결되어 있습니다. 최상위 World of Tanks 폴더를 다시 선택하거나 .wotmod 다운로드를 이용해 주세요.'
      );
    }
    let perm = 'prompt';
    if (typeof h.queryPermission === 'function') {
      perm = await h.queryPermission({ mode: 'readwrite' });
    }
    if (perm !== 'granted' && typeof h.requestPermission === 'function') {
      perm = await h.requestPermission({ mode: 'readwrite' });
    }
    if (perm !== 'granted') {
      throw new Error(
        '월탱 폴더 쓰기 권한이 허용되지 않았습니다. 권한을 허용하거나 ".wotmod 패키지 생성 및 다운로드"를 선택해 주세요.'
      );
    }
    return true;
  }

  async _writeHandleFile(rootHandle, segments, data) {
    const clean = segments.filter((s) => s && s !== '.' && s !== '..');
    if (clean.length === 0) throw new Error('Invalid destination path');
    let dir = rootHandle;
    for (let i = 0; i < clean.length - 1; i++) {
      dir = await dir.getDirectoryHandle(clean[i], { create: true });
    }
    const fh = await dir.getFileHandle(clean[clean.length - 1], { create: true });
    const writable = await fh.createWritable();
    try {
      await writable.write(data);
      await writable.close();
    } catch (err) {
      try { await writable.abort(); } catch (_) {}
      throw err;
    }
  }

  async checkSavedDirectoryHandle() {
    try {
      const h = await idbStore.getMeta('wotDirHandle');
      this._cachedHandle = h || null;
      return this._cachedHandle;
    } catch (_) {
      return null;
    }
  }

  async reconnectSavedDirectory(onProgress = () => {}) {
    const h = this._cachedHandle || (await this.checkSavedDirectoryHandle());
    if (!h) throw new Error('저장된 폴더 기록이 없습니다.');
    const perm = await h.requestPermission({ mode: 'read' });
    if (perm !== 'granted') throw new Error('폴더 읽기 권한이 거부되었습니다.');
    await this.vfs.openDirectory(h, onProgress);
    return this.getStatus();
  }

  async pickWoTDirectory(onProgress = () => {}) {
    if (!this.supportsDirectoryPicker()) {
      throw new Error('이 브라우저는 폴더 직접 읽기를 지원하지 않습니다. Chrome 또는 Edge를 사용해 주세요.');
    }
    const handle = await window.showDirectoryPicker({ id: 'wot-client-dir', mode: 'read' });
    await this.vfs.openDirectory(handle, onProgress);
    this._cachedHandle = handle;
    try {
      await idbStore.setMeta('wotDirHandle', handle);
    } catch (_) {}
    return this.getStatus();
  }

  async getStatus() {
    return {
      mode: 'browser',
      ready: this.vfs.ready,
      wotPath: this.vfs.rootName || '',
      gameVersion: this.vfs.gameVersion,
      tankCount: this.vfs.tanks.length,
      hasTexconv: false,
      supportsPicker: this.supportsDirectoryPicker(),
      savedDirName: this._cachedHandle ? this._cachedHandle.name : '',
    };
  }

  async listTanks(includeSpecial = false) {
    return this.vfs.listTanks(includeSpecial);
  }

  async loadTankAssemblyBuffer(tankKey, chassisIdx, turretIdx, gunIdx) {
    return this.vfs.buildTankAssemblyBuffer(tankKey, chassisIdx, turretIdx, gunIdx);
  }

  async loadSlotTexture(meta, kind) {
    if (kind === 'albedo') {
      const raw = await this.vfs.readHdOrSd(meta.sdPath);
      if (!raw) throw new Error(`Texture not found: ${meta.sdPath}`);
      const c = decodeWotAlbedoCanvas(raw, Math.max(meta.width, meta.height));
      if (!c) throw new Error(`Unsupported DDS format: ${meta.sdPath}`);
      return canvasToTexture(c);
    }
    if (kind === 'normal') {
      if (!meta.normalMap) return null;
      const raw = await this.vfs.readHdOrSd(meta.normalMap);
      if (!raw) return null;
      return canvasToTexture(decodeWotNormalCanvas(raw, 1024));
    }
    if (kind === 'pbr') {
      if (!meta.gmmMap && !meta.aoMap) return null;
      const [gmmRaw, aoRaw] = await Promise.all([
        meta.gmmMap ? this.vfs.readHdOrSd(meta.gmmMap) : Promise.resolve(null),
        meta.aoMap ? this.vfs.readHdOrSd(meta.aoMap) : Promise.resolve(null),
      ]);
      return canvasToTexture(decodeWotPbrCanvas(gmmRaw, aoRaw, 1024));
    }
    if (kind === 'exclude') {
      if (!meta.aoMap) return null;
      const aoRaw = await this.vfs.readHdOrSd(meta.aoMap);
      if (!aoRaw) return null;
      return canvasToTexture(decodeWotExcludeCanvas(aoRaw, Math.max(meta.width, meta.height)));
    }
    return null;
  }

  // ---------------- IndexedDB Decal Library ----------------

  _urlForDecalRecord(rec) {
    let url = this._decalObjectUrls.get(rec.id);
    if (!url && rec.blob) {
      url = URL.createObjectURL(rec.blob);
      this._decalObjectUrls.set(rec.id, url);
    }
    return url;
  }

  async listDecals() {
    const rows = await idbStore.listDecals();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      url: this._urlForDecalRecord(r),
      width: r.width,
      height: r.height,
    }));
  }

  async uploadDecal(file) {
    const bmp = await createImageBitmap(file);
    const width = bmp.width;
    const height = bmp.height;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();

    const pngBlob = await new Promise((res) => c.toBlob(res, 'image/png'));
    const stem = file.name.replace(/\.[^.]+$/, '') || 'decal';
    const id = `${safeName(stem, 'decal')}_${Date.now().toString(36)}.png`;
    const rec = { id, name: stem, width, height, blob: pngBlob, createdAt: Date.now() };
    await idbStore.putDecal(rec);
    return {
      id,
      name: stem,
      url: this._urlForDecalRecord(rec),
      width,
      height,
    };
  }

  async deleteDecal(id) {
    const url = this._decalObjectUrls.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      this._decalObjectUrls.delete(id);
    }
    await idbStore.deleteDecal(id);
  }

  // ---------------- IndexedDB Projects ----------------

  async listProjects() {
    const rows = await idbStore.listProjects();
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      tankKey: p.tankKey,
      tankName: p.tankName,
      decalCount: (p.decals || []).length,
      updatedAt: p.updatedAt || '',
    }));
  }

  async saveProject(project) {
    const rawName = (project.name || project.tankName || 'untitled').trim();
    const id = safeName(rawName, 'project');
    // Persist decalId so objectURLs can be rehydrated on reload!
    const decals = (project.decals || []).map((d) => {
      let decalId = d.decalId || null;
      if (!decalId) {
        for (const [k, u] of this._decalObjectUrls.entries()) {
          if (u === d.imageUrl) { decalId = k; break; }
        }
      }
      return { ...d, decalId };
    });
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const updatedAt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const record = { ...project, id, decals, updatedAt };
    await idbStore.putProject(record);
    return { ok: true, id };
  }

  async loadProject(id) {
    const rec = await idbStore.getProject(id);
    if (!rec) throw new Error('프로젝트를 찾을 수 없습니다.');
    // Rehydrate blob objectURLs from IndexedDB decals
    const lib = await this.listDecals();
    const byId = new Map(lib.map((x) => [x.id, x.url]));
    const decals = (rec.decals || []).map((d) => ({
      ...d,
      imageUrl: (d.decalId && byId.get(d.decalId)) || d.imageUrl,
    }));
    return { ...rec, decals };
  }

  async deleteProject(id) {
    await idbStore.deleteProject(id);
  }

  // ---------------- Browser DDS Worker & .wotmod Export ----------------

  async exportSkin(payload, slotBlobs, onProgress = () => {}) {
    const ddsOutputs = [];
    const pngBackups = [];
    const reportFiles = [];
    const seenPaths = new Set();

    for (let i = 0; i < slotBlobs.length; i++) {
      const { blob, rawRgba, meta } = slotBlobs[i];
      onProgress(`DDS 압축 중... (${i + 1}/${slotBlobs.length}: ${meta.label})`);
      const pair = rawRgba
        ? await exportWotTexturePairFromRgbaBrowser(rawRgba.rgba, rawRgba.width, rawRgba.height, meta)
        : await exportWotTexturePairBrowser(blob, meta);
      for (const f of pair) {
        seenPaths.add(f.path.toLowerCase());
        ddsOutputs.push(f);
        reportFiles.push({ path: f.path, sizeKB: Math.round((f.bytes.byteLength / 1024) * 10) / 10 });
      }
      if (payload.includePngBackup && blob) {
        const ab = await blob.arrayBuffer();
        pngBackups.push({ name: `_png_backup/${meta.label}.png`, data: new Uint8Array(ab) });
      }

      // Losslessly strip _AO alpha (=0) and _GMM blue (=0) so in-game camo/2D styles/paints never cover custom skin
      if (payload.hideInGameCamo) {
        const mapJobs = [
          [meta.aoMap, stripDdsAlphaLossless],
          [meta.gmmMap, stripDdsBlueLossless],
        ];
        for (const [mapPath, patchFn] of mapJobs) {
          if (!mapPath) continue;
          const candidates = [hdVariant(mapPath), mapPath];
          for (const cand of candidates) {
            if (!cand || !this.vfs.exists(cand)) continue;
            const canon = this.vfs.canonicalPath(cand);
            const lk = canon.toLowerCase();
            if (seenPaths.has(lk)) continue;
            const origBytes = await this.vfs.readBytes(canon);
            if (!origBytes) continue;
            const patched = patchFn(origBytes);
            if (!patched) continue;
            seenPaths.add(lk);
            ddsOutputs.push({ path: canon, bytes: patched });
            reportFiles.push({ path: canon, sizeKB: Math.round((patched.byteLength / 1024) * 10) / 10 });
          }
        }
      }
    }

    const safeTank = safeName(payload.vehicleId, 'tank');
    const safeSkin = safeName(payload.skinName, 'custom');
    const baseName = safeSkin.toLowerCase().startsWith(safeTank.toLowerCase())
      ? safeSkin
      : `${safeTank}_${safeSkin}`;
    const gameVer = (this.vfs.gameVersion || '2.4.2.2').replace(/[^0-9a-zA-Z._-]/g, '') || '2.4.2.2';

    // Direct install into the user's connected World of Tanks folder via File System Access API
    if (payload.mode === 'wotmod_install') {
      const outBlob = buildWotmodBlob(payload.skinName, payload.vehicleId, ddsOutputs);
      const outFilename = `skin.${baseName}.wotmod`;
      const downloadUrl = this._makeExportUrl(outBlob);
      try {
        onProgress(`월탱 mods/${gameVer}/ 폴더에 쓰는 중...`);
        await this._writeHandleFile(this.vfs.rootHandle, ['mods', gameVer, outFilename], outBlob);
        return {
          ok: true,
          mode: payload.mode,
          files: reportFiles,
          downloadUrl,
          downloadName: outFilename,
          gameVersion: gameVer,
          message: `월탱 mods/${gameVer}/ 폴더에 바로 설치 완료! (${outFilename}) — 게임 실행 중이라면 클라이언트를 재시작해 주세요.`,
        };
      } catch (err) {
        triggerDownload(outBlob, outFilename);
        return {
          ok: true,
          mode: 'wotmod_export',
          files: reportFiles,
          downloadUrl,
          downloadName: outFilename,
          gameVersion: gameVer,
          message: `직접 쓰기 실패(${err.message || '파일 잠금/권한'})로 대신 다운로드했습니다 — mods/${gameVer}/ 에 복사해 주세요.`,
        };
      }
    }

    if (payload.mode === 'res_mods') {
      try {
        for (let i = 0; i < ddsOutputs.length; i++) {
          const f = ddsOutputs[i];
          onProgress(`res_mods/${gameVer}/ 쓰는 중... (${i + 1}/${ddsOutputs.length})`);
          const relSegs = String(f.path || '').replace(/\\/g, '/').split('/').filter(Boolean);
          await this._writeHandleFile(this.vfs.rootHandle, ['res_mods', gameVer, ...relSegs], f.bytes);
        }
        return {
          ok: true,
          mode: payload.mode,
          files: reportFiles,
          gameVersion: gameVer,
          message: `res_mods/${gameVer}/ 에 ${ddsOutputs.length}개 DDS 직접 설치 완료! — 게임 실행 중이라면 클라이언트를 재시작해 주세요.`,
        };
      } catch (err) {
        const entries = ddsOutputs.map((f) => ({ name: f.path, data: f.bytes }));
        entries.push(...pngBackups);
        const outBlob = buildStoredZipBlob(entries);
        const outFilename = `${baseName}_dds.zip`;
        const downloadUrl = triggerDownload(outBlob, outFilename);
        return {
          ok: true,
          mode: 'dds_folder',
          files: reportFiles,
          downloadUrl,
          downloadName: outFilename,
          gameVersion: gameVer,
          message: `res_mods 직접 쓰기 실패(${err.message || '파일 잠금/권한'})로 대신 ZIP 다운로드했습니다.`,
        };
      }
    }

    let outBlob = null;
    let outFilename = '';
    let message = '';

    if (payload.mode === 'dds_folder') {
      const entries = ddsOutputs.map((f) => ({ name: f.path, data: f.bytes }));
      entries.push(...pngBackups);
      outBlob = buildStoredZipBlob(entries);
      outFilename = `${baseName}_dds.zip`;
      message = `DDS ZIP 패키지 생성 완료 (${outFilename})`;
    } else {
      outBlob = buildWotmodBlob(payload.skinName, payload.vehicleId, ddsOutputs);
      outFilename = `skin.${baseName}.wotmod`;
      message = `.wotmod 패키지 생성 완료 — mods/${gameVer}/ 폴더에 복사하면 바로 적용됩니다 (${outFilename})`;
    }

    const downloadUrl = triggerDownload(outBlob, outFilename);
    return {
      ok: true,
      mode: payload.mode,
      files: reportFiles,
      downloadUrl,
      downloadName: outFilename,
      gameVersion: gameVer,
      message,
    };
  }
}

/**
 * Detect environment automatically:
 * - `?mode=browser` forces pure-browser mode (handy for testing GitHub Pages mode locally)
 * - Otherwise probes `/api/status`; if local Python backend responds, uses ServerProvider
 * - Falls back seamlessly to BrowserProvider for GitHub Pages / static hosts.
 */
export async function createProvider() {
  const params = new URLSearchParams(window.location.search);
  const forceBrowser = params.get('mode') === 'browser';

  if (!forceBrowser && window.location.protocol !== 'file:') {
    try {
      const resp = await fetch('./api/status', { cache: 'no-store' });
      const ct = resp.headers.get('content-type') || '';
      if (resp.ok && ct.includes('application/json')) {
        const data = await resp.json();
        if (typeof data.tankCount === 'number') {
          return new ServerProvider(data);
        }
      }
    } catch (_) {}
  }

  const bp = new BrowserProvider();
  await bp.checkSavedDirectoryHandle();
  return bp;
}
