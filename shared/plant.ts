import { periodMs } from './iec.ts'
import { parseST, type Program, type Variable, type Value } from './st.ts'

export type PlantKind =
  'conveyor' | 'cylinder' | 'motor' | 'robot' | 'scanner' | 'exit' | 'valve' | 'sensor'
export const plantCatalog: { kind: PlantKind; name: string; delayMs: number; description: string }[] = [
  {
    kind: 'conveyor',
    name: '辊筒输送线',
    delayMs: 1400,
    description: '输送到位。配置复位反馈可锁存工件在位。',
  },
  {
    kind: 'cylinder',
    name: '定位气缸',
    delayMs: 800,
    description: '夹紧或伸出到位。可要求工件已到位。',
  },
  {
    kind: 'motor',
    name: '驱动电机',
    delayMs: 400,
    description: '运行命令保持到启动完成，停机撤销运行反馈。',
  },
  {
    kind: 'robot',
    name: '作业机器人',
    delayMs: 2300,
    description: '请求作业到完成。可要求工件和夹紧到位。',
  },
  {
    kind: 'scanner',
    name: '视觉扫码器',
    delayMs: 900,
    description: '触发扫码到识别完成。可要求工件和夹紧到位。',
  },
  {
    kind: 'exit',
    name: '出料检测',
    delayMs: 1500,
    description: '放行到出料结束。可用作上料的复位反馈。',
  },
  {
    kind: 'valve',
    name: '开关阀',
    delayMs: 300,
    description: '持续开阀后报告开到位，撤销命令即清除反馈。',
  },
  {
    kind: 'sensor',
    name: '接近开关',
    delayMs: 60,
    description: '持续触发至设定时间后反馈，短脉冲被滤除。',
  },
]
export type PlantDevice = {
  id: string
  kind: PlantKind
  name: string
  command: string
  feedback: string
  delayMs: number
  requires?: string[]
  resetBy?: string
  reason?: string
}
export type PlantFault = {
  deviceId: string
  kind: 'missing' | 'stuck' | 'delay'
  delayMs?: number
  startTick?: number
  endTick?: number
}
export type PlantPlan = {
  devices: PlantDevice[]
  scans: number
  fault?: PlantFault
  inputs?: Record<string, Value>
}
export type PlantFrame = {
  // True only when the device used a changed delay or its sensor image was altered.
  faultApplied?: boolean
  tick: number
  values: Record<string, Value>
  physical: Record<string, boolean>
  progress: Record<string, number>
}
export type PlantDiff = { count: number; first?: { tick: number; signals: string[] } }
export type PlantComparison = {
  reference: PlantFrame[]
  replay: PlantFrame[]
  closed: PlantFrame[]
  replayDiff: PlantDiff
  closedDiff: PlantDiff
}
export type PlantScenario = { name: string; fault?: PlantFault }

export function plantScenarios(devices: PlantDevice[]): PlantScenario[] {
  const out: PlantScenario[] = [{ name: '正常闭环' }]
  for (const d of devices) {
    const label = d.name + ' · ' + d.feedback
    out.push({ name: label + ' 缺失', fault: { kind: 'missing', deviceId: d.id } })
    out.push({ name: label + ' 卡高', fault: { kind: 'stuck', deviceId: d.id } })
    if (d.delayMs < 120000) {
      const delayMs = Math.min(120000, Math.max(d.delayMs * 2, d.delayMs + 1000))
      out.push({
        name: label + ' 延迟到 ' + delayMs + ' ms',
        fault: { kind: 'delay', deviceId: d.id, delayMs },
      })
    }
  }
  return out
}

// Negative feedback, interlocks, resets and alarms are not positive actuator responses.
// A human can still choose a model explicitly after checking the wiring documentation.
export function unsuitableAutoPair(command: string, feedback: string) {
  const blocked =
    /alarm|fault|error|trip|reset|safety|estop|emergency|interlock|guard|inhibit|abort|stop|failed|closed|closing|retract|disable|reject|notready/i
  return [command, feedback].some((pin) => blocked.test(pin.replaceAll('_', '')))
}

