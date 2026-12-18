// Wrapped in a function: parse-worker.js importScripts this next to other modules that
// share the worker's global scope (parse-lys-geometry.js also declares `api`).
(function () {
'use strict';

/**
 * Build the visible scene of a Layerling .lyl project as triangle soups.
 *
 * A .lyl is a ZIP holding project.json plus assets:
 *   assets/derived-mesh/*.lylmesh  meshes Layerling computed (groups, edited shapes)
 *   assets/source/*.stl            STLs the user imported
 *   thumbnail.png                  (newer versions only)
 *
 * project.json lists states; `sceneStateId` names the current one. Its root
 * nodes are the visible objects. Each node's `definition` places the object
 * (x, z centre; elevation = bottom; width/depth/height size; rotation degrees)
 * in Layerling's Y-up frame. `importedMesh` points at its geometry, sized
 * baseWidth x baseHeight x baseDepth. Nodes with no mesh are parametric
 * primitives (box, roundedBox, cylinder, ...) and are generated here.
 *
 * .lylmesh: "LYLMSH1\0", uint32 position count, uint32 normal count, then
 * float64 positions (unindexed triangles, Y-up, centred on X/Z, base at Y=0)
 * and float64 normals.
 *
 * Output positions are Float32Array triangle soups in Z-up (Printventory's frame).
 */

const LYLMESH_MAGIC = 'LYLMSH1\0';
const DEG = Math.PI / 180;

function asciiAt(data, offset, length) {
  let s = '';
  for (let i = 0; i < length; i++) s += String.fromCharCode(data[offset + i]);
  return s;
}

/** Decode a .lylmesh blob into Y-up float positions (unindexed triangles). */
function parseLylMesh(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 16 || asciiAt(bytes, 0, 8) !== LYLMESH_MAGIC) {
    throw new Error('Not a Layerling mesh (bad header)');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const positionCount = view.getUint32(8, true);
  const normalCount = view.getUint32(12, true);
  const needed = 16 + (positionCount + normalCount) * 8;
  if (positionCount % 9 !== 0 || bytes.length < needed) {
    throw new Error('Layerling mesh is truncated or malformed');
  }
  const positions = new Float32Array(positionCount);
  for (let i = 0; i < positionCount; i++) positions[i] = view.getFloat64(16 + i * 8, true);
  return positions;
}

/** Binary or ASCII STL -> Z-up float positions. Minimal: the worker has STLLoader, tests do not. */
function parseStlPositions(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 84) {
    const tris = view.getUint32(80, true);
    if (tris > 0 && 84 + tris * 50 <= bytes.length) {
      const out = new Float32Array(tris * 9);
      for (let t = 0; t < tris; t++) {
        const o = 84 + t * 50 + 12;
        for (let j = 0; j < 9; j++) out[t * 9 + j] = view.getFloat32(o + j * 4, true);
      }
      return out;
    }
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  const nums = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  let m;
  while ((m = re.exec(text))) nums.push(+m[1], +m[2], +m[3]);
  if (nums.length < 9) throw new Error('STL has no triangles');
  return new Float32Array(nums.length - (nums.length % 9)).map((_, i) => nums[i]);
}

/** Z-up STL -> Layerling local frame: Y-up, centred on X/Z, base at Y=0. */
function stlToLocal(positions) {
  const out = new Float32Array(positions.length);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  for (let i = 0; i < positions.length; i += 3) {
    // (x, y, z) Z-up -> (x, z, -y) Y-up: a rotation, so nothing is mirrored.
    out[i] = positions[i] - cx;
    out[i + 1] = positions[i + 2] - minZ;
    out[i + 2] = -(positions[i + 1] - cy);
  }
  return out;
}

// ---------- parametric primitives (local frame: Y-up, centred X/Z, base at Y=0) ----------

// Builders list corners clockwise; emit them reversed so faces point outward.
function pushTri(out, a, b, c) {
  out.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
}

/** Convex outline (XZ, counter-clockwise seen from +Y) extruded from y=0 to y=h. */
function prism(outline, h) {
  const out = [];
  const n = outline.length;
  for (let i = 1; i < n - 1; i++) {
    const [ax, az] = outline[0], [bx, bz] = outline[i], [cx, cz] = outline[i + 1];
    pushTri(out, [ax, h, az], [cx, h, cz], [bx, h, bz]);
    pushTri(out, [ax, 0, az], [bx, 0, bz], [cx, 0, cz]);
  }
  for (let i = 0; i < n; i++) {
    const [ax, az] = outline[i], [bx, bz] = outline[(i + 1) % n];
    pushTri(out, [ax, 0, az], [bx, h, bz], [bx, 0, bz]);
    pushTri(out, [ax, 0, az], [ax, h, az], [bx, h, bz]);
  }
  return out;
}

function ellipseOutline(w, d, segments) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = -(i / segments) * Math.PI * 2;
    pts.push([Math.cos(a) * w / 2, Math.sin(a) * d / 2]);
  }
  return pts;
}

