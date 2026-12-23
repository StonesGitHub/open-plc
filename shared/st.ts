// A small, statically checked ST interpreter. Only parser-created operations execute.
// Calls are limited to the built-in IEC timers, triggers and type conversions.
import {
  type Instance,
  type StandardBlock,
  allocate,
  callStandard,
  periodMs,
  standardBlocks,
  timeMs,
  timeMax,
} from './iec.ts'
import { maskRegions, tiaLine, type TiaMarker, type TiaSection } from './tia-view.ts'
type Type = 'DINT' | 'BOOL' | 'TIME'
type Scope = 'VAR_INPUT' | 'VAR_OUTPUT' | 'VAR'
export type Variable = Readonly<{ name: string; index: number; type: Type; scope: Scope }>
type Token = { text: string; line: number; offset: number; marker?: TiaMarker }
export type Value = boolean | number
// A caller may collect the values actually evaluated during a single scan.
// Never inspect an inactive branch or evaluate an operand again after a write.
export type ScanReads = Map<Term, Value>
type Statement = (memory: Value[], reads?: ScanReads) => void
// Source ranges belong to validated operations, not to text matches in comments.
// The editor can patch one operand without reprinting the rest of a vendor block.
export type Span = { start: number; end: number }
type Expression = {
  type: Type
  read: (memory: Value[], reads?: ScanReads) => Value
  name?: string
  literal?: number
  op?: string
  left?: Term
  right?: Term
}
export type Term = Span & Expression
function evaluate(term: Term, memory: Value[], reads?: ScanReads): Value {
  const value = term.read(memory, reads)
  reads?.set(term, value)
  return value
}

export type Write = Span & { kind: 'write'; dest: Variable; operand: Span; value: Term }
export type Call = Span & {
  kind: 'call'
  name: string
  block: string
  input: Term
  pt?: Term
  outputs: string[]
}
export type Branch = { test?: Term; rows: Row[] }
export type Choice = Span & { label: number; rows: Row[] }
export type Sequence = Span & {
  kind: 'case'
  selector: Term
  choices: Choice[]
  otherwise?: Row[]
  tail: number
}
export type Row = Write | Call | Sequence | (Span & { kind: 'if'; branches: Branch[] })
export type Layout = {
  rows: Row[]
  sections: Partial<Record<Scope, Span>>
  fields: Map<string, { nameEnd: number; initial?: Span }>
  declarationsEnd: number
  bodyEnd: number
}
export interface Program {
  layout: Layout
  name: string
  quotedName: boolean
  usesIec: boolean
  declaration: string
  implementation: string
  executable: string
  variables: readonly Variable[]
  initial: Value[]
  slot: (name: string, scope: Scope, type: Type) => number
  execute: Statement
}

function fail(line: number, message: string): never {
  throw new Error(`第 ${line} 行 · ${message}`)
}

