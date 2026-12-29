/**
 * GPU UV-Space Decal Projection & Baking Engine.
 *
 * Renders all base coats and 3D-projected PNG decals directly into each texture slot's
 * native UV space (e.g. 2048x2048 for Hull, 2048x1024 for Turret) via Ping-Pong
 * WebGLRenderTargets. The resulting texture is simultaneously displayed on the 3D tank
 * AND exported to DDS, guaranteeing 100% pixel-for-pixel WYSIWYG parity with in-game WoT.
 */

import * as THREE from 'three';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Pass 0: Copy base texture + optional Base Paint (whole-tank or per-part coat)
const BASE_COAT_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uBaseTex;
uniform sampler2D uExcludeMaskTex;
uniform sampler2D uManualMaskTex;
uniform float uUseExcludeMask;
uniform float uPaintEnabled;
uniform vec3 uPaintColor;
uniform float uPaintOpacity;
uniform float uDetailPreserve; // preserves base luminance/weathering contrast
uniform int uPaintMode;        // 0=tint/solid, 1=multiply, 2=overlay

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

vec3 blendOverlay(vec3 base, vec3 blend) {
  return mix(
    2.0 * base * blend,
    1.0 - 2.0 * (1.0 - base) * (1.0 - blend),
    step(0.5, base)
  );
}

void main() {
  vec4 base = texture2D(uBaseTex, vUv);
  if (uPaintEnabled < 0.5 || uPaintOpacity <= 0.001) {
    gl_FragColor = base;
    return;
  }

  // Respect WoT official attachment exclude mask (_AO.dds Red) and user manual exclusions
  float maskKeep = 1.0;
  if (uUseExcludeMask > 0.5) {
    float ex = texture2D(uExcludeMaskTex, vUv).r;
    maskKeep *= (1.0 - smoothstep(0.35, 0.65, ex));
  }
  float man = texture2D(uManualMaskTex, vUv).r;
  if (man > 0.5) maskKeep = 0.0;

  if (maskKeep <= 0.001) {
    gl_FragColor = base;
    return;
  }

  vec3 painted;
  if (uPaintMode == 1) {
    painted = base.rgb * uPaintColor;
  } else if (uPaintMode == 2) {
    painted = blendOverlay(base.rgb, uPaintColor);
  } else {
    float lum = luma(base.rgb);
    float detail = clamp(lum / 0.42, 0.25, 1.45);
    vec3 modulated = clamp(uPaintColor * mix(1.0, detail, uDetailPreserve), 0.0, 1.0);
    painted = modulated;
  }

  vec3 outRgb = mix(base.rgb, painted, uPaintOpacity * maskKeep);
  gl_FragColor = vec4(outRgb, base.a);
}
`;

// Simple texture copy shader
const COPY_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
void main() {
  gl_FragColor = texture2D(uTex, vUv);
}
`;

// Non-destructive 2D UV Touch-up compositing pass (Original Restore + Direct Brush Paint)
const TOUCHUP_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uPrevTex;
uniform sampler2D uBaseTex;
uniform sampler2D uPaintTex;
uniform sampler2D uRestoreTex;