function roundedRectOutline(w, d, r, segments) {
  const rr = Math.max(0, Math.min(r || 0, w / 2, d / 2));
  if (rr <= 1e-6) return [[w / 2, d / 2], [w / 2, -d / 2], [-w / 2, -d / 2], [-w / 2, d / 2]];
  // Same direction as ellipseOutline: angle decreasing. Each corner sweeps a quarter turn
  // from its start angle.
  const corners = [
    [w / 2 - rr, d / 2 - rr, Math.PI / 2],
    [w / 2 - rr, -d / 2 + rr, 0],
    [-w / 2 + rr, -d / 2 + rr, -Math.PI / 2],
    [-w / 2 + rr, d / 2 - rr, -Math.PI]
  ];
  const pts = [];
  for (const [cx, cz, a0] of corners) {
    for (let s = 0; s <= segments; s++) {
      const a = a0 - (s / segments) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * rr, cz + Math.sin(a) * rr]);
    }
  }
  return pts;
}

function cone(ring, h, topScale) {
  const out = [];
  const segments = ring.length;
  for (let i = 0; i < segments; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % segments];
    pushTri(out, [0, 0, 0], [ax, 0, az], [bx, 0, bz]);
    if (topScale > 0) {
      pushTri(out, [0, h, 0], [bx * topScale, h, bz * topScale], [ax * topScale, h, az * topScale]);
      pushTri(out, [ax, 0, az], [ax * topScale, h, az * topScale], [bx * topScale, h, bz * topScale]);
      pushTri(out, [ax, 0, az], [bx * topScale, h, bz * topScale], [bx, 0, bz]);
    } else {
      pushTri(out, [ax, 0, az], [0, h, 0], [bx, 0, bz]);
    }
  }
  return out;
}

function sphere(w, d, h, segments) {
  const out = [];
  const rings = Math.max(6, segments >> 1);
  const pt = (i, j) => {
    const theta = (i / rings) * Math.PI;
    const phi = -(j / segments) * Math.PI * 2;
    return [Math.sin(theta) * Math.cos(phi) * w / 2, h / 2 + Math.cos(theta) * h / 2, Math.sin(theta) * Math.sin(phi) * d / 2];
  };
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segments; j++) {
      const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), e = pt(i, j + 1);
      if (i > 0) pushTri(out, a, e, c);
      if (i < rings - 1) pushTri(out, a, c, b);
    }
  }
  return out;
}

/** Local mesh for a native shape, or null when the kind is unknown. */
function primitiveMesh(def) {
  const w = Number(def.width) || Number(def.size) || 0;
  const d = Number(def.depth) || Number(def.size) || 0;
  const h = Number(def.height) || 0;
  if (!(w > 0 && d > 0 && h > 0)) return null;
  const kind = String(def.kind || '').toLowerCase();
  let tris;
  switch (kind) {
    case 'box':
    case 'cube':
      tris = prism(roundedRectOutline(w, d, 0, 1), h);
      break;
    case 'roundedbox':
      tris = prism(roundedRectOutline(w, d, Number(def.cornerFillet) || 0, 8), h);
      break;
    case 'cylinder':
      tris = prism(ellipseOutline(w, d, 48), h);
      break;
    case 'cone':
      tris = cone(ellipseOutline(w, d, 48), h, 0);
      break;
    case 'pyramid':
      tris = cone(roundedRectOutline(w, d, 0, 1), h, 0);
      break;
    case 'sphere':
    case 'ellipsoid':
      tris = sphere(w, d, h, 32);
      break;
    default:
      return null;
  }
  return new Float32Array(tris);
}

// ---------- placement ----------

function rotationMatrix(def) {
  // Degrees, applied X then Y then Z (three.js 'XYZ' Euler); Layerling is three.js based.
  const ax = (Number(def.rotationX) || 0) * DEG;
  const ay = (Number(def.rotation) || 0) * DEG;
  const az = (Number(def.rotationZ) || 0) * DEG;
  const cx = Math.cos(ax), sx = Math.sin(ax);
  const cy = Math.cos(ay), sy = Math.sin(ay);
  const cz = Math.cos(az), sz = Math.sin(az);
  // R = Rx * Ry * Rz
  return [
    cy * cz, -cy * sz, sy,
    cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy,
    sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy
  ];
}

