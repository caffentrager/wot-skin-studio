/**
 * WoT 3D Decal Skin Studio — Main Application Controller
 */

import * as THREE from 'three';
import { TankViewport } from './viewport.js?v=4';
import { UVInspector } from './uv_inspector.js?v=4';
import { UVTouchupController } from './uv_paint.js?v=4';
import { createProvider } from './provider.js?v=7';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const SVG_ICONS = {
  x: '<svg class="ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  up: '<svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
  down: '<svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  eye: '<svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>',
};

const ROMAN_TIERS = {
  1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V',
  6: 'VI', 7: 'VII', 8: 'VIII', 9: 'IX', 10: 'X', 11: 'XI',
};

const CLASS_DEFS = [
  {
    id: 'lightTank', short: 'LT', ko: '경전차',
    svg: '<svg class="class-ico" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="4" width="8" height="8" transform="rotate(45 8 8)"/></svg>',
  },
  {
    id: 'mediumTank', short: 'MT', ko: '중형전차',
    svg: '<svg class="class-ico" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><g transform="rotate(45 8 8)"><rect x="3.5" y="3.5" width="3.7" height="9"/><rect x="8.8" y="3.5" width="3.7" height="9"/></g></svg>',
  },
  {
    id: 'heavyTank', short: 'HT', ko: '중전차',
    svg: '<svg class="class-ico" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><g transform="rotate(45 8 8)"><rect x="3.2" y="3.2" width="2.3" height="9.6"/><rect x="6.85" y="3.2" width="2.3" height="9.6"/><rect x="10.5" y="3.2" width="2.3" height="9.6"/></g></svg>',
  },
  {
    id: 'AT-SPG', short: 'TD', ko: '구축전차',
    svg: '<svg class="class-ico" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><polygon points="2.5,3.5 13.5,3.5 8,13.5"/></svg>',
  },
  {
    id: 'SPG', short: 'SPG', ko: '자주포',
    svg: '<svg class="class-ico" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="3.5" y="3.5" width="9" height="9" rx="0.8"/></svg>',
  },
];
const CLASS_MAP = Object.fromEntries(CLASS_DEFS.map((c) => [c.id, c]));

