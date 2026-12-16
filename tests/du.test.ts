import assert from 'node:assert/strict'
import test from 'node:test'
import { createBlock } from '../shared/block.ts'
import {
  inputs,
  outputs,
  type DuFrame,
  type Frame,
  type Settings,
  type Simulation,
} from '../shared/contract.ts'
import { duSource, duPins } from '../shared/du.ts'
import { duSettings } from '../shared/du-profile.ts'
import { createSimulation, defaultSource, defaultSettings, runSuite } from '../shared/engine.ts'
import { verify } from '../shared/recipes.ts'
import { parseST } from '../shared/st.ts'

const source = duSource()
function until(sim: Simulation, tick: number) {
  while (sim.frame.tick < tick) sim.advance()
  assert.equal(sim.frame.tick, tick)
  return sim.frame
}
const run = (settings: Settings = duSettings, code = source) => createSimulation(code, settings)
function trace(sim: Simulation, ticks: number) {
  const frames = [sim.frame]
  for (let i = 0; i < ticks; i++) frames.push(sim.advance())
  return frames
}
const first = [98, 102, 101, 99],
  second = [102, 101, 99, 98]
function stopped(f: Frame, code: number) {
  assert.equal(f.du!.fault, code)
  for (const key of outputs) assert.equal(f.io[key], key === 'Alarm', key)
}

test('FB_DUSeal 具有可导出的 SCL 引脚及独立于设备模型的压降判定', () => {
  const p = parseST(source)
  assert.equal(p.name, 'FB_DUSeal')
  assert.equal(p.quotedName, true)
  assert.match(source, /^[\x00-\x7f]+$/)
  for (const k of inputs) p.slot(duPins[k], 'VAR_INPUT', 'BOOL')
  for (const k of outputs) p.slot(duPins[k], 'VAR_OUTPUT', 'BOOL')
  assert.equal(p.initial[p.slot('LimitPa', 'VAR', 'DINT')], 30)
  for (const DecayPa of [-1, 0, 29, 30, 31, 56]) {
    const fb = createBlock(source)
    fb.advance({ PartPresent: true })
    fb.advance({ Clamped: true })
    fb.advance({ TightenDone: true, Torque1: 90, Torque2: 99, Torque3: 100, Torque4: 110 })
    fb.advance({ DecayPa: 56 })
    fb.advance({ TestDone: true, DecayPa })
    const scans = fb.exportTrace().scans
    assert.equal(scans[3].actual.StepNo, 40)
    assert.equal(scans[3].actual.Alarm, false)
    const ng = DecayPa < 0 || DecayPa > 30
    assert.equal(scans[4].actual.FaultCode, ng ? 41 : 0)
    assert.equal(scans[4].actual.Alarm, ng)
    assert.equal(scans[4].actual.Release, !ng)
    assert.equal(scans[4].actual.StepNo, ng ? 40 : 50)
  }
})

