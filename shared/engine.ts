import { createAxis, type AxisConfig } from './axis.ts'
import { periodMs } from './iec.ts'
import {
  inputs,
  outputs,
  type DuFrame,
  type Frame,
  type Input,
  type Overrides,
  type ScenarioResult,
  type Settings,
  type Simulation,
  type Vendor,
} from './contract.ts'
import { parseST, type Program } from './st.ts'
import { labels } from './workspace.ts'
import { duInstruments, duPins, duSuite } from './du.ts'

const period = periodMs
export const defaultSettings: Settings = {
  delays: { PartPresent: 1400, Clamped: 800, RobotDone: 2300, ScanOK: 900, ExitClear: 1500 },
  missing: [],
}

export const stepNames: Record<number, string> = {
  10: '托盘上料',
  20: '定位夹紧',
  30: '机器人作业',
  40: '视觉扫码',
  50: '托盘放行',
}
export const expected: Record<number, Input> = {
  10: 'PartPresent',
  20: 'Clamped',
  30: 'RobotDone',
  40: 'ScanOK',
  50: 'ExitClear',
}
const commands = ['Conveyor', 'Clamp', 'RobotReq', 'ScanReq', 'Release'] as const

/** Exportable demonstration FB. The instance must be invoked once per 20 ms task. */
export function defaultSource(vendor: Vendor, timeoutMs = 3000): string {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) {
    throw Error('超时必须为正整数毫秒，且不超过 DINT 上限')
  }
  const tia = vendor === 'tia'
  const bools = (names: readonly string[]) => names.map((n) => '    ' + n + ' : BOOL;').join('\n')
  const header = `FUNCTION_BLOCK ${tia ? '"FB_PackCell"' : 'FB_PackCell'}
// Simulation example only. Call every 20 ms in a cyclic task.
VAR_INPUT
${bools(inputs)}
END_VAR
VAR_OUTPUT
${bools(outputs)}
    StepNo : DINT := 10;
    CycleCount : DINT := 0;
    ElapsedMs : DINT := 0;
END_VAR
VAR
    TimeoutMs : DINT := ${timeoutMs};
    Started : BOOL;
    Armed : BOOL := TRUE;
END_VAR`
  const steps = inputs
    .map((feedback, i) => {
      const next = (i + 1) % inputs.length
      const onDone = i === 4 ? '\n                #CycleCount := #CycleCount + 1;' : ''
      return `        ${10 * (i + 1)}:
            IF NOT #${feedback} THEN
                #Armed := TRUE;
            ELSIF #Armed THEN
                #StepNo := ${10 * (next + 1)};${onDone}
                #ElapsedMs := 0;
                #Armed := NOT #${inputs[next]};
            END_IF;`
    })
    .join('\n')
  const body = `IF NOT #Alarm THEN
    IF #Started THEN
        #ElapsedMs := #ElapsedMs + 20;
    END_IF;
    #Started := TRUE;

    IF (#StepNo >= 20) AND (#StepNo <= 40) AND NOT #PartPresent THEN
        #Alarm := TRUE;
    ELSIF ((#StepNo = 30) OR (#StepNo = 40)) AND NOT #Clamped THEN
        #Alarm := TRUE;
    END_IF;
END_IF;

// A high feedback already present on entry must first return low.
IF NOT #Alarm THEN
    CASE #StepNo OF
${steps}
        ELSE
            #Alarm := TRUE;
    END_CASE;
    IF #ElapsedMs >= #TimeoutMs THEN
        #Alarm := TRUE;
    END_IF;
END_IF;

#Conveyor := (#StepNo = 10) AND NOT #Alarm;
#Clamp := (#StepNo >= 20) AND (#StepNo <= 40) AND NOT #Alarm;
#RobotReq := (#StepNo = 30) AND #Clamped AND NOT #Alarm;
#ScanReq := (#StepNo = 40) AND #Clamped AND NOT #Alarm;
#Release := (#StepNo = 50) AND NOT #Alarm;`
  return [
    header,
    ...(tia ? ['BEGIN'] : []),
    tia ? body : body.replaceAll('#', ''),
    'END_FUNCTION_BLOCK',
  ].join('\n')
}