void main() {
  vec4 prev = texture2D(uPrevTex, vUv);
  vec4 orig = texture2D(uBaseTex, vUv);
  vec4 pnt = texture2D(uPaintTex, vUv);
  float rst = texture2D(uRestoreTex, vUv).a;
  vec3 col = mix(prev.rgb, orig.rgb, clamp(rst, 0.0, 1.0));
  col = mix(col, pnt.rgb, clamp(pnt.a, 0.0, 1.0));
  gl_FragColor = vec4(col, prev.a);
}
`;

// Pass 0b: Per-mesh UV-space Base Coat (used when a shared texture slot has differing per-part paint configs)
const BASE_COAT_UV_VERT = /* glsl */ `
uniform vec2 uUvTileOffset;
varying vec2 vUv;
void main() {
  vec2 tiledUv = uv - uUvTileOffset;
  vUv = tiledUv;
  gl_Position = vec4(tiledUv.x * 2.0 - 1.0, tiledUv.y * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Projector-space depth prepass (Shadow-map occlusion so deep projections never bleed onto hidden armor!)
const PROJ_DEPTH_VERT = /* glsl */ `
attribute float aExcluded;
uniform mat4 uPartMatrix;
uniform mat4 uDecalInvMatrix;
varying float vDepth;
varying vec2 vUv;
varying float vExcluded;

void main() {
  vec4 wp = uPartMatrix * vec4(position, 1.0);
  vec3 lp = (uDecalInvMatrix * wp).xyz;
  // lp.z = +0.5 is front face (depth 0.0 -> NDC -1), lp.z = -0.5 is back face (depth 1.0 -> NDC +1)
  vDepth = 0.5 - lp.z;
  vUv = uv;
  vExcluded = aExcluded;
  gl_Position = vec4(lp.x * 2.0, lp.y * 2.0, vDepth * 2.0 - 1.0, 1.0);
}
`;

const PROJ_DEPTH_FRAG = /* glsl */ `
precision highp float;
varying float vDepth;
varying vec2 vUv;
varying float vExcluded;
uniform sampler2D uExcludeMaskTex;
uniform sampler2D uOverlapMaskTex;
uniform float uUseExcludeMask;
uniform float uExcludeOverlap;

vec4 packDepth24(float d) {
  vec3 enc = fract(vec3(1.0, 255.0, 65025.0) * clamp(d, 0.0, 0.99998));
  enc -= enc.yzz * vec3(1.0 / 255.0, 1.0 / 255.0, 0.0);
  return vec4(enc, 1.0);
}

void main() {
  if (vDepth < 0.0 || vDepth > 1.0) discard;
  if (vExcluded > 0.5) discard;
  if (uUseExcludeMask > 0.5 && texture2D(uExcludeMaskTex, vUv).r > 0.65) discard;
  if (uExcludeOverlap > 0.5 && texture2D(uOverlapMaskTex, vUv).r >= 0.42) discard;
  gl_FragColor = packDepth24(vDepth);
}
`;

// Decal projection rasterized directly in UV space!
const DECAL_UV_VERT = /* glsl */ `
attribute float aExcluded;
uniform mat4 uPartMatrix;
uniform vec2 uUvTileOffset;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vExcluded;

void main() {
  vec4 wp = uPartMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(uPartMatrix) * normal);
  vec2 tiledUv = uv - uUvTileOffset;
  vUv = tiledUv;
  vExcluded = aExcluded;
  // Rasterize triangle into UV texture coordinates [0,1] -> NDC [-1,1]
  gl_Position = vec4(tiledUv.x * 2.0 - 1.0, tiledUv.y * 2.0 - 1.0, 0.0, 1.0);
}
`;

const DECAL_UV_FRAG = /* glsl */ `
precision highp float;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vExcluded;

uniform sampler2D uPrevTex;
uniform sampler2D uBaseTex;
uniform sampler2D uDecalTex;
uniform sampler2D uExcludeMaskTex;
uniform sampler2D uOverlapMaskTex;
uniform sampler2D uProjDepthTex;

uniform mat4 uDecalInvMatrix;       // World -> Decal local box [-0.5, 0.5]^3
uniform mat3 uDecalInvNormalMatrix; // World normal -> Decal local normal (orthonormal)

uniform float uOpacity;
uniform int uBlendMode;             // 0=normal, 1=multiply, 2=overlay, 3=screen, 4=softlight
uniform float uAngleCutoff;         // cos(maxAngle), e.g. 0.15
uniform float uAngleFade;           // feather width above cutoff, e.g. 0.25
uniform float uDepthFade;           // 0..0.45 edge fade along projection depth
uniform float uFlipX;
uniform float uFlipY;
uniform vec3 uTint;
uniform float uPreserveShade;       // 0..1 blend original surface shading/dirt onto decal
uniform float uUseExcludeMask;      // 1.0 = skip WoT official attachments (_AO.dds Red channel)
uniform float uExcludeOverlap;      // 1.0 = skip overlapping UV islands
uniform float uUseOcclusion;        // 1.0 = block hidden surfaces behind front-most hit
uniform float uOcclusionBias;       // normalized depth bias (e.g. 0.04m / decal.depth)

float unpackDepth24(vec4 rgba) {
  return dot(rgba.rgb, vec3(1.0, 1.0 / 255.0, 1.0 / 65025.0));
}

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

vec3 blendOverlay(vec3 base, vec3 blend) {
  return mix(
    2.0 * base * blend,
    1.0 - 2.0 * (1.0 - base) * (1.0 - blend),
    step(0.5, base)
  );
}

vec3 blendSoftLight(vec3 base, vec3 blend) {
  return mix(
    2.0 * base * blend + base * base * (1.0 - 2.0 * blend),
    sqrt(max(base, vec3(0.0))) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend),
    step(0.5, blend)
  );
}

void main() {
  // User manually excluded this 3D component piece
  if (vExcluded > 0.5) {
    discard;
  }

  vec3 localPos = (uDecalInvMatrix * vec4(vWorldPos, 1.0)).xyz;
  if (abs(localPos.x) > 0.5 || abs(localPos.y) > 0.5 || abs(localPos.z) > 0.5) {
    discard;
  }

  // Front-surface occlusion test: discard hidden walls behind outer armor/skirts
  if (uUseOcclusion > 0.5) {
    float curD = 0.5 - localPos.z;
    vec2 pUv = vec2(localPos.x + 0.5, localPos.y + 0.5);
    float frontD = unpackDepth24(texture2D(uProjDepthTex, pUv));
    if (curD > frontD + uOcclusionBias) {
      discard;
    }
  }

  vec3 localNrm = normalize(uDecalInvNormalMatrix * normalize(vWorldNormal));
  // Projector looks along local -Z, so front-facing surfaces have localNrm.z > 0
  float ndot = localNrm.z;
  if (ndot <= uAngleCutoff) {
    discard;
  }

  // WoT official exclude mask (cables, spare tracks, guns, tools, exhausts)
  float maskW = 1.0;
  if (uUseExcludeMask > 0.5) {
    float ex = texture2D(uExcludeMaskTex, vUv).r;
    maskW *= (1.0 - smoothstep(0.35, 0.65, ex));
    if (maskW <= 0.002) discard;
  }

  // Optional overlapping UV exclusion (prevents tiled/shared cable & rivet bleed)
  if (uExcludeOverlap > 0.5) {
    float ov = texture2D(uOverlapMaskTex, vUv).r;
    if (ov >= 0.42) discard;
  }

  float angleW = (uAngleFade > 0.001)
    ? smoothstep(uAngleCutoff, min(1.0, uAngleCutoff + uAngleFade), ndot)
    : 1.0;

  float absZ = abs(localPos.z);
  float depthW = (uDepthFade > 0.001)
    ? (1.0 - smoothstep(0.5 - uDepthFade, 0.5, absZ))
    : 1.0;

  vec2 dUv = vec2(localPos.x + 0.5, localPos.y + 0.5);
  if (uFlipX > 0.5) dUv.x = 1.0 - dUv.x;
  if (uFlipY > 0.5) dUv.y = 1.0 - dUv.y;

  vec4 decalSample = texture2D(uDecalTex, dUv);
  float a = decalSample.a * uOpacity * angleW * depthW * maskW;
  if (a <= 0.002) {
    discard;
  }

  vec4 prev = texture2D(uPrevTex, vUv);
  vec3 src = clamp(decalSample.rgb * uTint, 0.0, 1.0);

  // Optionally carry original hull weathering/rivet shading onto the decal
  if (uPreserveShade > 0.001) {
    vec3 origBase = texture2D(uBaseTex, vUv).rgb;
    float shade = clamp(luma(origBase) / 0.42, 0.35, 1.35);
    src = clamp(src * mix(1.0, shade, uPreserveShade), 0.0, 1.0);
  }

  vec3 blended;
  if (uBlendMode == 1) {
    blended = prev.rgb * src;
  } else if (uBlendMode == 2) {
    blended = blendOverlay(prev.rgb, src);
  } else if (uBlendMode == 3) {
    blended = 1.0 - (1.0 - prev.rgb) * (1.0 - src);
  } else if (uBlendMode == 4) {
    blended = blendSoftLight(prev.rgb, src);
  } else {
    blended = src;
  }

  vec3 finalRgb = mix(prev.rgb, blended, a);
  gl_FragColor = vec4(finalRgb, prev.a);
}
`;

// Rasterize manually excluded 3D pieces into UV mask (for Base Coat)
const MANUAL_MASK_VERT = /* glsl */ `
attribute float aExcluded;
uniform vec2 uUvTileOffset;
varying float vExcluded;
void main() {
  vExcluded = aExcluded;
  vec2 tiledUv = uv - uUvTileOffset;
  gl_Position = vec4(tiledUv.x * 2.0 - 1.0, tiledUv.y * 2.0 - 1.0, 0.0, 1.0);
}
`;

const MANUAL_MASK_FRAG = /* glsl */ `
precision highp float;
varying float vExcluded;
void main() {
  if (vExcluded < 0.5) discard;
  gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
}
`;

// UV Island Mask & Overlap Detection shaders
const UV_MASK_VERT = /* glsl */ `
uniform vec2 uUvTileOffset;
void main() {
  vec2 tiledUv = uv - uUvTileOffset;
  gl_Position = vec4(tiledUv.x * 2.0 - 1.0, tiledUv.y * 2.0 - 1.0, 0.0, 1.0);
}
`;

const UV_OVERLAP_FRAG = /* glsl */ `
precision highp float;
void main() {
  // With additive blending, each triangle covering a UV pixel adds 0.25 to R.
  // R == 0.0 -> unused gutter; R == 0.25 -> clean single UV; R >= 0.45 -> OVERLAPPING UV!
  gl_FragColor = vec4(0.25, 1.0, 0.0, 1.0);
}
`;

// UV Seam Dilation pass: extends painted UV island border colors outward by 1px per pass
// into unused gutter pixels so lower mipmaps in-game never bleed dark seams!
const DILATION_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uColorTex;
uniform sampler2D uMaskTex;
uniform vec2 uTexelSize;

void main() {
  vec4 cur = texture2D(uColorTex, vUv);
  float m = texture2D(uMaskTex, vUv).r;
  if (m > 0.05) {
    gl_FragColor = cur;
    return;
  }
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec2 nuv = vUv + vec2(float(dx), float(dy)) * uTexelSize;
      float nm = texture2D(uMaskTex, nuv).r;
      if (nm > 0.05) {
        acc += texture2D(uColorTex, nuv).rgb;
        wsum += 1.0;
      }
    }
  }
  if (wsum > 0.0) {
    gl_FragColor = vec4(acc / wsum, cur.a);
  } else {
    gl_FragColor = cur;
  }
}
`;

const MASK_GROW_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uMaskTex;
uniform vec2 uTexelSize;
void main() {
  float m = texture2D(uMaskTex, vUv).r;
  if (m > 0.05) {
    gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
    return;
  }
  float found = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 nuv = vUv + vec2(float(dx), float(dy)) * uTexelSize;
      found = max(found, texture2D(uMaskTex, nuv).r);
    }
  }
  gl_FragColor = vec4(found > 0.05 ? 1.0 : 0.0, 0.0, 0.0, 1.0);
}
`;

