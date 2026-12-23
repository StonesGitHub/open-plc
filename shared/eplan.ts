import { draw } from './diagram.ts'
import type { Span } from './st.ts'
import type { Station } from './workspace.ts'
import type { DrawingPoint } from './eplan-table.ts'

type Signal = Pick<DrawingPoint, 'symbol' | 'type' | 'direction' | 'address'>
type Use = { line: number; network?: number }
export type PlcPoint = Signal & {
  declaration?: number
  tableRow?: number
  uses: Use[]
  scope: string
  caution?: string
}
export type PlcCatalog = { points: PlcPoint[]; note: string }
export const statuses = ['冲突', '仅图纸', '仅 PLC', '待核实', '字段相符'] as const
export type Check = {
  status: (typeof statuses)[number]
  drawing?: DrawingPoint
  plc?: PlcPoint
  issues: string[]
}

const nameKey = (s: string) =>
  s
    .trim()
    .replace(/^"([^"]+)"$/, '$1')
    .replace(/[a-z]/g, (c) => c.toUpperCase())
const norm = (s: string) => s.trim().toUpperCase()
const widths = new Map<string, number>([
  ['BOOL', 1],
  ['BYTE', 8],
  ['CHAR', 8],
  ['SINT', 8],
  ['USINT', 8],
  ['WORD', 16],
  ['INT', 16],
  ['UINT', 16],
  ['DWORD', 32],
  ['DINT', 32],
  ['UDINT', 32],
  ['REAL', 32],
  ['TIME', 32],
  ['LWORD', 64],
  ['LINT', 64],
  ['ULINT', 64],
  ['LREAL', 64],
])
const typeKey = (s: string) => (norm(s) === 'BOOLEAN' ? 'BOOL' : norm(s))
export function physicalAddress(s: string) {
  const m = norm(s).match(/^%?([IEQA])([XBWDL]?)\s*(\d{1,8})(?:\.([0-7]))?$/)
  if (!m) return
  const [, area, width, offset, bit] = m
  const dir = area === 'I' || area === 'E' ? 'I' : 'Q'
  const binary = !width || width === 'X'
  if (binary !== (bit !== undefined)) return
  const bits = ({ B: 8, W: 16, D: 32, L: 64 } as Record<string, number>)[width] ?? 1
  return {
    dir,
    key: dir + (binary ? '' : width) + Number(offset) + (binary ? '.' + bit : ''),
    bits,
    firstBit: Number(offset) * 8 + Number(bit ?? 0),
  }
}
function direction(s: string) {
  if (/^(?:I|E|DI|AI|IN|INPUT|EINGANG|输入|数字量?输入|模拟量?输入|VAR_INPUT)$/i.test(s)) return 'I'
  if (/^(?:Q|A|O|DO|DQ|AO|AQ|OUT|OUTPUT|AUSGANG|输出|数字量?输出|模拟量?输出|VAR_OUTPUT)$/i.test(s))
    return 'Q'
}
export function directionLabel(pin: Signal) {
  const v = direction(pin.direction) || physicalAddress(pin.address)?.dir
  return v === 'I' ? '输入' : v === 'Q' ? '输出' : pin.direction || '方向未知'
}
function atCatalog(source: string): PlcCatalog {
  const points: PlcPoint[] = []
  // Do not try to infer usage in a program rejected by the executable parser.
  // Read only literal, single-line AT declarations, outside comments, strings and pragmas.
  const masked = source.replace(
    /\(\*[\s\S]*?(?:\*\)|$)|\/\/[^\n]*|\{[^}]*\}?|'(?:''|[^'])*'?|"(?:""|[^"])*"?/g,
    (s) => s.replace(/[^\n]/g, ' '),
  )
  let scope = ''
  for (const [i, line] of masked.split('\n').entries()) {
    if (/^\s*END_VAR\b/i.test(line)) scope = ''
    const start = line.match(/^\s*(VAR(?:_INPUT|_OUTPUT|_GLOBAL)?)\b/i)
    if (start) scope = norm(start[1])
    if (!scope) continue
    const declaration = line.match(
      /^\s*([A-Za-z_]\w{0,126})\s+AT\s+(%\S{1,32})\s*:\s*(\w{1,32})\s*;\s*$/i,
    )
    if (!declaration) continue
    const [, symbol, address, type] = declaration
    points.push({
      symbol,
      address,
      type,
      scope: 'AT 静态提取',
      direction: scope === 'VAR_INPUT' || scope === 'VAR_OUTPUT' ? scope : '',
      declaration: i + 1,
      uses: [],
      caution: 'AT 声明仅静态提取，需核对原工程',
    })
  }
  return {
    points,
    note: points.length
      ? '当前程序无法完整解析。只列单行 AT 声明，不判断引用和执行行为。'
      : '当前程序无法完整解析，未找到可识别的 AT 声明。请导入 PLC 变量表。',
  }
}