/** Proposed pairs only. Only use ports in the parsed interface, never comments or local state.
 * Ambiguous matches in either direction stay unbound until selected by the engineer. */
export function recommendDevices(source: string): PlantDevice[] {
  const vars = parseST(source).variables
  const inputs = vars.filter((v) => v.scope === 'VAR_INPUT' && v.type === 'BOOL')
  const outputs = vars.filter((v) => v.scope === 'VAR_OUTPUT' && v.type === 'BOOL')
  const devices: PlantDevice[] = []
  const reserved = new Set<Variable>()
  const pair = (kind: PlantKind, command: Variable, feedback: Variable, reason: string) => {
    const template = plantCatalog.find((d) => d.kind === kind)!
    devices.push({
      id: feedback.name,
      kind,
      name: template.name,
      command: command.name,
      feedback: feedback.name,
      delayMs: template.delayMs,
      reason,
    })
    reserved.add(command)
    reserved.add(feedback)
  }
  const named = (list: Variable[], name: string) =>
    list.find((v) => v.name.toUpperCase() === name.toUpperCase())
  const profiles: [PlantKind, string, string][] = [
    ['conveyor', 'Conveyor', 'PartPresent'],
    ['cylinder', 'Clamp', 'Clamped'],
    ['robot', 'RobotReq', 'RobotDone'],
    ['scanner', 'ScanReq', 'ScanOK'],
    ['exit', 'Release', 'ExitClear'],
  ]
  for (const [kind, cmd, fb] of profiles) {
    const command = named(outputs, cmd),
      feedback = named(inputs, fb)
    if (command && feedback) pair(kind, command, feedback, '托盘模板同名 BOOL 接口，待核对工艺')
  }
  if (devices.length === profiles.length) {
    const [tray, clamp, robot, scan, exit] = devices
    tray.resetBy = exit.feedback
    clamp.requires = [tray.feedback]
    robot.requires = [tray.feedback, clamp.feedback]
    scan.requires = robot.requires.slice()
  }
  // Strip only well-known command and response affixes. Do not use substring
  // distance (e.g. M1 and M11) as evidence that two ports refer to one station.
  const stem = (v: Variable) => {
    const name = v.name
      .replace(/^(?:i|di|q|o|do|in|out|x|b)_/i, '')
      .replace(/_/g, '')
      .toLowerCase()
    return v.scope === 'VAR_OUTPUT'
      ? name.replace(
          /^(command|cmd|request|req|start|enable|open|extend)|(?:command|cmd|request|req|start|run|enable|open|extend|drive|trigger|out)$/g,
          '',
        )
      : name.replace(
          /^(ack|fb|done|feedback|sensor)|(?:running|feedback|ack|fb|done|ok|complete|active|run|ready|opened|extended|reached|sensor|present|detected|atpos|onsite|on)$/g,
          '',
        )
  }
  function byStem(list: Variable[]) {
    const index = new Map<string, Variable[]>()
    for (const v of list) {
      if (reserved.has(v) || unsuitableAutoPair(v.name, v.name)) continue
      const key = stem(v)
      if (!key) continue
      const ports = index.get(key) ?? []
      ports.push(v)
      index.set(key, ports)
    }
    return index
  }
  const sensors = byStem(inputs)
  for (const [key, commands] of byStem(outputs)) {
    const feedbacks = sensors.get(key)
    if (commands.length !== 1 || feedbacks?.length !== 1) continue
    const kind: PlantKind = /robot|^arm[0-9]*$/.test(key)
      ? 'robot'
      : /scan|reader|camera|vision/.test(key)
        ? 'scanner'
        : /clamp|cyl|grip/.test(key)
          ? 'cylinder'
          : /conveyor|belt|roller/.test(key)
            ? 'conveyor'
            : /motor|pump|drive|fan|^m\d+/.test(key)
              ? 'motor'
              : /valve|^v\d+/.test(key)
                ? 'valve'
                : /exit|outfeed/.test(key)
                  ? 'exit'
                  : 'sensor'
    pair(kind, commands[0], feedbacks[0], `BOOL 端口唯一同名词干 ${key}，仅建议，需复核`)
  }
  if (devices.length > 32) throw Error('识别结果超过 32 台设备，请拆分功能块或手工选择映射')
  return devices
}