export const BLEND_MODE_MAP = {
  normal: 0,
  multiply: 1,
  overlay: 2,
  screen: 3,
  softlight: 4,
};

export const PAINT_MODE_MAP = {
  smart: 0,
  multiply: 1,
  overlay: 2,
};

/**
 * Compute world->local inverse transform & orthonormal normal matrix for a decal projector.
 * If mirrored=true, mirrors across the X=0 tank symmetry plane.
 */
export function computeDecalMatrices(decal, mirrored = false) {
  const pos = new THREE.Vector3(decal.position[0], decal.position[1], decal.position[2]);
  const quat = new THREE.Quaternion(
    decal.quaternion[0],
    decal.quaternion[1],
    decal.quaternion[2],
    decal.quaternion[3]
  ).normalize();
  const scale = new THREE.Vector3(
    Math.max(0.01, decal.width),
    Math.max(0.01, decal.height),
    Math.max(0.02, decal.depth)
  );

  // Extract orthonormal basis vectors of projector
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);

  if (mirrored) {
    pos.x = -pos.x;
    right.x = -right.x;
    up.x = -up.x;
    fwd.x = -fwd.x;
    // Reflect X keeps right-handedness if we flip right axis back when mirrorFlipX is false,
    // or keep reflection when mirrorFlipX is true:
    if (!decal.mirrorFlipX) {
      right.negate();
    }
  }

  // Build world matrix from basis * scale + translation
  const rotMat = new THREE.Matrix4().makeBasis(right, up, fwd);
  const scaleMat = new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z);
  const transMat = new THREE.Matrix4().makeTranslation(pos.x, pos.y, pos.z);
  const worldMat = new THREE.Matrix4().multiplyMatrices(transMat, rotMat).multiply(scaleMat);
  const invMat = worldMat.clone().invert();

  // Inverse of orthonormal rotation is its transpose
  const invRot = rotMat.clone().transpose();
  const invNormalMat = new THREE.Matrix3().setFromMatrix4(invRot);

  return { worldMat, invMat, invNormalMat };
}

// Straight-alpha PNG encoder (avoids <canvas> putImageData premultiplied-alpha RGB destruction on DXT5 cutouts!)
const PNG_CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  PNG_CRC_TABLE[i] = c >>> 0;
}

function pngCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = PNG_CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, data) {
  const chunk = new Uint8Array(12 + data.length);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, data.length, false);
  chunk[4] = typeStr.charCodeAt(0);
  chunk[5] = typeStr.charCodeAt(1);
  chunk[6] = typeStr.charCodeAt(2);
  chunk[7] = typeStr.charCodeAt(3);
  chunk.set(data, 8);
  dv.setUint32(8 + data.length, pngCrc32(chunk.subarray(4, 8 + data.length)), false);
  return chunk;
}

async function encodeStraightRgbaToPngBlob(rgbaTopDown, width, height) {
  if (typeof CompressionStream === 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const imgData = new ImageData(new Uint8ClampedArray(rgbaTopDown.buffer, rgbaTopDown.byteOffset, rgbaTopDown.byteLength), width, height);
    ctx.putImageData(imgData, 0, 0);
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
  }

  // Raw PNG scanlines: 1 filter byte (0=None) + width*4 RGBA bytes per row
  const rowBytes = width * 4;
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstOff = y * (rowBytes + 1);
    raw[dstOff] = 0;
    raw.set(rgbaTopDown.subarray(y * rowBytes, (y + 1) * rowBytes), dstOff + 1);
  }

  const cs = new CompressionStream('deflate');
  const stream = new Blob([raw]).stream().pipeThrough(cs);
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width, false);
  idv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  return new Blob(
    [sig, makePngChunk('IHDR', ihdr), makePngChunk('IDAT', compressed), makePngChunk('IEND', new Uint8Array(0))],
    { type: 'image/png' }
  );
}

