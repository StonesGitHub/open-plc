import { periodMs } from './iec.ts'
import { parseST, type Value, type Variable } from './st.ts'

export const blockPeriodMs = periodMs
export const fileLimit = 8 * 1024 * 1024
const format = 'openplc.fb.v1'
type Values = Record<string, Value>
type Entry = [index: number, value: Value]
type Step = { inputs: Entry[]; expect: Entry[] }
export type BlockFrame = {
  tick: number
  values: readonly Value[]
  checks: number
  mismatch?: string
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function allowedKeys(row: Record<string, unknown>, names: string[], context: string) {
  const unknown = Object.keys(row).find((key) => !names.includes(key))
  if (unknown !== undefined) throw Error(`${context}包含未知字段 ${unknown}`)
}

export function validDint(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= -2147483648 && x <= 2147483647
}

/** Standalone single-FB runner. No dependency on the tray station, wall clock or remote I/O. */
export function createBlock(source: string) {
  const program = parseST(source)
  const { variables, name } = program
  const byName = new Map(variables.map((v) => [v.name.toUpperCase(), v]))
  const inputs = variables.filter((v) => v.scope === 'VAR_INPUT')
  const observed = variables.filter((v) => v.scope !== 'VAR_INPUT')
  // Reserve space for two observations per variable (actual + optional expectation).
  // Never trim the start of a trace, since replay must begin at the original initial state.
  const bytesPerScan = 96 + 2 * variables.reduce((n, v) => n + v.name.length + 16, 0)
  const limit = Math.min(6000, Math.floor(7_000_000 / bytesPerScan))
  const initial = Object.freeze({ tick: 0, values: Object.freeze(program.initial.slice()), checks: 0 })
  let frames: BlockFrame[] = [initial]
  let sequence: Step[] | undefined
  let error = ''
  let failures = 0,
    checks = 0

  function entries(data: unknown, input: boolean, tick: number): Entry[] {
    const field = input ? 'inputs' : 'expect'
    const label = `第 ${tick} 拍 ${field}`
    if (!object(data)) throw Error(`${label} 必须是变量名和值组成的对象`)
    const seen = new Set<number>()
    return Object.entries(data).map(([key, value]) => {
      const v = byName.get(key.toUpperCase())
      if (!v) throw Error(`${label} 中未声明变量 ${key}`)
      if (seen.has(v.index)) throw Error(`${label} 中 ${key} 重复`)
      seen.add(v.index)
      if ((v.scope === 'VAR_INPUT') !== input) {
        throw Error(input ? `${label} 只能设置输入，${key} 不可写` : `${label} 只能核对输出和内部变量`)
      }
      if (
        !(typeof value === 'boolean' && v.type === 'BOOL') &&
        !(validDint(value) && (v.type === 'DINT' || (v.type === 'TIME' && value >= 0)))
      ) {
        throw Error(
          `${label} 中 ${key} 需要 ${v.type === 'BOOL' ? '布尔值 true / false' : v.type === 'TIME' ? '非负 TIME 毫秒整数' : '32 位有符号整数'}`,
        )
      }
      return [v.index, value]
    })
  }

  function reset(manual = false) {
    if (manual) sequence = undefined
    frames = [initial]
    error = ''
    failures = checks = 0
    return initial
  }

  function load(text: string) {
    if (text.length > fileLimit) throw Error('激励文件不得超过 8 MiB')
    let parsed: unknown
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      throw Error('无法解析 JSON，请检查引号和逗号')
    }
    if (object(parsed)) {
      allowedKeys(parsed, ['format', 'block', 'periodMs', 'scans'], '记录')
      if (parsed.format !== format || parsed.periodMs !== blockPeriodMs)
        throw Error('记录版本或扫描周期不匹配')
      if (typeof parsed.block !== 'string' || parsed.block.toUpperCase() !== name.toUpperCase()) {
        throw Error(`记录与当前功能块 ${name} 不匹配`)
      }
      parsed = parsed.scans
    }
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > limit) {
      throw Error(`请提供 1 至 ${limit} 拍的 JSON 数组`)
    }
    // Stage the entire input before replacing the current trace or program state.
    const next: Step[] = parsed.map((row, i) => {
      const tick = i + 1
      if (!object(row)) throw Error(`第 ${tick} 拍缺少输入对象`)
      allowedKeys(row, ['tick', 'inputs', 'expect', 'actual'], `第 ${tick} 拍`)
      if (row.tick !== undefined && row.tick !== tick) throw Error(`扫描序号不连续，期望第 ${tick} 拍`)
      const actual = row.actual === undefined ? [] : entries(row.actual, false, tick)
      return {
        inputs: entries(row.inputs, true, tick),
        expect: row.expect === undefined ? actual : entries(row.expect, false, tick),
      }
    })
    sequence = next
    return reset()
  }

  function advance(values: Values = {}): BlockFrame {
    if (error) throw Error('执行已停止，请复位后重试')
    const tick = frames.length
    if (tick > limit) throw Error('记录已满，请先导出再复位')
    if (sequence && tick > sequence.length) throw Error('激励序列已经完成')
    if (sequence && Object.keys(values).length) throw Error('重放期间不能更改输入')
    const row = sequence?.[tick - 1]
    const memory = frames[tick - 1].values.slice()
    for (const [index, value] of row?.inputs ?? entries(values, true, tick)) memory[index] = value
    try {
      program.execute(memory)
    } catch (cause) {
      error = `第 ${tick} 拍 · ${cause instanceof Error ? cause.message : '运行错误'}`
      throw Error(error)
    }
    const expect = row?.expect ?? []
    const different = expect.find(([index, value]) => memory[index] !== value)
    const mismatch =
      different &&
      `第 ${tick} 拍 · ${variables[different[0]].name} 期望 ${different[1]}，实际 ${memory[different[0]]}`
    if (mismatch) failures++
    checks += expect.length
    const frame = Object.freeze({ tick, values: Object.freeze(memory), checks: expect.length, mismatch })
    frames.push(frame)
    return frame
  }

  function select(vars: readonly Variable[], frame: BlockFrame): Values {
    return Object.fromEntries(vars.map((v) => [v.name, frame.values[v.index]]))
  }
  function exportTrace() {
    if (frames.length === 1) throw Error('请先执行至少一拍')
    return {
      format,
      block: name,
      periodMs: blockPeriodMs,
      scans: frames.slice(1).map((frame, i) => {
        const expect = sequence?.[i].expect
        return {
          tick: frame.tick,
          inputs: select(inputs, frame),
          actual: select(observed, frame),
          ...(expect?.length
            ? {
                expect: Object.fromEntries(
                  expect.map(([index, value]) => [variables[index].name, value]),
                ),
              }
            : {}),
        }
      }),
    }
  }
  return {
    name,
    variables,
    inputs,
    limit,
    advance,
    reset,
    load,
    exportTrace,
    get frame(): BlockFrame {
      return frames[frames.length - 1]
    },
    get trace(): readonly BlockFrame[] {
      return frames
    },
    get length() {
      return sequence?.length ?? 0
    },
    get complete() {
      return frames.length - 1 >= (sequence?.length ?? limit)
    },
    get error() {
      return error
    },
    get failures() {
      return failures
    },
    get checks() {
      return checks
    },
  }
}

export type BlockRunner = ReturnType<typeof createBlock>
