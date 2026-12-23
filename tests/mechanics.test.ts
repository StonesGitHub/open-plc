import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Vector3 } from 'three'
import { defaultBinding, mechanicalLimit, mechanicalState, pose, readMesh } from '../shared/mechanics.ts'
import { defaultSource } from '../shared/engine.ts'
import { recommendDevices, runPlant } from '../shared/plant.ts'

const array = (s: string) => new TextEncoder().encode(s).buffer
const flat = 'v 0 0 0\nv 2 0 0\nv 2 1 0\nv 0 1 0\n'
test('机械 OBJ · 部件、负索引、四边面及材质路径隔离', () => {
  const obj =
    'mtllib http://example.invalid/custom.mtl\no deck\n' +
    flat +
    'f 1//2 2//3 3//4 4//5\ng arm\nf -3/1 -2/2 -1/3\n'
  const parts = readMesh('fixture.OBJ', array(obj))
  assert.equal(parts.length, 2)
  assert.equal(parts[0].name, 'deck')
  assert.equal(parts[0].vertices.length, 18)
  assert.deepEqual(parts[1].bounds.max.toArray(), [2, 1, 0])
  assert.equal(parts[1].name, 'arm')
  assert.throws(() => readMesh('a.obj', array(flat + 'f 1 2 5')), /不存在/)
  assert.throws(() => readMesh('a.obj', array('v 0 1 NaN')), /坐标/)
  assert.throws(() => readMesh('a.obj', array(flat + 'l 1 2')), /不支持/)
  assert.throws(() => readMesh('a.obj', array(flat + 'o g\nf 1 2 3\n'.repeat(33))), /32 个/)
})

test('机械 STL · 文本、solid 开头二进制及异常数据', () => {
  const text =
    'solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 2 0 0\nvertex 2 1 0\nendloop\nendfacet\nendsolid a'
  const ascii = readMesh('triangle.stl', array(text))[0]
  const bin = new ArrayBuffer(134)
  new Uint8Array(bin).set(new TextEncoder().encode('solid a'))
  const view = new DataView(bin)
  view.setUint32(80, 1, true)
  ascii.vertices.forEach((x, i) => view.setFloat32(96 + 4 * i, x, true))
  const binary = readMesh('triangle.stl', bin)[0]
  assert.deepEqual(ascii.vertices, binary.vertices)
  view.setFloat32(96, NaN, true)
  assert.throws(() => readMesh('triangle.stl', bin), /坐标/)
  assert.throws(() => readMesh('truncated.stl', bin.slice(0, 130)), /STL/)
  assert.throws(() => readMesh('truncated.stl', array(text.replace('endloop', ''))), /结构/)
  assert.throws(() => readMesh('oversize.stl', new ArrayBuffer(mechanicalLimit + 1)), /8 MiB/)
  assert.throws(() => readMesh('a.step', array(text)), /OBJ 或 STL/)
})

test('机械姿态 · 以部件中心旋转、原点缩放、负向位移和偏置', () => {
  const part = readMesh('plane.obj', array(flat + 'f 1 2 3 4'))[0]
  const shift = pose(part, { ...defaultBinding('cm'), travel: -100, axis: 'Z', offset: [2, 5, 8] }, 0.2)
  assert.deepEqual(shift.bounds.min.toArray(), [2, 5, -12])
  assert.deepEqual(shift.bounds.max.toArray(), [22, 15, -12])
  const spin = pose(part, { ...defaultBinding('m'), motion: 'rotate', axis: 'Z', travel: 180 }, 0.5)
  assert.ok(spin.bounds.getCenter(new Vector3()).distanceTo(new Vector3(1000, 500, 0)) < 1e-8)
  assert.ok(spin.bounds.getSize(new Vector3()).distanceTo(new Vector3(1000, 2000, 0)) < 1e-8)
})

test('导轨工装 · 进度、反馈缺失、接触与干涉、失效映射', () => {
  const parts = readMesh(
    'fixture.obj',
    Uint8Array.from(readFileSync(new URL('../examples/mechanics-vise.obj', import.meta.url))).buffer,
  )
  assert.equal(parts.length, 6)
  const source = defaultSource('tia')
  const devices = recommendDevices(source)
  const d = devices.find((d) => d.kind === 'cylinder')!
  const bindings = parts.map(() => defaultBinding())
  bindings[3] = { ...bindings[3], driver: d, travel: 116 }
  const frames = runPlant(source, { devices, scans: 126, fault: { kind: 'missing', deviceId: d.id } })
  const half = mechanicalState(parts, bindings, devices, frames[90])
  assert.equal(half.poses[3].amount, 0.5)
  assert.equal(frames[125].values[d.feedback], false)
  const full = mechanicalState(parts, bindings, devices, frames[125])
  assert.equal(full.poses[3].amount, 1)
  assert.equal(full.poses[3].bounds.max.x, 111)
  assert.deepEqual(full.pairs, [])
  bindings[3].travel = 160
  const over = mechanicalState(parts, bindings, devices, frames[125])
  assert.deepEqual(over.pairs, [
    [3, 4],
    [3, 5],
  ])
  const stale = mechanicalState(parts, bindings, [], frames[125])
  assert.deepEqual(stale.lost, [3])
  assert.equal(stale.poses[3].amount, 0)
})

test('机械绑定 · 仅匹配同一几何、部件顺序和设备端口，拒绝静默覆盖', async () => {
  const { saveBindings, loadBindings } = await import('../shared/mechanics.ts')
  const parts = readMesh('fixture.obj', array(flat + 'o rail\nf 1 2 3\no base\nf 1 3 4'))
  const devices = recommendDevices(defaultSource('tia'))
  const { id, command, feedback } = devices[0]
  const bindings = parts.map(() => defaultBinding())
  bindings[0] = {
    ...bindings[0],
    axis: 'Z',
    motion: 'rotate',
    unit: 'cm',
    travel: 55,
    offset: [1, 3, 5],
    driver: { id, command, feedback },
  }
  const file = await saveBindings(devices, parts, bindings)
  const raw = JSON.stringify(file)
  assert.doesNotMatch(raw, /vertices|bounds/)
  assert.deepEqual(await loadBindings(devices.slice().reverse(), parts, raw), bindings)
  await assert.rejects(loadBindings(devices, parts.slice().reverse(), raw), /机械模型/)
  const moved = readMesh(
    'fixture.obj',
    array(flat.replace('v 2 1', 'v 3 1') + 'o rail\nf 1 2 3\no base\nf 1 3 4'),
  )
  await assert.rejects(loadBindings(devices, moved, raw), /机械模型/)
  await assert.rejects(loadBindings(devices.slice(1), parts, raw), /设备清单/)
  await assert.rejects(loadBindings(devices, parts, raw.replace('"Z"', '"W"')), /参数无效/)
  await assert.rejects(loadBindings(devices, parts, raw.replace(command, 'Unknown')), /端口不匹配/)
  await assert.rejects(
    loadBindings(devices, parts, raw.replace('"travel":55', '"travel":null')),
    /参数无效/,
  )
})
