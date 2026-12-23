import {
  type PlantDevice,
  type PlantFrame,
  type PlantPlan,
  type PlantScenario,
  type PlantComparison,
  plantScenarios,
  comparePlant,
  validatePlant,
  unsuitableAutoPair,
} from './plant.ts'
import { parseST } from './st.ts'
import { periodMs } from './iec.ts'
import { createBlock } from './block.ts'
import { inputs, outputs, type Frame } from './contract.ts'
import { unpack, validateRun, type SilEvidence } from './sil.ts'

export type ReplayTarget = { text: string; tick?: number }
export type TrialSettings = { source: string; plan: PlantPlan; rule?: Interlock; extra: PlantScenario[] }
export type Interlock = { output: string; requires: string }
export type Violation = { tick: number; missing: string; output: string }
export type Finding = { title: string; detail: string; tick: number; signal?: string }
export type CheckResult = {
  scenario: PlantScenario
  fixed: PlantComparison['replayDiff']
  independent: PlantComparison['closedDiff']
  before?: Violation
  after?: Violation
  beforeTriggered?: boolean
  afterTriggered?: boolean
  beforeAlarm?: number
  afterAlarm?: number
  exercised: boolean
  exercisedAfter: boolean
}

// A single, operator-selected invariant is independent of any AI-generated test or expected signal.
export function checkInterlock(
  source: string,
  frames: PlantFrame[],
  rule?: Interlock,
): Violation | undefined {
  if (!rule) return
  const p = parseST(source)
  p.slot(rule.output, 'VAR_OUTPUT', 'BOOL')
  p.slot(rule.requires, 'VAR_INPUT', 'BOOL')
  for (const f of frames) {
    const out = f.values[rule.output],
      input = f.values[rule.requires]
    if (typeof out !== 'boolean' || typeof input !== 'boolean')
      throw Error('联锁变量缺失，请检查名称和大小写')
    if (out && !input) return { tick: f.tick, missing: rule.requires, output: rule.output }
  }
}

function alarmFrame(frames: PlantFrame[]) {
  const key = Object.keys(frames[0]?.values ?? {}).find((name) => name.toUpperCase() === 'ALARM')
  return key ? frames.find((f) => f.values[key] === true) : undefined
}

export function explain(frames: PlantFrame[], plan: PlantPlan, violation?: Violation): Finding {
  if (!frames.length) throw Error('请先运行试验')
  if (violation)
    return {
      tick: violation.tick,
      title: '联锁条件未满足',
      signal: violation.output,
      detail:
        violation.output +
        ' 已置位，同拍 ' +
        violation.missing +
        ' 为低。复核触点极性、写入顺序和映射。',
    }
  const alarm = alarmFrame(frames)
  const discrepancy = frames.find((f) =>
    plan.devices.some((d) => f.values[d.feedback] !== f.physical[d.id]),
  )
  if (discrepancy && (!alarm || discrepancy.tick <= alarm.tick)) {
    const d = plan.devices.find((d) => discrepancy.values[d.feedback] !== discrepancy.physical[d.id])!
    const actual = discrepancy.values[d.feedback] ? '高' : '低'
    return {
      title: '物理到位与反馈分离',
      tick: discrepancy.tick,
      signal: d.feedback,
      detail:
        d.name +
        ' 的 ' +
        d.feedback +
        ' 为' +
        actual +
        '，与模型状态相反。核对故障注入、反馈极性和传感器接线。' +
        (alarm ? '第 ' + alarm.tick + ' 拍出现报警。' : ''),
    }
  }
  if (alarm) {
    const before = frames[alarm.tick - 1]
    const waiting = plan.devices.find((d) => before?.values[d.command] && !before.values[d.feedback])
    return {
      tick: alarm.tick,
      title: '报警首次置位',
      signal: waiting?.feedback ?? 'Alarm',
      detail: waiting
        ? '前一拍 ' +
          waiting.command +
          ' 有请求，' +
          waiting.feedback +
          ' 尚未到位。检查延时、前置反馈和超时值。'
        : '核对进入报警前的步序、输入和复位状态。',
    }
  }
  const last = frames.at(-1)!
  const idle = plan.devices.filter((d) => !frames.some((f) => f.values[d.command] === true))
  return {
    title: !plan.devices.length ? '固定输入单块记录' : idle.length ? '部分命令未触发' : '已记录设备响应',
    tick: last.tick,
    detail: idle.length
      ? '未观察到 ' + idle.map((d) => d.command).join('、') + '。检查启动输入、前置条件或仿真时长。'
      : '本次未观察到反馈与模型状态相反。报警仅检查名为 Alarm 的布尔量，请另行核对工艺要求。',
  }
}