function lex(source: string): Token[] {
  if (source.length > 48_000) throw new Error('单块源码超过 48,000 字符的仿真上限')
  const pattern =
    /\s+|\/\/[^\n]*|\(\*[\s\S]*?\*\)|"\w+"|'(?:TRUE|FALSE)'|(?:TIME|T)#[A-Za-z0-9_]+|#?[A-Za-z_]\w*|\d+|:=|=>|<=|>=|<>|[{}.()+\-*/:;,=<>]/iy
  const result: Token[] = []
  let section: TiaSection | undefined
  let line = 1,
    offset = 0
  while (offset < source.length) {
    pattern.lastIndex = offset
    const part = pattern.exec(source)?.[0]
    if (!part) fail(line, `不支持的字符 ${source[offset]}`)
    if (part === '(' && source[offset + 1] === '*') fail(line, '注释未结束')
    if (section && part.startsWith('(*') && part.includes('(*', 2)) fail(line, '不支持嵌套块注释')
    if (!/^\s|^\/\/|^\(\*/.test(part)) {
      const key = part.toUpperCase()
      if (
        result.length === 1 &&
        result[0].text.toUpperCase() === 'FUNCTION_BLOCK' &&
        key.startsWith('"')
      )
        section = 'header'
      if (section && key === 'BEGIN') section = 'body'
      if (section === 'header' && ['VAR', 'VAR_INPUT', 'VAR_OUTPUT'].includes(key))
        section = 'declarations'
      const marker = section && tiaLine(source, offset, key, section, (message) => fail(line, message))
      result.push({ text: part, line, offset, marker })
      if (result.length > 4096) fail(line, '单块仿真最多支持 4096 个词法单元')
      if (marker) {
        offset = marker.end
        continue
      }
    }
    line += part.match(/\n/g)?.length ?? 0
    offset += part.length
  }
  result.push({ text: '', line, offset })
  return result
}

const priority = new Map([
  ['OR', 1],
  ['XOR', 2],
  ['AND', 3],
  ['=', 4],
  ['<>', 4],
  ['<', 5],
  ['<=', 5],
  ['>', 5],
  ['>=', 5],
  ['+', 6],
  ['-', 6],
  ['*', 7],
  ['/', 7],
  ['MOD', 7],
])
const reserved = new Set([
  'FUNCTION_BLOCK',
  'END_FUNCTION_BLOCK',
  'VAR',
  'VAR_INPUT',
  'VAR_OUTPUT',
  'END_VAR',
  'BEGIN',
  'IF',
  'THEN',
  'ELSE',
  'ELSIF',
  'END_IF',
  'CASE',
  'OF',
  'END_CASE',
  'TRUE',
  'FALSE',
  'BOOL',
  'DINT',
  'TIME',
  'TIME_TO_DINT',
  'DINT_TO_TIME',
  'NOT',
  'OR',
  'AND',
  'XOR',
  'MOD',
])
function dint(n: number, line: number) {
  if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) fail(line, 'DINT 溢出')
  return n === 0 ? 0 : n
}

function calculate(op: string, left: Value, right: Value, line: number): Value {
  switch (op) {
    case 'OR':
      return left || right
    case 'XOR':
    case '<>':
      return left !== right
    case 'AND':
      return left && right
    case '=':
      return left === right
    case '<':
      return left < right
    case '>':
      return left > right
    case '<=':
      return left <= right
    case '>=':
      return left >= right
  }
  const a = Number(left),
    b = Number(right)
  if ((op === '/' || op === 'MOD') && !b) fail(line, '除数不能为 0')
  switch (op) {
    case '+':
      return dint(a + b, line)
    case '-':
      return dint(a - b, line)
    case '*':
      return dint(a * b, line)
    case '/':
      return dint(Math.trunc(a / b), line)
    case 'MOD':
      return dint(a % b, line)
    default:
      return fail(line, '不支持的运算符')
  }
}

