import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createBlock } from '../shared/block.ts'
import { createSimulation, defaultSettings, defaultSource } from '../shared/engine.ts'
import {
  plantCatalog,
  plantScenarios,
  recommendDevices,
  validatePlant,
  runPlant,
  comparePlant,
  type PlantPlan,
  type PlantDevice,
  type PlantFault,
} from '../shared/plant.ts'

const sample = readFileSync(new URL('../examples/plant-pump.st', import.meta.url), 'utf8')
const pumpPlan: PlantPlan = { devices: recommendDevices(sample), scans: 100 }

test('默认托盘与已有解释器的全部 I/O、步序、计数一致，设备列表可重排', () => {
  for (const vendor of ['tia', 'twincat'] as const) {
    const source = defaultSource(vendor)
    const devices = recommendDevices(source)
    assert.deepEqual(
      devices.map((d) => d.kind),
      ['conveyor', 'cylinder', 'robot', 'scanner', 'exit'],
    )
    const simulated = runPlant(source, { scans: 701, devices: devices.slice().reverse() })
    const cell = createSimulation(source, defaultSettings)
    for (const { tick, values } of simulated) {
      const frame = tick === 0 ? cell.frame : cell.advance()
      for (const [key, value] of Object.entries(frame.io))
        assert.equal(values[key], value, `${tick} · ${key}`)
      assert.equal(values.CycleCount, frame.cycles)
      assert.equal(values.StepNo, frame.step)
    }
    assert.equal(simulated[690].values.CycleCount, 2)
    assert.equal(simulated[70].physical.PartPresent, true)
    assert.equal(simulated[344].physical.PartPresent, true)
    assert.equal(simulated[345].physical.PartPresent, false)
  }
})

test('任意 FB 的布尔映射、输入默认值与 IEC TON 可由单块台逐拍核对', () => {
  const { devices } = pumpPlan
  assert.deepEqual(
    devices.map((d) => [d.kind, d.command, d.feedback]),
    [
      ['valve', 'ValveOpen', 'ValveOpened'],
      ['motor', 'PumpStart', 'PumpRunning'],
    ],
  )
  const runner = createBlock(sample)
  const frames = runPlant(sample, pumpPlan)
  assert.equal(frames[0].values.ValveOpen, true)
  assert.equal(frames[0].values.ValveOpened, false)
  assert.equal(frames.find((f) => f.values.PumpStart)?.tick, 15)
  assert.equal(frames.find((f) => f.values.Running)?.tick, 35)
  assert.ok(frames.every((f) => !f.values.Alarm))
  for (const { tick, values } of frames) {
    const row = runner.advance(Object.fromEntries(runner.inputs.map((v) => [v.name, values[v.name]])))
    assert.equal(row.tick, tick + 1)
    for (const v of runner.variables) assert.equal(values[v.name], row.values[v.index])
  }
  assert.ok(
    runPlant(sample, { ...pumpPlan, inputs: { Start: false } }).every((f) => !f.values.ValveOpen),
  )
  assert.equal(
    runPlant(sample, { ...pumpPlan, inputs: { FeedbackLimit: 200 } }).find((f) => f.values.Alarm)?.tick,
    10,
  )
})

test('词干匹配保留设备序号，歧义、错误方向和数据类型均不自动绑定', () => {
  const source = `FUNCTION_BLOCK Auto
 // ScanReq and ScanOK do not exist.
 VAR_INPUT
   I_M1_Running, I_M11_Running, Eye_OK, Belt_OK, Belt_Done, Arm3_Fb, Camera_1_OK, Foo_Ack : BOOL;
   RobotDone : DINT;
 END_VAR
 VAR_OUTPUT
   Q_M11_Run, Q_M1_Run, BeltStart, Q_Arm3_Req, Q_Camera1_Trigger, RobotReq, Foo_Cmd, Foo_Run : BOOL;
   Eye_Trigger : DINT;
 END_VAR
 VAR Camera2_Req : BOOL; END_VAR
 END_FUNCTION_BLOCK`
  const devices = recommendDevices(source)
  assert.deepEqual(
    devices.map((d) => [d.kind, d.command, d.feedback]),
    [
      ['motor', 'Q_M11_Run', 'I_M11_Running'],
      ['motor', 'Q_M1_Run', 'I_M1_Running'],
      ['robot', 'Q_Arm3_Req', 'Arm3_Fb'],
      ['scanner', 'Q_Camera1_Trigger', 'Camera_1_OK'],
    ],
  )
  assert.ok(devices.every((d) => d.reason?.includes('复核')))
  assert.equal(new Set(plantCatalog.map((d) => d.kind)).size, 8)
})