/**
 * Scan a mesh's UV coordinates and return integer tile offsets [[du, dv], ...] so meshes
 * with out-of-[0,1] UVs (e.g. T95, ELC AMX, StuG IIIF, WZ-111) still rasterize completely.
 */
function computeUvTiles(geometry) {
  const uvAttr = geometry.getAttribute('uv');
  if (!uvAttr || uvAttr.count === 0) return [[0, 0]];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < uvAttr.count; i++) {
    const u = uvAttr.getX(i);
    const v = uvAttr.getY(i);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const tMinU = Math.floor(minU + 1e-4);
  const tMaxU = Math.floor(maxU - 1e-4);
  const tMinV = Math.floor(minV + 1e-4);
  const tMaxV = Math.floor(maxV - 1e-4);
  const tiles = [];
  for (let dv = Math.max(-4, tMinV); dv <= Math.min(4, tMaxV); dv++) {
    for (let du = Math.max(-4, tMinU); du <= Math.min(4, tMaxU); du++) {
      tiles.push([du, dv]);
      if (tiles.length >= 16) return tiles;
    }
  }
  return tiles.length > 0 ? tiles : [[0, 0]];
}

function computeDecalWorldBox(worldMat) {
  const box = new THREE.Box3();
  const c = new THREE.Vector3();
  for (let sx = -0.5; sx <= 0.5; sx += 1) {
    for (let sy = -0.5; sy <= 0.5; sy += 1) {
      for (let sz = -0.5; sz <= 0.5; sz += 1) {
        c.set(sx, sy, sz).applyMatrix4(worldMat);
        box.expandByPoint(c);
      }
    }
  }
  return box;
}

export class UVBakeEngine {
  constructor(renderer) {
    this.renderer = renderer;
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

    // Reusable fullscreen quad
    this.quadGeo = new THREE.PlaneGeometry(2, 2);
    this.quadScene = new THREE.Scene();
    this.quadMesh = new THREE.Mesh(this.quadGeo);
    this.quadScene.add(this.quadMesh);

    // 1x1 black dummy texture for slots without an _AO exclude mask
    this.dummyBlackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
    this.dummyBlackTex.needsUpdate = true;
    this.dummyTransparentTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
    this.dummyTransparentTex.needsUpdate = true;

    this.baseCoatMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BASE_COAT_FRAG,
      uniforms: {
        uBaseTex: { value: null },
        uExcludeMaskTex: { value: this.dummyBlackTex },
        uManualMaskTex: { value: this.dummyBlackTex },
        uUseExcludeMask: { value: 1.0 },
        uPaintEnabled: { value: 0 },
        uPaintColor: { value: new THREE.Color(1, 1, 1) },
        uPaintOpacity: { value: 0 },
        uDetailPreserve: { value: 0.75 },
        uPaintMode: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.baseCoatUvMat = new THREE.ShaderMaterial({
      vertexShader: BASE_COAT_UV_VERT,
      fragmentShader: BASE_COAT_FRAG,
      uniforms: {
        uUvTileOffset: { value: new THREE.Vector2(0, 0) },
        uBaseTex: { value: null },
        uExcludeMaskTex: { value: this.dummyBlackTex },
        uManualMaskTex: { value: this.dummyBlackTex },
        uUseExcludeMask: { value: 1.0 },
        uPaintEnabled: { value: 0 },
        uPaintColor: { value: new THREE.Color(1, 1, 1) },
        uPaintOpacity: { value: 0 },
        uDetailPreserve: { value: 0.75 },
        uPaintMode: { value: 0 },
      },
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });

    this.copyMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COPY_FRAG,
      uniforms: { uTex: { value: null } },
      depthTest: false,
      depthWrite: false,
    });

    this.touchupMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: TOUCHUP_FRAG,
      uniforms: {
        uPrevTex: { value: null },
        uBaseTex: { value: null },
        uPaintTex: { value: this.dummyTransparentTex },
        uRestoreTex: { value: this.dummyTransparentTex },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.decalMat = new THREE.ShaderMaterial({
      vertexShader: DECAL_UV_VERT,
      fragmentShader: DECAL_UV_FRAG,
      uniforms: {
        uPartMatrix: { value: new THREE.Matrix4() },
        uUvTileOffset: { value: new THREE.Vector2(0, 0) },
        uPrevTex: { value: null },
        uBaseTex: { value: null },
        uDecalTex: { value: null },
        uExcludeMaskTex: { value: this.dummyBlackTex },
        uOverlapMaskTex: { value: this.dummyBlackTex },
        uProjDepthTex: { value: this.dummyBlackTex },
        uDecalInvMatrix: { value: new THREE.Matrix4() },
        uDecalInvNormalMatrix: { value: new THREE.Matrix3() },
        uOpacity: { value: 1.0 },
        uBlendMode: { value: 0 },
        uAngleCutoff: { value: 0.12 },
        uAngleFade: { value: 0.25 },
        uDepthFade: { value: 0.0 },
        uFlipX: { value: 0.0 },
        uFlipY: { value: 0.0 },
        uTint: { value: new THREE.Color(1, 1, 1) },
        uPreserveShade: { value: 0.2 },
        uUseExcludeMask: { value: 1.0 },
        uExcludeOverlap: { value: 1.0 },
        uUseOcclusion: { value: 1.0 },
        uOcclusionBias: { value: 0.02 },
      },
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });

    this.projDepthMat = new THREE.ShaderMaterial({
      vertexShader: PROJ_DEPTH_VERT,
      fragmentShader: PROJ_DEPTH_FRAG,
      uniforms: {
        uPartMatrix: { value: new THREE.Matrix4() },
        uDecalInvMatrix: { value: new THREE.Matrix4() },
        uExcludeMaskTex: { value: this.dummyBlackTex },
        uOverlapMaskTex: { value: this.dummyBlackTex },
        uUseExcludeMask: { value: 1.0 },
        uExcludeOverlap: { value: 1.0 },
      },
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: true,
    });

    // NearestFilter is critical for 24-bit packed depth so silhouettes never interpolate invalid values
    this.projDepthRT = new THREE.WebGLRenderTarget(512, 512, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.projDepthRT.texture.colorSpace = THREE.NoColorSpace;

    this.manualMaskMat = new THREE.ShaderMaterial({
      vertexShader: MANUAL_MASK_VERT,
      fragmentShader: MANUAL_MASK_FRAG,
      uniforms: {
        uUvTileOffset: { value: new THREE.Vector2(0, 0) },
      },
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });

    this.overlapMat = new THREE.ShaderMaterial({
      vertexShader: UV_MASK_VERT,
      fragmentShader: UV_OVERLAP_FRAG,
      uniforms: {
        uUvTileOffset: { value: new THREE.Vector2(0, 0) },
      },
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: THREE.AdditiveBlending,
    });

    this.dilationMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: DILATION_FRAG,
      uniforms: {
        uColorTex: { value: null },
        uMaskTex: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.maskGrowMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: MASK_GROW_FRAG,
      uniforms: {
        uMaskTex: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.bakeScene = new THREE.Scene();
    this.slots = new Map(); // slotKey -> SlotBakeState
    this._previewRTs = new Map(); // "wxh" -> reusable small RT for fast readPixels
  }

  _getPreviewRT(w, h) {
    const k = `${w}x${h}`;
    let rt = this._previewRTs.get(k);
    if (!rt) {
      rt = this._createRT(w, h, false);
      this._previewRTs.set(k, rt);
    }
    return rt;
  }

  _createRT(w, h, withMips = false) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: withMips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: withMips,
    });
    // Raw sRGB values live inside the buffer; mark SRGB only on the display target when reading in PBR
    rt.texture.colorSpace = THREE.NoColorSpace;
    return rt;
  }