export function planScenarios(source: string, devices: PlantDevice[], extra: PlantScenario[] = []) {
  const scenarios = plantScenarios(devices)
  const p = parseST(source)
  const limit = p.variables.find((v) => v.name.toUpperCase() === 'TIMEOUTMS' && v.type === 'DINT')
  const ms = limit && Number(p.initial[limit.index])
  if (ms && ms >= periodMs && ms <= 120000 - periodMs)
    for (const d of devices)
      for (const delayMs of [ms - periodMs, ms, ms + periodMs])
        scenarios.push({
          name: d.name + ' · 超时边界 ' + delayMs + ' ms',
          fault: { kind: 'delay', deviceId: d.id, delayMs },
        })
  return [...scenarios, ...extra]
}

export function regression(
  source: string,
  candidate: string,
  plan: PlantPlan,
  scenario: PlantScenario,
  rule?: Interlock,
) {
  const play = { ...plan, fault: scenario.fault }
  const trial = comparePlant(source, candidate, play)
  const { reference, closed, closedDiff, replayDiff } = trial
  const exercised = (frames: PlantFrame[]) => !play.fault || frames.some((f) => f.faultApplied)
  const result: CheckResult = {
    scenario,
    fixed: replayDiff,
    independent: closedDiff,
    before: checkInterlock(source, reference, rule),
    after: checkInterlock(candidate, closed, rule),
    beforeTriggered: rule && reference.some((f) => f.values[rule.output] === true),
    afterTriggered: rule && closed.some((f) => f.values[rule.output] === true),
    beforeAlarm: alarmFrame(reference)?.tick,
    afterAlarm: alarmFrame(closed)?.tick,
    exercised: exercised(reference),
    exercisedAfter: exercised(closed),
  }
  return { result, trial }
}

// A block trace begins at tick 1. A plant and the SIL protocol number the first executed scan 0.
export function blockReplay(
  source: string,
  frames: PlantFrame[],
  tick: number,
  expected?: PlantFrame[],
): ReplayTarget {
  const block = createBlock(source)
  if (
    !frames.length ||
    frames.length > block.limit ||
    !Number.isInteger(tick) ||
    tick < 0 ||
    tick >= frames.length
  )
    throw Error('单块回放要求从第 0 拍连续录制，当前块最多 ' + block.limit + ' 拍。请缩短时长。')
  const outputs = block.variables.filter((v) => v.scope === 'VAR_OUTPUT')
  if (expected && expected.length !== frames.length) throw Error('参考轨迹长度不同')
  const scans = frames.map((frame, i) => {
    if (frame.tick !== i || (expected && expected[i].tick !== i)) throw Error('缺少连续拍次')
    return {
      tick: i + 1,
      inputs: Object.fromEntries(block.inputs.map((v) => [v.name, frame.values[v.name]])),
      expect: Object.fromEntries(outputs.map((v) => [v.name, (expected?.[i] ?? frame).values[v.name]])),
    }
  })
  const text = JSON.stringify({ format: 'openplc.fb.v1', block: block.name, periodMs, scans })
  block.load(text)
  return { text, tick: tick + 1 }
}

export function silReplay(source: string, { job, run }: SilEvidence, tick: number): ReplayTarget {
  validateRun(job, run)
  const block = createBlock(source)
  if (run.input.length > block.limit)
    throw Error('此记录超过单块回放上限 ' + block.limit + ' 拍，请缩短任务')
  const scans = run.input.map((value, i) => {
    const io = unpack(value, run.output[i])
    return {
      tick: i + 1,
      inputs: Object.fromEntries(inputs.map((k) => [k, io[k]])),
      expect: Object.fromEntries(outputs.map((k) => [k, io[k]])),
    }
  })
  const text = JSON.stringify({ format: 'openplc.fb.v1', block: block.name, periodMs, scans })
  block.load(text)
  return { text, tick: tick + 1 }
}

