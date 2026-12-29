/**
 * Pure-browser WoT Virtual File System over File System Access API (FileSystemDirectoryHandle).
 *
 * Uses Range-Read (File.slice) on only the ZIP Central Directory tail of each .pkg archive,
 * indexing 50+ GB of WoT packages in ~2 seconds with <30 MB RAM and zero server required.
 */

import { parseXml } from './packed_xml.js?v=2';
import { extractSubmesh, identityMat4, mulMat4Row, parseBinSection } from './primitives.js?v=2';
import { parseMoCatalog } from './mo_parser.js';
import { parseDdsHeader } from './dds_browser.js?v=2';

const utf8 = new TextDecoder('utf-8');

const NATION_MO_MAP = {
  usa: 'usa_vehicles.mo',
  ussr: 'ussr_vehicles.mo',
  germany: 'germany_vehicles.mo',
  france: 'france_vehicles.mo',
  uk: 'gb_vehicles.mo',
  china: 'china_vehicles.mo',
  japan: 'japan_vehicles.mo',
  czech: 'czech_vehicles.mo',
  sweden: 'sweden_vehicles.mo',
  poland: 'poland_vehicles.mo',
  italy: 'italy_vehicles.mo',
};

const VEHICLE_CLASSES = ['heavyTank', 'mediumTank', 'lightTank', 'AT-SPG', 'SPG'];

function normPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

export function hdVariant(p) {
  if (p.toLowerCase().endsWith('.dds') && !p.toLowerCase().endsWith('_hd.dds')) {
    return p.slice(0, -4) + '_hd.dds';
  }
  return p;
}

function parseVec3Rh(vals) {
  if (!vals || vals.length < 3) return [0, 0, 0];
  return [-Number(vals[0]), Number(vals[1]), Number(vals[2])];
}

