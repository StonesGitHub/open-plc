import { Box3, Matrix4, Vector3 } from 'three'
import type { PlantDevice, PlantFrame } from './plant.ts'

export const mechanicalLimit = 8 * 1024 * 1024
const triangles = 100_000
export const scales = { mm: 1, cm: 10, m: 1000, in: 25.4 }
export const directions = ['X', 'Y', 'Z'] as const
type Axis = (typeof directions)[number]
export type Unit = keyof typeof scales
export type Binding = {
  unit: Unit
  offset: [number, number, number]
  driver?: Pick<PlantDevice, 'id' | 'command' | 'feedback'>
  motion: 'slide' | 'rotate'
  axis: Axis
  travel: number
}
export type Part = { name: string; vertices: Float32Array; bounds: Box3 }
export function defaultBinding(unit: Unit = 'mm'): Binding {
  return { unit, offset: [0, 0, 0], motion: 'slide', axis: 'X', travel: 100 }
}

function validateNumber(n: number) {
  if (!Number.isFinite(n) || Math.abs(n) > 1e7) throw Error('顶点坐标无效或超过 1000 万个模型单位')
  return n
}
function xyz(values: string[]) {
  if (values.length !== 3) throw Error('每个顶点仅支持 X、Y、Z 三个坐标')
  return values.map((v) =>
    validateNumber(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v) ? Number(v) : NaN),
  )
}
function part(name: string, values: number[]) {
  const vertices = new Float32Array(values)
  const bounds = new Box3().setFromArray(vertices)
  if (!vertices.length || bounds.getSize(new Vector3()).length() === 0)
    throw Error('部件没有有效的空间范围')
  return { name: name.slice(0, 80), vertices, bounds }
}
function parseObj(text: string, name: string) {
  const output: Part[] = []
  const points: number[][] = []
  let values: number[] = []
  let count = 0
  function flush() {
    if (!values.length) return
    if (output.length >= 32) throw Error('每个场景最多载入 32 个机械部件')
    output.push(part(name, values))
    values = []
  }
  for (const row of text.split(/\r?\n/)) {
    const line = row.split('#', 1)[0].trim()
    if (!line) continue
    if (line.length > 4096) throw Error('OBJ 单行过长，请先三角化')
    const [key, ...args] = line.split(/\s+/)
    switch (key) {
      case 'o':
      case 'g':
        flush()
        name = args.join(' ') || '未命名部件'
        break
      case 'v':
        if (points.length >= triangles * 3) throw Error('OBJ 顶点超过 30 万个')
        points.push(xyz(args))
        break
      case 'f': {
        if (args.length !== 3 && args.length !== 4) throw Error('仅支持三角面或凸四边面，请先三角化')
        const face = args.map((v) => {
          if (!/^-?\d+(?:\/(?:-?\d+)?(?:\/-?\d+)?)?$/.test(v)) throw Error('OBJ 顶点索引格式无效')
          const index = Number(v.split('/')[0])
          const point = points[index < 0 ? points.length + index : index - 1]
          if (!point) throw Error('OBJ 引用了不存在的顶点')
          return point
        })
        count += args.length - 2
        if (count > triangles) throw Error('机械网格超过 10 万个三角面')
        values.push(...face[0], ...face[1], ...face[2])
        if (face.length === 4) values.push(...face[0], ...face[2], ...face[3])
        break
      }
      // Never interpret material paths or load external files.
      case 'usemtl':
      case 'mtllib':
      case 'vt':
      case 'vn':
      case 's':
        break
      default:
        throw Error('OBJ 存在不支持的指令，请导出为三角网格')
    }
  }
  flush()
  if (!output.length) throw Error('OBJ 中未找到三角面')
  return output
}

function parseAsciiStl(text: string) {
  const values: number[] = []
  const expected = [
    'solid',
    'facet',
    'outer',
    'vertex',
    'vertex',
    'vertex',
    'endloop',
    'endfacet',
    'endsolid',
  ]
  let state = 0
  for (const row of text.split(/\r?\n/)) {
    if (!row.trim()) continue
    if (row.length > 4096) throw Error('STL 单行过长')
    const [key, ...args] = row.trim().split(/\s+/)
    if (state === 1 && key === 'endsolid') state = 8
    if (key !== expected[state]) throw Error('STL 结构或面数量无效')
    if (key === 'outer' && args[0] !== 'loop') throw Error('STL 缺少面边界')
    if (key === 'vertex') {
      if (values.length >= triangles * 9) throw Error('机械网格超过 10 万个三角面')
      values.push(...xyz(args))
    }
    state = state === 7 ? 1 : state + 1
  }
  if (state !== 9 || !values.length) throw Error('STL 记录不完整')
  return values
}

export function readMesh(name: string, buffer: ArrayBuffer): Part[] {
  if (!buffer.byteLength || buffer.byteLength > mechanicalLimit) throw Error('机械文件为空或超过 8 MiB')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  if (/\.obj$/i.test(name)) return parseObj(decoder.decode(buffer), name)
  if (!/\.stl$/i.test(name)) throw Error('请提供 OBJ 或 STL 网格')
  const view = new DataView(buffer)
  const count = buffer.byteLength >= 84 ? view.getUint32(80, true) : 0
  if (count && buffer.byteLength === 84 + 50 * count) {
    if (count > triangles) throw Error('机械网格超过 10 万个三角面')
    const values = []
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < 9; j++) values.push(validateNumber(view.getFloat32(96 + 50 * i + j * 4, true)))
    }
    return [part(name, values)]
  }
  try {
    return [part(name, parseAsciiStl(decoder.decode(buffer)))]
  } catch (e) {
    if (e instanceof TypeError) throw Error('STL 文件编码或二进制长度无效')
    throw e
  }
}

