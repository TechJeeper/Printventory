const test = require('node:test');
const assert = require('node:assert');
const fflate = require('fflate');
const { Simple3MFLoader } = require('../threemf-loader-simple.js');
const { decodePaintState } = require('../threemf-mesh-extract.js');

const enc = (s) => new TextEncoder().encode(s);

function make3mf({ paint = {}, project = null, modelSettings = null } = {}) {
  const tris = [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]].map(([a, b, c], i) =>
    `<triangle v1="${a}" v2="${b}" v3="${c}"${paint[i] ? ` paint_color="${paint[i]}"` : ''}/>`).join('');
  const model = `<?xml version="1.0"?><model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
<object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices><triangles>${tris}</triangles></mesh></object>
</resources><build><item objectid="1"/></build></model>`;
  const files = { '3D/3dmodel.model': enc(model) };
  if (project) files['Metadata/project_settings.config'] = enc(JSON.stringify(project));
  if (modelSettings) files['Metadata/model_settings.config'] = enc(modelSettings);
  return fflate.zipSync(files).buffer;
}

function parse(buffer) {
  const log = console.log;
  console.log = () => {};
  try { return new Simple3MFLoader().parse(buffer); } finally { console.log = log; }
}

test('decodePaintState reads TriangleSelector leaf states', () => {
  assert.strictEqual(decodePaintState(''), 0);
  assert.strictEqual(decodePaintState('4'), 1);
  assert.strictEqual(decodePaintState('8'), 2);
  assert.strictEqual(decodePaintState('0C'), 3);
  assert.strictEqual(decodePaintState('1C'), 4);
});

test('no project colors: plain gray preview as before', () => {
  const json = parse(make3mf({ paint: { 1: '8' } }));
  assert.ok(!json.metadata.previewColored);
  assert.strictEqual(json.materials[0].color, 0xcccccc);
});

test('painted triangles get their filament color in separate groups', () => {
  const json = parse(make3mf({ paint: { 1: '8', 3: '8' }, project: { filament_colour: ['#FF0000', '#00FF00'] } }));
  assert.ok(json.metadata.previewColored);
  const colors = json.materials.map((m) => m.color).sort();
  assert.deepStrictEqual(colors, [0x00ff00, 0xff0000].sort());
  const groups = json.geometries[0].data.groups;
  assert.strictEqual(groups.length, 2);
  assert.deepStrictEqual(groups.map((g) => g.count / 3).sort(), [2, 2]);
});

test('object filament from model_settings sets the base color', () => {
  const settings = '<config><object id="1"><metadata key="extruder" value="2"/></object></config>';
  const json = parse(make3mf({ project: { filament_colour: ['#FF0000', '#0000FF'] }, modelSettings: settings }));
  assert.strictEqual(json.materials.length, 1);
  assert.strictEqual(json.materials[0].color, 0x0000ff);
});