async function inflateRaw(compressedBytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([compressedBytes]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Parse only the Central Directory of a .pkg ZIP File via File.slice() and invoke callback
 * for entries matching vehicles/ or scripts/item_defs/vehicles/.
 */
async function indexZipFile(file, onEntry) {
  const size = file.size;
  if (size < 22) return;
  const tailLen = Math.min(size, 65558);
  const tailBuf = await file.slice(size - tailLen, size).arrayBuffer();
  const tail = new Uint8Array(tailBuf);
  const tdv = new DataView(tailBuf);

  // Locate EOCD signature 0x06054b50 scanning backwards
  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (
      tail[i] === 0x50 &&
      tail[i + 1] === 0x4b &&
      tail[i + 2] === 0x05 &&
      tail[i + 3] === 0x06
    ) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return;

  let cdSize = tdv.getUint32(eocdPos + 12, true);
  let cdOffset = tdv.getUint32(eocdPos + 16, true);

  // ZIP64 fallback if archive > 4GB
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locPos = eocdPos - 20;
    if (locPos >= 0 && tdv.getUint32(locPos, true) === 0x07064b50) {
      const z64Off = Number(tdv.getBigUint64(locPos + 8, true));
      const z64Buf = await file.slice(z64Off, z64Off + 56).arrayBuffer();
      const z64dv = new DataView(z64Buf);
      if (z64dv.getUint32(0, true) === 0x06064b50) {
        cdSize = Number(z64dv.getBigUint64(40, true));
        cdOffset = Number(z64dv.getBigUint64(48, true));
      }
    }
  }

  if (cdOffset + cdSize > size || cdSize === 0) return;
  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cd = new Uint8Array(cdBuf);
  const cdv = new DataView(cdBuf);

  let pos = 0;
  while (pos + 46 <= cd.length) {
    if (cdv.getUint32(pos, true) !== 0x02014b50) break;
    const method = cdv.getUint16(pos + 10, true);
    const compSize = cdv.getUint32(pos + 20, true);
    const uncompSize = cdv.getUint32(pos + 24, true);
    const nameLen = cdv.getUint16(pos + 28, true);
    const extraLen = cdv.getUint16(pos + 30, true);
    const commentLen = cdv.getUint16(pos + 32, true);
    const localHeaderOff = cdv.getUint32(pos + 42, true);

    const name = utf8.decode(cd.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;

    const lower = name.toLowerCase();
    if (lower.startsWith('vehicles/') || lower.startsWith('scripts/item_defs/vehicles/')) {
      onEntry(lower, { file, origName: name, method, compSize, uncompSize, localHeaderOff });
    }
  }
}

async function readZipEntry(entry) {
  const { file, method, compSize, localHeaderOff } = entry;
  // Read local header (30 bytes) to find exact filename + extra field lengths
  const lhBuf = await file.slice(localHeaderOff, localHeaderOff + 30).arrayBuffer();
  const ldv = new DataView(lhBuf);
  const fnLen = ldv.getUint16(26, true);
  const exLen = ldv.getUint16(28, true);
  const dataStart = localHeaderOff + 30 + fnLen + exLen;
  const compBuf = await file.slice(dataStart, dataStart + compSize).arrayBuffer();
  const compBytes = new Uint8Array(compBuf);
  if (method === 0) return compBytes;
  if (method === 8) return inflateRaw(compBytes);
  throw new Error(`Unsupported ZIP compression method: ${method}`);
}

async function tryGetSubDir(dirHandle, name) {
  try {
    return await dirHandle.getDirectoryHandle(name);
  } catch (_) {
    return null;
  }
}

async function tryReadFileText(dirHandle, name) {
  try {
    const fh = await dirHandle.getFileHandle(name);
    const f = await fh.getFile();
    return await f.text();
  } catch (_) {
    return null;
  }
}

export class BrowserWoTVFS {
  constructor() {
    this.rootHandle = null;
    this.rootName = '';
    this.isWoTRoot = false;
    this.gameVersion = '2.4.2.2';
    this.pkgIndex = new Map(); // lowerPath -> zipEntry
    this.translations = new Map(); // nation -> Map<msgid, str>
    this.tanks = [];
    this.tankMap = new Map();
    this.ready = false;
  }

  /**
   * Open and index a user-selected WoT client directory handle.
   */
  async openDirectory(dirHandle, onProgress = () => {}) {
    this.rootHandle = dirHandle;
    this.rootName = dirHandle.name;
    this.isWoTRoot = false;
    this.pkgIndex.clear();
    this.translations.clear();
    this.tanks = [];
    this.tankMap.clear();
    this.ready = false;

    // Locate res/packages regardless of whether user picked WoT root, res/, or res/packages/
    let resDir = await tryGetSubDir(dirHandle, 'res');
    this.isWoTRoot = Boolean(resDir);
    let pkgDir = resDir ? await tryGetSubDir(resDir, 'packages') : await tryGetSubDir(dirHandle, 'packages');
    if (!pkgDir) {
      // Maybe user picked packages/ directly?
      let hasPkg = false;
      for await (const [name] of dirHandle.entries()) {
        if (name.toLowerCase().endsWith('.pkg')) { hasPkg = true; break; }
      }
      if (hasPkg) pkgDir = dirHandle;
    }
    if (!pkgDir) {
      throw new Error('유효한 월탱 설치 폴더가 아닙니다 (res/packages 폴더를 찾을 수 없습니다).');
    }

    // Detect game version & paths.xml package priority (strip XML comments first)
    const rawPathsTxt = await tryReadFileText(dirHandle, 'paths.xml');
    const rawVerTxt = await tryReadFileText(dirHandle, 'version.xml');
    const pathsTxt = rawPathsTxt ? rawPathsTxt.replace(/<!--[\s\S]*?-->/g, '') : null;
    const verTxt = rawVerTxt ? rawVerTxt.replace(/<!--[\s\S]*?-->/g, '') : null;
    if (pathsTxt) {
      const m = pathsTxt.match(/res_mods\/([0-9][0-9a-zA-Z._-]+)/);
      if (m) this.gameVersion = m[1];
    } else if (verTxt) {
      const m = verTxt.match(/v\.([0-9.]+)/);
      if (m) this.gameVersion = m[1];
    }

    // Gather all .pkg File handles (skipping audioww* and gui-*)
    const pkgFileMap = new Map();
    for await (const [name, handle] of pkgDir.entries()) {
      if (handle.kind !== 'file') continue;
      const nl = name.toLowerCase();
      if (!nl.endsWith('.pkg')) continue;
      if (nl.startsWith('audioww') || nl.startsWith('gui-')) continue;
      pkgFileMap.set(nl, handle);
    }

    // In WoT paths.xml, earlier <Package> entries have higher priority.
    // Index stray *.pkg first and reversed(xmlPkgs) last so higher-priority packages always overwrite lower-priority ones!
    const xmlNames = [];
    const xmlSeen = new Set();
    if (pathsTxt) {
      for (const m of pathsTxt.matchAll(/<Package[^>]*>\s*([^<]+?)\s*<\/Package>/g)) {
        const base = m[1].trim().split(/[\\/]/).pop().toLowerCase();
        if (pkgFileMap.has(base) && !xmlSeen.has(base)) {
          xmlSeen.add(base);
          xmlNames.push(base);
        }
      }
    }
    const orderedNames = [];
    for (const k of Array.from(pkgFileMap.keys()).sort()) {
      if (!xmlSeen.has(k)) orderedNames.push(k);
    }
    for (let i = xmlNames.length - 1; i >= 0; i--) {
      orderedNames.push(xmlNames[i]);
    }

    // Index Central Directories in small concurrent batches, then merge in strict priority order
    let done = 0;
    const total = orderedNames.length;
    onProgress(`패키지 인덱싱 중... (0/${total})`);
    const BATCH = 6;
    for (let i = 0; i < total; i += BATCH) {
      const slice = orderedNames.slice(i, i + BATCH);
      const batchEntries = await Promise.all(
        slice.map(async (pkgName) => {
          const collected = [];
          const file = await pkgFileMap.get(pkgName).getFile();
          await indexZipFile(file, (lowerPath, entry) => {
            collected.push([lowerPath, entry]);
          });
          return collected;
        })
      );
      for (const entries of batchEntries) {
        for (const [lowerPath, entry] of entries) {
          this.pkgIndex.set(lowerPath, entry);
        }
      }
      done = Math.min(total, i + BATCH);
      onProgress(`패키지 인덱싱 중... (${done}/${total})`);
    }

    // Load localized Korean/localized vehicle names from res/text/lc_messages/*.mo
    onProgress('전차 목록 및 번역 불러오는 중...');
    if (resDir) {
      const textDir = await tryGetSubDir(resDir, 'text');
      const lcDir = textDir ? await tryGetSubDir(textDir, 'lc_messages') : null;
      if (lcDir) {
        await Promise.all(
          Object.entries(NATION_MO_MAP).map(async ([nation, moName]) => {
            try {
              const fh = await lcDir.getFileHandle(moName);
              const buf = await (await fh.getFile()).arrayBuffer();
              this.translations.set(nation, parseMoCatalog(new Uint8Array(buf)));
            } catch (_) {}
          })
        );
      }
    }

    await this._loadTankCatalog();
    this.ready = true;
    onProgress(`완료 (${this.tanks.length}대 전차 인덱싱됨)`);
  }

  exists(relPath) {
    return this.pkgIndex.has(normPath(relPath));
  }

  canonicalPath(relPath) {
    const e = this.pkgIndex.get(normPath(relPath));
    return e ? e.origName : String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
  }

  async readBytes(relPath) {
    const e = this.pkgIndex.get(normPath(relPath));
    if (!e) return null;
    return readZipEntry(e);
  }

  _localize(userString, fallback) {
    if (!userString || !userString.startsWith('#') || !userString.includes(':')) {
      return userString || fallback;
    }
    const colon = userString.indexOf(':');
    const domain = userString.slice(1, colon);
    const msgid = userString.slice(colon + 1);
    for (const [nation, moName] of Object.entries(NATION_MO_MAP)) {
      if (moName.startsWith(domain)) {
        const cat = this.translations.get(nation);
        if (cat && cat.has(msgid)) {
          const val = cat.get(msgid);
          if (val) return val;
        }
      }
    }
    return fallback;
  }

  async _loadTankCatalog() {
    const eventSuffixes = [
      '_IGR', '_MapsTraining', '_bootcamp', '_SH', '_bot', '_Event', '_BR',
      '_StoryMode', '_7x7', '_FL', '_CL', '_WO', '_fallout', '_HW', '_WT', '_BB', '_NY',
    ];
    const eventTags = new Set([
      'observer', 'battle_royale', 'comp7', 'premiumIGR',
      'epic_battles', 'event_battles', 'maps_training', 'story_mode',
    ]);

    const tanks = [];
    for (const nation of Object.keys(NATION_MO_MAP)) {
      const raw = await this.readBytes(`scripts/item_defs/vehicles/${nation}/list.xml`);
      if (!raw) continue;
      const doc = parseXml(raw);
      for (const node of doc.children) {
        const vid = node.tag;
        if (!this.exists(`scripts/item_defs/vehicles/${nation}/${vid}.xml`)) continue;

        const tagsStr = node.childText('tags', '');
        const tags = tagsStr ? tagsStr.split(/\s+/) : [];
        const tset = new Set(tags);

        let vclass = 'other';
        for (const vc of VEHICLE_CLASSES) {
          if (tset.has(vc)) { vclass = vc; break; }
        }

        const tier = Math.max(1, parseInt(node.childText('level', '1'), 10) || 1);
        const ustr = node.childText('userString', '');
        const shortUstr = node.childText('shortUserString', '');
        const display = this._localize(ustr, '') || this._localize(shortUstr, vid);

        const priceNode = node.find('price');
        const isGold = Boolean(priceNode && priceNode.find('gold'));
        let hasEventTag = false;
        for (const et of eventTags) { if (tset.has(et)) { hasEventTag = true; break; } }

        let source = 'standard';
        if (eventSuffixes.some((s) => vid.includes(s)) || hasEventTag || (tset.has('private') && tset.has('cannot_be_sold'))) {
          source = 'event';
        } else if (tset.has('collectorVehicle')) {
          source = 'collector';
        } else if (tset.has('special')) {
          source = 'reward';
        } else if (isGold) {
          source = 'premium';
        }

        let role = '';
        for (const tg of tags) {
          if (tg === 'role_SPG') { role = 'spg'; break; }
          if (tg.startsWith('role_')) {
            const suf = tg.slice(tg.lastIndexOf('_') + 1);
            if (['assault', 'break', 'scout', 'sniper', 'support', 'universal'].includes(suf)) {
              role = suf;
              break;
            }
          }
        }
        if (!role && vclass === 'SPG') role = 'spg';

        tanks.push({
          key: `${nation}:${vid}`,
          nation,
          vehicleId: vid,
          name: display,
          tier,
          vclass,
          source,
          role,
        });
      }
    }

    tanks.sort((a, b) => (b.tier - a.tier) || a.nation.localeCompare(b.nation) || a.name.localeCompare(b.name));
    this.tanks = tanks;
    this.tankMap = new Map(tanks.map((t) => [t.key, t]));
  }

  listTanks(includeSpecial = false) {
    if (includeSpecial) return this.tanks.slice();
    return this.tanks.filter((t) => t.source !== 'event');
  }

  async getTankConfig(tankKey) {
    const [nation, vid] = tankKey.split(':');
    const raw = await this.readBytes(`scripts/item_defs/vehicles/${nation}/${vid}.xml`);
    if (!raw) throw new Error(`Vehicle XML not found: ${tankKey}`);
    const doc = parseXml(raw);

    const chassisList = [];
    const chNode = doc.find('chassis');
    if (chNode) {
      for (const c of chNode.children) {
        const mdl = c.findPath('models/undamaged');
        if (!mdl) continue;
        chassisList.push({
          id: c.tag,
          name: this._localize(c.childText('userString'), c.tag),
          model: mdl.text(),
          hullPosition: parseVec3Rh(c.childFloats('hullPosition', 3)),
        });
      }
    }

    const hullNode = doc.find('hull');
    let hullModel = '';
    let turretPos = [0, 0, 0];
    if (hullNode) {
      const hm = hullNode.findPath('models/undamaged');
      if (hm) hullModel = hm.text();
      const tp = hullNode.find('turretPositions');
      if (tp && tp.children.length > 0) {
        turretPos = parseVec3Rh(tp.children[0].floats(3));
      }
    }

    const turretsList = [];
    const tNode = doc.find('turrets0');
    if (tNode) {
      for (const t of tNode.children) {
        const tmdl = t.findPath('models/undamaged');
        const gunPos = parseVec3Rh(t.childFloats('gunPosition', 3));
        const gunsList = [];
        const gNode = t.find('guns');
        if (gNode) {
          for (const g of gNode.children) {
            const gmdl = g.findPath('models/undamaged');
            if (!gmdl || !gmdl.text()) continue;

            let elevMax = 20.0;
            let deprMax = 8.0;
            const pl = g.find('pitchLimits');
            if (pl) {
              const mp = pl.childFloats('minPitch', 2);
              const xp = pl.childFloats('maxPitch', 2);
              if (mp) {
                const vals = [];
                for (let i = 1; i < mp.length; i += 2) vals.push(mp[i]);
                if (vals.length) elevMax = Math.max(5, Math.min(85, -Math.min(...vals)));
              }
              if (xp) {
                const vals = [];
                for (let i = 1; i < xp.length; i += 2) vals.push(xp[i]);
                if (vals.length) deprMax = Math.max(1, Math.min(30, Math.max(...vals)));
              }
            }

            let yawLim = [-180, 180];
            const yl = g.childFloats('turretYawLimits', 2) || t.childFloats('yawLimits', 2);
            if (yl && yl.length >= 2) yawLim = [Number(yl[0]), Number(yl[1])];

            gunsList.push({
              id: g.tag,
              name: this._localize(g.childText('userString'), g.tag),
              model: gmdl.text(),
              pitchLimits: [-Number(deprMax.toFixed(1)), Number(elevMax.toFixed(1))],
              yawLimits: [Number(yawLim[0].toFixed(1)), Number(yawLim[1].toFixed(1))],
            });
          }
        }

        turretsList.push({
          id: t.tag,
          name: this._localize(t.childText('userString'), t.tag),
          model: tmdl ? tmdl.text() : '',
          gunPosition: gunPos,
          guns: gunsList,
        });
      }
    }

    const sum = this.tankMap.get(tankKey);
    return {
      key: tankKey,
      nation,
      vehicleId: vid,
      name: sum ? sum.name : vid,
      tier: sum ? sum.tier : 1,
      vclass: sum ? sum.vclass : 'other',
      chassis: chassisList,
      hull: { model: hullModel, turretPosition: turretPos },
      turrets: turretsList,
    };
  }

  async resolveModelVisual(modelPath) {
    let base = String(modelPath || '').trim();
    if (base.toLowerCase().endsWith('.model')) base = base.slice(0, -6);
    const rawModel = await this.readBytes(modelPath);
    if (rawModel) {
      const mdoc = parseXml(rawModel);
      for (const tag of ['nodefullVisual', 'nodelessVisual']) {
        const v = mdoc.childText(tag);
        if (v) { base = v; break; }
      }
    }
    const visPath = this.exists(base + '.visual_processed') ? base + '.visual_processed' : base + '.visual';
    const primPath = this.exists(base + '.primitives_processed') ? base + '.primitives_processed' : base + '.primitives';
    return [visPath, primPath];
  }

  async inspectDdsMeta(diffusePath) {
    const sdCanon = this.canonicalPath(diffusePath);
    const hdCand = hdVariant(sdCanon);
    const hasHdFile = this.exists(hdCand) && normPath(hdCand) !== normPath(sdCanon);
    const hdCanon = hasHdFile ? this.canonicalPath(hdCand) : null;

    let sdInfo = null;
    let hdInfo = null;
    const sdRaw = await this.readBytes(sdCanon);
    if (sdRaw && sdRaw.length >= 128) {
      try { sdInfo = parseDdsHeader(sdRaw); } catch (_) {}
    }
    if (hdCanon) {
      const hdRaw = await this.readBytes(hdCanon);
      if (hdRaw && hdRaw.length >= 128) {
        try { hdInfo = parseDdsHeader(hdRaw); } catch (_) {}
      }
    }
    const eff = hdInfo || sdInfo;
    return {
      sdPath: sdCanon,
      hdPath: hdCanon,
      hasHd: Boolean(hdCanon && hdInfo),
      width: eff ? eff.width : 1024,
      height: eff ? eff.height : 1024,
      sdInfo,
      hdInfo,
      isSharedTrack: sdCanon.toLowerCase().includes('/tracks/') || sdCanon.toLowerCase().includes('/common/'),
    };
  }

  async loadPartMeshes(partRole, modelPath, offset) {
    if (!modelPath) return { descs: [], chunks: [] };
    const [visPath, primPath] = await this.resolveModelVisual(modelPath);
    const [visRaw, primRaw] = await Promise.all([this.readBytes(visPath), this.readBytes(primPath)]);
    if (!visRaw || !primRaw) return { descs: [], chunks: [] };

    const visDoc = parseXml(visRaw);
    const sections = parseBinSection(primRaw);

    // Compute world node/BlendBone matrices (row-vector BigWorld convention)
    const nodeWorlds = new Map();
    const walkNodes = (node, parentM) => {
      for (const c of node.findall('node')) {
        const ident = c.childText('identifier');
        const tf = c.childFloats('transform', 12);
        const m = identityMat4();
        if (tf) {
          m[0] = tf[0]; m[1] = tf[1]; m[2] = tf[2];
          m[4] = tf[3]; m[5] = tf[4]; m[6] = tf[5];
          m[8] = tf[6]; m[9] = tf[7]; m[10] = tf[8];
          m[12] = tf[9]; m[13] = tf[10]; m[14] = tf[11];
        }
        const w = mulMat4Row(m, parentM);
        if (ident) nodeWorlds.set(ident, w);
        walkNodes(c, w);
      }
    };
    walkNodes(visDoc, identityMat4());

    const descs = [];
    const chunks = [];

    const renderSets = visDoc.findall('renderSet');
    for (let rsIdx = 0; rsIdx < renderSets.length; rsIdx++) {
      const rs = renderSets[rsIdx];
      const geom = rs.find('geometry');
      if (!geom) continue;
      const vName = geom.childText('vertices');
      const pName = geom.childText('primitive');
      if (!vName || !pName) continue;

      let boneWorld = null;
      for (const n of rs.findall('node')) {
        const w = nodeWorlds.get(n.text());
        if (w) { boneWorld = w; break; }
      }

      for (const pg of geom.findall('primitiveGroup')) {
        const pgIdx = parseInt(pg.text('0') || '0', 10) || 0;
        const mat = pg.find('material');
        const matId = mat ? mat.childText('identifier', `${partRole}_${rsIdx}_${pgIdx}`) : `${partRole}_${rsIdx}_${pgIdx}`;
        const textures = {};
        let alphaTest = false;
        let doubleSided = false;
        if (mat) {
          for (const prop of mat.findall('property')) {
            const pnm = prop.text();
            const tex = prop.childText('Texture');
            if (tex) textures[pnm] = this.canonicalPath(tex);
            if (pnm === 'alphaTestEnable') {
              const bv = prop.childText('Bool', 'false').toLowerCase();
              alphaTest = bv === 'true' || bv === '1';
            } else if (pnm === 'doubleSided') {
              const bv = prop.childText('Bool', 'false').toLowerCase();
              doubleSided = bv === 'true' || bv === '1';
            }
          }
        }
        const diffuse = textures.diffuseMap || '';
        if (!diffuse) continue;

        let sub = null;
        try {
          sub = extractSubmesh(sections, vName, pName, pgIdx, boneWorld);
        } catch (err) {
          console.warn(`[BrowserWoTVFS] extractSubmesh skipped (${partRole}, ${vName}/${pName}):`, err);
          continue;
        }
        if (!sub || sub.idx.length === 0 || sub.pos.length === 0) continue;

        const posB = new Uint8Array(sub.pos.buffer, sub.pos.byteOffset, sub.pos.byteLength);
        const nrmB = new Uint8Array(sub.nrm.buffer, sub.nrm.byteOffset, sub.nrm.byteLength);
        const uvB = new Uint8Array(sub.uv.buffer, sub.uv.byteOffset, sub.uv.byteLength);
        const idxB = new Uint8Array(sub.idx.buffer, sub.idx.byteOffset, sub.idx.byteLength);

        descs.push({
          partRole,
          materialId: matId,
          offset,
          vertexCount: sub.pos.length / 3,
          indexCount: sub.idx.length,
          alphaTest,
          doubleSided,
          diffuseMap: diffuse,
          normalMap: textures.normalMap || '',
          gmmMap: textures.metallicGlossMap || '',
          aoMap: textures.excludeMaskAndAOMap || '',
          byteLengths: [posB.byteLength, nrmB.byteLength, uvB.byteLength, idxB.byteLength],
        });
        chunks.push(posB, nrmB, uvB, idxB);
      }
    }
    return { descs, chunks };
  }

  /**
   * Build the exact same binary ArrayBuffer format as /api/tanks/{key}/assembly
   * so viewport.js consumes ServerProvider and BrowserWoTProvider identically!
   */
  async buildTankAssemblyBuffer(tankKey, chassisIdx = 0, turretIdx = 0, gunIdx = 0) {
    const cfg = await this.getTankConfig(tankKey);
    const allDescs = [];
    const allChunks = [];

    let hullOffset = [0, 0, 0];
    if (cfg.chassis.length > 0) {
      const c = cfg.chassis[Math.max(0, Math.min(chassisIdx, cfg.chassis.length - 1))];
      hullOffset = c.hullPosition;
      const r = await this.loadPartMeshes('chassis', c.model, [0, 0, 0]);
      allDescs.push(...r.descs); allChunks.push(...r.chunks);
    }

    if (cfg.hull.model) {
      const r = await this.loadPartMeshes('hull', cfg.hull.model, hullOffset);
      allDescs.push(...r.descs); allChunks.push(...r.chunks);
    }

    const tp = cfg.hull.turretPosition;
    const turretOffset = [hullOffset[0] + tp[0], hullOffset[1] + tp[1], hullOffset[2] + tp[2]];
    if (cfg.turrets.length > 0) {
      const t = cfg.turrets[Math.max(0, Math.min(turretIdx, cfg.turrets.length - 1))];
      if (t.model) {
        const r = await this.loadPartMeshes('turret', t.model, turretOffset);
        allDescs.push(...r.descs); allChunks.push(...r.chunks);
      }
      const gp = t.gunPosition;
      const gunOffset = [turretOffset[0] + gp[0], turretOffset[1] + gp[1], turretOffset[2] + gp[2]];
      if (t.guns.length > 0) {
        const g = t.guns[Math.max(0, Math.min(gunIdx, t.guns.length - 1))];
        if (g.model) {
          const r = await this.loadPartMeshes('gun', g.model, gunOffset);
          allDescs.push(...r.descs); allChunks.push(...r.chunks);
        }
      }
    }

    const slots = {};
    for (const desc of allDescs) {
      const slotKey = desc.diffuseMap.toLowerCase();
      desc.slotKey = slotKey;
      if (!slots[slotKey]) {
        const meta = await this.inspectDdsMeta(desc.diffuseMap);
        meta.slotKey = slotKey;
        meta.label = meta.sdPath.split('/').pop().replace(/\.dds$/i, '');
        meta.normalMap = desc.normalMap;
        meta.gmmMap = desc.gmmMap;
        meta.aoMap = desc.aoMap;
        meta.partRoles = [desc.partRole];
        slots[slotKey] = meta;
      } else if (!slots[slotKey].partRoles.includes(desc.partRole)) {
        slots[slotKey].partRoles.push(desc.partRole);
      }
    }

    const headerObj = {
      config: cfg,
      selected: { chassisIdx, turretIdx, gunIdx },
      pivotOffsets: { hull: hullOffset, turret: turretOffset },
      meshes: allDescs,
      textureSlots: slots,
    };
    const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));
    const pad = (4 - (headerBytes.byteLength % 4)) % 4;
    const headerPaddedLen = headerBytes.byteLength + pad;

    let totalBytes = 4 + headerPaddedLen;
    for (const ch of allChunks) totalBytes += ch.byteLength;

    const out = new Uint8Array(totalBytes);
    new DataView(out.buffer).setUint32(0, headerPaddedLen, true);
    out.set(headerBytes, 4);
    for (let i = 0; i < pad; i++) out[4 + headerBytes.byteLength + i] = 0x20;
    let off = 4 + headerPaddedLen;
    for (const ch of allChunks) {
      out.set(ch, off);
      off += ch.byteLength;
    }
    return out.buffer;
  }

  async readHdOrSd(relPath) {
    if (!relPath) return null;
    const hd = hdVariant(relPath);
    if (hd !== relPath && this.exists(hd)) {
      const b = await this.readBytes(hd);
      if (b) return b;
    }
    return this.readBytes(relPath);
  }
}
