import {
  parseST,
  type Call,
  type Choice,
  type Row,
  type Sequence,
  type Span,
  type Term,
  type Variable,
  type Write,
} from './st.ts'
import type { Vendor } from './contract.ts'

export type Guard = { test: Term; inverted?: boolean; choice?: number | 'else'; excluded?: number[] }
export type Network = { row: Write | Call; guards: Guard[] }
export type Step = {
  choice: Choice
  hold: boolean
  transitions: (Network & { row: Write })[]
  actions: Network[]
}
export type Chart = { sequence: Sequence; guards: Guard[]; steps: Step[]; state: Variable }
export type Drawing = ReturnType<typeof draw>
export const slice = (source: string, span: Span) => source.slice(span.start, span.end)

// Keep branch order. An ELSIF requires *every* earlier condition to have failed.
// Conditional writes are not equivalent to coils driven by the AND of their guards.
export function draw(source: string) {
  const program = parseST(source)
  const networks: Network[] = []
  const charts: Chart[] = []
  function visit(rows: Row[], guards: Guard[]) {
    for (const row of rows) {
      if (row.kind === 'if') {
        const before = [...guards]
        for (const { test, rows } of row.branches) {
          visit(rows, test ? [...before, { test }] : [...before])
          if (test) before.push({ test, inverted: true })
        }
      } else if (row.kind === 'case') {
        const state = program.variables.find((v) => v.name === row.selector.name)
        const steps: Step[] = []
        for (const choice of row.choices) {
          const first = networks.length
          visit(choice.rows, [...guards, { test: row.selector, choice: choice.label }])
          const actions: Network[] = [],
            transitions: Step['transitions'] = []
          for (const { row, guards: path } of networks.slice(first)) {
            const local = path.slice(guards.length + 1)
            if (row.kind === 'write' && row.dest === state) transitions.push({ row, guards: local })
            else actions.push({ row, guards: local })
          }
          const hold =
            transitions.length === 1 &&
            !transitions[0].guards.length &&
            staticTarget(source, transitions[0].row) === choice.label
          steps.push({ choice, actions, transitions, hold })
        }
        if (
          state &&
          state.scope !== 'VAR_INPUT' &&
          steps.some((step) => step.transitions.length || stepTitle(source, step.choice).name)
        )
          charts.push({ sequence: row, guards, steps, state })
        if (row.otherwise)
          visit(row.otherwise, [
            ...guards,
            { test: row.selector, choice: 'else', excluded: row.choices.map((c) => c.label) },
          ])
      } else networks.push({ row, guards })
    }
  }
  visit(program.layout.rows, [])
  const captions = new Map<string, Span & { title: string }>()
  for (const [name, { nameEnd }] of program.layout.fields) {
    const match = source.slice(nameEnd).match(/^[ \t]*\(\* @label ([^*\r\n]*) \*\)/)
    captions.set(name, {
      start: nameEnd,
      end: nameEnd + (match?.[0].length ?? 0),
      title: match?.[1] ?? '',
    })
  }
  return { source, program, networks, charts, captions }
}

export function stepTitle(source: string, choice: Choice) {
  const title = source.slice(choice.end).match(/^[ \t]*\(\* @step ([^*\r\n]*) \*\)/)
  return {
    start: choice.end,
    end: choice.end + (title?.[0].length ?? 0),
    name: title?.[1] ?? '',
  }
}

function stepComment(title: string) {
  if (!title.trim() || title.length > 40 || /[\r\n*\x00-\x1f]/.test(title))
    throw Error('步名称需要 1 至 40 个字符，不可含星号或换行')
  return ' (* @step ' + title.trim() + ' *)'
}

function identifier(name: string) {
  if (!/^[A-Za-z_]\w{0,62}$/.test(name))
    throw Error('变量或块名用字母、数字和下划线，首位不能是数字，最多 63 个字符')
  return name
}

export function emptyBlock(vendor: Vendor, name: string, graph = false) {
  identifier(name)
  const source =
    (vendor === 'tia' ? 'FUNCTION_BLOCK "' + name + '"\nBEGIN' : 'FUNCTION_BLOCK ' + name) +
    '\nEND_FUNCTION_BLOCK'
  const edit = new DiagramEdit(draw(source))
  if (graph) edit.startGraph('初始步')
  return edit.finish()
}

