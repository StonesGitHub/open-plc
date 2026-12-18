// Small, read-only adapter for TIAconv's documented program JSON v2.
// Only an allowlist of fields reaches the browser. Never parse display lines
// as LAD. The ordered statements preserve the original network semantics.
import { parseST } from '../shared/st.ts'
import type { Project, TiaNetwork, TiaProgram } from '../shared/workspace.ts'

type Field = {
  name: string
  data_type: string
  section: string
  retain: boolean
  start_value: string | null
}
type Expr = { op: string; name: string; type: string | null; args: Expr[]; value?: { bool?: boolean } }
type Statement = {
  op: string
  exprs: Expr[]
  branches: { exprs: Expr[]; body: Statement[] }[]
  else: unknown
}
type Element = {
  uid: number
  name: string
  instance: string | null
  pins: { name: string; direction: string; connected: string[] }[]
  options: { name: string; value: string }[]
}
type Network = {
  number: number
  title: string | null
  language: string
  content: string
  lines: string[]
  elements: Element[]
  statements: Statement[]
  notes: string[]
  tree_notes: string[]
}
type Block = {
  type: string
  name: string
  number: number | null
  language: string | null
  protection: string | null
  simulatable: boolean
  interface: Field[] | null
  code: { networks: Network[] } | null
}
type Report = {
  format: string
  schema_version: number
  plc: { name: string; type: string }
  tags: { name: string; address: string | null; data_type: string }[]
  data_blocks: { name: string; number: number | null }[]
  blocks: Block[]
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('不支持的工程数据或网络指令')
}
function label(s: unknown) {
  return typeof s === 'string' ? s.replace(/[\x00-\x1f]/g, ' ').slice(0, 256) : ''
}
function simple(s: string) {
  return /^[A-Za-z_]\w{0,62}$/.test(s)
}
function attempt<T>(fn: () => T) {
  try {
    return fn()
  } catch {
    return undefined
  }
}

type Variable = { name: string; section: string; type: string; caption?: string }
function source(name: string, fields: Variable[], lines: string[]) {
  check(simple(name) && lines.length)
  const declarations = []
  for (const [section, scope] of [
    ['Input', 'VAR_INPUT'],
    ['Output', 'VAR_OUTPUT'],
    ['Static', 'VAR'],
  ]) {
    const vars = fields.filter((f) => f.section === section)
    if (vars.length)
      declarations.push(
        scope,
        ...vars.map(
          (f) =>
            '    ' +
            f.name +
            (f.caption ? ' (* @label ' + f.caption + ' *)' : '') +
            ' : ' +
            f.type +
            ';',
        ),
        'END_VAR',
      )
  }
  const text = [
    'FUNCTION_BLOCK "' + name + '"',
    ...declarations,
    'BEGIN',
    ...lines,
    'END_FUNCTION_BLOCK',
  ].join('\n')
  check(parseST(text).layout.rows.length > 0)
  return text
}