  /**
   * Register a texture slot with its native dimensions, base albedo texture, exclude mask, and list of meshes.
   * Each entry in `meshItems`: { geometry, basePartMatrix, partRole }
   */
  registerSlot(slotKey, width, height, baseTexture, meshItems, excludeTexture = null) {
    this.disposeSlot(slotKey);

    // Ensure raw non-color-managed sampling for exact sRGB round-trip
    baseTexture.colorSpace = THREE.NoColorSpace;
    baseTexture.flipY = true;
    baseTexture.wrapS = THREE.RepeatWrapping;
    baseTexture.wrapT = THREE.RepeatWrapping;
    baseTexture.needsUpdate = true;

    if (excludeTexture) {
      excludeTexture.colorSpace = THREE.NoColorSpace;
      excludeTexture.flipY = true;
      excludeTexture.wrapS = THREE.RepeatWrapping;
      excludeTexture.wrapT = THREE.RepeatWrapping;
      excludeTexture.needsUpdate = true;
    }

    const rtA = this._createRT(width, height, false);
    const rtB = this._createRT(width, height, false);
    const displayRT = this._createRT(width, height, true);
    displayRT.texture.colorSpace = THREE.SRGBColorSpace;
    displayRT.texture.wrapS = THREE.RepeatWrapping;
    displayRT.texture.wrapT = THREE.RepeatWrapping;
    displayRT.texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    const maskRT = this._createRT(width, height, true);
    const maskTmpRT = this._createRT(width, height, false);
    const manualMaskRT = this._createRT(Math.min(1024, width), Math.min(1024, height), false);

    // Build reusable UV-rasterization meshes with UV tile coverage & world AABB
    const bakeMeshes = meshItems.map((m) => {
      const mesh = new THREE.Mesh(m.geometry, this.decalMat);
      mesh.frustumCulled = false;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const worldBox = m.geometry.boundingBox
        ? m.geometry.boundingBox.clone().applyMatrix4(m.basePartMatrix)
        : new THREE.Box3(new THREE.Vector3(-10, -10, -10), new THREE.Vector3(10, 10, 10));
      return {
        mesh,
        partMatrix: m.basePartMatrix.clone(),
        partRole: m.partRole,
        uvTiles: computeUvTiles(m.geometry),
        worldBox,
      };
    });

    const slotState = {
      slotKey,
      width,
      height,
      baseTexture,
      excludeTexture,
      rtA,
      rtB,
      displayRT,
      maskRT,
      maskTmpRT,
      manualMaskRT,
      bakeMeshes,
      overlapRatio: 0,
      hasOverlap: false,
    };
    this.slots.set(slotKey, slotState);
    this._computeOverlapMask(slotState);
    this.rebuildManualExcludeMask(slotKey);
    return slotState;
  }

  rebuildManualExcludeMask(slotKey) {
    const slot = this.slots.get(slotKey);
    if (!slot) return;
    const renderer = this.renderer;
    const prevTarget = renderer.getRenderTarget();
    const prevClear = new THREE.Color();
    const prevAlpha = renderer.getClearAlpha();
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(prevClear);
    renderer.autoClear = false;

    renderer.setRenderTarget(slot.manualMaskRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);

    for (const bm of slot.bakeMeshes) {
      bm.mesh.material = this.manualMaskMat;
      this.bakeScene.clear();
      this.bakeScene.add(bm.mesh);
      for (const [du, dv] of bm.uvTiles) {
        this.manualMaskMat.uniforms.uUvTileOffset.value.set(du, dv);
        renderer.render(this.bakeScene, this.orthoCam);
      }
    }
    this.bakeScene.clear();

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.autoClear = prevAutoClear;
  }

  _computeOverlapMask(slot) {
    const renderer = this.renderer;
    const prevTarget = renderer.getRenderTarget();
    const prevClear = new THREE.Color();
    const prevAlpha = renderer.getClearAlpha();
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(prevClear);
    renderer.autoClear = false;

    renderer.setRenderTarget(slot.maskRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);

    for (const bm of slot.bakeMeshes) {
      bm.mesh.material = this.overlapMat;
      this.bakeScene.clear();
      this.bakeScene.add(bm.mesh);
      for (const [du, dv] of bm.uvTiles) {
        this.overlapMat.uniforms.uUvTileOffset.value.set(du, dv);
        renderer.render(this.bakeScene, this.orthoCam);
      }
    }
    this.bakeScene.clear();

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.autoClear = prevAutoClear;
  }

