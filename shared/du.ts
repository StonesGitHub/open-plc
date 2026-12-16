import {
  inputs,
  type DuSettings,
  type DuFrame,
  type Frame,
  type Settings,
  type Signal,
  type ScenarioResult,
  type Simulation,
  type Overrides,
} from './contract.ts'
import { periodMs } from './iec.ts'
import type { Program, Value } from './st.ts'

export const duPins: Record<Signal, string> = {
  PartPresent: 'PartPresent',
  Clamped: 'Clamped',
  RobotDone: 'TightenDone',
  ScanOK: 'TestDone',
  ExitClear: 'ExitClear',
  Conveyor: 'Conveyor',
  Clamp: 'Clamp',
  RobotReq: 'TightenReq',
  ScanReq: 'TestReq',
  Release: 'Release',
  Alarm: 'Alarm',
}

// Demonstration only, one FB call per 20 ms. The process values and limits
// are synthetic and are not production specifications.
export function duSource(): string {
  return `FUNCTION_BLOCK "FB_DUSeal"
{ S7_Optimized_Access := 'TRUE' }
VERSION : 0.1
// Virtual drive unit station. Call every 20 ms. Training example only.
VAR_INPUT
    PartPresent : BOOL;
    Clamped : BOOL;
    TightenDone : BOOL;
    TestDone : BOOL;
    ExitClear : BOOL;
    DecayPa : DINT;
    Torque1 : DINT;
    Torque2 : DINT;
    Torque3 : DINT;
    Torque4 : DINT;
END_VAR
VAR_OUTPUT
    Conveyor : BOOL;
    Clamp : BOOL;
    TightenReq : BOOL;
    TestReq : BOOL;
    Release : BOOL;
    Alarm : BOOL;
    StepNo : DINT := 10;
    CycleCount : DINT := 0;
    ElapsedMs : DINT := 0;
    FaultCode : DINT := 0;
END_VAR
VAR
    TimeoutMs : DINT := 3000;
    LimitPa : DINT := 30;
    Started : BOOL;
    Armed : BOOL := TRUE;
END_VAR
BEGIN
IF NOT #Alarm THEN
    IF #Started THEN
        #ElapsedMs := #ElapsedMs + 20;
    END_IF;
    #Started := TRUE;

    IF (#StepNo >= 20) AND (#StepNo <= 40) AND NOT #PartPresent THEN
        #FaultCode := 21;
    ELSIF ((#StepNo = 30) OR (#StepNo = 40)) AND NOT #Clamped THEN
        #FaultCode := 23;
    END_IF;

    IF #FaultCode = 0 THEN
        CASE #StepNo OF
            10:
                IF NOT #PartPresent THEN
                    #Armed := TRUE;
                ELSIF #Armed THEN
                    #StepNo := 20;
                    #ElapsedMs := 0;
                    #Armed := NOT #Clamped;
                END_IF;
            20:
                IF NOT #Clamped THEN
                    #Armed := TRUE;
                ELSIF #Armed THEN
                    #StepNo := 30;
                    #ElapsedMs := 0;
                    #Armed := NOT #TightenDone;
                END_IF;
            30:
                IF NOT #TightenDone THEN
                    #Armed := TRUE;
                ELSIF #Armed THEN
                    // One unit is 0.1 N m. All four axes must be in range.
                    IF (#Torque1 < 90) OR (#Torque1 > 110) OR
                       (#Torque2 < 90) OR (#Torque2 > 110) OR
                       (#Torque3 < 90) OR (#Torque3 > 110) OR
                       (#Torque4 < 90) OR (#Torque4 > 110) THEN
                        #FaultCode := 31;
                    ELSE
                        #StepNo := 40;
                        #ElapsedMs := 0;
                        #Armed := NOT #TestDone;
                    END_IF;
                END_IF;
            40:
                IF NOT #TestDone THEN
                    #Armed := TRUE;
                ELSIF #Armed THEN
                    // A live pressure sample is provisional until TestDone.
                    IF (#DecayPa > #LimitPa) OR (#DecayPa < 0) THEN
                        #FaultCode := 41;
                    ELSE
                        #StepNo := 50;
                        #ElapsedMs := 0;
                        #Armed := NOT #ExitClear;
                    END_IF;
                END_IF;
            50:
                IF NOT #ExitClear THEN
                    #Armed := TRUE;
                ELSIF #Armed THEN
                    #CycleCount := #CycleCount + 1;
                    #StepNo := 10;
                    #ElapsedMs := 0;
                    #Armed := NOT #PartPresent;
                END_IF;
            ELSE
                #FaultCode := 91;
        END_CASE;
        // An on-time completion or NG result takes priority over timeout.
        IF (#FaultCode = 0) AND (#ElapsedMs >= #TimeoutMs) THEN
            #FaultCode := #StepNo + 2;
        END_IF;
    END_IF;
    #Alarm := #FaultCode <> 0;
END_IF;

#Conveyor := (#StepNo = 10) AND NOT #Alarm;
#Clamp := (#StepNo >= 20) AND (#StepNo <= 40) AND NOT #Alarm;
#TightenReq := (#StepNo = 30) AND #Clamped AND NOT #Alarm;
#TestReq := (#StepNo = 40) AND #Clamped AND NOT #Alarm;
#Release := (#StepNo = 50) AND NOT #Alarm;
END_FUNCTION_BLOCK`
}