export function parseST(source: string): Program {
  const tokens = lex(source)
  const layout: Layout = { rows: [], sections: {}, fields: new Map(), declarationsEnd: 0, bodyEnd: 0 }
  const previousEnd = () => {
    const t = tokens[position - 1]
    return t.marker?.end ?? t.offset + t.text.length
  }
  const regions: TiaMarker[] = []
  let tiaMetadata = false
  const vars = new Map<string, Variable>()
  const initial: Value[] = []
  const instances = new Map<string, Instance>()
  let clock = -1,
    usesIec = false
  let position = 0
  const token = () => tokens[position]
  const peek = () => token().text.toUpperCase()
  const error = (message: string): never => fail(token().line, message)
  function accept(word: string) {
    if (peek() !== word) return false
    position++
    return true
  }
  function expect(word: string) {
    if (!accept(word)) error(`需要 ${word}，当前为 ${token().text || '文件结尾'}`)
  }
  function identifier(reference = false): string {
    if (token().marker) error('TIA 区域只能放在完整语句之间')
    const text = token().text
    const name = reference ? text.replace(/^#/, '') : text
    if (!/^[A-Za-z_]\w*$/.test(name) || reserved.has(name.toUpperCase())) {
      error(`需要标识符，当前为 ${text || '文件结尾'}`)
    }
    position++
    return name
  }
  function variable(): Variable {
    const line = token().line
    let name = identifier(true)
    if (accept('.')) name += '.' + identifier()
    return vars.get(name.toUpperCase()) ?? fail(line, `未声明的变量 ${name}`)
  }
  function integer() {
    const negative = accept('-')
    if (!/^\d+$/.test(peek())) error('需要十进制整数')
    const value = dint(Number(peek()) * (negative ? -1 : 1), token().line)
    position++
    return value
  }
  function bool() {
    if (accept('TRUE')) return true
    expect('FALSE')
    return false
  }
  function literalTime() {
    const value = timeMs(peek())
    if (!/^(T|TIME)#/.test(peek()) || !Number.isInteger(value))
      error('需要 0 至 2147483647 ms 的 TIME 常量，按 d h m s ms 降序书写')
    usesIec = true
    position++
    return value
  }
  function add(name: string, type: Type, scope: Scope, value: Value) {
    const key = name.toUpperCase()
    if (vars.has(key) || instances.has(key)) error(name + ' 重复声明')
    const index = initial.length
    vars.set(key, Object.freeze({ name, index, type, scope }))
    initial.push(value)
    return index
  }
  function attributes(block: boolean) {
    tiaMetadata = true
    const seen = new Set<string>()
    expect('{')
    do {
      const key = peek()
      const supported = block
        ? key === 'S7_OPTIMIZED_ACCESS'
        : ['EXTERNALVISIBLE', 'EXTERNALACCESSIBLE', 'EXTERNALWRITABLE', 'S7_SETPOINT'].includes(key)
      if (!supported) error('不支持的 TIA 属性 ' + token().text)
      if (seen.has(key)) error('重复的 TIA 属性 ' + token().text)
      seen.add(key)
      position++
      expect(':=')
      if (!accept("'TRUE'") && (block || !accept("'FALSE'")))
        error(block ? "仅支持 S7_Optimized_Access := 'TRUE'" : "属性需要 'TRUE' 或 'FALSE'")
    } while (accept(';'))
    expect('}')
  }
  function declaration(scope: Scope) {
    const start = token().offset
    position++
    while (!accept('END_VAR')) {
      const names = [identifier()]
      const ends = [previousEnd()]
      while (accept(',')) {
        names.push(identifier())
        ends.push(previousEnd())
      }
      if (tia && peek() === '{') {
        if (names.length !== 1) error('带 TIA 属性的变量请单独声明')
        attributes(false)
      }
      expect(':')
      const tag = peek()
      position++
      const kind = tag.replace(/^(TON|TOF|TP)_TIME$/, '$1') as StandardBlock
      if (tag === 'IEC_TIMER' || standardBlocks.includes(kind)) {
        if (scope !== 'VAR') error('标准功能块实例必须在 VAR 中声明')
        usesIec = true
        for (const name of names) {
          const key = name.toUpperCase()
          if (vars.has(key) || instances.has(key)) error(name + ' 重复声明')
          const q = add(name + '.Q', 'BOOL', 'VAR', false)
          const et =
            kind === 'R_TRIG' || kind === 'F_TRIG' ? undefined : add(name + '.ET', 'TIME', 'VAR', 0)
          instances.set(key, {
            name,
            kind: tag === 'IEC_TIMER' ? 'IEC_TIMER' : kind,
            q,
            et,
            state: -1,
            qualified: tag === 'IEC_TIMER',
          })
        }
      } else {
        if (tag !== 'BOOL' && tag !== 'DINT' && tag !== 'TIME')
          fail(tokens[position - 1].line, '仿真仅支持 BOOL、DINT、TIME、标准定时器与边沿检测块')
        if (tag === 'TIME') usesIec = true
        const init = accept(':=')
        const initialStart = init ? token().offset : previousEnd()
        const value =
          tag === 'BOOL'
            ? init
              ? bool()
              : false
            : init
              ? tag === 'TIME'
                ? literalTime()
                : integer()
              : 0
        for (const [i, name] of names.entries()) {
          add(name, tag, scope, value)
          layout.fields.set(name, {
            nameEnd: ends[i],
            initial: names.length === 1 ? { start: initialStart, end: previousEnd() } : undefined,
          })
        }
      }
      expect(';')
    }
    layout.sections[scope] = { start, end: tokens[position - 1].offset }
    accept(';')
  }
  function check(expr: Expression, type: Type, line: number) {
    if (expr.type !== type) fail(line, `类型不匹配，期望 ${type}，得到 ${expr.type}`)
  }
  function atom(depth: number): Expression {
    const line = token().line,
      op = peek()
    if (/^(T|TIME)#/.test(op)) {
      const value = literalTime()
      return { type: 'TIME', read: () => value }
    }
    if (accept('TIME_TO_DINT') || accept('DINT_TO_TIME')) {
      usesIec = true
      expect('(')
      const arg = expression(depth + 1)
      expect(')')
      const toTime = op === 'DINT_TO_TIME'
      check(arg, toTime ? 'DINT' : 'TIME', line)
      return {
        type: toTime ? 'TIME' : 'DINT',
        read: (m, reads) => {
          const value = Number(evaluate(arg, m, reads))
          if (toTime && (value < 0 || value > timeMax)) fail(line, 'TIME 超出非负毫秒范围')
          return value
        },
      }
    }
    if (accept('(')) {
      const expr = expression(depth + 1)
      expect(')')
      return expr
    }
    if (op === 'TRUE' || op === 'FALSE') {
      const value = bool()
      return { type: 'BOOL', read: () => value }
    }
    if (/^\d+$/.test(op) || (op === '-' && /^\d+$/.test(tokens[position + 1].text))) {
      const value = integer()
      return { type: 'DINT', literal: value, read: () => value }
    }
    if (accept('NOT') || accept('-') || accept('+')) {
      const arg = expression(depth + 1, 8)
      check(arg, op === 'NOT' ? 'BOOL' : 'DINT', line)
      if (op === 'NOT')
        return { type: 'BOOL', op, right: arg, read: (m, reads) => !evaluate(arg, m, reads) }
      return op === '-'
        ? { type: 'DINT', read: (m, reads) => dint(-Number(evaluate(arg, m, reads)), line) }
        : { type: arg.type, read: arg.read }
    }
    const { index, type, name } = variable()
    return { type, name, read: (m) => m[index] }
  }
  function expression(depth = 0, minimum = 1): Term {
    if (depth > 24) error('表达式嵌套超过 24 层')
    const start = token().offset
    let result: Term = { ...atom(depth), start, end: previousEnd() }
    let chain = 0
    while ((priority.get(peek()) ?? 0) >= minimum) {
      if (++chain > 64) error('单个表达式过长')
      const op = peek(),
        line = token().line,
        level = priority.get(op)!
      position++
      const left: Term = result
      const right = expression(depth + 1, level + 1)
      const time = left.type === 'TIME'
      if (time) {
        if (!['=', '<>', '<', '>', '<=', '>=', '+', '-'].includes(op)) fail(line, '不支持此 TIME 运算')
      } else if (level !== 4) check(left, level <= 3 ? 'BOOL' : 'DINT', line)
      check(right, left.type, line)
      result = {
        start,
        end: previousEnd(),
        op,
        left,
        right,
        type: level <= 5 ? 'BOOL' : time ? 'TIME' : 'DINT',
        read: (m, reads) => {
          const value = calculate(op, evaluate(left, m, reads), evaluate(right, m, reads), line)
          if (time && typeof value === 'number' && value < 0) fail(line, 'TIME 不能为负')
          return value
        },
      }
    }
    return result
  }
  function condition() {
    const line = token().line
    const test = expression()
    check(test, 'BOOL', line)
    expect('THEN')
    return test
  }
  function ifStatement(depth: number, rows: Row[], start: number): Statement {
    const branches: { test: Term; run: Statement }[] = []
    const paths: Branch[] = []
    do {
      const test = condition()
      const path: Branch = { test, rows: [] }
      paths.push(path)
      const run = statements(depth, ['ELSIF', 'ELSE', 'END_IF'], path.rows)
      branches.push({ test, run })
    } while (accept('ELSIF'))
    let otherwise: Statement | undefined
    if (accept('ELSE')) {
      const path: Branch = { rows: [] }
      paths.push(path)
      otherwise = statements(depth, ['END_IF'], path.rows)
    }
    expect('END_IF')
    rows.push({ kind: 'if', start, end: token().offset + 1, branches: paths })
    return (m, reads) => {
      for (const branch of branches) if (evaluate(branch.test, m, reads)) return branch.run(m, reads)
      otherwise?.(m, reads)
    }
  }
  function caseStatement(depth: number, rows: Row[], start: number): Statement {
    const line = token().line
    const selector = expression()
    check(selector, 'DINT', line)
    expect('OF')
    const choices = new Map<number, Statement>()
    const paths: Choice[] = []
    do {
      const offset = token().offset
      const label = integer()
      if (choices.has(label)) error(`CASE 标签 ${label} 重复`)
      expect(':')
      const path: Choice = { start: offset, end: previousEnd(), label, rows: [] }
      paths.push(path)
      choices.set(label, statements(depth, ['ELSE', 'END_CASE'], path.rows, true))
    } while (/^(?:\d+|-)$/.test(peek()))
    const tail = token().offset
    const fallback: Row[] = []
    const otherwise = accept('ELSE') ? statements(depth, ['END_CASE'], fallback) : undefined
    expect('END_CASE')
    rows.push({
      kind: 'case',
      start,
      end: token().offset + 1,
      selector,
      choices: paths,
      tail,
      otherwise: otherwise && fallback,
    })
    return (m, reads) => (choices.get(Number(evaluate(selector, m, reads))) ?? otherwise)?.(m, reads)
  }
  function destination(line: number) {
    const dest = variable()
    if (dest.scope === 'VAR_INPUT' || dest.name.includes('.'))
      fail(line, '仿真输入只读，功能块引脚也不可写，请使用信号模拟功能')
    return dest
  }
  function call(instance: Instance, rows: Row[]): Statement {
    const start = token().offset
    const line = token().line
    identifier(true)
    const timer = instance.et !== undefined
    if (accept('.')) {
      const method = peek()
      if (
        !timer ||
        !['TON', 'TOF', 'TP'].includes(method) ||
        (instance.kind !== 'IEC_TIMER' && method !== instance.kind)
      )
        error('定时器方法与实例类型不一致')
      instance.kind = method as StandardBlock
      position++
    } else if (instance.qualified) error('IEC_TIMER 实例需要明确指定 .TON、.TOF 或 .TP')
    expect('(')
    const inputKey = timer ? 'IN' : 'CLK'
    let input: Term | undefined, pt: Term | undefined
    const outputs: string[] = []
    const bindings: { slot: number; dest: number }[] = []
    const seen = new Set<string>()
    do {
      const param = peek()
      if (seen.has(param)) error('重复参数 ' + param)
      seen.add(param)
      if (accept(inputKey)) {
        expect(':=')
        input = expression()
        check(input, 'BOOL', line)
      } else if (timer && accept('PT')) {
        expect(':=')
        pt = expression()
        check(pt, 'TIME', line)
      } else if (accept('Q') || (timer && accept('ET'))) {
        expect('=>')
        const dest = destination(line)
        if (dest.type !== (param === 'Q' ? 'BOOL' : 'TIME')) fail(line, '输出参数类型不匹配')
        outputs.push(param + ' → ' + dest.name)
        bindings.push({ slot: param === 'Q' ? instance.q : instance.et!, dest: dest.index })
      } else error('不支持的标准块参数 ' + param)
    } while (accept(','))
    expect(')')
    if (!input || (timer && !pt))
      fail(line, instance.name + ' 需要 ' + inputKey + (timer ? ' 和 PT' : ''))
    rows.push({
      kind: 'call',
      start,
      end: token().offset + 1,
      name: instance.name,
      block: instance.kind,
      input,
      pt,
      outputs,
    })
    const trigger = input
    return (m, reads) => {
      callStandard(
        instance,
        m,
        Number(m[clock]),
        Boolean(evaluate(trigger, m, reads)),
        pt ? Number(evaluate(pt, m, reads)) : 0,
        line,
      )
      for (const { slot, dest } of bindings) m[dest] = m[slot]
    }
  }
  function assignment(rows: Row[]): Statement {
    const start = token().offset
    const line = token().line
    const instance = instances.get(peek().replace(/^#/, ''))
    if (instance && tokens[position + 1].text !== ':=') return call(instance, rows)
    const dest = destination(line)
    const operand = { start, end: previousEnd() }
    expect(':=')
    const value = expression()
    check(value, dest.type, line)
    rows.push({ kind: 'write', start, end: token().offset + 1, operand, dest, value })
    return (m, reads) => {
      m[dest.index] = evaluate(value, m, reads)
    }
  }
  function statements(depth: number, ends: string[], rows: Row[], labels = false): Statement {
    if (depth > 24) error('控制语句嵌套超过 24 层')
    const list: Statement[] = []
    // Each IF/CASE branch owns its own stack. A region cannot straddle branches.
    const openRegions: number[] = []
    while (!ends.includes(peek()) && !(labels && /^(?:\d+|-)$/.test(peek()))) {
      if (!peek()) error(`缺少 ${ends.at(-1)}`)
      const { marker, line } = token()
      if (marker) {
        if (peek() === 'REGION') openRegions.push(line)
        else {
          if (peek() !== 'END_REGION' || !openRegions.length) error('END_REGION 缺少同一分支内的 REGION')
          openRegions.pop()
        }
        regions.push(marker)
        position++
        continue
      }
      const start = token().offset
      if (accept('IF')) list.push(ifStatement(depth + 1, rows, start))
      else if (accept('CASE')) list.push(caseStatement(depth + 1, rows, start))
      else list.push(assignment(rows))
      expect(';')
    }
    if (openRegions.length) fail(openRegions.at(-1)!, 'REGION 缺少同一分支内的 END_REGION')
    return (m, reads) => {
      for (const run of list) run(m, reads)
    }
  }

  expect('FUNCTION_BLOCK')
  const tia = peek().startsWith('"')
  const name = tia ? tokens[position++].text.slice(1, -1) : identifier()
  const header = new Set<string>()
  while (tia && (token().marker || peek() === '{')) {
    const key = peek()
    if (header.has(key)) error('重复的 TIA 块属性 ' + (key === '{' ? 'S7_Optimized_Access' : key))
    header.add(key)
    tiaMetadata = true
    if (key === '{') attributes(true)
    else position++
  }
  while (['VAR', 'VAR_INPUT', 'VAR_OUTPUT'].includes(peek())) declaration(peek() as Scope)
  layout.declarationsEnd = previousEnd()
  const last = tokens[position - 1]
  const decl = source.slice(0, last.marker?.end ?? last.offset + last.text.length).trim()
  if (tiaMetadata) expect('BEGIN')
  else accept('BEGIN')
  const start = tokens[position - 1].offset + tokens[position - 1].text.length
  if (instances.size) {
    clock = initial.length
    initial.push(0)
    for (const instance of instances.values()) allocate(instance, initial)
  }
  const body = statements(0, ['END_FUNCTION_BLOCK'], layout.rows)
  layout.bodyEnd = token().offset
  const execute: Statement = (m, reads) => {
    reads?.clear()
    body(m, reads)
    if (clock !== -1) m[clock] = Number(m[clock]) + periodMs
  }
  const raw = source.slice(start, token().offset)
  const implementation = raw.trim()
  const executable = maskRegions(implementation, start + raw.length - raw.trimStart().length, regions)
  expect('END_FUNCTION_BLOCK')
  accept(';')
  if (peek()) error('单次仿真仅支持一个功能块')
  const slot = (name: string, scope: Scope, type: Type) => {
    const found = vars.get(name.toUpperCase())
    if (!found || found.type !== type || found.scope !== scope) {
      throw new Error(`托盘工站接口要求 ${scope} 中声明 ${name} : ${type}`)
    }
    return found.index
  }
  return {
    name,
    layout,
    quotedName: tia,
    usesIec,
    declaration: decl,
    implementation,
    executable,
    variables: Object.freeze([...vars.values()]),
    initial,
    slot,
    execute,
  }
}