// A whole FB keeps its declared interface. An explicitly isolated network
// gets a new local I/O interface with no links back to global tags or DBs.
function ladder(net: Network, fields: Field[], isolated: boolean) {
  check(
    net.content === 'graphic' &&
      net.language === 'LAD' &&
      net.statements.length &&
      !net.notes.length &&
      !net.tree_notes.length &&
      net.elements.length &&
      net.elements.length <= 256,
  )
  const wires = new Map<string, string>()
  const vars = new Map<string, Variable>()
  const names = new Set<string>()
  for (const el of net.elements) {
    check(['Contact', 'Coil', 'SCoil', 'RCoil', 'O', 'TON', 'TOF', 'TP'].includes(el.name))
    if (el.name === 'Contact')
      check(el.options.every((o) => o.name === 'negated' && o.value === 'operand'))
    if (el.name.endsWith('Coil')) check(!el.options.length)
  }
  function ref(e: Expr, write = false) {
    check(e.op === 'ref' && !e.args.length && e.type?.toUpperCase() === 'BOOL')
    const local = e.name.startsWith('#')
    check(local || (isolated && /^"[^"]+"(?:\.[^".]+)*$/u.test(e.name)))
    const symbol = local ? e.name.slice(1) : e.name.replaceAll('"', '')
    const used = vars.get(e.name)
    const name = used?.name ?? (simple(symbol) ? symbol : 'Signal_' + (vars.size + 1))
    check((simple(symbol) || isolated) && !/[\x00-\x1f*]/.test(symbol) && symbol.length <= 128)
    if (local) {
      const field = fields.find((f) => f.name === symbol)
      check(field?.data_type.toUpperCase() === 'BOOL' && (!write || field.section !== 'Input'))
    }
    if (used) {
      if (write) used.section = 'Output'
    } else {
      check(!names.has(name.toUpperCase()))
      names.add(name.toUpperCase())
      vars.set(e.name, {
        name,
        caption: symbol === name ? undefined : symbol,
        type: 'BOOL',
        section: write ? 'Output' : 'Input',
      })
    }
    return '#' + name
  }
  let budget = 512
  function expr(e: Expr, depth = 0): string {
    check(depth < 32 && --budget >= 0)
    if (e.op === 'ref') return ref(e)
    if (e.op === 'wire') {
      const wire = wires.get(e.name)
      check(wire)
      return wire
    }
    if (e.op === 'not' && e.args.length === 1) return 'NOT ' + expr(e.args[0], depth + 1)
    check((e.op === 'and' || e.op === 'or') && e.args.length >= 2)
    return '(' + e.args.map((x) => expr(x, depth + 1)).join(' ' + e.op.toUpperCase() + ' ') + ')'
  }
  let junctions = 0
  const lines = net.statements.map(({ op, exprs, branches, else: otherwise }) => {
    if (op === 'assign' && exprs.length === 2 && exprs[0].op === 'wire') {
      const wire = exprs[0].name
      check(/^\d+\.out$/.test(wire) && !wires.has(wire))
      const rhs = expr(exprs[1])
      const name = 'Wire_' + ++junctions
      check(!names.has(name.toUpperCase()))
      names.add(name.toUpperCase())
      vars.set(wire, { name, type: 'BOOL', section: 'Static' })
      wires.set(wire, '#' + name)
      return '    #' + name + ' := ' + rhs + ';'
    }
    if (op === 'assign' && exprs.length === 2)
      return '    ' + ref(exprs[0], true) + ' := ' + expr(exprs[1]) + ';'
    if (op === 'if') {
      // A set/reset coil holds its prior state whenever the condition is false.
      check(
        otherwise === null &&
          branches.length === 1 &&
          branches[0].exprs.length === 1 &&
          branches[0].body.length === 1,
      )
      const action = branches[0].body[0]
      check(action.op === 'assign' && action.exprs.length === 2)
      const [destination, value] = action.exprs
      check(value.op === 'const' && typeof value.value?.bool === 'boolean')
      return (
        '    IF ' +
        expr(branches[0].exprs[0]) +
        ' THEN ' +
        ref(destination, true) +
        ' := ' +
        (value.value.bool ? 'TRUE' : 'FALSE') +
        '; END_IF;'
      )
    }
    // Allow only local IEC timers, with an explicit PT and a linked Q wire.
    const call = exprs[0]
    check(
      op === 'call' &&
        exprs.length === 1 &&
        call.op === 'call' &&
        ['TON', 'TOF', 'TP'].includes(call.name) &&
        call.args.length === 3,
    )
    const [input, preset, output] = call.args
    check(
      input.op === 'in' &&
        input.name === 'IN' &&
        input.args.length === 1 &&
        preset.op === 'in' &&
        preset.name === 'PT' &&
        preset.args.length === 1 &&
        output.op === 'out' &&
        output.name === 'Q' &&
        output.args.length === 1,
    )
    const pt = preset.args[0],
      wire = output.args[0]
    check(pt.op === 'const' && /^T#(?:\d+(?:ms|[smhd]))+$/i.test(pt.name) && wire.op === 'wire')
    const element = net.elements.find((el) => el.uid + '.Q' === wire.name && el.name === call.name)
    check(element && element.instance && element.instance.startsWith('#') && !wires.has(wire.name))
    const name = element.instance.slice(1)
    check(
      simple(name) &&
        fields.some(
          (f) =>
            f.name === name &&
            f.section === 'Static' &&
            f.data_type.toUpperCase() === call.name + '_TIME',
        ) &&
        !names.has(name.toUpperCase()),
    )
    const condition = expr(input.args[0])
    names.add(name.toUpperCase())
    vars.set(element.instance, { name, type: call.name + '_TIME', section: 'Static' })
    wires.set(wire.name, element.instance + '.Q')
    return '    ' + element.instance + '(IN := ' + condition + ', PT := ' + pt.name + ');'
  })
  check(
    lines.length ===
      junctions +
        net.elements.filter((e) => ['Coil', 'SCoil', 'RCoil', 'TON', 'TOF', 'TP'].includes(e.name))
          .length,
  )
  return { lines, vars: Array.from(vars.values()) }
}