const dint = (n: number) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647
const nominal = [98, 102, 101, 99]

// The virtual instruments provide numbers only. All decisions come from the running FB.
export function duInstruments(
  slot: Program['slot'],
  memory: Value[],
  settings: DuSettings,
  delays: Settings['delays'],
) {
  const { ngEvery, firstSerial, passPa, rejectPa } = settings
  if (!dint(ngEvery) || ngEvery < 0 || ngEvery > 10000)
    throw Error('DU 不合格周期应为 0 至 10000 的整数')
  if (!dint(firstSerial) || firstSerial < 1 || ![passPa, rejectPa].every((n) => dint(n) && n >= 0))
    throw Error('DU 起始序列号应为正 DINT，压降应为非负 DINT')
  const torqueSlots = nominal.map((_, i) => slot('Torque' + (i + 1), 'VAR_INPUT', 'DINT'))
  const decay = slot('DecayPa', 'VAR_INPUT', 'DINT')
  const limit = slot('LimitPa', 'VAR', 'DINT')
  const fault = slot('FaultCode', 'VAR_OUTPUT', 'DINT')
  const tightenDuration = Math.max(periodMs, delays.RobotDone)
  const testDuration = Math.max(periodMs, delays.ScanOK)
  let serial = firstSerial,
    tightening = 0,
    testing = 0
  function sample(prev?: Frame, recorded?: DuFrame) {
    // ExitClear closes the current item. Its serial and measurements remain
    // visible on that scan, until the next conveyor interval begins.
    const completed = prev?.cycles ?? 0
    if (!prev || prev.step === 10) {
      tightening = testing = 0
      memory[decay] = 0
      for (const i of torqueSlots) memory[i] = 0
    }
    if (prev?.io.RobotReq) tightening += periodMs
    if (prev?.io.ScanReq) testing += periodMs
    serial = recorded === undefined ? firstSerial + completed : recorded?.serial
    if (!dint(serial) || serial < 1) throw Error('DU 工件序列号超出正 DINT 范围')
    if (recorded !== undefined) {
      if (
        !dint(recorded.decayPa) ||
        !Array.isArray(recorded.torques) ||
        recorded.torques.length !== 4 ||
        !torqueSlots.every((_, i) => dint(recorded.torques[i]))
      )
        throw Error('DU 回放需要 DINT 压降和四轴扭矩')
      memory[decay] = recorded.decayPa
      torqueSlots.forEach((index, i) => {
        memory[index] = recorded.torques[i]
      })
      return
    }
    if (prev?.io.RobotReq) {
      torqueSlots.forEach((index, axis) => {
        if (tightening * 4 >= tightenDuration * (axis + 1))
          memory[index] = nominal[(axis + serial - 1) % 4]
      })
    }
    if (prev?.io.ScanReq) {
      const target = ngEvery > 0 && (completed + 1) % ngEvery === 0 ? rejectPa : passPa
      // First half fills and stabilizes the part. The second half measures decay.
      const progress = Math.max(0, Math.min(testDuration, 2 * testing - testDuration))
      memory[decay] = Math.floor((target * progress) / testDuration)
    }
  }
  function read(): DuFrame {
    const torques = torqueSlots.map((index) => memory[index] as number)
    Object.freeze(torques)
    return Object.freeze({
      serial,
      torques,
      decayPa: memory[decay] as number,
      limitPa: memory[limit] as number,
      fault: memory[fault] as number,
    })
  }
  return { sample, read }
}