type Cell = {
  device: PlantDevice
  command: Variable
  feedback: Variable
  requires: Cell[]
  resetBy?: Cell
  elapsed: number
  present: boolean
}
type Context = {
  program: Program
  cells: Cell[]
  plan: PlantPlan
  constants: [Variable, Value][]
}

function object(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x)
}
function text(x: unknown) {
  return (
    typeof x === 'string' && x.length > 0 && x === x.trim() && x.length <= 128 && !/[\x00-\x1F]/.test(x)
  )
}
function fields(data: object, allowed: string[], label: string) {
  const unknown = Object.keys(data).find((key) => !allowed.includes(key))
  if (unknown !== undefined) throw Error(label + '包含未知字段 ' + unknown)
}

function range(n: number, max: number) {
  return Number.isInteger(n) && n >= 0 && n <= max
}

function prepare(source: string, plan: PlantPlan): Context {
  const program = parseST(source)
  if (!object(plan) || !range(plan.scans, 6001) || plan.scans < 1)
    throw Error('仿真长度应为 1 至 6001 拍')
  fields(plan, ['devices', 'scans', 'inputs', 'fault'], '仿真计划')
  if (!Array.isArray(plan.devices) || plan.devices.length > 32)
    throw Error('设备配置应为数组，最多 32 台')
  // Bound retained trace size, also when comparing three independent executions.
  const cost =
    program.variables.reduce((sum, v) => sum + 32 + v.name.length, 0) + plan.devices.length * 96
  if (cost * plan.scans > 32_000_000) throw Error('仿真记录过大，请减少采样拍数或拆分功能块')
  const lookup = new Map(program.variables.map((v) => [v.name.toUpperCase(), v]))
  function port(name: string, scope: 'VAR_INPUT' | 'VAR_OUTPUT') {
    const v = typeof name === 'string' && lookup.get(name.toUpperCase())
    if (!v || v.type !== 'BOOL' || v.scope !== scope)
      throw Error(`${scope === 'VAR_OUTPUT' ? '命令' : '反馈'} ${name} 必须绑定 ${scope} 的 BOOL 端口`)
    if (v.name !== name) throw Error('请保留端口声明的大小写 ' + v.name)
    return v
  }
  const byId = new Set<string>()
  const byFeedback = new Map<string, Cell>()
  for (const device of plan.devices) {
    if (
      !object(device) ||
      !plantCatalog.some((d) => d.kind === device.kind) ||
      !text(device.name) ||
      !text(device.id)
    )
      throw Error('设备类型、名称或标识无效')
    fields(
      device,
      ['id', 'kind', 'name', 'command', 'feedback', 'delayMs', 'requires', 'resetBy', 'reason'],
      '设备',
    )
    if (
      device.reason !== undefined &&
      (typeof device.reason !== 'string' || device.reason.length > 1000)
    )
      throw Error('设备依据应为 1000 字内的说明')
    if (!range(device.delayMs, 120000)) throw Error(device.name + ' 的延时必须为 0 至 120000 毫秒的整数')
    if (byId.has(device.id)) throw Error('设备标识重复 ' + device.id)
    byId.add(device.id)
    const command = port(device.command, 'VAR_OUTPUT')
    const feedback = port(device.feedback, 'VAR_INPUT')
    const key = feedback.name.toUpperCase()
    if (byFeedback.has(key)) throw Error(feedback.name + ' 只能由一台设备写入')
    byFeedback.set(key, { device, command, feedback, requires: [], elapsed: 0, present: false })
  }

  // A device reads physical completions, before simulated sensor faults. Evaluate
  // dependencies topologically so row order in the editor cannot change a trace.
  const cells: Cell[] = []
  const visiting = new Set<Cell>()
  function addCell(c: Cell) {
    if (visiting.has(c)) throw Error('设备反馈依赖成环，请检查 ' + c.feedback.name)
    if (cells.includes(c)) return
    visiting.add(c)
    function resolve(name: string) {
      const dep = typeof name === 'string' && byFeedback.get(name.toUpperCase())
      if (!dep) throw Error(`${c.device.name} 的关联反馈 ${name} 未映射设备`)
      if (dep.feedback.name !== name) throw Error('请保留关联反馈声明的大小写 ' + dep.feedback.name)
      addCell(dep)
      return dep
    }
    const { requires, resetBy } = c.device
    if (requires !== undefined) {
      if (!Array.isArray(requires) || requires.length > 32) throw Error('前置反馈必须为名称列表')
      c.requires = requires.map(resolve)
      if (new Set(c.requires).size !== requires.length) throw Error(c.device.name + ' 的前置反馈重复')
    }
    if (resetBy !== undefined) {
      c.resetBy = resolve(resetBy)
      if (c.requires.includes(c.resetBy)) throw Error('同一个反馈不能同时作为前置与复位条件')
    }
    visiting.delete(c)
    cells.push(c)
  }
  for (const cell of byFeedback.values()) addCell(cell)

  const constants: [Variable, Value][] = []
  if (plan.inputs !== undefined) {
    if (!object(plan.inputs)) throw Error('固定输入应为端口值对象')
    const used = new Set<Variable>()
    for (const [name, value] of Object.entries(plan.inputs)) {
      const key = name.toUpperCase()
      const v = lookup.get(key)
      if (!v || v.scope !== 'VAR_INPUT') throw Error(name + ' 必须为已声明输入')
      if (v.name !== name) throw Error('请保留固定输入声明的大小写 ' + v.name)
      if (used.has(v) || byFeedback.has(key)) throw Error(name + ' 重复或已绑定设备')
      if (
        v.type === 'BOOL'
          ? typeof value !== 'boolean'
          : typeof value !== 'number' ||
            !Number.isInteger(value) ||
            value < (v.type === 'TIME' ? 0 : -2147483648) ||
            value > 2147483647
      )
        throw Error(name + ' 需要有效的 ' + v.type + ' 输入')
      used.add(v)
      constants.push([v, value])
    }
  }
  const { fault } = plan
  if (fault !== undefined) {
    if (
      !object(fault) ||
      !byId.has(fault.deviceId) ||
      !['missing', 'stuck', 'delay'].includes(fault.kind)
    )
      throw Error('故障设备或类型无效')
    if (
      fault.kind === 'delay'
        ? fault.delayMs === undefined || !range(fault.delayMs, 120000)
        : fault.delayMs !== undefined
    )
      throw Error('仅延时故障需指定 0 至 120000 毫秒的整数延时')
    fields(fault, ['deviceId', 'kind', 'delayMs', 'startTick', 'endTick'], '故障')
    const start = fault.startTick === undefined ? 0 : fault.startTick
    const end = fault.endTick === undefined ? plan.scans - 1 : fault.endTick
    if (!range(start, plan.scans - 1) || !range(end, plan.scans - 1) || start > end)
      throw Error('故障起止拍次必须位于仿真范围内且顺序正确')
  }
  return { program, cells, constants, plan }
}