test('首件 7.6 秒完工，第二件 14 秒收到最终值并锁存气密 NG', () => {
  const f = trace(run(), 710)
  assert.deepEqual(
    f.filter((row, i) => !i || row.step !== f[i - 1].step).map((row) => [row.tick, row.step]),
    [
      [0, 10],
      [60, 20],
      [90, 30],
      [200, 40],
      [320, 50],
      [380, 10],
      [440, 20],
      [470, 30],
      [580, 40],
    ],
  )
  const zero = [0, 0, 0, 0]
  assert.deepEqual(f[90].du!.torques, zero)
  assert.deepEqual(f[118].du!.torques, [98, 0, 0, 0])
  assert.deepEqual(f[145].du!.torques, [98, 102, 0, 0])
  assert.deepEqual(f[173].du!.torques, [98, 102, 101, 0])
  assert.deepEqual(f[200].du!.torques, first)
  assert.equal(f[200].io.RobotDone, true)
  assert.equal(f[200].io.ScanReq, true)
  assert.equal(f[260].du!.decayPa, 0)
  assert.equal(f[290].du!.decayPa, 9)
  assert.equal(f[320].io.ScanOK, true)
  assert.equal(f[320].io.Release, true)
  assert.equal(f[380].io.ExitClear, true)
  assert.equal(f[380].cycles, 1)
  assert.deepEqual(f[380].du, { serial: 2401, decayPa: 18, limitPa: 30, torques: first, fault: 0 })
  assert.deepEqual(f[381].du, { serial: 2402, decayPa: 0, limitPa: 30, torques: zero, fault: 0 })
  for (let i = 580; i < 700; i++) {
    const frame = f[i]
    assert.equal(frame.io.ScanOK, false)
    assert.equal(frame.io.ScanReq, true)
    assert.equal(frame.io.Alarm, false)
    assert.equal(frame.du!.decayPa, Math.floor((56 * Math.max(0, i - 640)) / 60))
    assert.deepEqual(frame.du!.torques, second)
  }
  assert.equal(f[700].io.ScanOK, true)
  assert.equal(f[700].elapsed, 2400)
  assert.ok(f.slice(381).every((row) => !row.io.Release && row.cycles === 1))
  assert.equal(
    f.findIndex((row) => row.io.Alarm),
    700,
  )
  for (const frame of f.slice(700)) {
    stopped(frame, 41)
    assert.equal(frame.step, 40)
    assert.deepEqual(frame.du, { serial: 2402, decayPa: 56, limitPa: 30, fault: 41, torques: second })
    assert.ok(Object.isFrozen(frame.du) && Object.isFrozen(frame.du!.torques))
  }
})

test('同一件复测用独立实例和新的压降实测值，原始结果保留', () => {
  const failed = until(run(), 700)
  const retry = run({ ...duSettings, du: { ...duSettings.du, firstSerial: 2402, ngEvery: 0 } })
  const f = until(retry, 380)
  assert.equal(f.du!.serial, failed.du!.serial)
  assert.deepEqual(f.du!.torques, failed.du!.torques)
  assert.equal(f.du!.decayPa, 18)
  assert.equal(f.cycles, 1)
  assert.equal(f.io.Alarm, false)
  assert.equal(failed.du!.decayPa, 56)
  stopped(failed, 41)
})

test('交接重放保留序号、四轴和压降，忽略记录里的故障码与限值，换程序重新判定', () => {
  const original = trace(run(), 700)
  const healthy = { ...duSettings, du: { ...duSettings.du, ngEvery: 0, firstSerial: 100 } }
  const replay = run(healthy)
  const changed = run(healthy, source.replace('LimitPa : DINT := 30;', 'LimitPa : DINT := 17;'))
  for (const f of original.slice(1)) {
    const overrides = Object.fromEntries(inputs.map((k) => [k, f.io[k]]))
    const packet = { ...f.du!, limitPa: 999, fault: 999, torques: [...f.du!.torques] }
    const result = replay.advance(overrides, packet)
    assert.deepEqual(result, f)
    if (f.tick <= 320) {
      const stricter = changed.advance(overrides, packet)
      if (f.tick === 320) {
        stopped(stricter, 41)
        assert.equal(stricter.du!.limitPa, 17)
        assert.equal(stricter.du!.decayPa, 18)
        assert.equal(f.io.Release, true)
      }
    }
    packet.torques.fill(0)
    assert.deepEqual(result.du!.torques, f.du!.torques)
  }
})

test('每个轴完成时独立检查闭区间，任一轴异常即停止在拧紧工步', () => {
  for (let axis = 0; axis < 4; axis++) {
    for (const value of [0, 89, 90, 110, 111]) {
      const sim = run()
      const f = until(sim, 199)
      const torques = first.slice()
      torques[axis] = value
      const completed = sim.advance({}, { ...f.du!, torques })
      assert.equal(completed.io.RobotDone, true)
      if (value >= 90 && value <= 110) {
        assert.equal(completed.step, 40)
        assert.equal(completed.io.ScanReq, true)
        assert.equal(completed.du!.fault, 0)
      } else {
        stopped(completed, 31)
        assert.equal(completed.step, 30)
        stopped(until(sim, 205), 31)
      }
    }
  }
})