const NATION_DEFS = [
  { id: 'china', label: '중국', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="16" fill="#b42a30"/><polygon points="5.2,3 5.9,5 8,5 6.3,6.2 6.9,8.2 5.2,7 3.5,8.2 4.1,6.2 2.4,5 4.5,5" fill="#e5be3b"/></svg>' },
  { id: 'czech', label: '체코', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="8" fill="#d8dbe0"/><rect y="8" width="24" height="8" fill="#b82c32"/><polygon points="0,0 11,8 0,16" fill="#224f84"/></svg>' },
  { id: 'france', label: '프랑스', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="8" height="16" fill="#234886"/><rect x="8" width="8" height="16" fill="#d8dbe0"/><rect x="16" width="8" height="16" fill="#b82e38"/></svg>' },
  { id: 'germany', label: '독일', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="16" fill="#a8262d"/><rect x="10.2" width="3.6" height="16" fill="#18181a"/><rect y="6.2" width="24" height="3.6" fill="#18181a"/><rect x="10.8" width="2.4" height="16" fill="#d8dbe0"/><rect y="6.8" width="24" height="2.4" fill="#d8dbe0"/><rect x="11.2" width="1.6" height="16" fill="#18181a"/><rect y="7.2" width="24" height="1.6" fill="#18181a"/></svg>' },
  { id: 'italy', label: '이탈리아', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="8" height="16" fill="#2a7446"/><rect x="8" width="8" height="16" fill="#d8dbe0"/><rect x="16" width="8" height="16" fill="#b82e38"/></svg>' },
  { id: 'japan', label: '일본', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="16" fill="#dcdedf"/><circle cx="12" cy="8" r="4.3" fill="#ad2430"/></svg>' },
  { id: 'poland', label: '폴란드', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="8" fill="#d8dbe0"/><rect y="8" width="24" height="8" fill="#b82b3a"/></svg>' },
  { id: 'sweden', label: '스웨덴', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="16" fill="#205796"/><rect x="7" width="3.2" height="16" fill="#dfb636"/><rect y="6.4" width="24" height="3.2" fill="#dfb636"/></svg>' },
  { id: 'uk', label: '영국', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="16" fill="#1d386e"/><path d="M0,0 L24,16 M24,0 L0,16" stroke="#d8dbe0" stroke-width="2.6"/><path d="M0,0 L24,16 M24,0 L0,16" stroke="#b42a30" stroke-width="1.2"/><rect x="10" width="4" height="16" fill="#d8dbe0"/><rect y="6" width="24" height="4" fill="#d8dbe0"/><rect x="10.8" width="2.4" height="16" fill="#b42a30"/><rect y="6.8" width="24" height="2.4" fill="#b42a30"/></svg>' },
  { id: 'usa', label: '미국', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="16" fill="#d8dbe0"/><g fill="#a82832"><rect y="0" width="24" height="2"/><rect y="4" width="24" height="2"/><rect y="8" width="24" height="2"/><rect y="12" width="24" height="2"/></g><rect width="10.5" height="8.5" fill="#213d6e"/></svg>' },
  { id: 'ussr', label: '소련', flag: '<svg class="flag-ico" width="18" height="12" viewBox="0 0 24 16"><rect width="24" height="16" fill="#a62228"/><polygon points="6.4,3.4 7,5.1 8.8,5.1 7.3,6.1 7.9,7.8 6.4,6.8 4.9,7.8 5.5,6.1 4,5.1 5.8,5.1" fill="#dfb43a"/></svg>' },
];
const NATION_MAP = Object.fromEntries(NATION_DEFS.map((n) => [n.id, n]));

const SOURCE_DEFS = [
  {
    id: 'standard', label: '정규', sub: 'Standard',
    svg: '<svg class="src-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#a1a1a6" stroke-width="1.4" stroke-linejoin="round"><polygon points="8,1.8 9.9,5.7 14.2,6.3 11.1,9.3 11.8,13.6 8,11.6 4.2,13.6 4.9,9.3 1.8,6.3 6.1,5.7"/></svg>',
  },
  {
    id: 'collector', label: '수집', sub: 'Collector',
    svg: '<svg class="src-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#b6bac4" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7.5" width="11" height="5" rx="2"/><path d="M5 7.5V5.5h5v2"/><path d="M10 6.2h4"/></svg>',
  },
  {
    id: 'premium', label: '프리미엄', sub: 'Premium',
    svg: '<svg class="src-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#e0a83e" stroke-width="1.4" stroke-linecap="round"><path d="M5.2 3.2C2.6 4.8 2.2 8.8 4.2 11.4c1 1.3 2.3 2 3.8 2"/><path d="M10.8 3.2c2.6 1.6 3 5.6 1 8.2-1 1.3-2.3 2-3.8 2"/><circle cx="8" cy="7.5" r="1.5" fill="#e0a83e" stroke="none"/></svg>',
  },
  {
    id: 'reward', label: '보상', sub: 'Reward',
    svg: '<svg class="src-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#7ec4df" stroke-width="1.4" stroke-linecap="round"><path d="M5.2 3.2C2.6 4.8 2.2 8.8 4.2 11.4c1 1.3 2.3 2 3.8 2"/><path d="M10.8 3.2c2.6 1.6 3 5.6 1 8.2-1 1.3-2.3 2-3.8 2"/><polygon points="8,5.3 9.7,7.6 8,9.9 6.3,7.6" fill="#7ec4df" stroke="none"/></svg>',
  },
  {
    id: 'event', label: '이벤트', sub: 'Event',
    svg: '<svg class="src-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#b384e6" stroke-width="1.4" stroke-linecap="round"><line x1="8" y1="2" x2="8" y2="14"/><line x1="2.8" y1="5" x2="13.2" y2="11"/><line x1="13.2" y1="5" x2="2.8" y2="11"/></svg>',
  },
];
const SOURCE_MAP = Object.fromEntries(SOURCE_DEFS.map((s) => [s.id, s]));

const ROLE_DEFS = [
  {
    id: 'assault', label: '돌격', sub: 'Assault',
    svg: '<svg class="role-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#cf964a" stroke-width="1.3"><circle cx="8" cy="8" r="6.2" stroke-opacity="0.45"/><polygon points="8,4 11.6,6.7 10.2,11 5.8,11 4.4,6.7" stroke-linejoin="round"/></svg>',
  },
  {
    id: 'break', label: '돌파', sub: 'Break',
    svg: '<svg class="role-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#cf964a" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.2" stroke-opacity="0.45"/><path d="M5.2 8.2 8 5.2l2.8 3"/><path d="M5.2 11 8 8l2.8 3"/></svg>',
  },
  {
    id: 'scout', label: '정찰', sub: 'Scout',
    svg: '<svg class="role-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#cf964a" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6.2" stroke-opacity="0.45"/><path d="M4.2 8.2a4.3 4.3 0 0 1 7.6 0"/><circle cx="8" cy="9.4" r="1.4" fill="#cf964a" stroke="none"/></svg>',
  },
  {
    id: 'sniper', label: '저격', sub: 'Sniper',
    svg: '<svg class="role-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#cf964a" stroke-width="1.3" stroke-linecap="round"><circle cx="8" cy="8" r="6.2" stroke-opacity="0.45"/><line x1="8" y1="3.5" x2="8" y2="6.2"/><line x1="8" y1="9.8" x2="8" y2="12.5"/><line x1="3.5" y1="8" x2="6.2" y2="8"/><line x1="9.8" y1="8" x2="12.5" y2="8"/><circle cx="8" cy="8" r="0.9" fill="#cf964a" stroke="none"/></svg>',
  },
  {
    id: 'support', label: '지원', sub: 'Support',
    svg: '<svg class="role-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#cf964a" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.2" stroke-opacity="0.45"/><path d="M4.8 8h6.2"/><path d="M8.5 5.6 11.2 8 8.5 10.4"/></svg>',
  },
  {
    id: 'universal', label: '다목적', sub: 'Versatile',
    svg: '<svg class="role-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#cf964a" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6.2" stroke-opacity="0.45"/><path d="M5.2 6.8a3.2 3.2 0 0 1 5.4-1.2"/><path d="M10.8 9.2a3.2 3.2 0 0 1-5.4 1.2"/></svg>',
  },
  {
    id: 'spg', label: '자주포', sub: 'SPG',
    svg: '<svg class="role-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#cf964a" stroke-width="1.3"><circle cx="8" cy="8" r="6.2" stroke-opacity="0.45"/><rect x="5.6" y="5.6" width="4.8" height="4.8" rx="0.6" fill="#cf964a" stroke="none"/></svg>',
  },
];

class SkinStudioApp {
  constructor() {
    this.status = null;
    this.tankHeader = null;
    this.currentTankKey = null;
    this.selectedAssembly = { chassisIdx: 0, turretIdx: 0, gunIdx: 0 };
    this.pose = { yaw: 0, pitch: 0, minPitch: -8, maxPitch: 20, minYaw: -180, maxYaw: 180 };

    // Client-cached tank catalog + multi-select browser filters
    this.tankCatalog = null;
    this.tankCatalogIncludeSpecial = null;
    this.tankFilters = {
      tiers: new Set(),
      vclasses: new Set(),
      nations: new Set(),
      sources: new Set(),
      roles: new Set(),
    };

    // Editable Skin State
    this.decals = [];
    this.activeDecalId = null;
    this.basePaint = this._defaultBasePaint();

    // Undo / Redo history & async concurrency guards
    this.undoStack = [];
    this.redoStack = [];
    this._savedSnapshot = null;
    this._currentProjectName = '';
    this._historyBusy = false;
    this._loadSeq = 0;
    this._tankPageLimit = 240;
    this._isLiveDragging = false;

    // Decal library & loaded Three.js textures (url -> THREE.Texture)
    this.library = [];
    this.decalTextures = new Map();
    this._bakePending = false;
    this._uvRefreshTimer = null;
    this.uvViewMode = 'all'; // 'all' | 'single'
    this.uvOrderedSlots = [];
    this.uvMiniCanvases = new Map(); // slotKey -> { canvas, overlapEl }

    // Initialize 3D viewport & 2D UV Inspector
    this.viewport = new TankViewport($('#viewport-canvas'), {
      onBeforeEditProjection: () => {
        if (!this.viewport.turretInverseProjection) {
          this._resetPoseIfRotated();
        }
      },
      onPlaceDecal: (url, hit) => this._createDecalAtHit(url, hit),
      onDropLibraryDecal: (url, hit) => this._createDecalAtHit(url, hit),
      onDropImageFile: (file, hit) => this._handleDroppedFileOnTank(file, hit),
      onDecalLiveTransform: () => {
        this._isLiveDragging = true;
        this._syncInspectorFromActive();
        this.scheduleBake();
      },
      onDecalCommit: () => {
        this._isLiveDragging = false;
        this.pushHistory();
        this.scheduleBake(true);
      },
      onManualMaskChanged: (exMap, isExcluded, partRole) => {
        const active = this.getActiveDecal();
        if (active) {
          active.manualExclusions = exMap;
        } else {
          this.basePaint.manualExclusions = exMap;
        }
        this._updateManualMaskCountUI();
        this.pushHistory();
        this.bakeAllSlots(false);
        const scope = active ? `[${active.name}] ` : '[베이스 도색] ';
        this.toast(isExcluded ? `${scope}${partRole} 부속 1개 제외됨` : `${scope}${partRole} 부속 1개 복구됨`);
      },
    });

    this.uvInspector = new UVInspector($('#uv-canvas'));
    this.uvTouchup = new UVTouchupController(
      $('#uv-canvas-wrap'),
      $('#uv-canvas'),
      $('#uv-brush-cursor'),
      {
        getSlotDimensions: (sk) => {
          const meta = this.viewport.slotMetaMap.get(sk);
          return meta ? { width: meta.width, height: meta.height } : { width: 1024, height: 1024 };
        },
        sampleBakedRgb: (sk, u, vTop) => this.viewport.bakeEngine.sampleSlotRgb(sk, u, vTop),
        onColorPicked: (hex) => {
          $('#uv-brush-color').value = hex;
          this._setUvTool('brush');
          this.toast(`색상 추출됨: ${hex}`);
        },
        onZoomChanged: (z) => {
          const btn = $('#btn-uv-zoom-reset');
          if (!btn) return;
          const zoomed = z > 1.02;
          btn.classList.toggle('hidden', !zoomed);
          if (zoomed) btn.textContent = `${Math.round(z * 100)}%`;
        },
        onLiveStroke: (sk) => {
          this._bakeSingleSlotLive(sk);
        },
        onStrokeCommit: (sk) => {
          this._bakeSingleSlotLive(sk);
          this.pushHistory();
        },
      }
    );

    this._bindUI();
    this._boot();
  }

  async _boot() {
    this.provider = await createProvider();
    this._configureModeUI();
    this._populateNationFilter();
    await this.refreshStatus();
    await this.refreshDecalLibrary();

    if (this.status?.ready) {
      await this._loadDefaultTank();
    } else {
      this.openModal('modal-settings');
      if (this.provider.mode === 'browser') {
        if (!this.status.supportsPicker) {
          this.toast('순수 웹 모드는 Chrome 또는 Edge 브라우저가 필요합니다.', 'err');
        }
      } else {
        this.toast('월탱 설치 폴더 경로를 먼저 지정해 주세요.', 'err');
      }
    }
  }

  _configureModeUI() {
    const isBrowser = this.provider.mode === 'browser';
    const canDirectInstall = !isBrowser || this.provider.supportsDirectInstall();
    $('#server-path-panel').classList.toggle('hidden', isBrowser);
    $('#btn-save-wotpath').classList.toggle('hidden', isBrowser);
    $('#browser-folder-panel').classList.toggle('hidden', !isBrowser);
    $('#settings-modal-title').textContent = isBrowser ? '월탱 클라이언트 폴더 연결 (웹 모드)' : '월탱 설치 경로';

    // Direct install works in both Local Server AND Chromium Browser (File System Access API)!
    $$('#export-modes [data-direct-install="true"]').forEach((el) => {
      el.classList.toggle('hidden', !canDirectInstall);
    });
    if (isBrowser) {
      $('#export-wotmod-desc').textContent = '브라우저에서 DXT1/DXT5 압축 후 .wotmod 파일만 따로 다운로드합니다.';
      $('#export-dds-title').textContent = 'DDS 파일 묶음(.zip) 다운로드';
      $('#export-dds-desc').textContent = '원본 경로 구조 그대로 HD/SD DDS를 ZIP으로 다운로드합니다.';
      if (!canDirectInstall) {
        $$('#export-modes .radio-card').forEach((c) => c.classList.remove('active'));
        const wmRadio = $('input[name="export-mode"][value="wotmod_export"]');
        if (wmRadio) {
          wmRadio.checked = true;
          wmRadio.closest('.radio-card')?.classList.add('active');
        }
      }
    }
  }

  async _loadDefaultTank() {
    const items = await this.provider.listTanks(false);
    this.tankCatalog = items;
    this.tankCatalogIncludeSpecial = false;
    // Default tank: Leopard 1 (germany:G89_Leopard1), fallback to Tiger I or first Tier X
    const leo =
      items.find((t) => t.vehicleId === 'G89_Leopard1') ||
      items.find((t) => t.name === 'Leopard 1') ||
      items.find((t) => t.vehicleId === 'G04_PzVI_Tiger_I') ||
      items.find((t) => t.tier === 10) ||
      items[0];
    if (leo) {
      await this.loadTank(leo.key);
    }
  }

  async refreshStatus() {
    this.status = await this.provider.getStatus();
    const safeVer = this._esc(this.status.gameVersion || '');
    if (this.provider.mode === 'server') {
      $('#input-wot-path').value = this.status.wotPath || '';
      $('#settings-status-info').innerHTML = this.status.ready
        ? `<strong>로컬 서버 연결됨</strong> · WoT v${safeVer} · 전차 <strong>${Number(this.status.tankCount) || 0}대</strong> · DDS 인코더: <strong>${this.status.hasTexconv ? 'DirectXTex texconv' : 'NumPy 폴백'}</strong>`
        : `<strong>연결 안 됨</strong> · World of Tanks 설치 폴더(res/packages 포함)를 입력해 주세요.`;
    } else {
      const reconBtn = $('#btn-reconnect-wot-dir');
      if (this.status.savedDirName && !this.status.ready) {
        reconBtn.textContent = `이전 폴더 다시 연결 (${this.status.savedDirName})`;
        reconBtn.classList.remove('hidden');
      } else {
        reconBtn.classList.add('hidden');
      }
      if (!this.status.supportsPicker) {
        $('#settings-status-info').innerHTML = `<strong>브라우저 미지원</strong> · File System Access API가 필요합니다. <strong>Chrome</strong> 또는 <strong>Edge</strong>에서 열어주세요.`;
      } else if (this.status.ready) {
        $('#settings-status-info').innerHTML = `<strong>웹 모드 연결됨</strong> · 폴더: <code>${this._esc(this.status.wotPath)}</code> · WoT v${safeVer} · 전차 <strong>${Number(this.status.tankCount) || 0}대</strong> · 인코더: <strong>Web Worker DXT1/DXT5</strong>`;
      } else {
        $('#settings-status-info').innerHTML = `<strong>대기 중</strong> · 위 버튼을 눌러 설치된 <code>World_of_Tanks</code> 폴더를 선택해 주세요.`;
      }
    }
    if (this.status.gameVersion) {
      const browserNote = this.provider.mode === 'browser' ? ' (첫 실행 시 브라우저 쓰기 권한 1회 확인)' : '';
      $('#export-mods-path').textContent = `연결된 월탱 mods/${this.status.gameVersion} 폴더에 .wotmod로 바로 설치합니다.${browserNote}`;
      $('#export-resmods-path').textContent = `연결된 월탱 res_mods/${this.status.gameVersion}/vehicles 경로에 HD/SD DDS를 직접 설치합니다.${browserNote}`;
    }
  }

  _populateNationFilter() {
    const classWrap = $('#tf-classes');
    classWrap.innerHTML = CLASS_DEFS.map((c) => `
      <button class="tf-row-btn" data-vclass="${c.id}">
        <span class="tf-ico-box">${c.svg}</span>
        <span>${c.short}</span>
        <span class="tf-row-sub">${c.ko}</span>
      </button>
    `).join('');

    const nationWrap = $('#tf-nations');
    nationWrap.innerHTML = NATION_DEFS.map((n) => `
      <button class="tf-row-btn" data-nation="${n.id}">
        <span class="tf-ico-box">${n.flag}</span>
        <span>${n.label}</span>
      </button>
    `).join('');

    const sourceWrap = $('#tf-sources');
    sourceWrap.innerHTML = SOURCE_DEFS.map((s) => `
      <button class="tf-row-btn" data-source="${s.id}">
        <span class="tf-ico-box">${s.svg}</span>
        <span>${s.label}</span>
        <span class="tf-row-sub">${s.sub}</span>
      </button>
    `).join('');

    const roleWrap = $('#tf-roles');
    roleWrap.innerHTML = ROLE_DEFS.map((r) => `
      <button class="tf-row-btn" data-role="${r.id}">
        <span class="tf-ico-box">${r.svg}</span>
        <span>${r.label}</span>
        <span class="tf-row-sub">${r.sub}</span>
      </button>
    `).join('');

    classWrap.querySelectorAll('.tf-row-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._toggleTankFilter('vclasses', btn.dataset.vclass, btn));
    });
    nationWrap.querySelectorAll('.tf-row-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._toggleTankFilter('nations', btn.dataset.nation, btn));
    });
    sourceWrap.querySelectorAll('.tf-row-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = btn.dataset.source;
        if (val === 'event' && !this.tankFilters.sources.has('event')) {
          $('#tank-include-special').checked = true;
          await this.ensureTankCatalog(true);
        }
        this._toggleTankFilter('sources', val, btn);
      });
    });
    roleWrap.querySelectorAll('.tf-row-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._toggleTankFilter('roles', btn.dataset.role, btn));
    });
  }

  _toggleTankFilter(setKey, value, btnEl) {
    const set = this.tankFilters[setKey];
    if (set.has(value)) {
      set.delete(value);
      btnEl.classList.remove('active');
    } else {
      set.add(value);
      btnEl.classList.add('active');
    }
    this._tankPageLimit = 240;
    this._updateFilterBadges();
    this.renderFilteredTanks();
  }

  _clearTankFilters(group = 'all') {
    if (group === 'all' || group === 'tier') {
      this.tankFilters.tiers.clear();
      $$('#tf-tiers .tf-btn').forEach((b) => b.classList.remove('active'));
    }
    if (group === 'all' || group === 'vclass') {
      this.tankFilters.vclasses.clear();
      $$('#tf-classes .tf-row-btn').forEach((b) => b.classList.remove('active'));
    }
    if (group === 'all' || group === 'nation') {
      this.tankFilters.nations.clear();
      $$('#tf-nations .tf-row-btn').forEach((b) => b.classList.remove('active'));
    }
    if (group === 'all' || group === 'source') {
      this.tankFilters.sources.clear();
      $$('#tf-sources .tf-row-btn').forEach((b) => b.classList.remove('active'));
    }
    if (group === 'all' || group === 'role') {
      this.tankFilters.roles.clear();
      $$('#tf-roles .tf-row-btn').forEach((b) => b.classList.remove('active'));
    }
    if (group === 'all') {
      $('#tank-search').value = '';
    }
    this._tankPageLimit = 240;
    this._updateFilterBadges();
    this.renderFilteredTanks();
  }

  _updateFilterBadges() {
    const tc = this.tankFilters.tiers.size;
    const vc = this.tankFilters.vclasses.size;
    const nc = this.tankFilters.nations.size;
    const sc = this.tankFilters.sources.size;
    const rc = this.tankFilters.roles.size;
    $('#tf-cnt-tier').textContent = tc ? String(tc) : '';
    $('#tf-cnt-vclass').textContent = vc ? String(vc) : '';
    $('#tf-cnt-nation').textContent = nc ? String(nc) : '';
    $('#tf-cnt-source').textContent = sc ? String(sc) : '';
    $('#tf-cnt-role').textContent = rc ? String(rc) : '';
    const hasAny = tc + vc + nc + sc + rc > 0 || $('#tank-search').value.trim().length > 0;
    $('#btn-reset-tank-filters').classList.toggle('hidden', !hasAny);
  }

  // ---------------- Tank Loading ----------------

  async loadTank(tankKey, chassisIdx = 0, turretIdx = 0, gunIdx = 0, keepState = false) {
    const seq = ++this._loadSeq;
    const prevExclusions = keepState ? this.viewport.getManualExclusions() : null;
    this.setLoading(true, '전차 3D 메시 및 HD 텍스처 로딩 중...');
    try {
      const buf = await this.provider.loadTankAssemblyBuffer(tankKey, chassisIdx, turretIdx, gunIdx);
      if (seq !== this._loadSeq) return;

      const header = await this.viewport.loadTankAssembly(
        buf,
        (done, total) => {
          if (seq === this._loadSeq) {
            this.setLoading(true, `HD 텍스처 로딩 중... (${done}/${total})`);
          }
        },
        (meta, kind) => this.provider.loadSlotTexture(meta, kind)
      );
      if (seq !== this._loadSeq) return;

      this.tankHeader = header;
      this.currentTankKey = tankKey;
      this.selectedAssembly = { chassisIdx, turretIdx, gunIdx };

      const cfg = header.config;
      $('#current-tank-badge').textContent = ROMAN_TIERS[cfg.tier] || cfg.tier;
      $('#current-tank-name').textContent = cfg.name;
      $('#export-skin-name').value = `${cfg.vehicleId}_custom`;
      $('#proj-save-name').value = `${cfg.name} 스킨`;

      this._populatePartConfigDropdowns(cfg, turretIdx, gunIdx);
      this._populateUvSlotSelect(header.textureSlots);
      this._applyTankPoseLimits(cfg, turretIdx, gunIdx);

      if (!keepState) {
        this.decals = [];
        this.activeDecalId = null;
        this.basePaint.manualExclusions = {};
        this.uvTouchup.disposeAll();
        this.undoStack = [];
        this.redoStack = [];
        this._currentProjectName = '';
        $$('.vis-chk').forEach((chk) => {
          chk.checked = true;
          this.viewport.setPartVisibility(chk.dataset.role, true);
        });
        this.pushHistory();
        this._markSavedState();
      } else {
        // Re-apply current part visibility checkboxes; per-decal/basePaint exclusions stay intact
        $$('.vis-chk').forEach((chk) => {
          this.viewport.setPartVisibility(chk.dataset.role, chk.checked);
        });
      }
      this._resetPoseSliders();
      this.renderLayers();
      this.selectDecal(this.activeDecalId);
      this.bakeAllSlots(false);
      this.toast(`${cfg.name} 로드 완료 (${Object.keys(header.textureSlots).length}개 슬롯)`, 'ok');
    } catch (err) {
      if (seq !== this._loadSeq) return;
      console.error(err);
      this.toast(`전차 로드 실패: ${err.message}`, 'err');
    } finally {
      if (seq === this._loadSeq) {
        this.setLoading(false);
      }
    }
  }

  _populatePartConfigDropdowns(cfg, turretIdx, gunIdx) {
    const wrap = $('#part-config-selectors');
    const selT = $('#sel-turret');
    const selG = $('#sel-gun');
    const turrets = cfg.turrets || [];
    const curT = turrets[turretIdx] || turrets[0];
    const guns = curT ? curT.guns || [] : [];

    if (turrets.length > 1 || guns.length > 1) {
      wrap.classList.remove('hidden');
      selT.innerHTML = turrets.map((t, i) => `<option value="${i}" ${i === turretIdx ? 'selected' : ''}>포탑: ${this._esc(t.name)}</option>`).join('');
      selT.classList.toggle('hidden', turrets.length <= 1);
      selG.innerHTML = guns.map((g, i) => `<option value="${i}" ${i === gunIdx ? 'selected' : ''}>포신: ${this._esc(g.name)}</option>`).join('');
      selG.classList.toggle('hidden', guns.length <= 1);
    } else {
      wrap.classList.add('hidden');
    }
  }

  _populateUvSlotSelect(slots) {
    const ROLE_ORDER = { hull: 0, turret: 1, gun: 2, chassis: 3 };
    const ROLE_LABEL = { hull: '차체', turret: '포탑', gun: '포신', chassis: '현가' };
    const sel = $('#uv-slot-select');
    sel.innerHTML = '';
    const entries = Object.values(slots);
    entries.sort((a, b) => {
      if (a.isSharedTrack !== b.isSharedTrack) return a.isSharedTrack ? 1 : -1;
      const ra = ROLE_ORDER[a.partRoles[0]] ?? 9;
      const rb = ROLE_ORDER[b.partRoles[0]] ?? 9;
      return ra - rb;
    });
    this.uvOrderedSlots = entries;

    const strip = $('#uv-all-strip');
    strip.innerHTML = '';
    this.uvMiniCanvases.clear();
    if (entries.length === 0) {
      this.uvInspector.clear();
      $('#uv-meta-bar').textContent = '';
    }

    for (const s of entries) {
      const opt = document.createElement('option');
      opt.value = s.slotKey;
      opt.textContent = `${s.label} (${s.width}×${s.height})`;
      sel.appendChild(opt);

      const roleText = s.isSharedTrack
        ? '공용 궤도'
        : s.partRoles.map((r) => ROLE_LABEL[r] || r).join('/');
      const card = document.createElement('div');
      card.className = 'uv-mini-card';
      card.title = '클릭해 이 텍스처 크게 보기';
      card.innerHTML = `
        <div class="uv-mini-head">
          <span class="uv-mini-role">${this._esc(roleText)}</span>
          <span class="uv-mini-dim">${s.width}×${s.height}</span>
        </div>
        <div class="uv-mini-canvas-wrap"><canvas width="200" height="200"></canvas></div>
        <div class="uv-mini-foot">
          <span class="uv-mini-name">${this._esc(s.label)}</span>
          <span class="uv-mini-ov">-</span>
        </div>
      `;
      const canvas = card.querySelector('canvas');
      const overlapEl = card.querySelector('.uv-mini-ov');
      card.addEventListener('click', () => {
        sel.value = s.slotKey;
        this._setUvViewMode('single');
      });
      strip.appendChild(card);
      this.uvMiniCanvases.set(s.slotKey, { canvas, overlapEl, meta: s });
    }
    this.uvTouchup.setActiveSlot(sel.value || null);
  }

  _setUvViewMode(mode) {
    this.uvViewMode = mode;
    const drawer = $('#uv-drawer');
    drawer.classList.toggle('uv-mode-all', mode === 'all');
    $('#uv-all-strip').classList.toggle('hidden', mode !== 'all');
    $('#uv-single-view').classList.toggle('hidden', mode !== 'single');
    $('#uv-slot-select').classList.toggle('hidden', mode !== 'single');
    if (mode !== 'single') {
      $('#btn-uv-zoom-reset')?.classList.add('hidden');
    } else {
      this.uvTouchup.setActiveSlot($('#uv-slot-select').value || null);
    }
    $$('#uv-mode-seg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.uvmode === mode));
    this.refreshUvInspector();
  }

  _setUvTool(tool) {
    this.uvTouchup.setTool(tool);
    $$('#uv-tool-seg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.uvtool === tool));
    const showOpts = tool === 'brush' || tool === 'restore' || tool === 'eraser';
    $('#uv-brush-opts')?.classList.toggle('hidden', !showOpts);
    $('#uv-brush-color')?.classList.toggle('hidden', tool !== 'brush');
  }

  _bakeSingleSlotLive(slotKey) {
    if (!this.tankHeader || !slotKey) return;
    const applyEx = (exMap, rebuildMask) => this.viewport.applyManualExclusionsFast(exMap, rebuildMask);
    this.viewport.bakeEngine.bakeSlot(
      slotKey,
      this.basePaint,
      this.decals,
      this.decalTextures,
      false,
      applyEx,
      this.uvTouchup.getSlotTouchup(slotKey)
    );
    this.viewport.applyManualExclusionsFast(this._getActiveManualExclusions(), false);
    if (!$('#uv-drawer').classList.contains('hidden') && this.uvViewMode === 'single' && $('#uv-slot-select').value === slotKey) {
      const meshes = this.viewport.slotMeshMap.get(slotKey) || [];
      this.uvInspector.render(this.viewport.bakeEngine, slotKey, meshes);
    }
  }

  // ---------------- Decal Library & Textures ----------------

  async refreshDecalLibrary() {
    this.library = await this.provider.listDecals();
    this.renderDecalLibrary();
  }

  renderDecalLibrary() {
    const grid = $('#decal-library');
    grid.innerHTML = '';
    for (const item of this.library) {
      const card = document.createElement('div');
      card.className = 'decal-card';
      if (this.viewport.placePendingUrl === item.url) card.classList.add('placing');
      card.title = `${item.name} (${item.width}×${item.height}) — 클릭 후 전차에 배치 또는 드래그&드롭`;
      card.draggable = true;
      card.innerHTML = `<img src="${this._esc(item.url)}" alt="${this._esc(item.name)}" /><button class="del-lib" title="라이브러리에서 삭제" aria-label="삭제">${SVG_ICONS.x}</button>`;

      card.addEventListener('click', (e) => {
        if (e.target.closest('.del-lib')) return;
        this.startPlaceMode(item.url);
      });
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/wot-decal-url', item.url);
      });
      card.querySelector('.del-lib').addEventListener('click', async (e) => {
        e.stopPropagation();
        await this.provider.deleteDecal(item.id);
        // Dispose unused GPU texture if no active decal references this URL
        if (!this.decals.some((d) => d.imageUrl === item.url)) {
          const t = this.decalTextures.get(item.url);
          if (t) {
            t.dispose();
            this.decalTextures.delete(item.url);
          }
        }
        await this.refreshDecalLibrary();
      });
      grid.appendChild(card);
    }
  }

  async uploadImageFiles(fileList) {
    const uploaded = [];
    for (const file of fileList) {
      const isImg =
        (file.type && file.type.startsWith('image/')) ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || '');
      if (!isImg) continue;
      try {
        const item = await this.provider.uploadDecal(file);
        uploaded.push(item);
      } catch (err) {
        this.toast(`업로드 실패 (${file.name}): ${err?.message || '오류'}`, 'err');
      }
    }
    if (uploaded.length > 0) {
      await this.refreshDecalLibrary();
      this.toast(`PNG ${uploaded.length}개 등록됨. 전차를 클릭해 배치하세요.`, 'ok');
    }
    return uploaded;
  }

  async _handleDroppedFileOnTank(file, hit) {
    const items = await this.uploadImageFiles([file]);
    if (items.length > 0) {
      if (hit) {
        await this._createDecalAtHit(items[0].url, hit);
      } else {
        this.startPlaceMode(items[0].url);
      }
    }
  }

  async ensureDecalTexture(url) {
    if (this.decalTextures.has(url)) return this.decalTextures.get(url);
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const tex = new THREE.Texture(img);
        tex.flipY = true;
        // Raw sRGB sampling to match UV bake buffer (no double gamma!)
        tex.colorSpace = THREE.NoColorSpace;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;
        tex.userData = { width: img.width, height: img.height };
        this.decalTextures.set(url, tex);
        resolve(tex);
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  startPlaceMode(url) {
    this.viewport.setPlacePending(url);
    $('#place-banner').classList.remove('hidden');
    this.renderDecalLibrary();
  }

  cancelPlaceMode() {
    this.viewport.setPlacePending(null);
    $('#place-banner').classList.add('hidden');
    this.renderDecalLibrary();
  }

  async _createDecalAtHit(url, hit) {
    this.cancelPlaceMode();
    if (!this.tankHeader) return;

    const tex = await this.ensureDecalTexture(url);
    const libItem = this.library.find((x) => x.url === url);
    const aspect = (tex.userData.width || 1) / Math.max(1, tex.userData.height || 1);
    const baseHeight = 1.15;
    const baseWidth = Math.max(0.15, Math.min(3.5, baseHeight * aspect));

    // Default to center of hull if dropped outside tank
    const pos = hit ? [hit.point.x, hit.point.y, hit.point.z] : [0, 1.5, 1.5];
    const quat = hit ? [hit.quat.x, hit.quat.y, hit.quat.z, hit.quat.w] : [0, 0, 0, 1];
    // Smart default targetParts: if placed on turret/gun, include hull+turret+gun (or isolate clicked part?)
    // Including hull+turret+gun by default feels seamless, and user can toggle part isolation in 1 click.
    const defaultTargets = hit?.partRole === 'chassis' ? ['chassis'] : ['hull', 'turret', 'gun'];

    const decal = {
      id: 'd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: libItem ? libItem.name : 'Decal',
      imageUrl: url,
      aspect,
      lockAspect: true,
      anchorPartRole: hit?.partRole || 'hull',
      position: pos,
      quaternion: quat,
      roll: 0,
      width: Number(baseWidth.toFixed(3)),
      height: Number(baseHeight.toFixed(3)),
      depth: 2.4,
      angleCutoff: 0.14,
      angleFade: 0.22,
      depthFade: 0.0,
      occlusionTest: true,
      opacity: 1.0,
      blendMode: 'normal',
      tint: '#ffffff',
      preserveShade: 0.2,
      respectExcludeMask: true,
      excludeOverlap: true,
      manualExclusions: {},
      flipX: false,
      flipY: false,
      mirrorX: false,
      mirrorFlipX: true,
      targetParts: defaultTargets,
      visible: true,
    };

    this.decals.push(decal);
    this.selectDecal(decal.id);
    this.renderLayers();
    this.pushHistory();
    this.bakeAllSlots(false);
  }

  // ---------------- Selection, Layers & Inspector ----------------

  getActiveDecal() {
    return this.decals.find((d) => d.id === this.activeDecalId) || null;
  }

  _getActiveManualExclusions() {
    const d = this.getActiveDecal();
    return d ? (d.manualExclusions || {}) : (this.basePaint.manualExclusions || {});
  }

  _syncActiveExclusionsToViewport() {
    this.viewport.applyManualExclusionsFast(this._getActiveManualExclusions(), false);
    this._updateManualMaskCountUI();
  }

  selectDecal(id) {
    this.activeDecalId = id;
    const decal = this.getActiveDecal();
    this.viewport.setActiveDecal(decal);
    this._syncActiveExclusionsToViewport();
    this.renderLayers();
    this._syncInspectorFromActive();
  }

  renderLayers() {
    const list = $('#layer-list');
    $('#layer-count').textContent = String(this.decals.length);
    if (this.decals.length === 0) {
      list.innerHTML = '<div class="empty-hint">배치된 데칼이 없습니다. 라이브러리에서 PNG를 선택한 뒤 전차를 클릭하세요.</div>';
      return;
    }

    list.innerHTML = '';
    // Render top-most layer first (Photoshop order), while baking runs bottom-to-top
    for (let i = this.decals.length - 1; i >= 0; i--) {
      const d = this.decals[i];
      const row = document.createElement('div');
      row.className = 'layer-item' + (d.id === this.activeDecalId ? ' active' : '') + (!d.visible ? ' hidden-layer' : '');
      row.dataset.id = d.id;
      row.innerHTML = `
        <img class="layer-thumb" src="${this._esc(d.imageUrl)}" alt="" />
        <div class="layer-info">
          <div class="layer-title">${this._esc(d.name)}</div>
          <div class="layer-sub">${this._esc(d.blendMode)}${d.mirrorX ? ' · 대칭' : ''} · ${Math.round(d.opacity * 100)}%</div>
        </div>
        <div class="layer-actions">
          <button data-act="up" title="위로" aria-label="위로">${SVG_ICONS.up}</button>
          <button data-act="down" title="아래로" aria-label="아래로">${SVG_ICONS.down}</button>
          <button data-act="vis" title="표시 전환" aria-label="표시 전환">${d.visible ? SVG_ICONS.eye : SVG_ICONS.eyeOff}</button>
        </div>
      `;
      row.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) {
          this.selectDecal(d.id);
          return;
        }
        e.stopPropagation();
        const act = btn.dataset.act;
        if (act === 'vis') {
          d.visible = !d.visible;
          this.renderLayers();
          this.pushHistory();
          this.bakeAllSlots(false);
        } else if (act === 'up' && i < this.decals.length - 1) {
          [this.decals[i], this.decals[i + 1]] = [this.decals[i + 1], this.decals[i]];
          this.renderLayers();
          this.pushHistory();
          this.bakeAllSlots(false);
        } else if (act === 'down' && i > 0) {
          [this.decals[i], this.decals[i - 1]] = [this.decals[i - 1], this.decals[i]];
          this.renderLayers();
          this.pushHistory();
          this.bakeAllSlots(false);
        }
      });
      list.appendChild(row);
    }
  }

  _syncInspectorFromActive() {
    const d = this.getActiveDecal();
    if (!d) {
      $('#inspector-empty').classList.remove('hidden');
      $('#inspector-body').classList.add('hidden');
      return;
    }
    $('#inspector-empty').classList.add('hidden');
    $('#inspector-body').classList.remove('hidden');

    $('#insp-thumb').src = d.imageUrl;
    $('#insp-name').value = d.name;
    $('#insp-lock-aspect').checked = d.lockAspect !== false;
    $('#insp-width').value = d.width;
    $('#val-width').textContent = `${d.width.toFixed(2)} m`;
    $('#insp-height').value = d.height;
    $('#val-height').textContent = `${d.height.toFixed(2)} m`;
    $('#insp-roll').value = d.roll || 0;
    $('#val-roll').textContent = `${Math.round(d.roll || 0)}°`;
    $('#insp-flipx').checked = Boolean(d.flipX);
    $('#insp-flipy').checked = Boolean(d.flipY);
    $('#insp-mirrorx').checked = Boolean(d.mirrorX);
    $('#insp-mirrorflip').checked = d.mirrorFlipX !== false;
    $('#insp-occlusion').checked = d.occlusionTest !== false;
    $('#insp-depth').value = d.depth;
    $('#val-depth').textContent = `${d.depth.toFixed(2)} m`;
    $('#insp-depth-fade').value = d.depthFade ?? 0.0;
    $('#val-depth-fade').textContent = (d.depthFade ?? 0.0).toFixed(2);
    $('#insp-cutoff').value = d.angleCutoff;
    $('#val-cutoff').textContent = d.angleCutoff.toFixed(2);
    $('#insp-fade').value = d.angleFade;
    $('#val-fade').textContent = d.angleFade.toFixed(2);
    $('#insp-opacity').value = Math.round(d.opacity * 100);
    $('#val-opacity').textContent = `${Math.round(d.opacity * 100)}%`;
    $('#insp-blend').value = d.blendMode;
    $('#insp-shade').value = Math.round((d.preserveShade ?? 0.2) * 100);
    $('#val-shade').textContent = `${Math.round((d.preserveShade ?? 0.2) * 100)}%`;
    $('#insp-tint').value = d.tint || '#ffffff';
    $('#insp-exclude-mask').checked = d.respectExcludeMask !== false;
    $('#insp-exclude-overlap').checked = d.excludeOverlap !== false;
    this._updateManualMaskCountUI();

    $$('#insp-target-parts input').forEach((chk) => {
      chk.checked = d.targetParts.includes(chk.value);
    });
  }

  _updateActiveLayerRowInPlace(d) {
    if (!d) return;
    const row = $(`#layer-list .layer-item[data-id="${CSS.escape(d.id)}"]`);
    if (!row) return;
    const titleEl = row.querySelector('.layer-title');
    const subEl = row.querySelector('.layer-sub');
    if (titleEl) titleEl.textContent = d.name;
    if (subEl) subEl.textContent = `${d.blendMode}${d.mirrorX ? ' · 대칭' : ''} · ${Math.round(d.opacity * 100)}%`;
  }

  // ---------------- Baking Pipeline ----------------

  scheduleBake(refreshUv = false) {
    if (this._bakePending) return;
    this._bakePending = true;
    requestAnimationFrame(() => {
      this._bakePending = false;
      this.bakeAllSlots(false);
      if (refreshUv) this.refreshUvInspector();
    });
  }

  bakeAllSlots(withDilation = false) {
    if (!this.tankHeader) return;
    const applyEx = (exMap, rebuildMask) => this.viewport.applyManualExclusionsFast(exMap, rebuildMask);
    for (const slotKey of this.viewport.bakeEngine.slots.keys()) {
      this.viewport.bakeEngine.bakeSlot(
        slotKey,
        this.basePaint,
        this.decals,
        this.decalTextures,
        withDilation,
        applyEx,
        this.uvTouchup.getSlotTouchup(slotKey)
      );
    }
    // Restore active layer's exclusions so 3D 'mask' overlay always highlights the currently selected decal
    this.viewport.applyManualExclusionsFast(this._getActiveManualExclusions(), false);
    // Debounce 2D UV panel refresh if open (skip during active gizmo/surface drags for smooth 60fps)
    if (!$('#uv-drawer').classList.contains('hidden') && !this._isLiveDragging) {
      clearTimeout(this._uvRefreshTimer);
      this._uvRefreshTimer = setTimeout(() => this.refreshUvInspector(), 90);
    }
  }

  refreshUvInspector() {
    if ($('#uv-drawer').classList.contains('hidden')) return;

    if (this.uvViewMode === 'all') {
      for (const [slotKey, entry] of this.uvMiniCanvases.entries()) {
        const meshes = this.viewport.slotMeshMap.get(slotKey) || [];
        const stats = this.uvInspector.renderToCanvas(
          entry.canvas,
          this.viewport.bakeEngine,
          slotKey,
          meshes,
          220
        );
        if (stats) {
          entry.overlapEl.innerHTML = stats.pct > 1.0
            ? `<span style="color:#f3a1a4">겹침 ${stats.pct.toFixed(1)}%</span>`
            : `${stats.pct.toFixed(1)}%`;
        }
      }
      return;
    }

    const slotKey = $('#uv-slot-select').value;
    if (!slotKey) return;
    const meshes = this.viewport.slotMeshMap.get(slotKey) || [];
    const meta = this.viewport.slotMetaMap.get(slotKey);
    const stats = this.uvInspector.render(this.viewport.bakeEngine, slotKey, meshes);
    if (stats && meta) {
      const warn = stats.pct > 1.0
        ? ` · <strong style="color:#f3a1a4">UV 겹침 ${stats.pct.toFixed(1)}%</strong>`
        : ` · UV 겹침 ${stats.pct.toFixed(1)}%`;
      $('#uv-meta-bar').innerHTML = `${meta.width}×${meta.height} (${meta.hasHd ? 'HD+SD 쌍' : 'SD 단독'})${warn}`;
    }
  }

  // ---------------- Undo / Redo ----------------

  _snapshot() {
    return JSON.stringify({
      decals: this.decals,
      activeDecalId: this.activeDecalId,
      basePaint: this.basePaint,
      touchupRev: this.uvTouchup.currentRev,
    });
  }

  _pruneTouchupRevisions() {
    const keep = new Set([0, this.uvTouchup.currentRev]);
    for (const snap of [...this.undoStack, ...this.redoStack]) {
      try {
        const parsed = JSON.parse(snap);
        if (parsed.touchupRev !== undefined) keep.add(parsed.touchupRev);
      } catch (_) {}
    }
    this.uvTouchup.pruneRevisions(keep);
  }

  pushHistory() {
    const snap = this._snapshot();
    if (this.undoStack.length > 0 && this.undoStack[this.undoStack.length - 1] === snap) return;
    this.undoStack.push(snap);
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack = [];
    this._pruneTouchupRevisions();
    this._updateUndoButtons();
  }

  _defaultBasePaint() {
    return {
      respectExcludeMask: true,
      global: {
        enabled: false,
        color: '#eceff4',
        opacity: 0.9,
        detailPreserve: 0.75,
        mode: 'smart',
        targetParts: ['hull', 'turret', 'gun'],
      },
      perPart: {
        hull: { enabled: false, color: '#ffffff', opacity: 0.9, detailPreserve: 0.75, mode: 'smart' },
        turret: { enabled: false, color: '#243b6b', opacity: 0.9, detailPreserve: 0.75, mode: 'smart' },
        gun: { enabled: false, color: '#1e222a', opacity: 0.9, detailPreserve: 0.75, mode: 'smart' },
        chassis: { enabled: false, color: '#2e333c', opacity: 0.9, detailPreserve: 0.75, mode: 'smart' },
      },
      includeTracks: false,
      manualExclusions: {},
    };
  }

  _mergeBasePaint(raw) {
    const def = this._defaultBasePaint();
    if (!raw || typeof raw !== 'object') return def;
    const mergedPerPart = {};
    for (const role of Object.keys(def.perPart)) {
      mergedPerPart[role] = { ...def.perPart[role], ...(raw.perPart?.[role] || {}) };
    }
    return {
      ...def,
      ...raw,
      global: { ...def.global, ...(raw.global || {}) },
      perPart: mergedPerPart,
      manualExclusions: raw.manualExclusions || {},
    };
  }

  _normalizeDecal(raw) {
    return {
      id: 'd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: 'Decal',
      imageUrl: '',
      aspect: 1,
      lockAspect: true,
      anchorPartRole: 'hull',
      position: [0, 1.5, 1.5],
      quaternion: [0, 0, 0, 1],
      roll: 0,
      width: 1.0,
      height: 1.0,
      depth: 2.4,
      angleCutoff: 0.14,
      angleFade: 0.22,
      depthFade: 0.0,
      occlusionTest: true,
      opacity: 1.0,
      blendMode: 'normal',
      tint: '#ffffff',
      preserveShade: 0.2,
      respectExcludeMask: true,
      excludeOverlap: true,
      manualExclusions: {},
      flipX: false,
      flipY: false,
      mirrorX: false,
      mirrorFlipX: true,
      targetParts: ['hull', 'turret', 'gun'],
      visible: true,
      ...(raw || {}),
    };
  }

  async undo() {
    if (this._historyBusy || this.undoStack.length === 0) return;
    const curSnap = this._snapshot();
    const topSnap = this.undoStack[this.undoStack.length - 1];
    // If an uncommitted live edit (e.g. active slider/color) exists, revert to topSnap first
    if (curSnap !== topSnap) {
      this._historyBusy = true;
      try {
        this.redoStack.push(curSnap);
        await this._restoreSnapshot(topSnap);
        this._updateUndoButtons();
      } finally {
        this._historyBusy = false;
      }
      return;
    }
    if (this.undoStack.length <= 1) return;
    this._historyBusy = true;
    try {
      const cur = this.undoStack.pop();
      this.redoStack.push(cur);
      await this._restoreSnapshot(this.undoStack[this.undoStack.length - 1]);
      this._updateUndoButtons();
    } finally {
      this._historyBusy = false;
    }
  }

  async redo() {
    if (this._historyBusy || this.redoStack.length === 0) return;
    this._historyBusy = true;
    try {
      const next = this.redoStack.pop();
      this.undoStack.push(next);
      await this._restoreSnapshot(next);
      this._updateUndoButtons();
    } finally {
      this._historyBusy = false;
    }
  }

  async _restoreSnapshot(snapStr) {
    const s = JSON.parse(snapStr);
    this.decals = Array.isArray(s.decals) ? s.decals.map((d) => this._normalizeDecal(d)) : [];
    this.activeDecalId = s.activeDecalId || null;
    this.basePaint = this._mergeBasePaint(s.basePaint);
    this.uvTouchup.restoreRevision(s.touchupRev ?? 0);
    await Promise.all(this.decals.map((d) => this.ensureDecalTexture(d.imageUrl).catch(() => null)));
    this._syncPaintUIFromState();
    this.selectDecal(this.activeDecalId);
    this.renderLayers();
    this.bakeAllSlots(false);
  }

  _markSavedState() {
    this._savedSnapshot = this.undoStack.length
      ? this.undoStack[this.undoStack.length - 1]
      : this._snapshot();
    this._updateDirtyIndicator();
  }

  _updateDirtyIndicator() {
    const btn = $('#btn-projects');
    if (!btn) return;
    const cur = this.undoStack.length ? this.undoStack[this.undoStack.length - 1] : null;
    const dirty = Boolean(this._savedSnapshot && cur && cur !== this._savedSnapshot);
    btn.classList.toggle('is-dirty', dirty);
    btn.title = dirty
      ? '프로젝트 저장 / 불러오기 (Ctrl+S · 저장되지 않은 변경사항 있음)'
      : '프로젝트 저장 / 불러오기 (Ctrl+S)';
  }

  _updateUndoButtons() {
    $('#btn-undo').disabled = this.undoStack.length <= 1;
    $('#btn-redo').disabled = this.redoStack.length === 0;
    this._updateDirtyIndicator();
  }

  // ---------------- Circular Turret & Gun Dial (tanks.gg style) ----------------

  _applyTankPoseLimits(cfg, turretIdx, gunIdx) {
    const t = (cfg.turrets || [])[turretIdx] || (cfg.turrets || [])[0];
    const g = t ? ((t.guns || [])[gunIdx] || (t.guns || [])[0]) : null;
    const pl = g?.pitchLimits || [-8, 20];
    const yl = g?.yawLimits || [-180, 180];
    this.pose.minPitch = pl[0];
    this.pose.maxPitch = pl[1];
    this.pose.minYaw = yl[0];
    this.pose.maxYaw = yl[1];
    this._renderTurretDialGeometry();
  }

  _pitchToDialRadius(pitch) {
    const rMin = 24;
    const rMax = 62;
    const span = Math.max(1, this.pose.maxPitch - this.pose.minPitch);
    const t = Math.max(0, Math.min(1, (pitch - this.pose.minPitch) / span));
    return rMin + t * (rMax - rMin);
  }

  _dialRadiusToPitch(radius) {
    const rMin = 24;
    const rMax = 62;
    const t = Math.max(0, Math.min(1, (radius - rMin) / (rMax - rMin)));
    let p = this.pose.minPitch + t * (this.pose.maxPitch - this.pose.minPitch);
    // Gentle magnetic snap to 0° horizontal
    if (Math.abs(p) < 1.2) p = 0;
    return Math.round(p * 10) / 10;
  }

  _renderTurretDialGeometry() {
    const zeroR = this._pitchToDialRadius(0);
    $('#dial-ring-zero').setAttribute('r', zeroR.toFixed(1));

    const sector = $('#dial-yaw-sector');
    const isRestricted = (this.pose.maxYaw - this.pose.minYaw) < 355;
    if (isRestricted) {
      const a0 = (this.pose.minYaw - 90) * Math.PI / 180;
      const a1 = (this.pose.maxYaw - 90) * Math.PI / 180;
      const r = 65;
      const x0 = 72 + r * Math.cos(a0);
      const y0 = 72 + r * Math.sin(a0);
      const x1 = 72 + r * Math.cos(a1);
      const y1 = 72 + r * Math.sin(a1);
      const largeArc = (this.pose.maxYaw - this.pose.minYaw) > 180 ? 1 : 0;
      sector.setAttribute('d', `M 72 72 L ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} Z`);
      sector.classList.remove('hidden');
    } else {
      sector.classList.add('hidden');
    }
  }

  _setPose(yawDeg, pitchDeg) {
    let yaw = yawDeg;
    if ((this.pose.maxYaw - this.pose.minYaw) < 355) {
      yaw = Math.max(this.pose.minYaw, Math.min(this.pose.maxYaw, yaw));
    } else {
      while (yaw > 180) yaw -= 360;
      while (yaw < -180) yaw += 360;
    }
    if (Math.abs(yaw) < 1.5) yaw = 0;
    const pitch = Math.max(this.pose.minPitch, Math.min(this.pose.maxPitch, pitchDeg));

    this.pose.yaw = Math.round(yaw * 10) / 10;
    this.pose.pitch = Math.round(pitch * 10) / 10;
    this.viewport.setTurretTransform(this.pose.yaw, this.pose.pitch);
    this._renderTurretDialState();
  }

  _renderTurretDialState() {
    const { yaw, pitch } = this.pose;
    const r = this._pitchToDialRadius(pitch);
    const handleY = 72 - r;

    $('#dial-aim-group').setAttribute('transform', `rotate(${yaw.toFixed(1)} 72 72)`);
    $('#dial-handle').setAttribute('cy', handleY.toFixed(1));
    $('#dial-aim-line').setAttribute('y2', handleY.toFixed(1));

    const pitchTxt = pitch > 0.05
      ? `▲ ${pitch.toFixed(1)}`
      : (pitch < -0.05 ? `▼ ${Math.abs(pitch).toFixed(1)}` : '0.0°');
    const yawTxt = yaw > 0.05
      ? `${yaw.toFixed(1)} ▸`
      : (yaw < -0.05 ? `◂ ${Math.abs(yaw).toFixed(1)}` : '0.0°');

    $('#dial-pitch-text').textContent = pitchTxt;
    $('#dial-yaw-text').textContent = yawTxt;
    $('#turret-dial').classList.toggle('posed', Math.abs(yaw) > 0.1 || Math.abs(pitch) > 0.1);
  }

  _resetPoseIfRotated() {
    if (Math.abs(this.pose.yaw) > 0.1 || Math.abs(this.pose.pitch) > 0.1) {
      this._resetPoseSliders();
    }
  }

  _resetPoseSliders() {
    this._setPose(0, 0);
  }

  // ---------------- Tank Browser Modal ----------------

  async openTankBrowser() {
    this.openModal('modal-tanks');
    await this.ensureTankCatalog();
    this.renderFilteredTanks();
    $('#tank-search').focus();
  }

  async ensureTankCatalog(force = false) {
    const includeSpecial = Boolean($('#tank-include-special')?.checked);
    if (!force && this.tankCatalog && this.tankCatalogIncludeSpecial === includeSpecial) {
      return;
    }
    this.tankCatalog = await this.provider.listTanks(includeSpecial);
    this.tankCatalogIncludeSpecial = includeSpecial;
  }

  renderFilteredTanks() {
    const catalog = this.tankCatalog || [];
    const q = ($('#tank-search').value || '').trim().toLowerCase();
    const { tiers, vclasses, nations, sources, roles } = this.tankFilters;

    const filtered = catalog.filter((t) => {
      if (tiers.size > 0 && !tiers.has(String(t.tier))) return false;
      if (vclasses.size > 0 && !vclasses.has(t.vclass)) return false;
      if (nations.size > 0 && !nations.has(t.nation)) return false;
      if (sources.size > 0 && !sources.has(t.source)) return false;
      if (roles.size > 0 && !roles.has(t.role)) return false;
      if (q && !t.name.toLowerCase().includes(q) && !t.vehicleId.toLowerCase().includes(q)) return false;
      return true;
    });

    this._updateFilterBadges();
    $('#tank-total-badge').textContent = `${filtered.length}대`;
    const list = $('#tank-list');
    list.innerHTML = '';

    const items = filtered.slice(0, this._tankPageLimit);
    if (items.length === 0) {
      list.innerHTML = '<div class="empty-hint" style="grid-column:1/-1">조건에 맞는 전차가 없습니다.</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const t of items) {
      const nInfo = NATION_MAP[t.nation];
      const cInfo = CLASS_MAP[t.vclass];
      const sInfo = SOURCE_MAP[t.source];
      const showSrcBadge = t.source && t.source !== 'standard' && sInfo;
      const row = document.createElement('div');
      row.className = 'tank-row';
      row.innerHTML = `
        <div class="tank-row-main">
          ${nInfo ? nInfo.flag : ''}
          <span class="tier-badge">${ROMAN_TIERS[t.tier] || t.tier}</span>
          <div class="tank-row-text">
            <span class="tank-row-name">${this._esc(t.name)}</span>
            <span class="tank-row-id">${this._esc(t.vehicleId)}</span>
          </div>
        </div>
        <div class="tank-row-right">
          ${showSrcBadge ? `<span title="${sInfo.label}">${sInfo.svg}</span>` : ''}
          ${cInfo ? `<span title="${cInfo.ko}">${cInfo.svg}</span>` : ''}
        </div>
      `;
      row.addEventListener('click', () => {
        this.closeModal('modal-tanks');
        this.loadTank(t.key);
      });
      frag.appendChild(row);
    }
    if (filtered.length > this._tankPageLimit) {
      const remain = filtered.length - this._tankPageLimit;
      const moreBtn = document.createElement('button');
      moreBtn.className = 'tank-load-more';
      moreBtn.textContent = `더 보기 (남은 ${remain}대)`;
      moreBtn.addEventListener('click', () => {
        this._tankPageLimit += 240;
        this.renderFilteredTanks();
      });
      frag.appendChild(moreBtn);
    }
    list.appendChild(frag);
  }

  // ---------------- Export Pipeline ----------------

  openExportModal() {
    if (!this.tankHeader) {
      this.toast('먼저 전차를 로드하세요.', 'err');
      return;
    }
    const list = $('#export-slot-list');
    list.innerHTML = '';
    $('#export-result').classList.add('hidden');

    for (const meta of Object.values(this.tankHeader.textureSlots)) {
      const checked = !meta.isSharedTrack;
      const spec = meta.hasHd
        ? `HD ${meta.hdInfo.width}×${meta.hdInfo.height} ${meta.hdInfo.fourcc} + SD ${meta.sdInfo.width}×${meta.sdInfo.height} (${meta.sdInfo.mip_count} mips)`
        : `${meta.width}×${meta.height} ${meta.sdInfo?.fourcc || 'DXT1'}`;
      const warn = meta.isSharedTrack ? '<span class="warn-tag">공용 궤도 주의</span>' : '';
      const row = document.createElement('div');
      row.className = 'export-slot-row';
      row.innerHTML = `
        <label>
          <input type="checkbox" value="${meta.slotKey}" ${checked ? 'checked' : ''} />
          <span>${this._esc(meta.label)}</span>${warn}
        </label>
        <span class="slot-spec">${spec}</span>
      `;
      list.appendChild(row);
    }
    this.openModal('modal-export');
  }

  async runExport() {
    const selectedKeys = $$('#export-slot-list input:checked').map((i) => i.value);
    if (selectedKeys.length === 0) {
      this.toast('최소 1개 이상의 텍스처 슬롯을 선택하세요.', 'err');
      return;
    }

    const mode = $('input[name="export-mode"]:checked').value;
    const btn = $('#btn-run-export');
    btn.disabled = true;
    btn.textContent = '내보내는 중...';

    try {
      // Request File System Access readwrite permission immediately within the user click gesture!
      await this.provider.ensureWritePermission(mode);

      const useDilation = $('#export-dilation').checked;
      const applyEx = (exMap, rebuildMask) => this.viewport.applyManualExclusionsFast(exMap, rebuildMask);
      // Re-bake all selected slots with optional UV seam dilation at full native resolution!
      for (const sk of selectedKeys) {
        this.viewport.bakeEngine.bakeSlot(
          sk,
          this.basePaint,
          this.decals,
          this.decalTextures,
          useDilation,
          applyEx,
          this.uvTouchup.getSlotTouchup(sk)
        );
      }
      this.viewport.applyManualExclusionsFast(this._getActiveManualExclusions(), false);

      const slotBlobs = [];
      const slotsMeta = [];
      for (const sk of selectedKeys) {
        const meta = this.tankHeader.textureSlots[sk];
        const rawRgba = this.viewport.bakeEngine.readSlotRawRgba(sk);
        const blob = await this.viewport.bakeEngine.readSlotAsPngBlob(sk);
        if (!blob && !rawRgba) continue;
        slotsMeta.push({
          slotKey: sk,
          sdPath: meta.sdPath,
          hdPath: meta.hdPath,
          aoPath: meta.aoMap || '',
          gmmPath: meta.gmmMap || '',
        });
        slotBlobs.push({ slotKey: sk, blob, rawRgba, meta });
      }

      const payload = {
        tankKey: this.currentTankKey,
        vehicleId: this.tankHeader.config.vehicleId,
        skinName: $('#export-skin-name').value.trim() || `${this.tankHeader.config.vehicleId}_skin`,
        mode,
        includePngBackup: $('#export-png-backup').checked,
        hideInGameCamo: Boolean($('#export-hide-camo')?.checked),
        slots: slotsMeta,
      };

      const data = await this.provider.exportSkin(payload, slotBlobs, (msg) => {
        btn.textContent = msg;
      });

      let autoSavedName = '';
      if ($('#export-autosave')?.checked) {
        try {
          const targetName = this._currentProjectName || payload.skinName || `${this.tankHeader.config.name} 스킨`;
          await this.saveCurrentProject(targetName, true);
          autoSavedName = targetName;
        } catch (saveErr) {
          console.warn('Auto-save on export failed:', saveErr);
        }
      }

      const resBox = $('#export-result');
      const fileLines = data.files.map((f) => `<div>• <code>${this._esc(f.path)}</code> (${f.sizeKB} KB)</div>`).join('');
      const autoSaveNote = autoSavedName
        ? `<div style="margin-top:4px;color:var(--ok)">• 프로젝트 자동 저장됨: <strong>${this._esc(autoSavedName)}</strong></div>`
        : '';
      const canOpenFolder = this.provider.mode === 'server' && data.openFolder;
      const dlAttr = data.downloadName ? `download="${this._esc(data.downloadName)}"` : '';
      resBox.innerHTML = `
        <div><strong>${this._esc(data.message)}</strong></div>
        <div style="margin-top:4px;color:var(--text-2)">${fileLines}${autoSaveNote}</div>
        <div class="export-result-actions">
          ${canOpenFolder ? '<button id="btn-open-export-dir" class="btn-xs">탐색기에서 폴더 열기</button>' : ''}
          ${data.downloadUrl ? `<a href="${data.downloadUrl}" ${dlAttr} class="btn-xs" style="text-decoration:none;display:inline-flex;align-items:center">파일 다운로드</a>` : ''}
        </div>
      `;
      resBox.classList.remove('hidden');
      if (canOpenFolder) {
        $('#btn-open-export-dir').addEventListener('click', () => {
          this.provider.openExportFolder(data.openFolder);
        });
      }

      this.toast(autoSavedName ? `${data.message} (프로젝트 자동 저장됨)` : data.message, 'ok');
    } catch (err) {
      console.error(err);
      this.toast(`Export 오류: ${err.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '내보내기 실행';
    }
  }

  // ---------------- Projects Save / Load ----------------

  async openProjectsModal() {
    const inp = $('#proj-save-name');
    if (inp && !inp.value.trim() && this.tankHeader) {
      inp.value = this._currentProjectName || `${this.tankHeader.config.name} 스킨`;
    }
    this.openModal('modal-projects');
    await this.refreshProjectList();
    if (inp) {
      inp.focus();
      inp.select();
    }
  }

  async refreshProjectList() {
    const items = await this.provider.listProjects();
    const list = $('#project-list');
    if (items.length === 0) {
      list.innerHTML = '<div class="empty-hint">저장된 프로젝트가 없습니다.</div>';
      return;
    }
    list.innerHTML = '';
    for (const p of items) {
      const row = document.createElement('div');
      row.className = 'proj-item';
      row.innerHTML = `
        <div>
          <strong>${this._esc(p.name)}</strong>
          <div class="proj-meta">${this._esc(p.tankName)} · 데칼 ${Number(p.decalCount) || 0}개 · ${this._esc(p.updatedAt)}</div>
        </div>
        <div class="proj-btns">
          <button class="btn-xs" data-act="load">열기</button>
          <button class="btn-xs btn-danger-ghost" data-act="del">삭제</button>
        </div>
      `;
      row.querySelector('[data-act="load"]').addEventListener('click', () => this.loadProject(p.id));
      row.querySelector('[data-act="del"]').addEventListener('click', async () => {
        await this.provider.deleteProject(p.id);
        await this.refreshProjectList();
      });
      list.appendChild(row);
    }
  }

  async saveCurrentProject(overrideName = '', silent = false) {
    if (!this.tankHeader) return;
    const inp = $('#proj-save-name');
    const name = (overrideName || inp?.value || '').trim() || `${this.tankHeader.config.name} 스킨`;
    const body = {
      name,
      tankKey: this.currentTankKey,
      tankName: this.tankHeader.config.name,
      assembly: this.selectedAssembly,
      basePaint: this.basePaint,
      decals: this.decals,
      manualExclusions: this.viewport.getManualExclusions(),
      uvTouchups: this.uvTouchup.exportToDataUrls(),
    };
    await this.provider.saveProject(body);
    this._currentProjectName = name;
    if (inp) inp.value = name;
    this._markSavedState();
    if (!silent) {
      this.toast(`프로젝트 "${name}" 저장 완료`, 'ok');
      await this.refreshProjectList();
    }
  }

  async loadProject(projectId) {
    try {
      const data = await this.provider.loadProject(projectId);
      if (!data || !data.tankKey) {
        throw new Error('유효하지 않은 프로젝트 파일입니다.');
      }
      this.closeModal('modal-projects');
      const a = data.assembly || { chassisIdx: 0, turretIdx: 0, gunIdx: 0 };
      this.basePaint = this._mergeBasePaint(data.basePaint);
      const legacyEx = data.manualExclusions && Object.keys(data.manualExclusions).length > 0 ? data.manualExclusions : null;
      if (legacyEx && Object.keys(this.basePaint.manualExclusions || {}).length === 0) {
        this.basePaint.manualExclusions = legacyEx;
      }
      this.decals = Array.isArray(data.decals)
        ? data.decals.map((d) => {
            const norm = this._normalizeDecal(d);
            if (legacyEx && (!d || d.manualExclusions === undefined)) {
              norm.manualExclusions = JSON.parse(JSON.stringify(legacyEx));
            }
            return norm;
          })
        : [];
      this.activeDecalId = this.decals.length ? this.decals[this.decals.length - 1].id : null;
      await Promise.all(this.decals.map((d) => this.ensureDecalTexture(d.imageUrl).catch(() => null)));
      this._syncPaintUIFromState();
      await this.loadTank(data.tankKey, a.chassisIdx || 0, a.turretIdx || 0, a.gunIdx || 0, true);
      await this.uvTouchup.importFromDataUrls(data.uvTouchups || null);
      this._syncActiveExclusionsToViewport();
      this.bakeAllSlots(false);
      this.undoStack = [];
      this.redoStack = [];
      this._currentProjectName = data.name || '';
      const inp = $('#proj-save-name');
      if (inp) inp.value = this._currentProjectName;
      this.pushHistory();
      this._markSavedState();
    } catch (err) {
      console.error(err);
      this.toast(`프로젝트 불러오기 실패: ${err.message}`, 'err');
    }
  }

  // ---------------- Base Paint UI Sync ----------------

  _syncPaintUIFromState() {
    const g = this.basePaint.global;
    $('#paint-exclude-mask').checked = this.basePaint.respectExcludeMask !== false;
    $('#paint-global-enable').checked = Boolean(g.enabled);
    $('#paint-global-color').value = g.color;
    $('#paint-global-hex').value = g.color;
    $('#paint-global-opacity').value = Math.round(g.opacity * 100);
    $('#val-paint-opacity').textContent = `${Math.round(g.opacity * 100)}%`;
    $('#paint-global-detail').value = Math.round(g.detailPreserve * 100);
    $('#val-paint-detail').textContent = `${Math.round(g.detailPreserve * 100)}%`;
    $('#paint-global-mode').value = g.mode;
    $$('#paint-parts-checks input').forEach((c) => {
      c.checked = (g.targetParts || []).includes(c.value);
    });
    $$('#per-part-paint .per-part-row').forEach((row) => {
      const role = row.dataset.role;
      const pp = this.basePaint.perPart[role];
      if (!pp) return;
      row.querySelector('.pp-en').checked = Boolean(pp.enabled);
      row.querySelector('.pp-col').value = pp.color;
    });
  }

  // ---------------- UI Bindings ----------------

  _bindUI() {
    // Tabs
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.tab-btn').forEach((b) => b.classList.remove('active'));
        $$('.tab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        $(`#tab-${btn.dataset.tab}`).classList.add('active');
      });
    });

    // Topbar controls
    $('#btn-open-tanks').addEventListener('click', () => this.openTankBrowser());
    $('#sel-turret').addEventListener('change', () => {
      this.loadTank(
        this.currentTankKey,
        this.selectedAssembly.chassisIdx || 0,
        Number($('#sel-turret').value),
        0,
        true
      );
    });
    $('#sel-gun').addEventListener('change', () => {
      this.loadTank(
        this.currentTankKey,
        this.selectedAssembly.chassisIdx || 0,
        Number($('#sel-turret').value || 0),
        Number($('#sel-gun').value),
        true
      );
    });

    $$('#mode-seg .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._setMode(btn.dataset.mode));
    });
    $('#btn-undo').addEventListener('click', () => this.undo());
    $('#btn-redo').addEventListener('click', () => this.redo());

    $('#btn-toggle-box').addEventListener('click', (e) => {
      const active = e.currentTarget.classList.toggle('active');
      this.viewport.setShowProjectorBox(active);
    });
    $('#btn-toggle-overlap').addEventListener('click', (e) => {
      const active = e.currentTarget.classList.toggle('active');
      this.viewport.setShowOverlap3D(active);
    });
    $('#btn-toggle-uvpanel').addEventListener('click', (e) => {
      const active = e.currentTarget.classList.toggle('active');
      $('#uv-drawer').classList.toggle('hidden', !active);
      if (active) this.refreshUvInspector();
    });
    $('#btn-close-uv').addEventListener('click', () => {
      $('#uv-drawer').classList.add('hidden');
      $('#btn-toggle-uvpanel').classList.remove('active');
    });
    $('#uv-slot-select').addEventListener('change', (e) => {
      this.uvTouchup.setActiveSlot(e.target.value || null);
      this.refreshUvInspector();
    });
    $$('#uv-mode-seg .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._setUvViewMode(btn.dataset.uvmode));
    });
    $$('#uv-tool-seg .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._setUvTool(btn.dataset.uvtool));
    });
    $('#uv-brush-color').addEventListener('input', (e) => this.uvTouchup.setColor(e.target.value));
    $('#uv-brush-size').addEventListener('input', (e) => {
      this.uvTouchup.setSize(parseFloat(e.target.value));
      $('#val-uv-size').textContent = e.target.value;
    });
    $('#uv-brush-hard').addEventListener('input', (e) => this.uvTouchup.setHardness(parseFloat(e.target.value) / 100));
    $('#uv-brush-op').addEventListener('input', (e) => this.uvTouchup.setOpacity(parseFloat(e.target.value) / 100));
    $('#btn-uv-zoom-reset').addEventListener('click', () => this.uvTouchup.resetView());
    $('#btn-uv-clear-touchup').addEventListener('click', () => {
      const sk = $('#uv-slot-select').value;
      if (!sk) return;
      if (this.uvTouchup.clearSlot(sk)) {
        this._bakeSingleSlotLive(sk);
        this.pushHistory();
        this.toast('이 슬롯의 2D 터치업을 초기화했습니다.');
      }
    });
    $('#uv-chk-wire').addEventListener('change', (e) => {
      this.uvInspector.showWireframe = e.target.checked;
      this.refreshUvInspector();
    });
    $('#uv-chk-overlap').addEventListener('change', (e) => {
      this.uvInspector.showOverlap = e.target.checked;
      this.refreshUvInspector();
    });

    $('#btn-projects').addEventListener('click', () => this.openProjectsModal());
    $('#btn-settings').addEventListener('click', () => this.openModal('modal-settings'));
    $('#btn-export').addEventListener('click', () => this.openExportModal());

    // Upload & dropzone
    $('#btn-upload-png').addEventListener('click', () => $('#file-png-input').click());
    $('#file-png-input').addEventListener('change', async (e) => {
      if (e.target.files.length > 0) {
        const items = await this.uploadImageFiles(e.target.files);
        if (items.length === 1) this.startPlaceMode(items[0].url);
        e.target.value = '';
      }
    });
    const dz = $('#dropzone-lib');
    dz.addEventListener('click', () => $('#file-png-input').click());
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', async (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      const items = await this.uploadImageFiles(e.dataTransfer.files);
      if (items.length === 1) this.startPlaceMode(items[0].url);
    });
    $('#btn-cancel-place').addEventListener('click', () => this.cancelPlaceMode());
    $('#btn-clear-layers').addEventListener('click', () => {
      if (!this.decals.length) return;
      this.decals = [];
      this.selectDecal(null);
      this.pushHistory();
      this.bakeAllSlots(false);
    });

    // Camera & lighting presets
    $$('.cam-btn').forEach((b) => b.addEventListener('click', () => this.viewport.setCameraPreset(b.dataset.cam)));
    $$('.light-btn').forEach((b) => {
      b.addEventListener('click', () => {
        $$('.light-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        this.viewport.setLightingMode(b.dataset.light);
      });
    });

    // Circular tanks.gg-style Turret & Gun Dial interactions
    const dial = $('#turret-dial');
    const dialSvg = $('#turret-dial-svg');
    let dialDragging = false;

    const updateFromDialEvent = (e) => {
      const rect = dialSvg.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      // Scale pixel delta into SVG 144x144 coordinates
      const scale = 144 / Math.max(1, rect.width);
      const dx = (e.clientX - cx) * scale;
      const dy = (e.clientY - cy) * scale;
      const radius = Math.hypot(dx, dy);
      // Clicking very center resets to 0°
      if (radius < 10) {
        this._setPose(0, 0);
        return;
      }
      // 12 o'clock (dx=0, dy<0) = 0°, 3 o'clock (dx>0, dy=0) = +90°
      const yawDeg = Math.atan2(dx, -dy) * 180 / Math.PI;
      const pitchDeg = this._dialRadiusToPitch(radius);
      this._setPose(yawDeg, pitchDeg);
    };

    dial.addEventListener('pointerdown', (e) => {
      if (e.button === 2) {
        e.preventDefault();
        this._resetPoseSliders();
        return;
      }
      if (e.button !== 0) return;
      dialDragging = true;
      dial.setPointerCapture(e.pointerId);
      updateFromDialEvent(e);
    });
    dial.addEventListener('pointermove', (e) => {
      if (!dialDragging) return;
      updateFromDialEvent(e);
    });
    const endDialDrag = (e) => {
      if (!dialDragging) return;
      dialDragging = false;
      if (e && e.pointerId !== undefined) {
        try { dial.releasePointerCapture(e.pointerId); } catch (_) {}
      }
    };
    dial.addEventListener('pointerup', endDialDrag);
    dial.addEventListener('pointercancel', endDialDrag);
    window.addEventListener('blur', () => endDialDrag());
    dial.addEventListener('dblclick', () => this._resetPoseSliders());
    dial.addEventListener('contextmenu', (e) => e.preventDefault());
    dial.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = e.deltaY < 0 ? 1.5 : -1.5;
      this._setPose(this.pose.yaw, this.pose.pitch + step);
    }, { passive: false });

    $('#btn-reset-pose').addEventListener('click', () => this._resetPoseSliders());
    $('#chk-turret-inv').addEventListener('change', (e) => {
      this.viewport.setTurretInverseProjection(e.target.checked);
      this.toast(e.target.checked ? '포탑 회전 중 좌표 역변환 투영 ON' : '포탑 회전 중 좌표 역변환 투영 OFF');
    });

    $$('.vis-chk').forEach((chk) => {
      chk.addEventListener('change', () => this.viewport.setPartVisibility(chk.dataset.role, chk.checked));
    });

    // Inspector bindings (use lightweight layer row update on high-frequency slider input)
    const bindInsp = (id, evt, fn, commit = false) => {
      $(id).addEventListener(evt, (e) => {
        const d = this.getActiveDecal();
        if (!d) return;
        fn(d, e.target);
        this.viewport.setActiveDecal(d);
        if (evt === 'input') {
          this._updateActiveLayerRowInPlace(d);
        } else {
          this.renderLayers();
        }
        this.scheduleBake();
        if (commit) this.pushHistory();
      });
    };

    // Rename only updates metadata & layer label (no unnecessary GPU re-bake!)
    $('#insp-name').addEventListener('input', (e) => {
      const d = this.getActiveDecal();
      if (!d) return;
      d.name = e.target.value;
      this._updateActiveLayerRowInPlace(d);
    });
    $('#insp-name').addEventListener('change', () => this.pushHistory());

    $('#insp-lock-aspect').addEventListener('change', (e) => {
      const d = this.getActiveDecal();
      if (!d) return;
      d.lockAspect = e.target.checked;
      if (d.lockAspect) {
        d.aspect = d.width / Math.max(0.01, d.height);
      }
      this.pushHistory();
    });

    $('#insp-width').addEventListener('input', (e) => {
      const d = this.getActiveDecal();
      if (!d) return;
      let w = parseFloat(e.target.value);
      if (d.lockAspect && d.aspect) {
        let h = w / d.aspect;
        if (h < 0.08) { h = 0.08; w = h * d.aspect; }
        else if (h > 6.0) { h = 6.0; w = h * d.aspect; }
        d.width = Number(w.toFixed(3));
        d.height = Number(h.toFixed(3));
        $('#insp-width').value = d.width;
        $('#insp-height').value = d.height;
        $('#val-height').textContent = `${d.height.toFixed(2)} m`;
      } else {
        d.width = w;
      }
      $('#val-width').textContent = `${d.width.toFixed(2)} m`;
      this.viewport.setActiveDecal(d);
      this.scheduleBake();
    });
    $('#insp-width').addEventListener('change', () => this.pushHistory());

    $('#insp-height').addEventListener('input', (e) => {
      const d = this.getActiveDecal();
      if (!d) return;
      let h = parseFloat(e.target.value);
      if (d.lockAspect && d.aspect) {
        let w = h * d.aspect;
        if (w < 0.08) { w = 0.08; h = w / d.aspect; }
        else if (w > 6.0) { w = 6.0; h = w / d.aspect; }
        d.width = Number(w.toFixed(3));
        d.height = Number(h.toFixed(3));
        $('#insp-width').value = d.width;
        $('#insp-height').value = d.height;
        $('#val-width').textContent = `${d.width.toFixed(2)} m`;
      } else {
        d.height = h;
      }
      $('#val-height').textContent = `${d.height.toFixed(2)} m`;
      this.viewport.setActiveDecal(d);
      this.scheduleBake();
    });
    $('#insp-height').addEventListener('change', () => this.pushHistory());

    $('#insp-roll').addEventListener('input', (e) => {
      const d = this.getActiveDecal();
      if (!d) return;
      const newRoll = parseFloat(e.target.value);
      const delta = newRoll - (d.roll || 0);
      d.roll = newRoll;
      $('#val-roll').textContent = `${Math.round(newRoll)}°`;
      this.viewport.rotateDecalLocalZ(d, delta);
      this.scheduleBake();
    });
    $('#insp-roll').addEventListener('change', () => this.pushHistory());

    $$('.quick-rot button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = this.getActiveDecal();
        if (!d) return;
        const delta = parseFloat(btn.dataset.rot);
        d.roll = ((((d.roll || 0) + delta + 180) % 360) + 360) % 360 - 180;
        $('#insp-roll').value = d.roll;
        $('#val-roll').textContent = `${Math.round(d.roll)}°`;
        this.viewport.rotateDecalLocalZ(d, delta);
        this.pushHistory();
        this.scheduleBake();
      });
    });

    bindInsp('#insp-flipx', 'change', (d, el) => { d.flipX = el.checked; }, true);
    bindInsp('#insp-flipy', 'change', (d, el) => { d.flipY = el.checked; }, true);
    bindInsp('#insp-mirrorx', 'change', (d, el) => { d.mirrorX = el.checked; }, true);
    bindInsp('#insp-mirrorflip', 'change', (d, el) => { d.mirrorFlipX = el.checked; }, true);

    bindInsp('#insp-occlusion', 'change', (d, el) => { d.occlusionTest = el.checked; }, true);
    bindInsp('#insp-depth', 'input', (d, el) => { d.depth = parseFloat(el.value); $('#val-depth').textContent = `${d.depth.toFixed(2)} m`; });
    $('#insp-depth').addEventListener('change', () => this.pushHistory());
    bindInsp('#insp-depth-fade', 'input', (d, el) => { d.depthFade = parseFloat(el.value); $('#val-depth-fade').textContent = d.depthFade.toFixed(2); });
    $('#insp-depth-fade').addEventListener('change', () => this.pushHistory());
    bindInsp('#insp-cutoff', 'input', (d, el) => { d.angleCutoff = parseFloat(el.value); $('#val-cutoff').textContent = d.angleCutoff.toFixed(2); });
    $('#insp-cutoff').addEventListener('change', () => this.pushHistory());
    bindInsp('#insp-fade', 'input', (d, el) => { d.angleFade = parseFloat(el.value); $('#val-fade').textContent = d.angleFade.toFixed(2); });
    $('#insp-fade').addEventListener('change', () => this.pushHistory());
    bindInsp('#insp-opacity', 'input', (d, el) => { d.opacity = parseFloat(el.value) / 100; $('#val-opacity').textContent = `${el.value}%`; });
    $('#insp-opacity').addEventListener('change', () => this.pushHistory());
    bindInsp('#insp-blend', 'change', (d, el) => { d.blendMode = el.value; }, true);
    bindInsp('#insp-shade', 'input', (d, el) => { d.preserveShade = parseFloat(el.value) / 100; $('#val-shade').textContent = `${el.value}%`; });
    $('#insp-shade').addEventListener('change', () => this.pushHistory());
    bindInsp('#insp-tint', 'input', (d, el) => { d.tint = el.value; });
    $('#insp-tint').addEventListener('change', () => this.pushHistory());

    // Projection alignment mode & snap buttons
    $$('#align-mode-seg .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#align-mode-seg .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.viewport.setAlignMode(btn.dataset.align);
      });
    });
    $$('.align-snap-row [data-snap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = this.getActiveDecal();
        if (!d) return;
        this._resetPoseIfRotated();
        this.viewport.alignDecalOrientation(d, btn.dataset.snap);
        this._syncInspectorFromActive();
        this.pushHistory();
        this.scheduleBake();
      });
    });

    bindInsp('#insp-exclude-mask', 'change', (d, el) => { d.respectExcludeMask = el.checked; }, true);
    bindInsp('#insp-exclude-overlap', 'change', (d, el) => { d.excludeOverlap = el.checked; }, true);

    const resetManual = () => {
      const active = this.getActiveDecal();
      if (active) {
        active.manualExclusions = {};
      } else {
        this.basePaint.manualExclusions = {};
      }
      this._syncActiveExclusionsToViewport();
      this.pushHistory();
      this.bakeAllSlots(false);
      this.toast(active ? `[${active.name}] 수동 제외를 초기화했습니다.` : '수동 제외한 부속품을 모두 복구했습니다.');
    };
    $('#btn-pick-mask-mode').addEventListener('click', () => this._setMode('mask'));
    $('#btn-clear-manual-mask').addEventListener('click', resetManual);
    $('#btn-reset-manual-mask').addEventListener('click', resetManual);
    $('#btn-exit-mask').addEventListener('click', () => this._setMode('surface'));

    $$('#insp-target-parts input').forEach((chk) => {
      chk.addEventListener('change', () => {
        const d = this.getActiveDecal();
        if (!d) return;
        d.targetParts = $$('#insp-target-parts input:checked').map((x) => x.value);
        this.viewport.refreshProjectorHelpers();
        this.pushHistory();
        this.scheduleBake();
      });
    });

    $('#btn-dup-decal').addEventListener('click', () => {
      const d = this.getActiveDecal();
      if (!d) return;
      const clone = JSON.parse(JSON.stringify(d));
      clone.id = 'd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
      clone.name = d.name + ' (복사)';
      clone.position[2] += 0.25;
      this.decals.push(clone);
      this.selectDecal(clone.id);
      this.pushHistory();
      this.bakeAllSlots(false);
    });

    $('#btn-del-decal').addEventListener('click', () => this._deleteActiveDecal());

    // Base Paint controls
    const updateGlobalPaint = (commit = false) => {
      this.basePaint.respectExcludeMask = $('#paint-exclude-mask').checked;
      const g = this.basePaint.global;
      g.enabled = $('#paint-global-enable').checked;
      g.color = $('#paint-global-color').value;
      $('#paint-global-hex').value = g.color;
      g.opacity = parseFloat($('#paint-global-opacity').value) / 100;
      $('#val-paint-opacity').textContent = `${$('#paint-global-opacity').value}%`;
      g.detailPreserve = parseFloat($('#paint-global-detail').value) / 100;
      $('#val-paint-detail').textContent = `${$('#paint-global-detail').value}%`;
      g.mode = $('#paint-global-mode').value;
      g.targetParts = $$('#paint-parts-checks input:checked').map((x) => x.value);
      // Keep per-part opacity/detail/mode in sync with global sliders
      for (const pp of Object.values(this.basePaint.perPart)) {
        pp.opacity = g.opacity;
        pp.detailPreserve = g.detailPreserve;
        pp.mode = g.mode;
      }
      this.scheduleBake();
      if (commit) this.pushHistory();
    };
    $('#paint-exclude-mask').addEventListener('change', () => updateGlobalPaint(true));
    $('#paint-global-enable').addEventListener('change', () => updateGlobalPaint(true));
    $('#paint-global-color').addEventListener('input', () => updateGlobalPaint(false));
    $('#paint-global-color').addEventListener('change', () => updateGlobalPaint(true));
    $('#paint-global-hex').addEventListener('change', (e) => {
      if (/^#[0-9a-fA-F]{6}$/.test(e.target.value.trim())) {
        $('#paint-global-color').value = e.target.value.trim();
        $('#paint-global-enable').checked = true;
        updateGlobalPaint(true);
      }
    });
    $('#paint-global-opacity').addEventListener('input', () => updateGlobalPaint(false));
    $('#paint-global-opacity').addEventListener('change', () => updateGlobalPaint(true));
    $('#paint-global-detail').addEventListener('input', () => updateGlobalPaint(false));
    $('#paint-global-detail').addEventListener('change', () => updateGlobalPaint(true));
    $('#paint-global-mode').addEventListener('change', () => updateGlobalPaint(true));
    $$('#paint-parts-checks input').forEach((c) => c.addEventListener('change', () => updateGlobalPaint(true)));

    $$('#paint-swatches .swatch').forEach((sw) => {
      sw.addEventListener('click', () => {
        $('#paint-global-color').value = sw.dataset.color;
        $('#paint-global-enable').checked = true;
        updateGlobalPaint(true);
      });
    });

    $$('#per-part-paint .per-part-row').forEach((row) => {
      const role = row.dataset.role;
      const syncPP = (commit) => {
        this.basePaint.perPart[role].enabled = row.querySelector('.pp-en').checked;
        this.basePaint.perPart[role].color = row.querySelector('.pp-col').value;
        this.basePaint.perPart[role].opacity = this.basePaint.global.opacity;
        this.basePaint.perPart[role].detailPreserve = this.basePaint.global.detailPreserve;
        this.basePaint.perPart[role].mode = this.basePaint.global.mode;
        this.scheduleBake();
        if (commit) this.pushHistory();
      };
      row.querySelector('.pp-en').addEventListener('change', () => syncPP(true));
      row.querySelector('.pp-col').addEventListener('input', () => {
        row.querySelector('.pp-en').checked = true;
        syncPP(false);
      });
      row.querySelector('.pp-col').addEventListener('change', () => syncPP(true));
    });

    // Modals close buttons
    $$('[data-close]').forEach((b) => b.addEventListener('click', () => this.closeModal(b.dataset.close)));
    $$('.modal').forEach((m) => {
      m.addEventListener('click', (e) => {
        if (e.target === m) m.classList.add('hidden');
      });
    });

    // Tank Browser filters (instant 0ms client filtering)
    $('#tank-search').addEventListener('input', () => {
      this._tankPageLimit = 240;
      this.renderFilteredTanks();
    });
    $('#tank-include-special').addEventListener('change', async () => {
      this._tankPageLimit = 240;
      await this.ensureTankCatalog(true);
      this.renderFilteredTanks();
    });
    $$('#tf-tiers .tf-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._toggleTankFilter('tiers', btn.dataset.tier, btn));
    });
    $$('.tf-group-head[data-clear-group]').forEach((head) => {
      head.addEventListener('click', () => this._clearTankFilters(head.dataset.clearGroup));
    });
    $('#btn-reset-tank-filters').addEventListener('click', () => this._clearTankFilters('all'));
    $$('#tank-quick-chips .chip-btn').forEach((c) => {
      c.addEventListener('click', () => {
        this._clearTankFilters('all');
        $('#tank-search').value = c.dataset.q;
        this.renderFilteredTanks();
      });
    });

    // Export modal radios & button
    $$('#export-modes .radio-card').forEach((card) => {
      card.addEventListener('click', () => {
        $$('#export-modes .radio-card').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        card.querySelector('input').checked = true;
      });
    });
    $('#btn-run-export').addEventListener('click', () => this.runExport());

    // Projects & Settings (Local server path + Pure-browser folder picker)
    $('#btn-save-project').addEventListener('click', () => this.saveCurrentProject());
    $('#proj-save-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        this.saveCurrentProject();
      }
    });
    $('#btn-save-wotpath').addEventListener('click', async () => {
      const wotPath = $('#input-wot-path').value.trim();
      try {
        await this.provider.setWoTPath(wotPath);
        await this.refreshStatus();
        this.tankCatalog = null;
        this._clearTankFilters('all');
        this.closeModal('modal-settings');
        this.toast(`월탱 경로 적용 완료 (${this.status.tankCount}대 인덱싱됨)`, 'ok');
        await this._loadDefaultTank();
      } catch (err) {
        this.toast(err.message || '경로 설정 실패', 'err');
      }
    });

    const connectBrowserFolder = async (reconnect = false) => {
      const prog = $('#browser-index-progress');
      const btnPick = $('#btn-pick-wot-dir');
      const btnRec = $('#btn-reconnect-wot-dir');
      btnPick.disabled = true;
      btnRec.disabled = true;
      prog.classList.remove('hidden');
      prog.textContent = '폴더 여는 중...';
      try {
        if (reconnect) {
          await this.provider.reconnectSavedDirectory((m) => { prog.textContent = m; });
        } else {
          await this.provider.pickWoTDirectory((m) => { prog.textContent = m; });
        }
        await this.refreshStatus();
        this.tankCatalog = null;
        this._clearTankFilters('all');
        this.closeModal('modal-settings');
        this.toast(`월탱 폴더 연결 완료 (${this.status.tankCount}대 인덱싱됨)`, 'ok');
        await this._loadDefaultTank();
      } catch (err) {
        if (err?.name !== 'AbortError') {
          this.toast(err.message || '폴더 연결 실패', 'err');
        }
      } finally {
        btnPick.disabled = false;
        btnRec.disabled = false;
        prog.classList.add('hidden');
      }
    };
    $('#btn-pick-wot-dir').addEventListener('click', () => connectBrowserFolder(false));
    $('#btn-reconnect-wot-dir').addEventListener('click', () => connectBrowserFolder(true));

    // Keyboard shortcuts (e.code ensures hotkeys work even with Korean Hangul IME active!)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.cancelPlaceMode();
        if (this.viewport.interactionMode === 'mask') this._setMode('surface');
        $$('.modal').forEach((m) => m.classList.add('hidden'));
        return;
      }
      if (e.isComposing) return;
      // Ignore canvas shortcuts while any modal dialog is open
      if ($$('.modal:not(.hidden)').length > 0) return;

      const isTextEditing = e.target.matches(
        'textarea, input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="number"], input:not([type])'
      );

      // Ctrl+S opens project save modal; Ctrl+Z / Ctrl+Y works even right after clicking inspector checkboxes, sliders, color pickers, or selects!
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        if (e.code === 'KeyS') {
          e.preventDefault();
          this.openProjectsModal();
          return;
        }
        if (isTextEditing) return;
        if (e.code === 'KeyZ') {
          e.preventDefault();
          if (e.shiftKey) this.redo(); else this.undo();
        } else if (e.code === 'KeyY') {
          e.preventDefault();
          this.redo();
        }
        return;
      }

      if (isTextEditing || e.target.matches('select, input[type="color"]')) return;
      if (e.altKey) return;
      if (e.code === 'Digit1') {
        this._setMode('surface');
      } else if (e.code === 'KeyW') {
        this._setMode('translate');
      } else if (e.code === 'KeyE') {
        this._setMode('rotate');
      } else if (e.code === 'KeyR') {
        this._setMode('scale');
      } else if (e.code === 'KeyX') {
        this._setMode(this.viewport.interactionMode === 'mask' ? 'surface' : 'mask');
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !e.target.matches('input, select, textarea')) {
        this._deleteActiveDecal();
      }
    });
  }

  _updateManualMaskCountUI() {
    const el = $('#val-manual-mask-cnt');
    if (!el) return;
    const ex = this._getActiveManualExclusions();
    let n = 0;
    for (const arr of Object.values(ex)) {
      if (Array.isArray(arr)) n += arr.length;
    }
    el.textContent = String(n);
  }

  _setMode(mode) {
    $$('#mode-seg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    $('#mask-banner').classList.toggle('hidden', mode !== 'mask');
    this.viewport.setInteractionMode(mode);
  }

  _deleteActiveDecal() {
    if (!this.activeDecalId) return;
    this.decals = this.decals.filter((d) => d.id !== this.activeDecalId);
    this.selectDecal(this.decals.length ? this.decals[this.decals.length - 1].id : null);
    this.pushHistory();
    this.bakeAllSlots(false);
  }

  openModal(id) { $(`#${id}`).classList.remove('hidden'); }
  closeModal(id) { $(`#${id}`).classList.add('hidden'); }

  setLoading(show, text = '') {
    $('#loading-overlay').classList.toggle('hidden', !show);
    if (text) $('#loading-text').textContent = text;
  }

  toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ` ${kind}` : '');
    el.textContent = msg;
    $('#toast-container').appendChild(el);
    setTimeout(() => el.remove(), 3600);
  }

  _esc(str) {
    return String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
}

window.__studio = new SkinStudioApp();