type Scope = Variable['scope']
type Patch = Span & { text: string }
const order: Scope[] = ['VAR_INPUT', 'VAR_OUTPUT', 'VAR']
export type Contact = { name: string; closed: boolean }

// A visual operation is one atomic, checked patch. Unrelated comments, attributes,
// regions and vendor-specific spelling stay byte-for-byte as they were.
export class DiagramEdit {
  drawing: Drawing
  patches: Patch[] = []
  declarations = new Map<string, { scope: Scope; type: Variable['type']; line: string }>()
  constructor(drawing: Drawing) {
    this.drawing = drawing
  }
  replace(at: Span, text: string) {
    this.patches.push({ start: at.start, end: at.end, text })
  }
  insert(at: number, text: string) {
    this.replace({ start: at, end: at }, text)
  }
  ref(name: string) {
    return (this.drawing.program.quotedName ? '#' : '') + name
  }
  declare(name: string, scope: Scope, type: Variable['type'], initial = '') {
    identifier(name)
    const key = name.toUpperCase()
    if (
      this.declarations.has(key) ||
      this.drawing.program.variables.some((v) => v.name.split('.')[0].toUpperCase() === key)
    )
      throw Error(name + ' 已声明')
    if (initial && !(/^-?\d+$/.test(initial) || /^(TRUE|FALSE|T#\d+ms)$/i.test(initial)))
      throw Error('请使用有效的初始值')
    this.declarations.set(key, {
      type,
      scope,
      line: '    ' + name + ' : ' + type + (initial ? ' := ' + initial : '') + ';\n',
    })
  }
  updateField(v: Variable, caption: string, initial: string) {
    const { program, captions } = this.drawing
    const at = program.layout.fields.get(v.name)?.initial
    const label = captions.get(v.name)
    if (!label || /[\x00-\x1f*]/.test(caption) || caption.length > 40)
      throw Error('说明最多 40 个字符，不可含星号或换行')
    if (caption !== label.title) this.replace(label, caption ? ' (* @label ' + caption + ' *)' : '')
    if (!at || initial === String(program.initial[v.index])) return
    if (v.type === 'BOOL' ? !['true', 'false'].includes(initial) : !/^-?\d+$/.test(initial))
      throw Error('请检查初始值')
    const chart = this.drawing.charts.find((c) => c.state.name === v.name)
    if (chart && !chart.steps.some((s) => s.choice.label === Number(initial)))
      throw Error('初始步必须是已有步号')
    const value = v.type === 'TIME' ? 'T#' + initial + 'ms' : initial.toUpperCase()
    this.replace(at, (at.start === at.end ? ' := ' : '') + value)
  }
  bit(name: string, output = false) {
    const key = name.toUpperCase()
    const v =
      this.drawing.program.variables.find((x) => x.name.toUpperCase() === key) ??
      this.declarations.get(key)
    if (!v) this.declare(name, output ? 'VAR_OUTPUT' : 'VAR_INPUT', 'BOOL')
    else if (v.type !== 'BOOL' || (output && (v.scope === 'VAR_INPUT' || name.includes('.'))))
      throw Error(
        name + ' 无法用作' + (output ? '线圈，请选择可写的 BOOL 变量' : '触点，请选择 BOOL 变量'),
      )
    return this.ref(name)
  }
  contact(c: Contact) {
    return (c.closed ? 'NOT ' : '') + this.bit(c.name)
  }
  addNetwork(paths: Contact[][], coil: string) {
    if (!paths.length || paths.some((path) => !path.length)) throw Error('每条支路至少需要一个触点')
    const target = this.newCoil(coil)
    const value = paths.map((path) => path.map((c) => this.contact(c)).join(' AND ')).join(' OR ')
    this.append(target + ' := ' + value + ';')
  }
  newCoil(name: string) {
    if (
      this.drawing.networks.some(
        (n) => n.row.kind === 'write' && n.row.dest.name.toUpperCase() === name.toUpperCase(),
      )
    )
      throw Error('此线圈已有赋值，请编辑原网络或选择另一个输出')
    return this.bit(name, true)
  }
  append(text: string) {
    const end = this.drawing.program.layout.bodyEnd
    this.insert(end, (this.drawing.source[end - 1] === '\n' ? '' : '\n') + text + '\n')
  }
  startGraph(title: string) {
    this.declare('StepNo', 'VAR_OUTPUT', 'DINT', '10')
    const state = this.ref('StepNo')
    this.append(
      'CASE ' +
        state +
        ' OF\n    10:' +
        stepComment(title) +
        '\n        ' +
        state +
        ' := 10;\nEND_CASE;',
    )
  }
  rename(choice: Choice, title: string) {
    this.replace(stepTitle(this.drawing.source, choice), stepComment(title))
  }
  action(chart: Chart, label: number, output: string) {
    this.append(this.newCoil(output) + ' := ' + this.ref(chart.state.name) + ' = ' + label + ';')
  }
  // Append to a terminal step or insert on a specific existing edge. No changes
  // to sibling edges, guards, actions or the fallback branch.
  addStep(
    chart: Chart,
    from: Step,
    edge: Write | undefined,
    title: string,
    contact: Contact,
    output: string,
  ) {
    const label = Math.max(0, ...chart.steps.map((s) => s.choice.label)) + 10
    if (label > 2147483647) throw Error('步号超出范围')
    const state = this.ref(chart.state.name)
    const signal = this.contact(contact)
    const move = (to: number) =>
      'IF ' + signal + ' THEN\n            ' + state + ' := ' + to + ';\n        END_IF;'
    let body = state + ' := ' + label + ';'
    if (edge && !terminal(from)) {
      const target = staticTarget(this.drawing.source, edge)
      if (target === undefined || !chart.steps.some((step) => step.choice.label === target))
        throw Error('只能在已知目标步的转移上插入')
      this.replace(edge.value, String(label))
      body = move(target)
    } else this.connect(chart, from, label, signal)
    const next = chart.steps[chart.steps.indexOf(from) + 1]
    this.insert(
      next?.choice.start ?? chart.sequence.tail,
      label + ':' + stepComment(title) + '\n        ' + body + '\n    ',
    )
    if (output) this.action(chart, label, output)
  }
  connect(chart: Chart, step: Step, to: number, signal: string) {
    if (!terminal(step)) throw Error('此步已有转移，请编辑已有条件')
    const move =
      'IF ' +
      signal +
      ' THEN\n            ' +
      this.ref(chart.state.name) +
      ' := ' +
      to +
      ';\n        END_IF;'
    const hold = step.transitions[0]
    if (hold) this.replace(hold.row, move)
    else
      this.insert(
        step.choice.rows.at(-1)?.end ?? stepTitle(this.drawing.source, step.choice).end,
        '\n        ' + move,
      )
  }
  finish() {
    const {
      source,
      program: { layout },
    } = this.drawing
    // Insert missing sections before the next one in IEC declaration order.
    for (const scope of order) {
      const lines = [...this.declarations.values()]
        .filter((d) => d.scope === scope)
        .map((d) => d.line)
        .join('')
      if (!lines) continue
      const section = layout.sections[scope]
      if (section) this.insert(section.end, (source[section.end - 1] === '\n' ? '' : '\n') + lines)
      else {
        const next = order
          .slice(order.indexOf(scope) + 1)
          .map((key) => layout.sections[key])
          .find(Boolean)
        const block = scope + '\n' + lines + 'END_VAR'
        if (next) this.insert(next.start, block + '\n')
        else this.insert(layout.declarationsEnd, '\n' + block)
      }
    }
    let text = '',
      last = 0
    for (const p of this.patches.sort((a, b) => a.start - b.start || a.end - b.end)) {
      if (p.start < last) throw Error('修改范围冲突，请重新选择')
      text += source.slice(last, p.start) + p.text
      last = p.end
    }
    text += source.slice(last)
    parseST(text)
    return text
  }
}

export function staticTarget(source: string, row: Write) {
  const target = slice(source, row.value)
  return /^-?\d+$/.test(target) ? Number(target) : undefined
}
export function terminal(step: Step) {
  return !step.transitions.length || step.hold
}