/** Scale a local mesh to the node size, rotate, move into place, convert Y-up -> Z-up. */
function placeMesh(local, def, base) {
  const sx = base.width > 0 && def.width > 0 ? def.width / base.width : 1;
  const sy = base.height > 0 && def.height > 0 ? def.height / base.height : 1;
  const sz = base.depth > 0 && def.depth > 0 ? def.depth / base.depth : 1;
  const r = rotationMatrix(def);
  const tx = Number(def.x) || 0, ty = Number(def.elevation) || 0, tz = Number(def.z) || 0;
  const out = new Float32Array(local.length);
  for (let i = 0; i < local.length; i += 3) {
    const x = local[i] * sx, y = local[i + 1] * sy, z = local[i + 2] * sz;
    const wx = r[0] * x + r[1] * y + r[2] * z + tx;
    const wy = r[3] * x + r[4] * y + r[5] * z + ty;
    const wz = r[6] * x + r[7] * y + r[8] * z + tz;
    // Y-up -> Z-up: (x, y, z) -> (x, -z, y)
    out[i] = wx;
    out[i + 1] = -wz;
    out[i + 2] = wy;
  }
  return out;
}

function boundsOf(local) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < local.length; i += 3) {
    const x = local[i], y = local[i + 1], z = local[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { width: maxX - minX, height: maxY - minY, depth: maxZ - minZ };
}

function decodeText(bytes) {
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * entries: { [zipPath]: Uint8Array } (at least project.json and the assets it names).
 * Returns [{ name, color, positions: Float32Array (Z-up) }]. Throws when nothing is drawable.
 */
function buildLylScene(entries, options = {}) {
  const parseStl = typeof options.parseStl === 'function' ? options.parseStl : parseStlPositions;
  const projectBytes = entries['project.json'];
  if (!projectBytes) throw new Error('LYL file has no project.json');
  let project;
  try {
    project = JSON.parse(decodeText(projectBytes));
  } catch (e) {
    throw new Error('LYL project.json is not valid JSON');
  }
  const states = Array.isArray(project.states) ? project.states : [];
  const state = states.find((s) => s && s.id === project.sceneStateId) || states[states.length - 1];
  if (!state || !Array.isArray(state.nodes)) throw new Error('LYL project has no scene');

  const assetPath = new Map();
  for (const a of Array.isArray(project.assets) ? project.assets : []) {
    if (a && a.id && a.path) assetPath.set(a.id, a.path);
  }
  const nodesById = new Map(state.nodes.map((n) => [n.nodeId, n]));
  const rootIds = Array.isArray(state.rootNodeIds) && state.rootNodeIds.length
    ? state.rootNodeIds
    : state.nodes.filter((n) => !String(n.nodeId || '').includes('/group/')).map((n) => n.nodeId);

  const cache = new Map();
  const loadAsset = (id, kind) => {
    const key = `${kind}:${id}`;
    if (cache.has(key)) return cache.get(key);
    const p = assetPath.get(id);
    const bytes = p ? entries[p] : null;
    let local = null;
    if (bytes) {
      local = kind === 'mesh' ? parseLylMesh(bytes) : stlToLocal(parseStl(bytes));
    }
    cache.set(key, local);
    return local;
  };

  const meshes = [];
  const skipped = [];
  for (const id of rootIds) {
    const node = nodesById.get(id);
    const def = node && node.definition;
    if (!def || def.hidden || def.hole) continue;
    const im = node.importedMesh || {};
    let local = null;
    let base = null;
    try {
      if (im.meshAssetId) local = loadAsset(im.meshAssetId, 'mesh');
      if (!local && im.sourceAssetId) local = loadAsset(im.sourceAssetId, 'stl');
    } catch (e) {
      local = null;
    }
    if (local) {
      const b = boundsOf(local);
      base = {
        width: Number(im.baseWidth) || b.width,
        height: Number(im.baseHeight) || b.height,
        depth: Number(im.baseDepth) || b.depth
      };
    } else {
      local = primitiveMesh(def);
      if (local) base = boundsOf(local);
    }
    if (!local || local.length < 9) {
      skipped.push(def.kind || node.objectType || 'unknown');
      continue;
    }
    meshes.push({ name: def.name || def.kind || 'object', color: def.color || null, positions: placeMesh(local, def, base) });
  }
  if (!meshes.length) {
    const why = skipped.length ? ` (unsupported: ${[...new Set(skipped)].join(', ')})` : '';
    throw new Error(`No drawable objects found in LYL project${why}`);
  }
  return meshes;
}

const api = { parseLylMesh, parseStlPositions, stlToLocal, primitiveMesh, placeMesh, buildLylScene };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof self !== 'undefined') {
  self.parseLylScene = api;
}
})();