test('传感器卡高、反馈缺失只改变读取，不伪造设备的动作和进度', () => {
  const scenarios = plantScenarios(pumpPlan.devices)
  assert.equal(scenarios.length, 7)
  const alarms = scenarios.map(
    ({ fault }) => runPlant(sample, { ...pumpPlan, fault }).find((f) => f.values.Alarm)?.tick,
  )
  assert.deepEqual(alarms, [undefined, 50, 0, 50, 65, 0, 65])

  const missing = runPlant(sample, {
    ...pumpPlan,
    fault: { kind: 'missing', deviceId: 'ValveOpened', startTick: 15, endTick: 16 },
  })
  assert.equal(missing[15].physical.ValveOpened, true)
  assert.equal(missing[15].values.ValveOpened, false)
  assert.equal(missing[16].values.PumpStart, false)
  assert.equal(missing[17].values.PumpStart, true)
  const stuck = runPlant(sample, { ...pumpPlan, fault: { kind: 'stuck', deviceId: 'PumpRunning' } })
  assert.equal(stuck[0].values.PumpRunning, true)
  assert.equal(stuck[0].physical.PumpRunning, false)
  assert.equal(stuck[0].progress.PumpRunning, 0)
  const delayed = runPlant(sample, {
    ...pumpPlan,
    fault: { kind: 'delay', deviceId: 'ValveOpened', delayMs: 301 },
  })
  assert.equal(delayed[15].progress.ValveOpened, 300 / 301)
  assert.equal(delayed[15].physical.ValveOpened, false)
  assert.equal(delayed[16].physical.ValveOpened, true)
  assert.equal(delayed[16].progress.ValveOpened, 1)
  const zero = runPlant(sample, {
    ...pumpPlan,
    fault: { kind: 'delay', deviceId: 'ValveOpened', delayMs: 0 },
  })
  assert.equal(zero[0].values.ValveOpened, false)
  assert.equal(zero[1].values.ValveOpened, true)
})

test('固定输入重放和候选独立闭环各用独立冷启动状态，分别检查输出和真实的设备模型变化', () => {
  const trial = comparePlant(
    sample,
    sample.replace('PumpStart := ValveOpen AND ValveOpened;', 'PumpStart := FALSE;'),
    pumpPlan,
  )
  assert.equal(trial.replayDiff.first?.tick, 15)
  assert.deepEqual(trial.replayDiff.first?.signals, ['PumpStart'])
  assert.equal(trial.replay[35].values.PumpRunning, true)
  assert.equal(trial.closed[35].values.PumpRunning, false)
  assert.equal(trial.reference[35].values.Running, true)
  assert.equal(trial.closed[65].values.Alarm, true)
  assert.equal(trial.replay[65].values.Alarm, false)
  assert.deepEqual(trial.reference, runPlant(sample, pumpPlan))
  assert.deepEqual(
    trial.closed,
    runPlant(sample.replace('PumpStart := ValveOpen AND ValveOpened;', 'PumpStart := FALSE;'), pumpPlan),
  )
  const self = comparePlant(sample, sample, pumpPlan)
  assert.deepEqual(self.replayDiff, { count: 0 })
  assert.deepEqual(self.closedDiff, { count: 0 })
  assert.deepEqual(self.reference, self.replay)
  assert.deepEqual(self.reference, self.closed)
})

test('超时相差一拍，所有布尔输出只差第 259 拍，DINT 的差异仍可见', () => {
  const source = defaultSource('tia')
  const trial = comparePlant(source, defaultSource('tia', 2980), {
    devices: recommendDevices(source),
    scans: 701,
    fault: { kind: 'missing', deviceId: 'RobotDone' },
  })
  assert.deepEqual(trial.replayDiff, {
    count: 442,
    first: { tick: 259, signals: ['Clamp', 'RobotReq', 'Alarm'] },
  })
  assert.deepEqual(
    trial.replay
      .filter((f) => f.values.Alarm !== trial.reference[f.tick].values.Alarm)
      .map((f) => f.tick),
    [259],
  )
  assert.equal(trial.replay[260].values.ElapsedMs, 2980)
  assert.equal(trial.reference[260].values.ElapsedMs, 3000)
})

