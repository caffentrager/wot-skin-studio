/**
 * Three.js 3D Tank Viewport, Decal Placement, Surface-Glide Drag, Gizmo & Turret Preview.
 */

import * as THREE from 'three';
import { OrbitControls } from '../vendor/controls/OrbitControls.js';
import { TransformControls } from '../vendor/controls/TransformControls.js';
import { UVBakeEngine, computeDecalMatrices } from './decal_shader.js?v=3';

// Subtle 3D overlap overlay shader (shows overlapping UV islands directly on the 3D tank!)
const OVERLAP_3D_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec3 displaced = position + normal * 0.0025;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

const OVERLAP_3D_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uMaskTex;
void main() {
  float m = texture2D(uMaskTex, vUv).r;
  // >= 0.42 means 2+ triangles share this UV pixel
  if (m < 0.42) discard;
  gl_FragColor = vec4(1.0, 0.22, 0.28, 0.52);
}
`;

// 3D Mask-Pick overlay: highlights manually excluded pieces (cyan) and WoT official excluded parts (amber)
const MASK_3D_VERT = /* glsl */ `
attribute float aExcluded;
varying vec2 vUv;
varying float vExcluded;
void main() {
  vUv = uv;
  vExcluded = aExcluded;
  vec3 displaced = position + normal * 0.003;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

const MASK_3D_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying float vExcluded;
uniform sampler2D uExcludeMaskTex;
void main() {
  if (vExcluded > 0.5) {
    gl_FragColor = vec4(0.15, 0.85, 1.0, 0.58);
    return;
  }
  float ex = texture2D(uExcludeMaskTex, vUv).r;
  if (ex > 0.45) {
    gl_FragColor = vec4(1.0, 0.52, 0.12, 0.36);
    return;
  }
  discard;
}
`;

/**
 * Fast 3D spatial connected-components grouping (bridges UV seams across the same physical piece
 * like a towing cable, spare track link, helmet, rifle, or cupola).
 */
function buildMeshComponents(geo) {
  const posAttr = geo.getAttribute('position');
  const idxAttr = geo.getIndex();
  const vCount = posAttr.count;
  const pos = posAttr.array;

  // Map quantized 3D position -> canonical spatial vertex id
  const spatialMap = new Map();
  const vToSpatial = new Int32Array(vCount);
  let nextSpatial = 0;
  for (let i = 0; i < vCount; i++) {
    const qx = Math.round(pos[i * 3] * 1000);
    const qy = Math.round(pos[i * 3 + 1] * 1000);
    const qz = Math.round(pos[i * 3 + 2] * 1000);
    const key = `${qx},${qy},${qz}`;
    let sid = spatialMap.get(key);
    if (sid === undefined) {
      sid = nextSpatial++;
      spatialMap.set(key, sid);
    }
    vToSpatial[i] = sid;
  }

  const parent = new Int32Array(nextSpatial);
  for (let i = 0; i < nextSpatial; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  if (idxAttr) {
    const idx = idxAttr.array;
    for (let i = 0; i < idx.length; i += 3) {
      const sa = vToSpatial[idx[i]];
      const sb = vToSpatial[idx[i + 1]];
      const sc = vToSpatial[idx[i + 2]];
      union(sa, sb);
      union(sa, sc);
    }
  }

  // Compress roots to dense component IDs 0..K-1 and build compId -> [vertex indices]
  const rootToComp = new Map();
  const vertexCompIds = new Int32Array(vCount);
  const compVertices = [];
  for (let i = 0; i < vCount; i++) {
    const r = find(vToSpatial[i]);
    let cid = rootToComp.get(r);
    if (cid === undefined) {
      cid = compVertices.length;
      rootToComp.set(r, cid);
      compVertices.push([]);
    }
    vertexCompIds[i] = cid;
    compVertices[cid].push(i);
  }

  // Attach writable aExcluded attribute (0 = paintable, 1 = manually excluded)
  const excludedArr = new Float32Array(vCount);
  geo.setAttribute('aExcluded', new THREE.BufferAttribute(excludedArr, 1));

  return { vertexCompIds, compVertices, excludedSet: new Set() };
}

export class TankViewport {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.cb = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#131416');

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.05, 200);
    this.camera.position.set(-6.2, 3.4, 6.2);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.bakeEngine = new UVBakeEngine(this.renderer);

    // Controls
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.target.set(0, 1.35, 0);
    this.orbit.minDistance = 1.2;
    this.orbit.maxDistance = 30;
    this.orbit.maxPolarAngle = Math.PI * 0.495;

    // Transform gizmo for active decal
    this.gizmoAnchor = new THREE.Object3D();
    this.scene.add(this.gizmoAnchor);

    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setSpace('local');
    this.transformControls.setSize(0.85);
    this.transformControls.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !e.value;
      if (!e.value && this.cb.onDecalCommit) this.cb.onDecalCommit();
    });
    this.transformControls.addEventListener('objectChange', () => {
      if (this._suppressGizmoEvent || !this._activeDecal) return;
      this._syncDecalFromAnchor();
    });
    this.scene.add(this.transformControls.getHelper());

    // Projector wireframe box helper (shows active decal projection frustum + mirror ghost)
    this.boxHelperGroup = new THREE.Group();
    this.scene.add(this.boxHelperGroup);
    this._projectorBox = this._createProjectorWireframe(0x38bdf8);
    this._mirrorBox = this._createProjectorWireframe(0xf59e0b);
    this.boxHelperGroup.add(this._projectorBox);
    this.boxHelperGroup.add(this._mirrorBox);
    this._projectorBox.visible = false;
    this._mirrorBox.visible = false;

    // Studio Lighting + Hangar Floor
    this._setupEnvironment();

    // Tank hierarchy groups (allows live turret yaw & gun pitch preview!)
    this.tankRoot = new THREE.Group();
    this.chassisGroup = new THREE.Group();
    this.hullGroup = new THREE.Group();
    this.turretPivot = new THREE.Group();
    this.gunPivot = new THREE.Group();
    this.tankRoot.add(this.chassisGroup, this.hullGroup, this.turretPivot);
    this.turretPivot.add(this.gunPivot);
    this.scene.add(this.tankRoot);

    this.partMeshes = [];         // all raycastable tank meshes
    this.slotMeshMap = new Map(); // slotKey -> [Mesh]
    this.slotMetaMap = new Map(); // slotKey -> slotMeta
    this.overlapOverlays = [];    // 3D overlap warning overlay meshes
    this.maskOverlays = [];       // 3D exclude-mask overlay meshes (shown in 'mask' mode)
    this.showOverlap3D = false;
    this.showProjectorBox = true;
    this.lightingMode = 'hangar';

    // Interaction state
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.interactionMode = 'surface'; // 'surface' | 'translate' | 'rotate' | 'scale' | 'mask'
    this.alignMode = 'smooth';        // 'smooth' | 'camera' | 'lock'
    this.turretInverseProjection = false; // opt-in feature: inverse-transform hits on rotated turret/gun
    this.placePendingUrl = null;
    this._activeDecal = null;
    this._suppressGizmoEvent = false;
    this._isSurfaceDragging = false;
    this._pointerDownPos = { x: 0, y: 0 };

    this._bindEvents();
    this._resize();
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(container);

    this._raf = requestAnimationFrame(() => this._animate());
  }

  _createProjectorWireframe(hexColor) {
    const grp = new THREE.Group();
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const mat = new THREE.LineBasicMaterial({ color: hexColor, transparent: true, opacity: 0.9, depthTest: true });
    const wire = new THREE.LineSegments(edges, mat);
    grp.add(wire);

    // Front face arrow showing projection direction (-Z from +Z face)
    const arrowPts = [
      new THREE.Vector3(0, 0, 0.52),
      new THREE.Vector3(0, 0, -0.35),
      new THREE.Vector3(-0.08, 0, -0.2),
      new THREE.Vector3(0, 0, -0.35),
      new THREE.Vector3(0.08, 0, -0.2),
      // Up indicator tick
      new THREE.Vector3(0, 0.5, 0.5),
      new THREE.Vector3(0, 0.62, 0.5),
    ];
    const arrowGeo = new THREE.BufferGeometry().setFromPoints(arrowPts);
    const arrowMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95 });
    grp.add(new THREE.LineSegments(arrowGeo, arrowMat));
    return grp;
  }

  _setupEnvironment() {
    this.hemiLight = new THREE.HemisphereLight(0xdce8ff, 0x2a2d36, 1.05);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff5e4, 2.2);
    this.keyLight.position.set(-7, 11, 8);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 1;
    this.keyLight.shadow.camera.far = 30;
    const d = 6;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0x88b4ff, 0.95);
    this.fillLight.position.set(8, 5, -7);
    this.scene.add(this.fillLight);

    this.rimLight = new THREE.DirectionalLight(0xffd2a1, 0.65);
    this.rimLight.position.set(0, 6, -10);
    this.scene.add(this.rimLight);

    // Subtle studio ground + grid (neutral graphite to match UI ramp)
    const floorGeo = new THREE.CircleGeometry(16, 64);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x161618,
      roughness: 0.94,
      metalness: 0.06,
    });
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.01;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    this.grid = new THREE.GridHelper(16, 16, 0x2a2a2e, 0x1f1f22);
    this.grid.position.y = 0.001;
    this.scene.add(this.grid);
  }

  setLightingMode(mode) {
    this.lightingMode = mode;
    if (mode === 'daylight') {
      this.scene.background.set('#202226');
      this.hemiLight.intensity = 1.45;
      this.keyLight.intensity = 2.7;
      this.fillLight.intensity = 1.1;
      this.renderer.toneMappingExposure = 1.18;
      this._setFlatMaterials(false);
    } else if (mode === 'flat') {
      this.scene.background.set('#18181a');
      this.hemiLight.intensity = 1.0;
      this.keyLight.intensity = 0.0;
      this.fillLight.intensity = 0.0;
      this.renderer.toneMappingExposure = 1.0;
      this._setFlatMaterials(true);
    } else {
      // hangar
      this.scene.background.set('#131416');
      this.hemiLight.intensity = 1.05;
      this.keyLight.intensity = 2.2;
      this.fillLight.intensity = 0.95;
      this.renderer.toneMappingExposure = 1.12;
      this._setFlatMaterials(false);
    }
  }

  _setFlatMaterials(flat) {
    for (const mesh of this.partMeshes) {
      if (flat) {
        if (!mesh.userData.flatMat) {
          mesh.userData.flatMat = new THREE.MeshBasicMaterial({
            map: mesh.userData.pbrMat.map,
            alphaTest: mesh.userData.pbrMat.alphaTest,
            side: mesh.userData.pbrMat.side,
          });
        }
        mesh.userData.flatMat.map = mesh.userData.pbrMat.map;
        mesh.material = mesh.userData.flatMat;
      } else if (mesh.userData.pbrMat) {
        mesh.material = mesh.userData.pbrMat;
      }
    }
  }

  setTurretTransform(yawDeg, gunPitchDeg) {
    this.turretYawDeg = yawDeg;
    this.gunPitchDeg = gunPitchDeg;
    // Clockwise positive yawDeg (right side = +90°) maps to -Y rotation in Three.js RH
    this.turretPivot.rotation.y = THREE.MathUtils.degToRad(-yawDeg);
    this.gunPivot.rotation.x = THREE.MathUtils.degToRad(-gunPitchDeg);
    this.turretPivot.updateMatrixWorld(true);
    this._syncAnchorFromDecal();
    this._updateProjectorHelpers();
  }

  _getVisiblePartMeshes() {
    return this.partMeshes.filter((mesh) => {
      let cur = mesh;
      while (cur) {
        if (!cur.visible) return false;
        if (cur === this.tankRoot) break;
        cur = cur.parent;
      }
      return true;
    });
  }

  _getDecalPoseDelta(decal) {
    if (!decal || !this.turretInverseProjection) return null;
    const tp = decal.targetParts || [];
    const anchor = decal.anchorPartRole || '';
    let followRole = null;
    if (anchor === 'gun' && tp.includes('gun')) {
      followRole = 'gun';
    } else if (anchor === 'turret' && tp.includes('turret')) {
      followRole = 'turret';
    } else if (tp.includes('turret') && !tp.includes('hull')) {
      followRole = 'turret';
    } else if (tp.includes('gun') && !tp.includes('hull') && !tp.includes('turret')) {
      followRole = 'gun';
    }
    return followRole ? this._getPartPoseDelta(followRole) : null;
  }

  /**
   * Matrix mapping rest-pose tank coordinates -> currently posed part coordinates.
   * Only active when the optional `turretInverseProjection` toggle is enabled.
   */
  _getPartPoseDelta(partRole) {
    if (!this.turretInverseProjection) return null;
    if (partRole !== 'turret' && partRole !== 'gun') return null;
    const yaw = this.turretPivot.rotation.y;
    const pitch = this.gunPivot.rotation.x;
    if (Math.abs(yaw) < 1e-5 && (partRole !== 'gun' || Math.abs(pitch) < 1e-5)) return null;

    const tp = this.turretPivot.position;
    const tMat = new THREE.Matrix4()
      .makeTranslation(tp.x, tp.y, tp.z)
      .multiply(new THREE.Matrix4().makeRotationY(yaw))
      .multiply(new THREE.Matrix4().makeTranslation(-tp.x, -tp.y, -tp.z));

    if (partRole === 'turret' || Math.abs(pitch) < 1e-5) {
      return tMat;
    }

    const gpLocal = this.gunPivot.position;
    const gpRest = new THREE.Vector3(tp.x + gpLocal.x, tp.y + gpLocal.y, tp.z + gpLocal.z);
    const gMat = new THREE.Matrix4()
      .makeTranslation(gpRest.x, gpRest.y, gpRest.z)
      .multiply(new THREE.Matrix4().makeRotationX(pitch))
      .multiply(new THREE.Matrix4().makeTranslation(-gpRest.x, -gpRest.y, -gpRest.z));
    return tMat.multiply(gMat);
  }

  setCameraPreset(preset) {
    const tgt = new THREE.Vector3(0, 1.35, 0.2);
    const dist = 10.4;
    const map = {
      iso: [-7.2, 3.8, 7.6],
      front: [0, 1.9, dist],
      rear: [0, 1.9, -dist],
      left: [dist, 1.8, 0.2],   // Three.js +X is tank's Left side
      right: [-dist, 1.8, 0.2], // Three.js -X is tank's Right side
      top: [0, dist + 2.0, 0.01],
    };
    const p = map[preset] || map.iso;
    this.camera.position.set(p[0], p[1], p[2]);
    this.orbit.target.copy(tgt);
    this.orbit.update();
  }

  setPartVisibility(role, visible) {
    const map = {
      chassis: this.chassisGroup,
      hull: this.hullGroup,
      turret: this.turretPivot,
      gun: this.gunPivot,
    };
    if (role === 'turret') {
      for (const ch of this.turretPivot.children) {
        if (ch !== this.gunPivot) ch.visible = visible;
      }
    } else if (map[role]) {
      map[role].visible = visible;
    }
  }

  setShowOverlap3D(enabled) {
    this.showOverlap3D = enabled;
    for (const ov of this.overlapOverlays) {
      ov.visible = enabled;
    }
  }

  setShowProjectorBox(enabled) {
    this.showProjectorBox = enabled;
    this._updateProjectorHelpers();
  }

  setInteractionMode(mode) {
    this.interactionMode = mode;
    if (mode === 'translate' || mode === 'rotate' || mode === 'scale') {
      this.transformControls.setMode(mode);
      if (this._activeDecal) {
        this.transformControls.attach(this.gizmoAnchor);
      }
    } else {
      this.transformControls.detach();
    }
    // Show excluded pieces & official mask highlights while in 'mask' piece-picking mode
    for (const mo of this.maskOverlays) {
      mo.visible = mode === 'mask';
    }
    this._updateCursor();
  }

  setPlacePending(imageUrl) {
    this.placePendingUrl = imageUrl;
    this._updateCursor();
  }

  _updateCursor() {
    const el = this.renderer.domElement;
    if (this.placePendingUrl || this.interactionMode === 'mask') {
      el.style.cursor = 'crosshair';
    } else if (this.interactionMode === 'surface' && this._activeDecal) {
      el.style.cursor = 'grab';
    } else {
      el.style.cursor = 'default';
    }
  }

  /**
   * Load packed binary assembly and fetch all PBR maps via `textureLoader(meta, kind)`.
   */
  async loadTankAssembly(arrayBuffer, onProgress = () => {}, textureLoader = null) {
    this.clearTank();

    const dv = new DataView(arrayBuffer);
    const headerLen = dv.getUint32(0, true);
    const headerText = new TextDecoder('utf-8').decode(new Uint8Array(arrayBuffer, 4, headerLen));
    const header = JSON.parse(headerText);

    const hullOff = header.pivotOffsets.hull || [0, 0, 0];
    const turretOff = header.pivotOffsets.turret || [0, 0, 0];

    this.chassisGroup.position.set(0, 0, 0);
    this.hullGroup.position.set(hullOff[0], hullOff[1], hullOff[2]);
    this.turretPivot.position.set(turretOff[0], turretOff[1], turretOff[2]);
    this.turretPivot.rotation.set(0, 0, 0);

    // Gun pivot is relative to turretPivot
    let gunRel = [0, 0, 0];
    const firstGun = header.meshes.find((m) => m.partRole === 'gun');
    if (firstGun) {
      gunRel = [
        firstGun.offset[0] - turretOff[0],
        firstGun.offset[1] - turretOff[1],
        firstGun.offset[2] - turretOff[2],
      ];
    }
    this.gunPivot.position.set(gunRel[0], gunRel[1], gunRel[2]);
    this.gunPivot.rotation.set(0, 0, 0);

    // Build Three.js BufferGeometries from binary stream
    let byteOff = 4 + headerLen;
    const slotMeshItems = new Map(); // slotKey -> [{ geometry, basePartMatrix, partRole, mesh }]
    const exKeyCounts = new Map();

    for (const desc of header.meshes) {
      const [posLen, nrmLen, uvLen, idxLen] = desc.byteLengths;
      const posArr = new Float32Array(arrayBuffer, byteOff, posLen / 4); byteOff += posLen;
      const nrmArr = new Float32Array(arrayBuffer, byteOff, nrmLen / 4); byteOff += nrmLen;
      const uvArr = new Float32Array(arrayBuffer, byteOff, uvLen / 4); byteOff += uvLen;
      const idxArr = new Uint32Array(arrayBuffer, byteOff, idxLen / 4); byteOff += idxLen;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posArr), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nrmArr), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvArr), 2));
      // uv1 mirrors uv for Three.js aoMap
      geo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(uvArr), 2));
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idxArr), 1));
      geo.computeBoundingSphere();

      const components = buildMeshComponents(geo);

      const pbrMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.72,
        metalness: 0.25,
        alphaTest: desc.alphaTest ? 0.45 : 0.0,
        side: (desc.alphaTest || desc.doubleSided) ? THREE.DoubleSide : THREE.FrontSide,
      });

      const baseExKey = `${desc.partRole}:${desc.materialId}`;
      const seenCnt = exKeyCounts.get(baseExKey) || 0;
      exKeyCounts.set(baseExKey, seenCnt + 1);
      const exclusionKey = seenCnt === 0 ? baseExKey : `${baseExKey}#${seenCnt}`;

      const mesh = new THREE.Mesh(geo, pbrMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = {
        meshIndex: this.partMeshes.length,
        exclusionKey,
        partRole: desc.partRole,
        slotKey: desc.slotKey,
        materialId: desc.materialId,
        components,
        pbrMat,
      };

      // Attach to appropriate hierarchy group
      if (desc.partRole === 'chassis') {
        this.chassisGroup.add(mesh);
      } else if (desc.partRole === 'hull') {
        this.hullGroup.add(mesh);
      } else if (desc.partRole === 'turret') {
        this.turretPivot.add(mesh);
      } else if (desc.partRole === 'gun') {
        this.gunPivot.add(mesh);
      } else {
        this.tankRoot.add(mesh);
      }

      // Compute canonical rest-pose world matrix (turret yaw=0, gun pitch=0) for exact UV projection
      const basePartMatrix = new THREE.Matrix4().makeTranslation(
        desc.offset[0],
        desc.offset[1],
        desc.offset[2]
      );

      this.partMeshes.push(mesh);
      if (!slotMeshItems.has(desc.slotKey)) slotMeshItems.set(desc.slotKey, []);
      slotMeshItems.get(desc.slotKey).push({
        geometry: geo,
        basePartMatrix,
        partRole: desc.partRole,
        mesh,
      });
      if (!this.slotMeshMap.has(desc.slotKey)) this.slotMeshMap.set(desc.slotKey, []);
      this.slotMeshMap.get(desc.slotKey).push(mesh);
    }

    // Load all textures in parallel per slot
    const slotEntries = Object.entries(header.textureSlots);
    let done = 0;
    onProgress(0, slotEntries.length);

    await Promise.all(
      slotEntries.map(async ([slotKey, meta]) => {
        this.slotMetaMap.set(slotKey, meta);
        let albedoTex, normalTex, pbrTex, excludeTex;

        if (textureLoader) {
          [albedoTex, normalTex, pbrTex, excludeTex] = await Promise.all([
            textureLoader(meta, 'albedo'),
            textureLoader(meta, 'normal').catch(() => null),
            textureLoader(meta, 'pbr').catch(() => null),
            textureLoader(meta, 'exclude').catch(() => null),
          ]);
        } else {
          const albedoUrl = `/api/texture?path=${encodeURIComponent(meta.sdPath)}&kind=albedo&max_size=${Math.max(meta.width, meta.height)}`;
          const normalUrl = meta.normalMap
            ? `/api/texture?path=${encodeURIComponent(meta.normalMap)}&kind=normal&max_size=1024`
            : null;
          const pbrUrl = (meta.gmmMap || meta.aoMap)
            ? `/api/texture?path=${encodeURIComponent(meta.sdPath)}&kind=pbr&gmm=${encodeURIComponent(meta.gmmMap || '')}&ao=${encodeURIComponent(meta.aoMap || '')}&max_size=1024`
            : null;
          const excludeUrl = meta.aoMap
            ? `/api/texture?path=${encodeURIComponent(meta.aoMap)}&kind=exclude&ao=${encodeURIComponent(meta.aoMap)}&max_size=${Math.max(meta.width, meta.height)}`
            : null;

          [albedoTex, normalTex, pbrTex, excludeTex] = await Promise.all([
            this._loadTexture(albedoUrl, false),
            normalUrl ? this._loadTexture(normalUrl, false).catch(() => null) : Promise.resolve(null),
            pbrUrl ? this._loadTexture(pbrUrl, false).catch(() => null) : Promise.resolve(null),
            excludeUrl ? this._loadTexture(excludeUrl, false).catch(() => null) : Promise.resolve(null),
          ]);
        }

        const items = slotMeshItems.get(slotKey) || [];
        const slotState = this.bakeEngine.registerSlot(
          slotKey,
          meta.width,
          meta.height,
          albedoTex,
          items,
          excludeTex
        );
        slotState.isSharedTrack = Boolean(meta.isSharedTrack);

        // Wire PBR maps onto 3D meshes + attach optional 3D UV-overlap & exclude-mask overlays
        for (const it of items) {
          const mat = it.mesh.userData.pbrMat;
          mat.map = slotState.displayRT.texture;
          if (normalTex) {
            normalTex.wrapS = THREE.RepeatWrapping;
            normalTex.wrapT = THREE.RepeatWrapping;
            mat.normalMap = normalTex;
            mat.normalScale.set(0.9, 0.9);
          }
          if (pbrTex) {
            pbrTex.wrapS = THREE.RepeatWrapping;
            pbrTex.wrapT = THREE.RepeatWrapping;
            mat.roughnessMap = pbrTex; // Green channel
            mat.metalnessMap = pbrTex; // Blue channel
            mat.aoMap = pbrTex;        // Red channel
            mat.aoMapIntensity = 0.75;
            mat.roughness = 1.0;
            mat.metalness = 0.9;
          }
          mat.needsUpdate = true;

          // 3D UV overlap warning overlay mesh
          const ovMat = new THREE.ShaderMaterial({
            vertexShader: OVERLAP_3D_VERT,
            fragmentShader: OVERLAP_3D_FRAG,
            uniforms: { uMaskTex: { value: slotState.maskRT.texture } },
            transparent: true,
            depthWrite: false,
          });
          const ovMesh = new THREE.Mesh(it.geometry, ovMat);
          ovMesh.visible = this.showOverlap3D;
          ovMesh.raycast = () => {};
          it.mesh.add(ovMesh);
          this.overlapOverlays.push(ovMesh);

          // 3D Exclude-Mask visualization overlay (visible during 'mask' piece-pick mode)
          const mkMat = new THREE.ShaderMaterial({
            vertexShader: MASK_3D_VERT,
            fragmentShader: MASK_3D_FRAG,
            uniforms: { uExcludeMaskTex: { value: slotState.excludeTexture || this.bakeEngine.dummyBlackTex } },
            transparent: true,
            depthWrite: false,
          });
          const mkMesh = new THREE.Mesh(it.geometry, mkMat);
          mkMesh.visible = this.interactionMode === 'mask';
          mkMesh.raycast = () => {};
          it.mesh.add(mkMesh);
          this.maskOverlays.push(mkMesh);
        }

        done++;
        onProgress(done, slotEntries.length);
      })
    );

    // Center camera neatly on loaded tank (wide enough to frame long gun barrels)
    const box = new THREE.Box3().setFromObject(this.tankRoot);
    if (!box.isEmpty()) {
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const radius = Math.max(size.x, size.y, size.z) * 1.15;
      this.orbit.target.set(0, Math.max(0.9, center.y), center.z * 0.25);
      this.camera.position.set(-radius * 1.15, center.y + radius * 0.48, radius * 1.15);
      this.orbit.update();
    }

    if (this.lightingMode === 'flat') {
      this._setFlatMaterials(true);
    }

    return header;
  }

  _loadTexture(url, isSrgb = false) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const tex = new THREE.Texture(img);
        tex.flipY = true;
        tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.needsUpdate = true;
        resolve(tex);
      };
      img.onerror = (err) => reject(err);
      img.src = url;
    });
  }

  clearTank() {
    this.transformControls.detach();
    this._activeDecal = null;
    this._projectorBox.visible = false;
    this._mirrorBox.visible = false;

    for (const mesh of this.partMeshes) {
      mesh.geometry.dispose();
      if (mesh.userData.pbrMat) {
        mesh.userData.pbrMat.normalMap?.dispose();
        mesh.userData.pbrMat.roughnessMap?.dispose();
        mesh.userData.pbrMat.dispose();
      }
      mesh.userData.flatMat?.dispose();
    }
    for (const ov of this.overlapOverlays) {
      ov.material.dispose();
    }
    for (const mo of this.maskOverlays) {
      mo.material.dispose();
    }
    this.chassisGroup.clear();
    this.hullGroup.clear();
    this.turretPivot.clear();
    this.gunPivot.clear();
    this.turretPivot.add(this.gunPivot);

    this.partMeshes = [];
    this.slotMeshMap.clear();
    this.slotMetaMap.clear();
    this.overlapOverlays = [];
    this.maskOverlays = [];
    this._appliedExclSig = '';
    this._appliedMaskSig = '';
    this.bakeEngine.disposeAll();
  }

  _syncAnchorFromDecal() {
    const d = this._activeDecal;
    if (!d) return;
    this._suppressGizmoEvent = true;
    const poseDelta = this._getDecalPoseDelta(d);
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(d.position[0], d.position[1], d.position[2]),
      new THREE.Quaternion(d.quaternion[0], d.quaternion[1], d.quaternion[2], d.quaternion[3]).normalize(),
      new THREE.Vector3(d.width, d.height, d.depth)
    );
    if (poseDelta) m.premultiply(poseDelta);
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    m.decompose(p, q, s);
    this.gizmoAnchor.position.copy(p);
    this.gizmoAnchor.quaternion.copy(q);
    this.gizmoAnchor.scale.set(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    this._suppressGizmoEvent = false;
  }

  /**
   * Bind an active decal to the gizmo + wireframe projector box.
   */
  setActiveDecal(decal) {
    this._activeDecal = decal;
    if (!decal) {
      this.transformControls.detach();
      this._projectorBox.visible = false;
      this._mirrorBox.visible = false;
      this._updateCursor();
      return;
    }

    this._syncAnchorFromDecal();

    if (
      this.interactionMode === 'translate' ||
      this.interactionMode === 'rotate' ||
      this.interactionMode === 'scale'
    ) {
      this.transformControls.attach(this.gizmoAnchor);
    } else {
      this.transformControls.detach();
    }
    this._updateProjectorHelpers();
    this._updateCursor();
  }

  refreshProjectorHelpers() {
    this._syncAnchorFromDecal();
    this._updateProjectorHelpers();
  }

  _syncDecalFromAnchor() {
    const d = this._activeDecal;
    if (!d) return;

    const prevW = d.width;
    const prevH = d.height;

    const m = new THREE.Matrix4().compose(
      this.gizmoAnchor.position.clone(),
      this.gizmoAnchor.quaternion.clone().normalize(),
      new THREE.Vector3(
        Math.max(0.05, Math.min(6.0, Math.abs(this.gizmoAnchor.scale.x))),
        Math.max(0.05, Math.min(6.0, Math.abs(this.gizmoAnchor.scale.y))),
        Math.max(0.05, Math.min(5.0, Math.abs(this.gizmoAnchor.scale.z)))
      )
    );
    const poseDelta = this._getDecalPoseDelta(d);
    if (poseDelta) {
      m.premultiply(poseDelta.clone().invert());
    }
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    m.decompose(p, q, s);

    d.position = [p.x, p.y, p.z];
    d.quaternion = [q.x, q.y, q.z, q.w];

    let newW = Math.max(0.05, Math.min(6.0, Math.abs(s.x)));
    let newH = Math.max(0.05, Math.min(6.0, Math.abs(s.y)));
    const newD = Math.max(0.05, Math.min(5.0, Math.abs(s.z)));

    if (this.interactionMode === 'scale' && d.lockAspect && d.aspect) {
      const dw = Math.abs(newW - prevW);
      const dh = Math.abs(newH - prevH);
      if (dw >= dh) {
        newH = Math.max(0.05, Math.min(6.0, newW / d.aspect));
        newW = newH * d.aspect;
      } else {
        newW = Math.max(0.05, Math.min(6.0, newH * d.aspect));
        newH = newW / d.aspect;
      }
      this._suppressGizmoEvent = true;
      this.gizmoAnchor.scale.set(newW, newH, newD);
      this._suppressGizmoEvent = false;
    }
    if (this.interactionMode === 'rotate') {
      d.roll = 0;
    }

    d.width = Number(newW.toFixed(3));
    d.height = Number(newH.toFixed(3));
    d.depth = Number(newD.toFixed(3));
    this._updateProjectorHelpers();
    if (this.cb.onDecalLiveTransform) this.cb.onDecalLiveTransform(d);
  }

  _updateProjectorHelpers() {
    const d = this._activeDecal;
    if (!d || !this.showProjectorBox) {
      this._projectorBox.visible = false;
      this._mirrorBox.visible = false;
      return;
    }
    const poseDelta = this._getDecalPoseDelta(d);

    const applyPose = (mesh, posArr, quatArr, scaleArr) => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(...posArr),
        new THREE.Quaternion(...quatArr).normalize(),
        new THREE.Vector3(...scaleArr)
      );
      if (poseDelta) m.premultiply(poseDelta);
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const s = new THREE.Vector3();
      m.decompose(p, q, s);
      mesh.position.copy(p);
      mesh.quaternion.copy(q);
      mesh.scale.set(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    };

    this._projectorBox.visible = true;
    applyPose(this._projectorBox, d.position, d.quaternion, [d.width, d.height, d.depth]);

    if (d.mirrorX) {
      const { worldMat } = computeDecalMatrices(d, true);
      if (poseDelta) worldMat.premultiply(poseDelta);
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const s = new THREE.Vector3();
      worldMat.decompose(p, q, s);
      this._mirrorBox.visible = true;
      this._mirrorBox.position.copy(p);
      this._mirrorBox.quaternion.copy(q);
      this._mirrorBox.scale.set(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    } else {
      this._mirrorBox.visible = false;
    }
  }

  setAlignMode(mode) {
    this.alignMode = mode;
  }

  setTurretInverseProjection(enabled) {
    this.turretInverseProjection = Boolean(enabled);
    this._syncAnchorFromDecal();
    this._updateProjectorHelpers();
  }

  /**
   * Build projector orientation looking straight from the current camera direction.
   */
  _cameraFacingQuaternion(rollDeg = 0) {
    // Camera looks along its local -Z, so outward surface normal facing camera is camera local +Z
    const q = this.camera.quaternion.clone().normalize();
    if (rollDeg) {
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
      q.premultiply(new THREE.Quaternion().setFromAxisAngle(fwd, THREE.MathUtils.degToRad(rollDeg)));
    }
    return q;
  }

  /**
   * Snap an existing decal's orientation to current camera view or cardinal tank axis.
   */
  alignDecalOrientation(decal, preset) {
    if (!decal) return;
    let normal = null;
    let q = null;
    if (preset === 'camera') {
      q = this._cameraFacingQuaternion(0);
    } else {
      const axisMap = {
        front: new THREE.Vector3(0, 0, 1),
        rear: new THREE.Vector3(0, 0, -1),
        left: new THREE.Vector3(1, 0, 0),   // Three.js +X is tank left
        right: new THREE.Vector3(-1, 0, 0), // Three.js -X is tank right
        top: new THREE.Vector3(0, 1, 0),
      };
      normal = axisMap[preset] || new THREE.Vector3(0, 0, 1);
      const upRef = Math.abs(normal.y) > 0.92 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
      const xAxis = new THREE.Vector3().crossVectors(upRef, normal).normalize();
      const yAxis = new THREE.Vector3().crossVectors(normal, xAxis).normalize();
      q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, normal));
    }
    decal.roll = 0;
    decal.quaternion = [q.x, q.y, q.z, q.w];
    if (this._activeDecal && this._activeDecal.id === decal.id) {
      this.setActiveDecal(decal);
    }
  }

  /**
   * Raycast tank surface at client coordinates -> returns { point, normal, partRole, quat }.
   * Supports 3 alignment modes:
   *  - 'camera': always align projector flat to current camera view (immune to mantlet/rivet bumps!)
   *  - 'lock':   keep existing decal quaternion while sliding position along tank surface
   *  - 'smooth': 5-point neighborhood normal average so tiny rivets/edges don't jerk the decal
   */
  raycastTank(clientX, clientY, rollDeg = 0, existingQuat = null) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const toNdc = (cx, cy) => new THREE.Vector2(
      ((cx - rect.left) / rect.width) * 2 - 1,
      -((cy - rect.top) / rect.height) * 2 + 1
    );

    this.pointer.copy(toNdc(clientX, clientY));
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const visibleMeshes = this._getVisiblePartMeshes();
    if (!visibleMeshes.length) return null;
    const hits = this.raycaster.intersectObjects(visibleMeshes, false);
    if (!hits.length) return null;
    const hit = hits[0];
    const partRole = hit.object.userData.partRole;
    const point = hit.point.clone();

    let normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();

    if (this.alignMode === 'camera') {
      let quat = this._cameraFacingQuaternion(rollDeg);
      const poseDelta = this._getPartPoseDelta(partRole);
      if (poseDelta) {
        const invDelta = poseDelta.clone().invert();
        point.applyMatrix4(invDelta);
        const invRotQ = new THREE.Quaternion().setFromRotationMatrix(invDelta);
        normal.applyQuaternion(invRotQ).normalize();
        quat.premultiply(invRotQ).normalize();
      }
      return { point, normal, partRole, quat };
    }

    if (this.alignMode === 'lock' && existingQuat) {
      const quat = new THREE.Quaternion(...existingQuat).normalize();
      const poseDelta = this._getPartPoseDelta(partRole);
      if (poseDelta) {
        point.applyMatrix4(poseDelta.clone().invert());
      }
      return { point, normal, partRole, quat };
    }

    // 'smooth' mode: sample 4 nearby screen pixels (+/-18px) and average normals of close hits
    const avgN = normal.clone().multiplyScalar(1.5);
    const offsets = [[18, 0], [-18, 0], [0, 18], [0, -18]];
    for (const [dx, dy] of offsets) {
      this.raycaster.setFromCamera(toNdc(clientX + dx, clientY + dy), this.camera);
      const nh = this.raycaster.intersectObjects(visibleMeshes, false);
      if (nh.length > 0 && nh[0].point.distanceTo(point) < 0.45) {
        const nn = nh[0].face.normal.clone().transformDirection(nh[0].object.matrixWorld).normalize();
        if (nn.dot(normal) > 0.35) {
          avgN.add(nn);
        }
      }
    }
    if (avgN.lengthSq() > 1e-5) normal = avgN.normalize();

    const upRef = Math.abs(normal.y) > 0.92 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
    const xAxis = new THREE.Vector3().crossVectors(upRef, normal).normalize();
    const yAxis = new THREE.Vector3().crossVectors(normal, xAxis).normalize();
    const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, normal);
    let quat = new THREE.Quaternion().setFromRotationMatrix(basis);

    if (rollDeg) {
      const rollQ = new THREE.Quaternion().setFromAxisAngle(normal, THREE.MathUtils.degToRad(rollDeg));
      quat.premultiply(rollQ);
    }

    // If turret or gun is rotated, map hit point & orientation back into canonical rest-pose space
    // so decals project onto the exact clicked spot even while turret is rotated!
    const poseDelta = this._getPartPoseDelta(partRole);
    if (poseDelta) {
      const invDelta = poseDelta.clone().invert();
      point.applyMatrix4(invDelta);
      const invRotQ = new THREE.Quaternion().setFromRotationMatrix(invDelta);
      normal.applyQuaternion(invRotQ).normalize();
      quat.premultiply(invRotQ).normalize();
    }

    return { point, normal, partRole, quat };
  }

  _bindEvents() {
    const dom = this.renderer.domElement;

    dom.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this._pointerDownPos = { x: e.clientX, y: e.clientY };

      // Pending decal placement click
      if (this.placePendingUrl) {
        if (this.cb.onBeforeEditProjection) this.cb.onBeforeEditProjection();
        const hit = this.raycastTank(e.clientX, e.clientY, 0);
        if (hit && this.cb.onPlaceDecal) {
          this.cb.onPlaceDecal(this.placePendingUrl, hit);
        }
        return;
      }

      // Piece-pick exclusion mode: click any 3D attachment (cable, spare track, helmet, cupola) to toggle exclusion!
      if (this.interactionMode === 'mask') {
        const rect = dom.getBoundingClientRect();
        this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this._getVisiblePartMeshes(), false);
        if (hits.length > 0 && hits[0].face) {
          const hit = hits[0];
          const mesh = hit.object;
          const comps = mesh.userData.components;
          if (comps) {
            const compId = comps.vertexCompIds[hit.face.a];
            const excluded = this.togglePieceExclusion(mesh, compId);
            if (this.cb.onManualMaskChanged) {
              this.cb.onManualMaskChanged(this.getManualExclusions(), excluded, mesh.userData.partRole);
            }
          }
        }
        return;
      }

      // Surface-glide drag of active decal (when in 'surface' mode OR holding Alt)
      if (this._activeDecal && (this.interactionMode === 'surface' || e.altKey)) {
        if (this.cb.onBeforeEditProjection) this.cb.onBeforeEditProjection();
        const hit = this.raycastTank(e.clientX, e.clientY, this._activeDecal.roll || 0, this._activeDecal.quaternion);
        if (hit) {
          const dPos = new THREE.Vector3(...this._activeDecal.position);
          const near = hit.point.distanceTo(dPos) < Math.max(this._activeDecal.width, this._activeDecal.height) * 0.85 + 0.35;
          if (near || e.altKey) {
            this._isSurfaceDragging = true;
            this.orbit.enabled = false;
            dom.style.cursor = 'grabbing';
            this._applySurfaceHit(hit);
          }
        }
      }
    });

    this._onWinPointerMove = (e) => {
      if (!this._isSurfaceDragging || !this._activeDecal) return;
      const hit = this.raycastTank(e.clientX, e.clientY, this._activeDecal.roll || 0, this._activeDecal.quaternion);
      if (hit) {
        this._applySurfaceHit(hit);
      }
    };

    this._onWinPointerEnd = () => {
      if (this._isSurfaceDragging) {
        this._isSurfaceDragging = false;
        this.orbit.enabled = true;
        this._updateCursor();
        if (this.cb.onDecalCommit) this.cb.onDecalCommit();
      }
    };

    window.addEventListener('pointermove', this._onWinPointerMove);
    window.addEventListener('pointerup', this._onWinPointerEnd);
    window.addEventListener('pointercancel', this._onWinPointerEnd);
    window.addEventListener('blur', this._onWinPointerEnd);

    // Drag & Drop PNG directly from Windows Explorer or Decal Library onto the 3D Tank!
    dom.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });

    dom.addEventListener('drop', (e) => {
      e.preventDefault();
      if (this.cb.onBeforeEditProjection) this.cb.onBeforeEditProjection();
      const hit = this.raycastTank(e.clientX, e.clientY, 0);
      const libUrl = e.dataTransfer.getData('text/wot-decal-url');
      if (libUrl && this.cb.onDropLibraryDecal) {
        this.cb.onDropLibraryDecal(libUrl, hit);
        return;
      }
      const files = Array.from(e.dataTransfer.files || []).filter(
        (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || '')
      );
      if (files.length > 0 && this.cb.onDropImageFile) {
        this.cb.onDropImageFile(files[0], hit);
      }
    });
  }

  togglePieceExclusion(mesh, compId, forceVal = null) {
    const comps = mesh.userData.components;
    if (!comps) return false;
    const isNowExcluded = forceVal !== null ? Boolean(forceVal) : !comps.excludedSet.has(compId);
    if (isNowExcluded) {
      comps.excludedSet.add(compId);
    } else {
      comps.excludedSet.delete(compId);
    }
    const attr = mesh.geometry.getAttribute('aExcluded');
    const arr = attr.array;
    const verts = comps.compVertices[compId] || [];
    const val = isNowExcluded ? 1.0 : 0.0;
    for (let i = 0; i < verts.length; i++) {
      arr[verts[i]] = val;
    }
    attr.needsUpdate = true;
    this._appliedExclSig = '';
    this._appliedMaskSig = '';
    this.bakeEngine.rebuildManualExcludeMask(mesh.userData.slotKey);
    return isNowExcluded;
  }

  getManualExclusions() {
    const out = {};
    for (const mesh of this.partMeshes) {
      const s = mesh.userData.components?.excludedSet;
      if (s && s.size > 0) {
        out[mesh.userData.exclusionKey] = Array.from(s);
      }
    }
    return out;
  }

  getManualExclusionCount() {
    let n = 0;
    for (const mesh of this.partMeshes) {
      n += mesh.userData.components?.excludedSet?.size || 0;
    }
    return n;
  }

  applyManualExclusionsFast(mapObj = {}, rebuildMask = false) {
    const keys = mapObj ? Object.keys(mapObj) : [];
    const sig = keys.length === 0 ? '{}' : JSON.stringify(mapObj);
    const needAttrUpdate = sig !== this._appliedExclSig;
    const needMaskRebuild = rebuildMask && sig !== this._appliedMaskSig;
    if (!needAttrUpdate && !needMaskRebuild) return;

    const touchedSlots = new Set();
    if (needAttrUpdate) {
      for (const mesh of this.partMeshes) {
        const comps = mesh.userData.components;
        if (!comps) continue;
        // Support both stable (partRole:materialId) keys and legacy numeric meshIndex keys
        const list = (mapObj && (mapObj[mesh.userData.exclusionKey] ?? mapObj[mesh.userData.meshIndex])) || [];
        const newSet = new Set(list.filter((cid) => cid >= 0 && cid < comps.compVertices.length));
        const hadAny = comps.excludedSet.size > 0;
        const hasAny = newSet.size > 0;
        comps.excludedSet = newSet;
        if (hadAny || hasAny) {
          const attr = mesh.geometry.getAttribute('aExcluded');
          const arr = attr.array;
          arr.fill(0);
          for (const cid of newSet) {
            const verts = comps.compVertices[cid] || [];
            for (let i = 0; i < verts.length; i++) arr[verts[i]] = 1.0;
          }
          attr.needsUpdate = true;
          touchedSlots.add(mesh.userData.slotKey);
        }
      }
      this._appliedExclSig = sig;
    }
    if (needMaskRebuild) {
      const targetSlots = touchedSlots.size > 0 ? touchedSlots : new Set(this.slotMeshMap.keys());
      for (const sk of targetSlots) {
        this.bakeEngine.rebuildManualExcludeMask(sk);
      }
      this._appliedMaskSig = sig;
    }
  }

  setManualExclusions(mapObj = {}) {
    this._appliedExclSig = '';
    this._appliedMaskSig = '';
    this.applyManualExclusionsFast(mapObj, true);
  }

  resetManualExclusions() {
    this.setManualExclusions({});
  }

  _applySurfaceHit(hit) {
    const d = this._activeDecal;
    if (!d) return;
    d.position = [hit.point.x, hit.point.y, hit.point.z];
    d.quaternion = [hit.quat.x, hit.quat.y, hit.quat.z, hit.quat.w];
    d.anchorPartRole = hit.partRole;
    this.setActiveDecal(d);
    if (this.cb.onDecalLiveTransform) this.cb.onDecalLiveTransform(d);
  }

  /**
   * Rotate a decal around its local projection normal axis (Z) to a target roll delta in degrees.
   */
  rotateDecalLocalZ(decal, deltaDeg) {
    if (!decal || Math.abs(deltaDeg) < 1e-4) return;
    const q = new THREE.Quaternion(...decal.quaternion).normalize();
    const localZ = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
    const dq = new THREE.Quaternion().setFromAxisAngle(localZ, THREE.MathUtils.degToRad(deltaDeg));
    q.premultiply(dq).normalize();
    decal.quaternion = [q.x, q.y, q.z, q.w];
    if (this._activeDecal && this._activeDecal.id === decal.id) {
      this.setActiveDecal(decal);
    }
  }

  _resize() {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 600;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  _animate() {
    this._raf = requestAnimationFrame(() => this._animate());
    this.orbit.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._ro.disconnect();
    window.removeEventListener('pointermove', this._onWinPointerMove);
    window.removeEventListener('pointerup', this._onWinPointerEnd);
    window.removeEventListener('pointercancel', this._onWinPointerEnd);
    window.removeEventListener('blur', this._onWinPointerEnd);
    this.clearTank();
    const disposeGroup = (g) => {
      g?.traverse((o) => {
        o.geometry?.dispose?.();
        if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose?.());
        else o.material?.dispose?.();
      });
    };
    disposeGroup(this._projectorBox);
    disposeGroup(this._mirrorBox);
    this.floor?.geometry?.dispose();
    this.floor?.material?.dispose();
    this.grid?.geometry?.dispose();
    this.grid?.material?.dispose();
    this.transformControls.dispose();
    this.orbit.dispose();
    this.bakeEngine.dispose();
    this.renderer.dispose();
  }
}