  /**
   * Render front-most surface depth from the decal projector's point of view into projDepthRT.
   */
  _renderProjectorDepth(invMat, targetParts, useExcludeMask = true, useExcludeOverlap = true) {
    const renderer = this.renderer;
    const prevClear = new THREE.Color();
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(prevClear);

    // Crucial: previous UV passes have depthWrite=false; re-enable depth mask before clearing!
    renderer.state.buffers.depth.setTest(true);
    renderer.state.buffers.depth.setMask(true);

    renderer.setRenderTarget(this.projDepthRT);
    renderer.setClearColor(0xffffff, 1);
    renderer.clear(true, true, false);

    this.projDepthMat.uniforms.uDecalInvMatrix.value.copy(invMat);
    this.projDepthMat.uniforms.uUseExcludeMask.value = useExcludeMask ? 1.0 : 0.0;
    this.projDepthMat.uniforms.uExcludeOverlap.value = useExcludeOverlap ? 1.0 : 0.0;
    for (const s of this.slots.values()) {
      this.projDepthMat.uniforms.uExcludeMaskTex.value = s.excludeTexture || this.dummyBlackTex;
      this.projDepthMat.uniforms.uOverlapMaskTex.value = s.maskRT.texture;
      for (const bm of s.bakeMeshes) {
        if (Array.isArray(targetParts) && !targetParts.includes(bm.partRole)) continue;
        this.projDepthMat.uniforms.uPartMatrix.value.copy(bm.partMatrix);
        bm.mesh.material = this.projDepthMat;
        this.bakeScene.clear();
        this.bakeScene.add(bm.mesh);
        renderer.render(this.bakeScene, this.orthoCam);
      }
    }
    this.bakeScene.clear();
    renderer.setClearColor(prevClear, prevAlpha);
  }