export function silFrames(source: string, frames: PlantFrame[]): Frame[] {
  const p = parseST(source)
  if (p.variables.filter((v) => v.scope === 'VAR_INPUT').length !== inputs.length)
    throw Error('原厂桥要求托盘的五路输入')
  for (const k of inputs) p.slot(k, 'VAR_INPUT', 'BOOL')
  for (const k of outputs) p.slot(k, 'VAR_OUTPUT', 'BOOL')
  if (frames.length < 2 || frames.length > 6001) throw Error('原厂对照需要 2 至 6001 拍')
  return frames.map((row, tick) => {
    if (row.tick !== tick) throw Error('记录缺帧')
    const io = {} as Frame['io']
    for (const k of [...inputs, ...outputs]) {
      const v = p.variables.find((v) => v.name.toUpperCase() === k.toUpperCase())!
      const value = row.values[v.name]
      if (typeof value !== 'boolean') throw Error('缺少布尔信号 ' + k)
      if (!tick && (inputs as readonly string[]).includes(k) && value)
        throw Error('原厂联调要求起始拍输入全部为低')
      io[k] = value
    }
    return {
      tick,
      io,
      step: Number(row.values.StepNo ?? 0),
      cycles: Number(row.values.CycleCount ?? 0),
      elapsed: Number(row.values.ElapsedMs ?? 0),
    }
  })
}

export type AdviserMode = 'mapping' | 'scenarios' | 'review'
export type AdviserInput = {
  mode: AdviserMode
  source: string
  plan: PlantPlan
  query: string
  finding?: Finding
}
export type Advice = {
  message: string
  devices?: PlantDevice[]
  scenarios?: PlantScenario[]
  candidate?: string
}
export function validateAdvice(request: AdviserInput, advice: Advice): Advice {
  if (
    !advice ||
    typeof advice.message !== 'string' ||
    !advice.message.trim() ||
    advice.message.length > 4000
  )
    throw Error('模型缺少有效的建议说明')
  const { source, mode, plan } = request
  if (mode === 'mapping') {
    if (!Array.isArray(advice.devices) || !advice.devices.length) throw Error('模型未提供设备映射')
    validatePlant(source, { devices: advice.devices, scans: plan.scans })
    if (advice.devices.some((d) => unsuitableAutoPair(d.command, d.feedback)))
      throw Error('模型建议含报警、复位、联锁或反向反馈，请按原图手工核对')
    return { message: advice.message, devices: advice.devices }
  }
  if (mode === 'scenarios') {
    if (!Array.isArray(advice.scenarios) || advice.scenarios.length < 1 || advice.scenarios.length > 12)
      throw Error('模型需返回 1 至 12 条故障用例')
    const scenarios = advice.scenarios.map((item) => {
      if (
        !item ||
        typeof item.name !== 'string' ||
        !item.name.trim() ||
        item.name.length > 80 ||
        !item.fault
      )
        throw Error('模型场景缺少名称或故障条件')
      validatePlant(source, { ...plan, fault: item.fault })
      return { name: item.name, fault: item.fault }
    })
    return { message: advice.message, scenarios }
  }
  if (advice.candidate !== undefined) {
    if (typeof advice.candidate !== 'string') throw Error('模型候选代码无效')
    const a = parseST(source),
      b = parseST(advice.candidate)
    const pins = (p: typeof a) =>
      p.variables.filter((v) => v.scope !== 'VAR').map((v) => [v.name, v.scope, v.type])
    if (
      a.name !== b.name ||
      a.quotedName !== b.quotedName ||
      JSON.stringify(pins(a)) !== JSON.stringify(pins(b))
    )
      throw Error('模型候选改变了块名或接口')
    validatePlant(advice.candidate, plan)
  }
  return { message: advice.message, candidate: advice.candidate }
}
