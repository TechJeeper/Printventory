'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { parseLylMesh, primitiveMesh, buildLylScene } = require('./parse-lyl-scene');

const enc = (s) => new TextEncoder().encode(s);

function lylmesh(positions, normals = []) {
  const buf = Buffer.alloc(16 + (positions.length + normals.length) * 8);
  buf.write('LYLMSH1\0', 0, 'latin1');
  buf.writeUInt32LE(positions.length, 8);
  buf.writeUInt32LE(normals.length, 12);
  [...positions, ...normals].forEach((v, i) => buf.writeDoubleLE(v, 16 + i * 8));
  return new Uint8Array(buf);
}

function binaryStl(triangles) {
  const buf = Buffer.alloc(84 + triangles.length * 50);
  buf.writeUInt32LE(triangles.length, 80);
  triangles.forEach((tri, t) => {
    tri.flat().forEach((v, j) => buf.writeFloatLE(v, 84 + t * 50 + 12 + j * 4));
  });
  return new Uint8Array(buf);
}

function bounds(p) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      mn[k] = Math.min(mn[k], p[i + k]);
      mx[k] = Math.max(mx[k], p[i + k]);
    }
  }
  return { mn, mx };
}

function signedVolume(p) {
  let v = 0;
  for (let i = 0; i < p.length; i += 9) {
    const [a, b, c, d, e, f, g, h, k] = p.subarray(i, i + 9);
    v += (a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g)) / 6;
  }
  return v;
}

function closeTo(actual, expected, eps = 1e-3) {
  assert.ok(Math.abs(actual - expected) < eps, `${actual} !~ ${expected}`);
}

function project(nodes, assets = []) {
  return enc(JSON.stringify({
    schema: 'com.layerling.project',
    assets,
    sceneStateId: 's2',
    states: [
      { id: 's1', rootNodeIds: [], nodes: [] },
      { id: 's2', rootNodeIds: nodes.filter((n) => !n.child).map((n) => n.nodeId), nodes }
    ]
  }));
}

// A 2 x 1 x 3 (w x h x d) tent in Layerling's local frame: Y-up, centred X/Z, base at Y=0.
const TENT = [-1, 0, -1.5, 1, 0, -1.5, 0, 1, 1.5];

describe('parseLylMesh', () => {
  test('reads float64 triangle soup and ignores normals', () => {
    const p = parseLylMesh(lylmesh(TENT, [0, 1, 0, 0, 1, 0, 0, 1, 0]));
    assert.equal(p.length, 9);
    assert.deepEqual(Array.from(p), TENT);
  });

  test('rejects a bad header or a truncated body', () => {
    assert.throws(() => parseLylMesh(enc('NOTAMESH12345678')), /bad header/);
    const bytes = lylmesh(TENT);
    assert.throws(() => parseLylMesh(bytes.subarray(0, bytes.length - 8)), /truncated/);
  });
});

describe('buildLylScene', () => {
  test('places a derived mesh at its node, scaled to the node size, in Z-up', () => {
    const entries = {
      'project.json': project(
        [{
          nodeId: 's2/object/a',
          definition: { name: 'Tent', x: 10, z: 20, elevation: 5, width: 4, height: 1, depth: 3 },
          importedMesh: { meshAssetId: 'm1', baseWidth: 2, baseHeight: 1, baseDepth: 3 }
        }],
        [{ id: 'm1', kind: 'derived-mesh', path: 'assets/derived-mesh/m1.lylmesh' }]
      ),
      'assets/derived-mesh/m1.lylmesh': lylmesh(TENT)
    };
    const [mesh] = buildLylScene(entries);
    const { mn, mx } = bounds(mesh.positions);
    // X: centre 10, width 4 (doubled). Z-up Y = -Layerling Z: centre -20. Z-up Z = elevation..+height.
    closeTo(mn[0], 8); closeTo(mx[0], 12);
    closeTo(mn[1], -21.5); closeTo(mx[1], -18.5);
    closeTo(mn[2], 5); closeTo(mx[2], 6);
  });

  test('normalises an imported STL (Z-up, any origin) before placing it', () => {
    const stl = binaryStl([[[100, 200, 50], [104, 200, 50], [100, 206, 52]]]);
    const entries = {
      'project.json': project(
        [{
          nodeId: 's2/object/s',
          definition: { x: 0, z: 0, elevation: 0, width: 4, height: 2, depth: 6 },
          importedMesh: { sourceAssetId: 'src', baseWidth: 4, baseHeight: 2, baseDepth: 6 }
        }],
        [{ id: 'src', kind: 'source', path: 'assets/source/a.stl' }]
      ),
      'assets/source/a.stl': stl
    };
    const [mesh] = buildLylScene(entries);
    const { mn, mx } = bounds(mesh.positions);
    closeTo(mn[0], -2); closeTo(mx[0], 2);
    closeTo(mn[1], -3); closeTo(mx[1], 3);
    closeTo(mn[2], 0); closeTo(mx[2], 2);
  });

  test('uses only the current state and skips hidden objects, holes and group children', () => {
    const entries = {
      'project.json': project([
        { nodeId: 's2/object/box', definition: { kind: 'box', x: 0, z: 0, width: 2, depth: 2, height: 2 } },
        { nodeId: 's2/object/hid', definition: { kind: 'box', hidden: true, width: 2, depth: 2, height: 2 } },
        { nodeId: 's2/object/hole', definition: { kind: 'cylinder', hole: true, width: 1, depth: 1, height: 3 } },
        { nodeId: 's2/object/box/group/child', child: true, definition: { kind: 'box', width: 9, depth: 9, height: 9 } }
      ])
    };
    const meshes = buildLylScene(entries);
    assert.equal(meshes.length, 1);
    closeTo(signedVolume(meshes[0].positions), 8);
  });

  test('throws a clear error when nothing can be drawn', () => {
    const entries = {
      'project.json': project([{ nodeId: 's2/object/t', definition: { kind: 'text', width: 5, depth: 1, height: 1 } }])
    };
    assert.throws(() => buildLylScene(entries), /No drawable objects found in LYL project \(unsupported: text\)/);
    assert.throws(() => buildLylScene({}), /no project\.json/);
  });
});

describe('primitiveMesh', () => {
  const cases = [
    ['box', {}, 10 * 20 * 5],
    ['roundedBox', { cornerFillet: 2 }, 10 * 20 * 5 - (4 - Math.PI) * 4 * 5],
    ['cylinder', {}, Math.PI * 5 * 10 * 5],
    ['cone', {}, (Math.PI * 5 * 10 * 5) / 3],
    ['pyramid', {}, (10 * 20 * 5) / 3],
    ['sphere', {}, (4 / 3) * Math.PI * 5 * 10 * 2.5]
  ];
  for (const [kind, extra, expected] of cases) {
    test(`${kind} faces outward with about the right volume`, () => {
      const p = primitiveMesh({ kind, width: 10, depth: 20, height: 5, ...extra });
      const v = signedVolume(p);
      assert.ok(v > 0, `${kind} is inside out`);
      assert.ok(Math.abs(v - expected) / expected < 0.03, `${kind} volume ${v} vs ${expected}`);
    });
  }

  test('returns null for unknown kinds or zero size', () => {
    assert.equal(primitiveMesh({ kind: 'text', width: 1, depth: 1, height: 1 }), null);
    assert.equal(primitiveMesh({ kind: 'box', width: 0, depth: 1, height: 1 }), null);
  });
});