/** One new POU, no project/library implementation details or existing object identity. */
export function toTcPou(source: string): string {
  const { name, quotedName, declaration, implementation } = parseST(source)
  if (quotedName || !/^[A-Za-z_]\w*$/.test(name)) {
    throw Error('请使用 TwinCAT ST 功能块源码')
  }
  const cdata = (s: string) => s.replaceAll(']]>', ']]]]><![CDATA[>')
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const guid = Array.from(
    bytes,
    (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + n.toString(16).padStart(2, '0'),
  ).join('')
  return `<?xml version="1.0" encoding="utf-8"?>
<TcPlcObject Version="1.1.0.1">
  <POU Name="${name}" Id="{${guid}}" SpecialFunc="None">
    <Declaration><![CDATA[${cdata(declaration)}]]></Declaration>
    <Implementation>
      <ST><![CDATA[${cdata(implementation)}]]></ST>
    </Implementation>
  </POU>
</TcPlcObject>`
}

function inputRecord<T>(get: (input: Input) => T) {
  const values = {} as Record<Input, T>
  for (const key of inputs) values[key] = get(key)
  return values
}

/** Signal-level plant. Elapsed time only accrues while an actuator is commanded.
 * Missing/forced feedback modifies what the PLC sees, not the physical state. */
export function plant(settings: Settings, axis?: ReturnType<typeof createAxis>) {
  return createPlant(settings, axis).sample
}

function createPlant(settings: Settings, axis?: ReturnType<typeof createAxis>) {
  const delay = { ...settings.delays }
  const missing = new Set(settings.missing)
  const dropEvery = inputRecord((k) => settings.dropEvery?.[k] ?? 0)
  const activeMs = inputRecord(() => 0)
  for (const key of inputs) {
    if (!Number.isInteger(dropEvery[key]) || dropEvery[key] < 0 || dropEvery[key] > 10000)
      throw Error(key + ' 的丢失周期应为 0 至 10000 的整数')
    if (!Number.isSafeInteger(delay[key]) || delay[key] < 0) throw Error(`${key} 延时必须是非负整数毫秒`)
  }
  let tray = false
  function done(key: Input, active: boolean) {
    activeMs[key] = active ? activeMs[key] + period : 0
    return active && activeMs[key] >= delay[key]
  }
  function sample(io: Frame['io'], overrides: Overrides, cycle: number) {
    if (done('PartPresent', io.Conveyor && !tray)) tray = true
    const exit = done('ExitClear', io.Release)
    if (exit) tray = false
    const clamped = axis ? axis.advance(io.Clamp) : done('Clamped', io.Clamp && tray)
    const physical = {
      PartPresent: tray,
      Clamped: clamped,
      RobotDone: done('RobotDone', io.RobotReq && tray && clamped),
      ScanOK: done('ScanOK', io.ScanReq && tray && clamped),
      ExitClear: exit,
    }
    return inputRecord((k) => {
      const value = overrides[k]
      if (value !== undefined && typeof value !== 'boolean') throw Error(`${k} 的模拟值必须是布尔值`)
      const dropped = dropEvery[k] > 0 && cycle % dropEvery[k] === 0
      return value ?? (!missing.has(k) && !dropped && physical[k])
    })
  }
  // Instruments and completion signals share the same physical clock, before overrides.
  return { sample, activeMs }
}

function instantiate(program: Program, settings: Settings, config?: AxisConfig): Simulation {
  const axis = config && createAxis(config)
  const feedback = createPlant(settings, axis)
  const { slot } = program
  const inputSlots = inputRecord((k) => slot(settings.du ? duPins[k] : k, 'VAR_INPUT', 'BOOL'))
  const outputSlots = outputs.map((k) => slot(settings.du ? duPins[k] : k, 'VAR_OUTPUT', 'BOOL'))
  const step = slot('StepNo', 'VAR_OUTPUT', 'DINT')
  const cycles = slot('CycleCount', 'VAR_OUTPUT', 'DINT')
  const memory = program.initial.slice()
  const du = settings.du && duInstruments(slot, memory, settings.du, settings.delays)
  function scan(sensors: Record<Input, boolean>, previous?: Frame, measured?: DuFrame): Frame {
    for (const key of inputs) memory[inputSlots[key]] = sensors[key]
    if (measured !== undefined && !du) throw Error('仅 DU 工位可回放气密及扭矩测量')
    du?.sample(feedback.activeMs, previous, measured)
    program.execute(memory)
    const io = { ...sensors } as Frame['io']
    outputs.forEach((k, i) => {
      io[k] = memory[outputSlots[i]] as boolean
    })
    const current = memory[step] as number
    return Object.freeze({
      tick: previous ? previous.tick + 1 : 0,
      io: Object.freeze(io),
      step: current,
      cycles: memory[cycles] as number,
      elapsed: previous?.step === current ? previous.elapsed + period : 0,
      ...(du && { du: du.read() }),
      ...(axis && { positionMm: axis.positionMm }),
    })
  }
  let frame = scan(inputRecord(() => false))
  let stopped = false
  return {
    get frame() {
      return frame
    },
    advance(overrides = {}, measured) {
      if (stopped) throw Error('解释器已因运行错误停止，请修正源码并复位')
      try {
        frame = scan(feedback.sample(frame.io, overrides, frame.cycles + 1), frame, measured)
        return frame
      } catch (error) {
        stopped = true
        throw error
      }
    },
  }
}

export function createSimulation(source: string, settings: Settings, axis?: AxisConfig): Simulation {
  return instantiate(parseST(source), settings, axis)
}

type Scenario = {
  name: string
  settings: Settings
  alarmAt?: number
  alarmDelayMs?: number
  robotDelayMs?: number
  inject?: (frame: Frame) => Overrides
}

// The regression oracle checks the trace independently of the FB's internal timer.
function exercise(program: Program, scenario: Scenario): ScenarioResult {
  const { name, settings, alarmAt, inject } = scenario
  const sim = instantiate(program, settings)
  const outcome = (ok: boolean, detail: string) => ({ name, ok, detail, tick: sim.frame.tick })
  const bad = (detail: string) => outcome(false, detail)
  if (sim.frame.step !== 10 || sim.frame.cycles !== 0 || sim.frame.io.Alarm) return bad('初始状态异常')
  try {
    for (let i = 0; i < 6000; i++) {
      const prev = sim.frame
      const { io, step, cycles, elapsed } = sim.advance(inject?.(prev))
      const signal = expected[prev.step]
      const next = prev.step === 50 ? 10 : prev.step + 10
      if (step !== prev.step && (step !== next || !io[signal]))
        return bad(`未收到 ${signal} 或工步跳转异常`)
      if (cycles !== prev.cycles + Number(prev.step === 50 && step === 10)) return bad('循环计数异常')
      if (io.Alarm) {
        if (step !== alarmAt) return bad(`${stepNames[step]}出现非预期报警 · ${elapsed} ms`)
        if (scenario.alarmDelayMs !== undefined && elapsed !== scenario.alarmDelayMs) {
          return bad(`期望 ${scenario.alarmDelayMs} ms 报警，实际 ${elapsed} ms`)
        }
        const alarmTick = sim.frame.tick
        // Confirm that the alarm remains latched even if the missing feedback returns.
        for (let j = 0; j < 5; j++) {
          const f = sim.frame
          if (f.step !== step || !f.io.Alarm || commands.some((k) => f.io[k]))
            return bad('报警未保持或输出仍有动作')
          if (j < 4) sim.advance({ [expected[step]]: true })
        }
        return { name, ok: true, detail: `${stepNames[step]}报警锁存 · ${elapsed} ms`, tick: alarmTick }
      }
      if (step === 30 && (!io.PartPresent || !io.Clamped)) return bad('机器人作业时托盘或夹紧反馈丢失')
      if (
        commands.some(
          (k, j) => io[k] !== (step === (j + 1) * 10 || (k === 'Clamp' && (step === 30 || step === 40))),
        )
      ) {
        return bad(`${stepNames[step]}的输出与工步不匹配`)
      }
      if (scenario.robotDelayMs !== undefined && step === 40) {
        if (alarmAt) return bad('已越过截止时间，仍进入扫码步骤')
        const waited = prev.elapsed + period
        if (waited !== scenario.robotDelayMs) return bad(`完成反馈在 ${waited} ms 被接受，时序异常`)
        return outcome(true, `${waited} ms 收到完成反馈并进入扫码`)
      }
      if (cycles && alarmAt) return bad('故障未被检出，托盘已放行')
      if (cycles === 2) return outcome(true, `完成 2 个循环 · ${sim.frame.tick * period} ms`)
    }
    return bad('120 s 虚拟时间内未得到预期结果')
  } catch (error) {
    return bad(error instanceof Error ? error.message : '仿真执行失败')
  }
}

export function runSuite(source: string, settings: Settings): ScenarioResult[] {
  const program = parseST(source)
  if (settings.du) return duSuite(program, settings, (config) => instantiate(program, config))
  const healthy = { ...settings, missing: [] }
  // Use the parsed declaration, never a number found in source comments.
  let deadline: number | undefined
  try {
    const limit = Number(program.initial[program.slot('TimeoutMs', 'VAR', 'DINT')])
    if (limit > 0) deadline = Math.ceil(limit / period) * period
  } catch {
    // A custom block may not have the template's global timeout.
  }
  const scenarios: Scenario[] = [
    { name: '当前配置 · 连续生产', settings },
    ...inputs.map((signal, i) => ({
      name: `${labels[signal]}缺失`,
      settings: { ...settings, missing: [signal] },
      alarmAt: (i + 1) * 10,
      alarmDelayMs: deadline,
    })),
    {
      name: '上轮机器人完成位残留',
      settings: healthy,
      alarmAt: 30,
      alarmDelayMs: deadline,
      inject: () => ({ RobotDone: true }),
    },
    {
      name: '作业中夹紧反馈丢失',
      settings: healthy,
      alarmAt: 30,
      alarmDelayMs: period,
      inject: (f) => (f.step === 30 ? { Clamped: false } : {}),
    },
  ]
  if (deadline !== undefined) {
    for (const delay of [deadline - period, deadline, deadline + period]) {
      if (delay < period) continue
      scenarios.push({
        name: `机器人响应 · ${delay} ms`,
        robotDelayMs: delay,
        settings: { ...healthy, delays: { ...settings.delays, RobotDone: delay } },
        alarmAt: delay > deadline ? 30 : undefined,
        alarmDelayMs: deadline,
      })
    }
  }
  return scenarios.map((s) => exercise(program, s))
}