export function validatePlant(source: string, plan: PlantPlan): void {
  prepare(source, plan)
}

/** At tick 0 the mapped feedback image starts low. Subsequent ticks integrate
 * the last committed outputs for exactly one period, then execute the FB. */
function feedback(cells: Cell[], memory: Value[], tick: number, fault?: PlantFault) {
  let faultApplied = false
  const physical: Record<string, boolean> = Object.create(null)
  const progress: Record<string, number> = Object.create(null)
  for (const c of cells) {
    const { device } = c
    const active =
      fault?.deviceId === device.id &&
      tick >= (fault.startTick ?? 0) &&
      tick <= (fault.endTick ?? Infinity)
        ? fault
        : undefined
    const delay = active?.kind === 'delay' ? active.delayMs! : device.delayMs
    const running = tick > 0 && memory[c.command.index] && c.requires.every((d) => d.present)
    if (c.resetBy?.present || (!running && !(c.present && c.resetBy))) {
      c.elapsed = 0
      c.present = false
    } else if (!c.present) {
      if (active?.kind === 'delay' && delay !== device.delayMs) faultApplied = true
      c.elapsed += periodMs
      c.present = c.elapsed >= delay
    }
    physical[device.id] = c.present
    progress[device.id] = c.present ? 1 : c.elapsed / Math.max(periodMs, delay)
    memory[c.feedback.index] = active?.kind === 'stuck' || (active?.kind !== 'missing' && c.present)
    if (memory[c.feedback.index] !== c.present) faultApplied = true
  }
  return { faultApplied, physical: Object.freeze(physical), progress: Object.freeze(progress) }
}