  /**
   * Bake one slot given basePaint config and ordered decals list.
   * @param {boolean} withDilation - run 2-pass UV seam bleeding (recommended for final export & crisp seams)
   * @param {Function|null} applyExclusionsFn - optional (exMap, rebuildManualMask) hook for per-decal 3D exclusions
   * @param {Object|null} touchup - optional { paintTex, restoreTex, hasContent } 2D touch-up layer
   */
  bakeSlot(slotKey, basePaint, decals, decalTextures, withDilation = false, applyExclusionsFn = null, touchup = null) {
    const slot = this.slots.get(slotKey);
    if (!slot) return null;

    const renderer = this.renderer;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    let src = slot.rtA;
    let dst = slot.rtB;

    // Pass 0: Base texture + optional base coat paint (supports differing per-part paints on shared slots!)
    if (applyExclusionsFn) {
      applyExclusionsFn(basePaint?.manualExclusions || {}, true);
    }
    const rolePaints = slot.bakeMeshes.map((bm) => this._resolvePaintForRole(basePaint, slot, bm.partRole));
    const firstPaint = rolePaints[0] || { enabled: false };
    const uniformAcrossSlot = rolePaints.every(
      (p) =>
        Boolean(p.enabled) === Boolean(firstPaint.enabled) &&
        p.color === firstPaint.color &&
        p.opacity === firstPaint.opacity &&
        p.detailPreserve === firstPaint.detailPreserve &&
        p.mode === firstPaint.mode
    );

    if (uniformAcrossSlot) {
      this.baseCoatMat.uniforms.uBaseTex.value = slot.baseTexture;
      this.baseCoatMat.uniforms.uExcludeMaskTex.value = slot.excludeTexture || this.dummyBlackTex;
      this.baseCoatMat.uniforms.uManualMaskTex.value = slot.manualMaskRT.texture;
      this.baseCoatMat.uniforms.uUseExcludeMask.value = (basePaint?.respectExcludeMask !== false) ? 1.0 : 0.0;
      this.baseCoatMat.uniforms.uPaintEnabled.value = firstPaint.enabled ? 1.0 : 0.0;
      this.baseCoatMat.uniforms.uPaintColor.value.setStyle(firstPaint.color || '#ffffff', THREE.NoColorSpace);
      this.baseCoatMat.uniforms.uPaintOpacity.value = firstPaint.opacity ?? 0.0;
      this.baseCoatMat.uniforms.uDetailPreserve.value = firstPaint.detailPreserve ?? 0.78;
      this.baseCoatMat.uniforms.uPaintMode.value = PAINT_MODE_MAP[firstPaint.mode] ?? 0;

      this.quadMesh.material = this.baseCoatMat;
      renderer.setRenderTarget(src);
      renderer.render(this.quadScene, this.orthoCam);
    } else {
      // Copy original base texture first, then apply per-mesh UV-space base paint for enabled roles
      this.copyMat.uniforms.uTex.value = slot.baseTexture;
      this.quadMesh.material = this.copyMat;
      renderer.setRenderTarget(src);
      renderer.render(this.quadScene, this.orthoCam);

      this.baseCoatUvMat.uniforms.uBaseTex.value = slot.baseTexture;
      this.baseCoatUvMat.uniforms.uExcludeMaskTex.value = slot.excludeTexture || this.dummyBlackTex;
      this.baseCoatUvMat.uniforms.uManualMaskTex.value = slot.manualMaskRT.texture;
      this.baseCoatUvMat.uniforms.uUseExcludeMask.value = (basePaint?.respectExcludeMask !== false) ? 1.0 : 0.0;

      for (let i = 0; i < slot.bakeMeshes.length; i++) {
        const bm = slot.bakeMeshes[i];
        const p = rolePaints[i];
        if (!p.enabled) continue;
        this.baseCoatUvMat.uniforms.uPaintEnabled.value = 1.0;
        this.baseCoatUvMat.uniforms.uPaintColor.value.setStyle(p.color || '#ffffff', THREE.NoColorSpace);
        this.baseCoatUvMat.uniforms.uPaintOpacity.value = p.opacity ?? 0.0;
        this.baseCoatUvMat.uniforms.uDetailPreserve.value = p.detailPreserve ?? 0.78;
        this.baseCoatUvMat.uniforms.uPaintMode.value = PAINT_MODE_MAP[p.mode] ?? 0;
        bm.mesh.material = this.baseCoatUvMat;
        this.bakeScene.clear();
        this.bakeScene.add(bm.mesh);
        for (const [du, dv] of bm.uvTiles) {
          this.baseCoatUvMat.uniforms.uUvTileOffset.value.set(du, dv);
          renderer.render(this.bakeScene, this.orthoCam);
        }
      }
      this.bakeScene.clear();
    }

    // Pass 1..N: Each visible decal targeting at least one mesh in this slot
    const tintColor = new THREE.Color();
    for (const decal of decals) {
      if (!decal.visible) continue;
      const dTex = decalTextures.get(decal.imageUrl);
      if (!dTex) continue;

      // Filter meshes in this slot allowed by decal.targetParts (empty array = match nothing, null/undefined = all)
      const matchingMeshes = slot.bakeMeshes.filter((bm) => {
        if (!Array.isArray(decal.targetParts)) return true;
        return decal.targetParts.includes(bm.partRole);
      });
      if (matchingMeshes.length === 0) continue;

      const passes = decal.mirrorX ? [false, true] : [false];
      for (const mirrored of passes) {
        const { worldMat, invMat, invNormalMat } = computeDecalMatrices(decal, mirrored);
        // Quick conservative AABB cull so decals on e.g. turret skip hull/tracks slots entirely
        const decalBox = computeDecalWorldBox(worldMat);
        const hitMeshes = matchingMeshes.filter((bm) => bm.worldBox.intersectsBox(decalBox));
        if (hitMeshes.length === 0) continue;

        const useOcc = decal.occlusionTest !== false;
        const useExMask = decal.respectExcludeMask !== false;
        const useExOverlap = decal.excludeOverlap !== false;

        // Apply this decal's own per-image manual 3D piece exclusions before depth & UV passes
        if (applyExclusionsFn) {
          applyExclusionsFn(decal.manualExclusions || {}, false);
        }

        // Optional projector depth map for front-surface-only occlusion
        if (useOcc) {
          this._renderProjectorDepth(invMat, decal.targetParts, useExMask, useExOverlap);
        }

        // Step A: copy src -> dst so untouched UV pixels keep previous layers
        this.copyMat.uniforms.uTex.value = src.texture;
        this.quadMesh.material = this.copyMat;
        renderer.setRenderTarget(dst);
        renderer.render(this.quadScene, this.orthoCam);

        // Step B: project decal onto dst in UV space
        this.decalMat.uniforms.uPrevTex.value = src.texture;
        this.decalMat.uniforms.uBaseTex.value = slot.baseTexture;
        this.decalMat.uniforms.uDecalTex.value = dTex;
        this.decalMat.uniforms.uExcludeMaskTex.value = slot.excludeTexture || this.dummyBlackTex;
        this.decalMat.uniforms.uOverlapMaskTex.value = slot.maskRT.texture;
        this.decalMat.uniforms.uProjDepthTex.value = this.projDepthRT.texture;
        this.decalMat.uniforms.uDecalInvMatrix.value.copy(invMat);
        this.decalMat.uniforms.uDecalInvNormalMatrix.value.copy(invNormalMat);
        this.decalMat.uniforms.uOpacity.value = decal.opacity ?? 1.0;
        this.decalMat.uniforms.uBlendMode.value = BLEND_MODE_MAP[decal.blendMode] ?? 0;
        this.decalMat.uniforms.uAngleCutoff.value = decal.angleCutoff ?? 0.12;
        this.decalMat.uniforms.uAngleFade.value = decal.angleFade ?? 0.25;
        this.decalMat.uniforms.uDepthFade.value = decal.depthFade ?? 0.0;
        this.decalMat.uniforms.uFlipX.value = decal.flipX ? 1.0 : 0.0;
        this.decalMat.uniforms.uFlipY.value = decal.flipY ? 1.0 : 0.0;
        tintColor.setStyle(decal.tint || '#ffffff', THREE.NoColorSpace);
        this.decalMat.uniforms.uTint.value.copy(tintColor);
        this.decalMat.uniforms.uPreserveShade.value = decal.preserveShade ?? 0.22;
        this.decalMat.uniforms.uUseExcludeMask.value = useExMask ? 1.0 : 0.0;
        this.decalMat.uniforms.uExcludeOverlap.value = (decal.excludeOverlap !== false) ? 1.0 : 0.0;
        this.decalMat.uniforms.uUseOcclusion.value = useOcc ? 1.0 : 0.0;
        // Fixed ~4.5cm world tolerance with 0.012 floor so deep boxes never self-occlude
        const effDepth = Math.max(0.05, decal.depth || 2.4);
        this.decalMat.uniforms.uOcclusionBias.value = Math.max(0.012, Math.min(0.18, 0.045 / effDepth));

        renderer.setRenderTarget(dst);
        for (const bm of hitMeshes) {
          this.decalMat.uniforms.uPartMatrix.value.copy(bm.partMatrix);
          bm.mesh.material = this.decalMat;
          this.bakeScene.clear();
          this.bakeScene.add(bm.mesh);
          for (const [du, dv] of bm.uvTiles) {
            this.decalMat.uniforms.uUvTileOffset.value.set(du, dv);
            renderer.render(this.bakeScene, this.orthoCam);
          }
        }
        this.bakeScene.clear();

        // Swap ping-pong
        const tmp = src;
        src = dst;
        dst = tmp;
      }
    }

    // Pass N+1: Optional non-destructive 2D UV Touch-up overlay (Original Restore + Direct Paint)
    if (touchup && touchup.hasContent) {
      this.touchupMat.uniforms.uPrevTex.value = src.texture;
      this.touchupMat.uniforms.uBaseTex.value = slot.baseTexture;
      this.touchupMat.uniforms.uPaintTex.value = touchup.paintTex || this.dummyTransparentTex;
      this.touchupMat.uniforms.uRestoreTex.value = touchup.restoreTex || this.dummyTransparentTex;
      this.quadMesh.material = this.touchupMat;
      renderer.setRenderTarget(dst);
      renderer.render(this.quadScene, this.orthoCam);
      const tmp = src;
      src = dst;
      dst = tmp;
    }

    // Optional UV seam dilation (pads outward 3px into gutter so game mipmaps stay clean)
    if (withDilation) {
      const tx = 1.0 / slot.width;
      const ty = 1.0 / slot.height;
      this.dilationMat.uniforms.uTexelSize.value.set(tx, ty);
      this.maskGrowMat.uniforms.uTexelSize.value.set(tx, ty);

      // Copy initial mask into maskTmpRT? We keep slot.maskRT intact by doing 1-pass or ping-ponging temp
      // Simple 2-pass dilation using maskRT -> maskTmpRT (doesn't clobber maskRT)
      let curMask = slot.maskRT;
      for (let i = 0; i < 2; i++) {
        this.dilationMat.uniforms.uColorTex.value = src.texture;
        this.dilationMat.uniforms.uMaskTex.value = curMask.texture;
        this.quadMesh.material = this.dilationMat;
        renderer.setRenderTarget(dst);
        renderer.render(this.quadScene, this.orthoCam);
        const tmp = src;
        src = dst;
        dst = tmp;

        if (i === 0) {
          this.maskGrowMat.uniforms.uMaskTex.value = slot.maskRT.texture;
          this.quadMesh.material = this.maskGrowMat;
          renderer.setRenderTarget(slot.maskTmpRT);
          renderer.render(this.quadScene, this.orthoCam);
          curMask = slot.maskTmpRT;
        }
      }
    }

    // Final blit into displayRT (generates mipmaps automatically for crisp 3D viewing)
    this.copyMat.uniforms.uTex.value = src.texture;
    this.quadMesh.material = this.copyMat;
    renderer.setRenderTarget(slot.displayRT);
    renderer.render(this.quadScene, this.orthoCam);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;

    slot.lastBakedRT = src;
    return slot.displayRT.texture;
  }