type Trial = {
  name: string
  config: Settings & { du: DuSettings }
  parts?: number
  torque?: number[]
  inject?: (step: number) => Overrides
  stop?: { step: number; code: number; scans?: number }
}
const commands = ['Conveyor', 'Clamp', 'RobotReq', 'ScanReq', 'Release'] as const
const scans = (ms: number) => Math.max(1, Math.ceil(ms / periodMs))

// Forecast step boundaries from the configured instrument schedule. The FB's
// reported state and timers are observations, never the reference trajectory.
function exerciseDu(sim: Simulation, trial: Trial, limit: number): ScenarioResult {
  const { config, name, parts = 1, torque, inject } = trial
  const result = (ok: boolean, detail: string, tick = sim.frame.tick) => ({ name, ok, detail, tick })
  const fail = (detail: string) => result(false, detail)
  const commandMismatch = (frame: Frame, step: number, fault: number) =>
    commands.some((k, i) => {
      const on = step === (i + 1) * 10 || (k === 'Clamp' && (step === 30 || step === 40))
      return frame.io[k] !== (!fault && on)
    })
  if (
    sim.frame.step !== 10 ||
    sim.frame.cycles !== 0 ||
    sim.frame.io.Alarm ||
    sim.frame.du?.fault !== 0 ||
    commandMismatch(sim.frame, 10, 0)
  )
    return fail('初始状态异常')
  try {
    for (let n = 0; n < parts; n++) {
      const { ngEvery, passPa, rejectPa, firstSerial } = config.du
      const pressure = ngEvery && (n + 1) % ngEvery === 0 ? rejectPa : passPa
      const stop = trial.stop ?? (pressure > limit ? { step: 40, code: 41 } : undefined)
      for (const [index, pin] of inputs.entries()) {
        const step = (index + 1) * 10
        const alarm = stop?.step === step ? stop : undefined
        const duration = alarm?.scans ?? scans(config.delays[pin])
        for (let elapsed = 1; elapsed <= duration; elapsed++) {
          if (sim.frame.tick >= 6000) return fail('120 s 虚拟时间内未完成')
          const last = elapsed === duration
          const expectedFault = last && alarm ? alarm.code : 0
          const expectedStep = last && !alarm ? (step === 50 ? 10 : step + 10) : step
          const measured =
            torque && step === 30 && last ? { ...sim.frame.du!, torques: torque } : undefined
          const f = sim.advance(inject?.(step), measured)
          const d = f.du!
          if (d.limitPa !== limit || d.serial !== firstSerial + n)
            return fail('限值或工件号与预期不一致')
          if (f.io.Alarm !== Boolean(expectedFault) || d.fault !== expectedFault)
            return fail('工步 ' + step + ' 期望故障码 ' + expectedFault + '，实际 ' + d.fault)
          if (f.step !== expectedStep || commandMismatch(f, expectedStep, expectedFault))
            return fail('工步或输出异常，期望 ' + expectedStep + '，实际 ' + f.step)
          if (f.cycles !== n + Number(last && !alarm && step === 50)) return fail('放行计数异常')
          if (last && (!alarm || expectedFault === 31 || expectedFault === 41) && !f.io[pin])
            return fail('未收到 ' + duPins[pin])
          if (last && step === 30 && (!alarm || expectedFault === 31)) {
            const inRange = d.torques.every((t) => t >= 90 && t <= 110)
            if (inRange !== !expectedFault) return fail('拧紧判定与四轴结果不一致')
          }
          if (last && step === 40 && (!alarm || expectedFault === 41) && d.decayPa !== pressure)
            return fail('期望压降 ' + pressure + ' Pa，实际 ' + d.decayPa + ' Pa')
          if (expectedFault) {
            for (let j = 0; j < 4; j++) {
              const held = sim.advance({ [pin]: true })
              if (
                !held.io.Alarm ||
                held.du!.fault !== expectedFault ||
                held.step !== step ||
                held.cycles !== n ||
                commandMismatch(held, step, expectedFault)
              )
                return fail('报警未保持或仍有动作')
            }
            const value = expectedFault === 41 ? ' · ' + d.decayPa + ' Pa' : ''
            return result(
              true,
              '工件 ' + d.serial + value + ' · 故障 ' + expectedFault + ' 已锁存',
              f.tick,
            )
          }
        }
      }
    }
    return result(true, '放行 ' + parts + ' 件 · ' + sim.frame.du!.decayPa + ' Pa')
  } catch (error) {
    return fail(error instanceof Error ? error.message : '仿真执行失败')
  }
}

