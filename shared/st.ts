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
type Statement = (memory: Value[]) => void
type Expression = { type: Type; read: (memory: Value[]) => Value }
export interface Program {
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
    position++
    while (!accept('END_VAR')) {
      const names = [identifier()]
      while (accept(',')) names.push(identifier())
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
        for (const name of names) add(name, tag, scope, value)
      }
      expect(';')
    }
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
        read: (m) => {
          const value = Number(arg.read(m))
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
      return { type: 'DINT', read: () => value }
    }
    if (accept('NOT') || accept('-') || accept('+')) {
      const arg = expression(depth + 1, 8)
      check(arg, op === 'NOT' ? 'BOOL' : 'DINT', line)
      if (op === 'NOT') return { type: 'BOOL', read: (m) => !arg.read(m) }
      return op === '-' ? { type: 'DINT', read: (m) => dint(-Number(arg.read(m)), line) } : arg
    }
    const { index, type } = variable()
    return { type, read: (m) => m[index] }
  }
  function expression(depth = 0, minimum = 1): Expression {
    if (depth > 24) error('表达式嵌套超过 24 层')
    let result = atom(depth)
    let chain = 0
    while ((priority.get(peek()) ?? 0) >= minimum) {
      if (++chain > 64) error('单个表达式过长')
      const op = peek(),
        line = token().line,
        level = priority.get(op)!
      position++
      const left = result
      const right = expression(depth + 1, level + 1)
      const time = left.type === 'TIME'
      if (time) {
        if (!['=', '<>', '<', '>', '<=', '>=', '+', '-'].includes(op)) fail(line, '不支持此 TIME 运算')
      } else if (level !== 4) check(left, level <= 3 ? 'BOOL' : 'DINT', line)
      check(right, left.type, line)
      result = {
        type: level <= 5 ? 'BOOL' : time ? 'TIME' : 'DINT',
        read: (m) => {
          const value = calculate(op, left.read(m), right.read(m), line)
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
    return test.read
  }
  function ifStatement(depth: number): Statement {
    const branches: { test: Expression['read']; run: Statement }[] = []
    do {
      const test = condition()
      const run = statements(depth, ['ELSIF', 'ELSE', 'END_IF'])
      branches.push({ test, run })
    } while (accept('ELSIF'))
    const otherwise = accept('ELSE') ? statements(depth, ['END_IF']) : undefined
    expect('END_IF')
    return (m) => {
      for (const branch of branches) if (branch.test(m)) return branch.run(m)
      otherwise?.(m)
    }
  }
  function caseStatement(depth: number): Statement {
    const line = token().line
    const selector = expression()
    check(selector, 'DINT', line)
    expect('OF')
    const choices = new Map<number, Statement>()
    do {
      const label = integer()
      if (choices.has(label)) error(`CASE 标签 ${label} 重复`)
      expect(':')
      choices.set(label, statements(depth, ['ELSE', 'END_CASE'], true))
    } while (/^(?:\d+|-)$/.test(peek()))
    const otherwise = accept('ELSE') ? statements(depth, ['END_CASE']) : undefined
    expect('END_CASE')
    return (m) => (choices.get(Number(selector.read(m))) ?? otherwise)?.(m)
  }
  function destination(line: number) {
    const dest = variable()
    if (dest.scope === 'VAR_INPUT' || dest.name.includes('.'))
      fail(line, '仿真输入只读，功能块引脚也不可写，请使用信号模拟功能')
    return dest
  }
  function call(instance: Instance): Statement {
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
    let input: Expression | undefined, pt: Expression | undefined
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
        bindings.push({ slot: param === 'Q' ? instance.q : instance.et!, dest: dest.index })
      } else error('不支持的标准块参数 ' + param)
    } while (accept(','))
    expect(')')
    if (!input || (timer && !pt))
      fail(line, instance.name + ' 需要 ' + inputKey + (timer ? ' 和 PT' : ''))
    const read = input.read
    return (m) => {
      callStandard(instance, m, Number(m[clock]), Boolean(read(m)), pt ? Number(pt.read(m)) : 0, line)
      for (const { slot, dest } of bindings) m[dest] = m[slot]
    }
  }
  function assignment(): Statement {
    const line = token().line
    const instance = instances.get(peek().replace(/^#/, ''))
    if (instance && tokens[position + 1].text !== ':=') return call(instance)
    const dest = destination(line)
    expect(':=')
    const value = expression()
    check(value, dest.type, line)
    return (m) => {
      m[dest.index] = value.read(m)
    }
  }
  function statements(depth: number, ends: string[], labels = false): Statement {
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
      if (accept('IF')) list.push(ifStatement(depth + 1))
      else if (accept('CASE')) list.push(caseStatement(depth + 1))
      else list.push(assignment())
      expect(';')
    }
    if (openRegions.length) fail(openRegions.at(-1)!, 'REGION 缺少同一分支内的 END_REGION')
    return (m) => {
      for (const run of list) run(m)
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
  const body = statements(0, ['END_FUNCTION_BLOCK'])
  const execute: Statement =
    clock === -1
      ? body
      : (m) => {
          body(m)
          m[clock] = Number(m[clock]) + periodMs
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