test('缺少 TestDone 时压降值不触发判定，截止拍优先判定实际结果', () => {
  const config = { ...duSettings, du: { ...duSettings.du, ngEvery: 1 } }
  const missing = run({ ...config, missing: ['ScanOK'] })
  const provisional = until(missing, 349)
  assert.equal(provisional.du!.decayPa, 56)
  assert.equal(provisional.io.Alarm, false)
  stopped(missing.advance(), 42)
  stopped(missing.advance({ ScanOK: true }), 42)
  for (const ScanOK of [2980, 3000, 3020]) {
    const f = until(run({ ...config, delays: { ...config.delays, ScanOK } }), 350)
    stopped(f, ScanOK > 3000 ? 42 : 41)
  }
})

test('DU 回归核对全部工况和首个异常拍，能发现篡改的判定和错误放行', () => {
  const suite = verify(source, duSettings)
  assert.deepEqual(suite, runSuite(source, duSettings))
  assert.ok(suite.every((row) => row.ok))
  assert.deepEqual(
    suite.map((row) => row.tick),
    [700, 760, 380, 320, 320, 380, 200, 200, 200, 200, 150, 210, 240, 350, 470, 350, 91, 201, 410, 350],
  )
  for (const [old, replacement, firstTick] of [
    ['#DecayPa > #LimitPa', '#DecayPa >= #LimitPa', 320],
    ['#Torque4 > 110', '#Torque4 > 111', 200],
    ['#Release := (#StepNo = 50) AND NOT #Alarm;', '#Release := #TestDone;', 321],
    ['#ElapsedMs >= #TimeoutMs', '#ElapsedMs > #TimeoutMs', 150],
  ] as const) {
    const code = source.replace(old, replacement)
    assert.notEqual(code, source)
    const failed = verify(code, duSettings).filter((row) => !row.ok)
    assert.ok(
      failed.some((row) => row.tick === firstTick),
      old,
    )
  }
  const stricter = verify(source.replace('LimitPa : DINT := 30;', 'LimitPa : DINT := 25;'), duSettings)
  assert.ok(stricter.every((row) => row.ok))
  assert.match(stricter[2].name, /25 Pa/)
})

test('不接受无效仪表配置、残缺的实测值或不兼容的源码接口', () => {
  const config = structuredClone(duSettings)
  const sim = run(config)
  config.du.passPa = 99
  config.du.firstSerial = 7
  config.delays.ScanOK = 60
  assert.equal(until(sim, 320).du!.decayPa, 18)
  assert.equal(sim.frame.du!.serial, 2401)
  for (const patch of [
    { passPa: -1 },
    { rejectPa: 3.2 },
    { firstSerial: 0 },
    { firstSerial: 2147483648 },
    { ngEvery: -1 },
    { ngEvery: 10001 },
  ]) {
    assert.throws(() => run({ ...duSettings, du: { ...duSettings.du, ...patch } }), /DU/)
  }
  const good = run().frame.du!
  for (const invalid of [
    { ...good, serial: 0 },
    { ...good, torques: [98, 102] },
    { ...good, torques: [98, 102, 99, NaN] },
    { ...good, torques: new Array(4) },
    { ...good, decayPa: 0.5 },
    { ...good, decayPa: 2147483648 },
    null,
  ])
    assert.throws(() => run().advance({}, invalid as DuFrame), /DU/)
  assert.throws(() => run(duSettings, source.replaceAll('Torque3', 'Torque5')), /Torque3/)
  const regular = createSimulation(defaultSource('tia'), defaultSettings)
  assert.equal('du' in regular.frame, false)
  assert.throws(() => regular.advance({}, good), /DU/)
})