  _resolvePaintForRole(basePaint, slot, partRole) {
    if (!basePaint) return { enabled: false };
    // Never auto-paint shared tracks unless explicitly enabled
    if (slot.isSharedTrack && !basePaint.includeTracks) {
      return { enabled: false };
    }
    const perPart = basePaint.perPart || {};
    if (perPart[partRole] && perPart[partRole].enabled) {
      return {
        ...basePaint.global,
        ...perPart[partRole],
        enabled: true,
      };
    }
    if (basePaint.global && basePaint.global.enabled) {
      const targetRoles = basePaint.global.targetParts;
      if (!Array.isArray(targetRoles) || targetRoles.includes(partRole)) {
        return basePaint.global;
      }
    }
    return { enabled: false };
  }

  /**
   * Sample a single baked RGB pixel at normalized UV (u, vTop) for the 2D Eyedropper tool.
   */
  sampleSlotRgb(slotKey, u, vTop) {
    const slot = this.slots.get(slotKey);
    if (!slot || !slot.lastBakedRT) return null;
    const px = Math.max(0, Math.min(slot.width - 1, Math.floor(u * slot.width)));
    const py = Math.max(0, Math.min(slot.height - 1, Math.floor((1.0 - vTop) * slot.height)));
    const buf = new Uint8Array(4);
    this.renderer.readRenderTargetPixels(slot.lastBakedRT, px, py, 1, 1, buf);
    return [buf[0], buf[1], buf[2]];
  }

  /**
   * Read straight-alpha upright RGBA pixels (flipped from WebGL bottom-up to DirectX top-down).
   */
  readSlotRawRgba(slotKey) {
    const slot = this.slots.get(slotKey);
    if (!slot || !slot.lastBakedRT) return null;

    const { width, height } = slot;
    const raw = new Uint8Array(width * height * 4);
    this.renderer.readRenderTargetPixels(slot.lastBakedRT, 0, 0, width, height, raw);

    const topDown = new Uint8Array(width * height * 4);
    const rowBytes = width * 4;
    for (let y = 0; y < height; y++) {
      const srcOff = (height - 1 - y) * rowBytes;
      topDown.set(raw.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
    }
    return { width, height, rgba: topDown };
  }

  /**
   * Read baked pixels from a slot as an upright straight-alpha PNG Blob (zero canvas premultiplication).
   */
  async readSlotAsPngBlob(slotKey) {
    const raw = this.readSlotRawRgba(slotKey);
    if (!raw) return null;
    return encodeStraightRgbaToPngBlob(raw.rgba, raw.width, raw.height);
  }

  /**
   * Read baked texture + overlap mask downsampled on GPU to maxDim for fast real-time UV previews
   * (uses mipmapped displayRT & maskRT for clean anti-aliased thumbnails).
   */
  readSlotPreviewPixels(slotKey, maxDim = 384) {
    const slot = this.slots.get(slotKey);
    if (!slot || !slot.lastBakedRT) return null;

    const scale = Math.min(1, maxDim / Math.max(slot.width, slot.height));
    const pw = Math.max(32, Math.round(slot.width * scale));
    const ph = Math.max(32, Math.round(slot.height * scale));

    const renderer = this.renderer;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    const colorRT = this._getPreviewRT(pw, ph);
    this.copyMat.uniforms.uTex.value = slot.displayRT.texture;
    this.quadMesh.material = this.copyMat;
    renderer.setRenderTarget(colorRT);
    renderer.render(this.quadScene, this.orthoCam);
    const color = new Uint8Array(pw * ph * 4);
    renderer.readRenderTargetPixels(colorRT, 0, 0, pw, ph, color);

    this.copyMat.uniforms.uTex.value = slot.maskRT.texture;
    renderer.setRenderTarget(colorRT);
    renderer.render(this.quadScene, this.orthoCam);
    const mask = new Uint8Array(pw * ph * 4);
    renderer.readRenderTargetPixels(colorRT, 0, 0, pw, ph, mask);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;

    return { width: pw, height: ph, nativeWidth: slot.width, nativeHeight: slot.height, color, mask };
  }

  disposeSlot(slotKey) {
    const slot = this.slots.get(slotKey);
    if (!slot) return;
    slot.rtA.dispose();
    slot.rtB.dispose();
    slot.displayRT.dispose();
    slot.maskRT.dispose();
    slot.maskTmpRT.dispose();
    slot.manualMaskRT?.dispose();
    slot.baseTexture.dispose();
    slot.excludeTexture?.dispose();
    this.slots.delete(slotKey);
  }

  disposeAll() {
    for (const k of Array.from(this.slots.keys())) {
      this.disposeSlot(k);
    }
    for (const rt of this._previewRTs.values()) {
      rt.dispose();
    }
    this._previewRTs.clear();
  }

  dispose() {
    this.disposeAll();
    this.quadGeo.dispose();
    this.dummyBlackTex.dispose();
    this.dummyTransparentTex.dispose();
    this.projDepthRT.dispose();
    this.baseCoatMat.dispose();
    this.baseCoatUvMat.dispose();
    this.copyMat.dispose();
    this.touchupMat.dispose();
    this.decalMat.dispose();
    this.projDepthMat.dispose();
    this.manualMaskMat.dispose();
    this.overlapMat.dispose();
    this.dilationMat.dispose();
    this.maskGrowMat.dispose();
  }
}