export function currentCatalog(station: Station): PlcCatalog {
  const { source } = station
  if (source.length > 1048576) return { points: [], note: '当前源码超过 1 MiB，请导入 PLC 变量表。' }
  let drawing
  try {
    drawing = draw(source)
  } catch {
    return atCatalog(source)
  }
  const lineStarts = [0]
  for (const m of source.matchAll(/\n/g)) lineStarts.push(m.index + 1)
  function lineAt(pos: number) {
    let low = 0,
      high = lineStarts.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (lineStarts[mid] <= pos) low = mid + 1
      else high = mid
    }
    return low
  }
  const catalog = new Map<string, PlcPoint>()
  const { program, networks } = drawing
  for (const variable of program.variables) {
    if (variable.scope === 'VAR') continue
    const symbol = variable.name
    const field = program.layout.fields.get(symbol)
    const binding = Object.entries(station.addresses)
      .find(([k]) => nameKey(k) === nameKey(symbol))?.[1]
      ?.trim()
    // Never synthesize a physical address from the virtual rack or the order of the PLC interface.
    catalog.set(nameKey(symbol), {
      symbol,
      type: variable.type,
      address: binding || '',
      direction: variable.scope === 'VAR_INPUT' ? 'I' : 'Q',
      declaration: field && lineAt(field.nameEnd),
      uses: [],
      scope: binding ? '工位手填地址' : '当前块接口',
      caution: binding ? '工位地址须回原工程复核' : undefined,
    })
  }
  // Restrict lookups to parser-validated spans. Match individual tokens, ignoring comments and captions.
  networks.forEach(({ row, guards }, i) => {
    const record = (name: string, offset: number) => {
      const v = catalog.get(nameKey(name))
      if (v && v.uses.at(-1)?.network !== i + 1) v.uses.push({ network: i + 1, line: lineAt(offset) })
    }
    const inspect = (s: Span) => {
      const text = source.slice(s.start, s.end)
      for (const m of text.matchAll(/\(\*[\s\S]*?\*\)|\/\/[^\n]*|#?([A-Za-z_]\w*)/g))
        if (m[1]) record(m[1], s.start + m.index)
    }
    if (row.kind === 'write') {
      record(row.dest.name, row.operand.start)
      inspect(row.value)
    } else {
      inspect(row.input)
      if (row.pt) inspect(row.pt)
      for (const output of row.outputs) record(output.split(' → ')[1], row.start)
    }
    for (const guard of guards) inspect(guard.test)
  })
  return {
    points: [...catalog.values()],
    note: '仅核对当前副本的输入输出。网络编号对应工作台 LAD。未绑定的接口没有物理地址，虚拟机架默认地址不作证据。',
  }
}

// Keep the exported tag and the local interface separate even if they share a name.
// Navigation from a tag is only a cross-reference, never proof of an actual call-site binding.
export function tagCatalog(
  tags: (Signal & { row?: number })[],
  scope: string,
  current: PlcCatalog,
): PlcCatalog {
  const local = new Map(current.points.map((p) => [nameKey(p.symbol), p]))
  const points = tags.map(({ symbol, address, direction, type, row }) => {
    const candidate = local.get(nameKey(symbol))
    const caution =
      candidate &&
      ((type && typeKey(candidate.type) !== typeKey(type)) ||
        (physicalAddress(address) && physicalAddress(address)!.dir !== candidate.direction))
        ? '当前块同名接口的方向或类型不同，核对绑定'
        : undefined
    return {
      symbol,
      address,
      direction,
      type,
      scope,
      uses: candidate?.uses ?? [],
      declaration: candidate?.declaration,
      tableRow: row,
      caution,
    }
  })
  return {
    points,
    note: '核对所选变量表。工作台行号和网络仅指向当前副本的同名接口，不能证明全局地址已绑定到该引脚。',
  }
}

function index<T extends Signal>(items: T[]) {
  const symbols = new Map<string, T[]>(),
    addresses = new Map<string, T[]>()
  function add(map: Map<string, T[]>, key: string | undefined, item: T) {
    if (!key) return
    const group = map.get(key)
    if (group) group.push(item)
    else map.set(key, [item])
  }
  for (const item of items) {
    add(symbols, nameKey(item.symbol), item)
    add(addresses, physicalAddress(item.address)?.key, item)
  }
  // Under byte addressing, aliases and partial range overlaps need review.
  // Keep one example per address, independent of duplicate-row counts.
  const overlaps = new Map<string, string>()
  const ranges = Array.from(addresses.values(), (group) => physicalAddress(group[0].address)!).sort(
    (a, b) => a.firstBit - b.firstBit || b.bits - a.bits,
  )
  const previous = new Map<string, (typeof ranges)[number]>()
  for (const range of ranges) {
    const open = previous.get(range.dir)
    if (open && range.firstBit < open.firstBit + open.bits) {
      overlaps.set(range.key, open.key)
      overlaps.set(open.key, range.key)
    }
    if (!open || open.firstBit + open.bits < range.firstBit + range.bits) previous.set(range.dir, range)
  }
  return (p: Signal) => ({
    overlap: overlaps.get(physicalAddress(p.address)?.key ?? ''),
    sameName: symbols.get(nameKey(p.symbol)) ?? [],
    sameAddress: addresses.get(physicalAddress(p.address)?.key ?? '') ?? [],
  })
}

export function compareEplan(drawing: DrawingPoint[], catalog: PlcCatalog): Check[] {
  const drawingIndex = index(drawing)
  const plcIndex = index(catalog.points)
  const used = new Set<PlcPoint>()
  function check(w?: DrawingPoint, p?: PlcPoint): Check {
    const errors: string[] = [],
      pending: string[] = []
    function inspect(item: Signal, label: string, lookup: typeof drawingIndex | typeof plcIndex) {
      const { sameName, sameAddress, overlap } = lookup(item)
      if (overlap) pending.push(label + '按字节寻址与 ' + overlap + ' 范围重叠，请复核别名与模块寻址')
      if (sameName.length > 1) errors.push(label + '符号重复')
      if (sameAddress.length > 1) errors.push(label + '地址重复')
      const addr = physicalAddress(item.address),
        dir = direction(item.direction)
      if (item.direction && !dir) pending.push(label + '方向未识别')
      if (addr && dir && dir !== addr.dir) errors.push(label + '方向与地址矛盾')
      const bits = widths.get(typeKey(item.type))
      if (item.type && !bits) pending.push(label + '类型未识别')
      if (addr && bits && addr.bits !== bits) errors.push(label + '位宽与类型矛盾')
      if (!item.symbol) pending.push(label + '缺少符号')
      if (!item.type) pending.push(label + '缺少类型')
      if (!addr) pending.push(label + (item.address ? '地址未识别' : '未提供地址'))
      return { dir: dir ?? addr?.dir, addr }
    }
    const a = w && inspect(w, '图纸', drawingIndex)
    const b = p && inspect(p, 'PLC ', plcIndex)
    if (w?.pdf) pending.push('PDF 文本推测，须对照原图')
    if (p?.caution) pending.push(p.caution)
    if (p?.declaration && !p.uses.length && p.scope !== 'AT 静态提取')
      pending.push('当前块仅有声明，未定位到有效引用')
    if (w && p && a && b) {
      if (w.symbol && p.symbol && nameKey(w.symbol) !== nameKey(p.symbol)) errors.push('同址异名')
      if (a.addr && b.addr && a.addr.key !== b.addr.key) errors.push('地址不同')
      if (a.dir && b.dir && a.dir !== b.dir) errors.push('方向不同')
      if (w.type && p.type && typeKey(w.type) !== typeKey(p.type)) errors.push('类型不同')
      const hit = plcIndex(w)
      if (hit.sameAddress.length && !hit.sameAddress.includes(p)) errors.push('该地址另有 PLC 符号')
    }
    const status = errors.length
      ? '冲突'
      : !p && !catalog.points.length
        ? '待核实'
        : !p && !w?.symbol && !a?.addr
          ? '待核实'
          : !p
            ? '仅图纸'
            : !w
              ? '仅 PLC'
              : pending.length
                ? '待核实'
                : '字段相符'
    if (!catalog.points.length) pending.push('PLC 侧无可核对点位')
    return { status, drawing: w, plc: p, issues: [...errors, ...pending] }
  }
  const rows = drawing.map((w) => {
    const { sameName, sameAddress } = plcIndex(w)
    const candidates = sameName.length ? sameName : sameAddress
    const p = candidates.length === 1 ? candidates[0] : undefined
    if (p) used.add(p)
    const result = check(w, p)
    if (candidates.length > 1) {
      result.status = '冲突'
      result.issues.unshift('PLC 侧有 ' + candidates.length + ' 个候选，无法唯一配对')
    }
    return result
  })
  for (const p of catalog.points) if (!used.has(p)) rows.push(check(undefined, p))
  return rows
}