function execute(
  context: Context,
  replay?: { frames: PlantFrame[]; inputs: [string, number][] },
): PlantFrame[] {
  const { program, plan, cells, constants } = context
  const memory = program.initial.slice()
  const frames: PlantFrame[] = []
  for (const [v, value] of constants) memory[v.index] = value
  for (let tick = 0; tick < plan.scans; tick++) {
    const image = replay ? replay.frames[tick] : feedback(cells, memory, tick, plan.fault)
    if (replay) {
      for (const [sourceName, index] of replay.inputs)
        memory[index] = replay.frames[tick].values[sourceName]
    }
    try {
      program.execute(memory)
    } catch (e) {
      throw Error(`第 ${tick} 拍 · ${e instanceof Error ? e.message : '功能块执行失败'}`)
    }
    const values: Record<string, Value> = Object.create(null)
    for (const v of program.variables) values[v.name] = memory[v.index]
    frames.push(
      Object.freeze({
        tick,
        values: Object.freeze(values),
        faultApplied: image.faultApplied,
        physical: image.physical,
        progress: image.progress,
      }),
    )
  }
  return frames
}

export function runPlant(source: string, plan: PlantPlan): PlantFrame[] {
  return execute(prepare(source, plan))
}

function differences(
  a: PlantFrame[],
  b: PlantFrame[],
  outputs: [string, string][],
  devices: PlantDevice[],
): PlantDiff {
  const result: PlantDiff = { count: 0 }
  for (let tick = 0; tick < a.length; tick++) {
    const before = a[tick],
      after = b[tick]
    const signals = outputs
      .filter(([key, other]) => before.values[key] !== after.values[other])
      .map(([key]) => key)
    for (const d of devices) {
      if (
        before.physical[d.id] !== after.physical[d.id] ||
        before.progress[d.id] !== after.progress[d.id]
      )
        signals.push(d.feedback + '（物理状态）')
    }
    if (signals.length) {
      result.count++
      result.first ??= { tick, signals }
    }
  }
  return result
}

/** Fixed replay uses reference inputs regardless of candidate outputs. Its
 * physical fields mirror the recorded environment, not a predicted candidate
 * trajectory. The closed-loop candidate starts from its own fresh memory. */
export function comparePlant(source: string, candidate: string, plan: PlantPlan): PlantComparison {
  const a = prepare(source, plan)
  const b = prepare(candidate, plan)
  const ports = a.program.variables.filter((v) => v.scope !== 'VAR')
  const other = new Map(
    b.program.variables.filter((v) => v.scope !== 'VAR').map((v) => [v.name.toUpperCase(), v]),
  )
  const inputs: [string, number][] = []
  const outputs: [string, string][] = []
  for (const v of ports) {
    const replacement = other.get(v.name.toUpperCase())
    if (
      !replacement ||
      v.name !== replacement.name ||
      v.type !== replacement.type ||
      v.scope !== replacement.scope
    )
      throw Error(`候选程序的 ${v.name} 接口不一致`)
    if (v.scope === 'VAR_INPUT') inputs.push([v.name, replacement.index])
    else outputs.push([v.name, replacement.name])
  }
  if (ports.length !== other.size) throw Error('候选程序增加了接口，无法逐拍核对')
  if (!outputs.length) throw Error('缺少可对照的 VAR_OUTPUT 输出')
  const reference = execute(a)
  const replay = execute(b, { frames: reference, inputs })
  const closed = execute(b)
  return {
    reference,
    replay,
    closed,
    replayDiff: differences(reference, replay, outputs, []),
    closedDiff: differences(reference, closed, outputs, plan.devices),
  }
}