const axis = { X: new Vector3(1, 0, 0), Y: new Vector3(0, 1, 0), Z: new Vector3(0, 0, 1) }
export function pose(part: Part, binding: Binding, amount: number) {
  const { unit, offset, motion, travel } = binding
  const factor = scales[unit]
  const center = part.bounds.getCenter(new Vector3()).multiplyScalar(factor)
  const dir = axis[binding.axis]
  const target = center.clone().add(new Vector3(...offset))
  const matrix = new Matrix4().makeScale(factor, factor, factor)
  if (motion === 'slide') target.addScaledVector(dir, amount * travel)
  else {
    matrix.premultiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z))
    matrix.premultiply(new Matrix4().makeRotationAxis(dir, (amount * travel * Math.PI) / 180))
  }
  if (motion === 'slide') target.sub(center)
  matrix.premultiply(new Matrix4().makeTranslation(target.x, target.y, target.z))
  return { matrix, bounds: part.bounds.clone().applyMatrix4(matrix), amount }
}

export function mechanicalState(
  parts: Part[],
  bindings: Binding[],
  devices: PlantDevice[],
  frame?: PlantFrame,
) {
  const lost: number[] = []
  const poses = parts.map((part, i) => {
    const b = bindings[i]
    const d = b.driver
    let amount = 0
    if (d) {
      const progress = frame?.progress[d.id]
      if (
        !devices.some((v) => v.id === d.id && v.command === d.command && v.feedback === d.feedback) ||
        (frame && !(typeof progress === 'number' && progress >= 0 && progress <= 1))
      )
        lost.push(i)
      else amount = progress ?? 0
    }
    return pose(part, b, amount)
  })
  const pairs: [number, number][] = []
  for (let i = 0; i < poses.length; i++)
    for (let j = 0; j < i; j++) {
      const size = poses[i].bounds.clone().intersect(poses[j].bounds).getSize(new Vector3())
      if (Math.min(size.x, size.y, size.z) > 1e-6) pairs.push([j, i])
    }
  return { poses, pairs, lost }
}
export type MechanicalState = ReturnType<typeof mechanicalState>

// Bind to the ordered, triangulated geometry and the identities of the devices.
// Timing and captured frames may legitimately change between trials.
async function fingerprint(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}
async function modelKey(parts: Part[]) {
  const keys = await Promise.all(
    parts.map(async (part) => [
      part.name,
      await fingerprint(new Uint8Array(part.vertices.slice().buffer)),
    ]),
  )
  return fingerprint(new TextEncoder().encode(JSON.stringify(keys)))
}
function deviceKey(devices: PlantDevice[]) {
  const names = devices
    .map((d) => [d.id, d.kind, d.name, d.command, d.feedback])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return fingerprint(new TextEncoder().encode(JSON.stringify(names)))
}
function only(value: unknown, keys: string[]) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => keys.includes(k))
  )
}
function verifyBindings(devices: PlantDevice[], parts: Part[], bindings: Binding[]) {
  if (!Array.isArray(bindings) || bindings.length !== parts.length)
    throw Error('机械部件与绑定数量不一致')
  for (const [i, b] of bindings.entries()) {
    if (
      !only(b, ['offset', 'unit', 'driver', 'motion', 'axis', 'travel']) ||
      typeof b.unit !== 'string' ||
      !Object.hasOwn(scales, b.unit) ||
      !directions.includes(b.axis) ||
      !['slide', 'rotate'].includes(b.motion) ||
      !Number.isFinite(b.travel) ||
      Math.abs(b.travel) > 1e6 ||
      !Array.isArray(b.offset) ||
      b.offset.length !== 3 ||
      b.offset.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e7)
    )
      throw Error('部件 ' + (i + 1) + ' 的运动参数无效')
    const d = b.driver
    if (
      d !== undefined &&
      (!only(d, ['id', 'command', 'feedback']) ||
        !devices.some((v) => d.id === v.id && d.command === v.command && d.feedback === v.feedback))
    )
      throw Error('部件 ' + (i + 1) + ' 的设备或端口不匹配')
  }
  return bindings
}
const format = 'openplc.mechanics.v1'
export async function saveBindings(devices: PlantDevice[], parts: Part[], bindings: Binding[]) {
  verifyBindings(devices, parts, bindings)
  return { format, model: await modelKey(parts), devices: await deviceKey(devices), bindings }
}
export async function loadBindings(devices: PlantDevice[], parts: Part[], text: string) {
  if (text.length > 256 * 1024) throw Error('机械绑定文件过大')
  const obj = JSON.parse(text)
  if (!only(obj, ['format', 'model', 'devices', 'bindings']) || obj.format !== format)
    throw Error('机械绑定文件版本或字段无效')
  if (obj.model !== (await modelKey(parts))) throw Error('机械模型或部件顺序不匹配')
  if (obj.devices !== (await deviceKey(devices))) throw Error('设备清单、标识或端口不匹配')
  return verifyBindings(devices, parts, obj.bindings)
}