function whole(block: Block, nets: Network[]) {
  check(block.type === 'FB' && block.interface && nets.length)
  const vars = block.interface.map((f) => {
    const type = f.data_type.toUpperCase()
    check(
      simple(f.name) &&
        ['Input', 'Output', 'Static'].includes(f.section) &&
        /^(BOOL|DINT|TIME|TON_TIME|TOF_TIME|TP_TIME|R_TRIG|F_TRIG)$/.test(type) &&
        !f.retain &&
        f.start_value === null,
    )
    return { name: f.name, section: f.section, type }
  })
  const lines = nets.flatMap((n) => {
    if (block.language === 'LAD') return ladder(n, block.interface!, false).lines
    check(
      block.language === 'SCL' &&
        n.language === 'SCL' &&
        n.content === 'scl' &&
        !n.notes.length &&
        n.lines.every((l) => typeof l === 'string'),
    )
    return n.lines
  })
  return source(block.name, vars, lines)
}

function preview(n: Network): TiaNetwork {
  const parts = n.elements.map((el) => {
    const pins = el.pins.map((p) => ({
      name: label(p.name),
      out: p.direction === 'out',
      links: p.connected.map(label),
    }))
    const options = el.options.map((o) => label(o.name) + ' = ' + label(o.value))
    return { uid: el.uid, name: label(el.name), instance: label(el.instance), options, pins }
  })
  return {
    number: n.number,
    title: label(n.title),
    lines: n.lines.filter((l) => typeof l === 'string'),
    parts,
  }
}

export function readPrograms(reports: unknown[]) {
  const sources: Project['sources'] = []
  let size = 0,
    limited = false
  const programs = reports.map((value, i): TiaProgram => {
    const report = value as Report
    check(report.format === 'tiaconv-program' && report.schema_version === 2)
    const name = label(report.plc.name)
    const tags = report.tags.map((t) => ({
      name: label(t.name),
      address: label(t.address),
      type: label(t.data_type),
    }))
    const dbs = report.data_blocks.map((d) => 'DB' + (d.number ?? '') + ' · ' + label(d.name))
    const blocks = report.blocks.map((block, j): TiaProgram['blocks'][number] => {
      const kind = label(block.type) + (block.number ?? '')
      const language = label(block.language) || '未知'
      const info = { name: label(block.name), kind, language }
      const locked = block.protection !== null
      if (locked || !block.simulatable || !block.code || !block.interface || language === 'GRAPH')
        return {
          ...info,
          networks: [],
          reason: locked
            ? '受保护，仅列出块名'
            : language === 'GRAPH'
              ? '暂不支持原生 GRAPH'
              : '程序或接口未完整解码，保留在原工程中',
        }
      const nets = block.code.networks.filter((n) => n.content !== 'empty')
      const networks = nets.map(preview)
      function add(text: string, number?: number) {
        if ((size += Buffer.byteLength(text)) > 4 * 1024 * 1024 || sources.length >= 500) {
          limited = true
          return undefined
        }
        const suffix = number === undefined ? '' : ' · 仅网络 ' + number
        const path =
          'TIA:/' + (i + 1) + ' ' + name + '/' + (j + 1) + ' ' + kind + ' ' + info.name + suffix + '.scl'
        sources.push({ path, text, fromDatabase: true, format: '博途 ' + language + suffix })
        return path
      }
      const full = !limited && attempt(() => whole(block, nets))
      if (full) return { ...info, networks, path: add(full) }
      if (language === 'LAD' && !limited) {
        nets.forEach((n, k) => {
          if (limited) return
          const isolated = attempt(() => {
            const { lines, vars } = ladder(n, block.interface!, true)
            return source('FB_Network_' + n.number, vars, lines)
          })
          if (isolated) networks[k].path = add(isolated, n.number)
        })
      }
      return {
        ...info,
        networks,
        reason: !nets.length
          ? '无有效网络'
          : networks.some((n) => n.path)
            ? '仅支持选中的单个网络，输入输出已转为局部变量。'
            : '只读预览，未转换为可运行块。',
      }
    })
    return { name, cpu: label(report.plc.type), tags, dbs, blocks }
  })
  return { programs, sources, limited }
}