export function duSuite(
  program: Program,
  settings: Settings,
  create: (config: Settings) => Simulation,
): ScenarioResult[] {
  const initial = (key: string) => Number(program.initial[program.slot(key, 'VAR', 'DINT')])
  const limit = initial('LimitPa')
  const timeout = initial('TimeoutMs')
  if (limit < 1 || limit >= 2147483647 || timeout < 1)
    throw Error('DU 回归需要正时限和可测试上界的正压降限值')
  const deadline = scans(timeout)
  const du = settings.du!
  const normal = {
    ...settings,
    missing: [],
    dropEvery: {},
    du: { ...du, ngEvery: 0, passPa: Math.min(du.passPa, limit) },
  }
  const testPa = (passPa: number) => ({ ...normal, du: { ...normal.du, passPa } })
  const trials: Trial[] = [
    { name: '当前配置 · 连续两件', config: { ...settings, du }, parts: 2 },
    { name: '合格件连续放行', config: normal, parts: 2 },
    { name: '气密合格边界 · ' + limit + ' Pa', config: testPa(limit) },
    { name: '气密超限 · ' + (limit + 1) + ' Pa', config: testPa(limit + 1) },
    { name: '气密复现 · ' + du.rejectPa + ' Pa', config: testPa(du.rejectPa) },
    { name: '四轴扭矩 · 上下限合格', config: normal, torque: [90, 110, 90, 110] },
    ...nominal.map((_, axis) => ({
      name: '拧紧轴 ' + (axis + 1) + ' · 扭矩越界',
      config: normal,
      torque: nominal.map((t, i) => (axis === i ? (i % 2 === 0 ? 89 : 111) : t)),
      stop: { step: 30, code: 31 },
    })),
    ...inputs.map((pin, i) => ({
      name: duPins[pin] + ' 反馈缺失',
      config: { ...normal, missing: [pin] },
      stop: { step: (i + 1) * 10, code: (i + 1) * 10 + 2, scans: deadline },
    })),
    {
      name: '检测完成位残留',
      config: normal,
      inject: () => ({ ScanOK: true }),
      stop: { step: 40, code: 42, scans: deadline },
    },
    {
      name: '拧紧中夹紧丢失',
      config: normal,
      inject: (step) => (step === 30 ? { Clamped: false } : {}),
      stop: { step: 30, code: 23, scans: 1 },
    },
    {
      name: '检测中托盘丢失',
      config: normal,
      inject: (step) => (step === 40 ? { PartPresent: false } : {}),
      stop: { step: 40, code: 21, scans: 1 },
    },
    {
      name: '气密仪截止拍完成',
      config: { ...normal, delays: { ...normal.delays, ScanOK: deadline * periodMs } },
    },
    {
      name: '气密仪晚一拍',
      config: { ...normal, delays: { ...normal.delays, ScanOK: (deadline + 1) * periodMs } },
      stop: { step: 40, code: 42, scans: deadline },
    },
  ]
  return trials.map((trial) => exerciseDu(create(trial.config), trial, limit))
}