test('校验计划、端口、依赖图、设备 ID 与故障窗口，拒绝静默猜测输入', () => {
  const [valve, motor] = pumpPlan.devices
  function badDevice(diff: Partial<PlantDevice>, pattern: RegExp) {
    assert.throws(
      () => validatePlant(sample, { scans: 10, devices: [valve, { ...motor, ...diff }] }),
      pattern,
    )
  }
  badDevice({ id: valve.id }, /重复/)
  badDevice({ command: 'PumpRunning' }, /VAR_OUTPUT/)
  badDevice({ feedback: 'PumpStart' }, /VAR_INPUT/)
  badDevice({ feedback: 'FeedbackLimit' }, /BOOL/)
  badDevice({ command: 'pumpstart' }, /大小写/)
  badDevice({ feedback: valve.feedback }, /只能/)
  badDevice({ requires: [motor.feedback] }, /成环/)
  badDevice({ requires: ['Invalid'] }, /未映射/)
  badDevice({ resetBy: valve.feedback, requires: [valve.feedback] }, /同时/)
  badDevice({ delayMs: 120001 }, /延时/)
  badDevice({ delayMs: 1.1 }, /延时/)
  badDevice({ reason: [] as unknown as string }, /依据/)
  assert.throws(
    () =>
      validatePlant(sample, {
        scans: 100,
        devices: [
          { ...valve, resetBy: motor.feedback },
          { ...motor, requires: [valve.feedback] },
        ],
      }),
    /成环/,
  )

  for (const scans of [0, -1, 6002, NaN, 1.4])
    assert.throws(() => runPlant(sample, { ...pumpPlan, scans }), /拍/)
  for (const inputs of [
    { ValveOpened: true },
    { Start: 1 },
    { Start: false, START: true },
    { FeedbackLimit: -1 },
    { ValveOpen: false },
  ] as PlantPlan['inputs'][])
    assert.throws(() => runPlant(sample, { ...pumpPlan, inputs }))
  for (const fault of [
    { kind: 'missing', deviceId: 'unknown' },
    { kind: 'maybe', deviceId: motor.id },
    { kind: 'missing', deviceId: motor.id, endTick: 100 },
    { kind: 'stuck', deviceId: motor.id, startTick: 12, endTick: 11 },
    { kind: 'stuck', deviceId: motor.id, tick: 10 },
    { kind: 'delay', deviceId: motor.id },
    { kind: 'missing', deviceId: motor.id, delayMs: 1 },
  ] as PlantFault[])
    assert.throws(() => runPlant(sample, { ...pumpPlan, fault }), /故障/)
  assert.throws(
    () => comparePlant(sample, sample.replace('Alarm : BOOL;', 'Alarm, Extra : BOOL;'), pumpPlan),
    /接口/,
  )
  assert.throws(() => comparePlant(sample, sample.replaceAll('Running', 'Turning'), pumpPlan), /BOOL/)
  assert.throws(() => comparePlant(sample, sample.replaceAll('Alarm', 'Warning'), pumpPlan), /接口/)
})

test('非映射量支持 DINT、TIME，运行故障包括拍次，重跑无残留', () => {
  const source = `FUNCTION_BLOCK Counter
 VAR_INPUT Increment : DINT; END_VAR
 VAR_OUTPUT Amount : DINT := 2147483642; END_VAR
 Amount := Amount + Increment;
 END_FUNCTION_BLOCK`
  const plan = { devices: [], scans: 5 }
  assert.throws(() => runPlant(source, { ...plan, inputs: { Increment: 2 } }), /第 2 拍.*DINT/)
  assert.throws(() => runPlant(source, { ...plan, inputs: { Increment: 2147483648 } }), /DINT/)
  assert.equal(runPlant(source, { ...plan, inputs: { Increment: 1 } }).at(-1)?.values.Amount, 2147483647)
})

test('报警复位和反向反馈不作为正向执行器回执，固定激励名称与显示严格一致', () => {
  const source =
    'FUNCTION_BLOCK CheckValve VAR_INPUT ValveClosed,AlarmAck,GuardReady,ResetDone:BOOL; END_VAR VAR_OUTPUT ValveOpen,Alarm,GuardCmd,ResetReq:BOOL; END_VAR ValveOpen := NOT ValveClosed; Alarm := NOT AlarmAck; END_FUNCTION_BLOCK'
  assert.deepEqual(recommendDevices(source), [])
  assert.throws(() => validatePlant(sample, { ...pumpPlan, inputs: { start: false } }), /大小写/)
})
