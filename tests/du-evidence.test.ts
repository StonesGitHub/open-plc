import assert from 'node:assert/strict'
import test from 'node:test'
import { validateEvidence } from '../server/evidence.ts'
import { compare } from '../shared/compare.ts'
import type { DuFrame, Frame } from '../shared/contract.ts'
import { duNames, duSettings } from '../shared/du-profile.ts'
import { duSource } from '../shared/du.ts'
import { createSimulation } from '../shared/engine.ts'
import { demoSamples } from '../shared/field.ts'
import type { Snapshot, Station } from '../shared/workspace.ts'
import { freshStation } from '../src/lib.ts'

const station: Station = {
  ...freshStation(),
  name: 'DU OP40',
  names: duNames,
  source: duSource(),
  settings: duSettings,
}
function capture(steps: number, measured?: Partial<DuFrame>): Snapshot {
  const sim = createSimulation(station.source, station.settings)
  const trace = [sim.frame]
  while (sim.frame.tick < steps) {
    const sample =
      sim.frame.tick === steps - 1 && measured ? { ...sim.frame.du!, ...measured } : undefined
    trace.push(sim.advance({}, sample))
  }
  return { station, trace, frame: structuredClone(trace.at(-1)!), overrides: {} }
}
const original = capture(700)
function change(tick: number, mutate: (f: Frame) => void): Snapshot {
  const trace = original.trace.slice()
  trace[tick] = structuredClone(trace[tick])
  mutate(trace[tick])
  return { ...original, trace, frame: structuredClone(trace.at(-1)!) }
}
function invalid(snapshot: Snapshot) {
  assert.throws(() => validateEvidence(snapshot))
  assert.throws(() => compare(snapshot, station))
}

test('DU 交接可停在任意帧，按所录工件与模拟量复测，不受候选设备参数影响', () => {
  const snapshot = { ...original, frame: structuredClone(original.trace[380]) }
  assert.equal(snapshot.frame.cycles, 1)
  assert.equal(snapshot.frame.du!.serial, 2401)
  assert.equal(snapshot.trace[381].du!.serial, 2402)
  validateEvidence(snapshot)
  const healthy = {
    ...station,
    settings: { ...duSettings, du: { ...duSettings.du, ngEvery: 0, firstSerial: 8001, passPa: 2 } },
  }
  const result = compare(snapshot, healthy)
  assert.equal(result.interval, 20)
  assert.equal(result.observed, 701)
  assert.equal(result.checks, 701 * 7)
  assert.equal(result.count, 0)
  assert.equal(result.alarmMs, 14000)
  assert.deepEqual(result.last, original.frame)
  assert.equal(compare(capture(0), healthy).last.du!.serial, 2401)
  assert.equal(healthy.settings.du.firstSerial, 8001)
})

test('DU 仅用测量和输入驱动 PLC，修改限值或仅修改故障码均可定位首差', () => {
  const tightened = station.source.replace('LimitPa : DINT := 30;', 'LimitPa : DINT := 17;')
  const result = compare(original, { ...station, source: tightened })
  assert.equal(result.alarmMs, 6400)
  assert.equal(result.last.du!.limitPa, 17)
  assert.equal(result.last.du!.fault, 41)
  assert.ok(result.changes.some((x) => x.key === 'Release' && x.ms === 6400 && x.recorded && !x.actual))
  const fault = result.changes.find((x) => x.key === 'FaultCode')
  assert.deepEqual(fault, { ms: 6400, key: 'FaultCode', recorded: 0, actual: 41 })
  const other = station.source.replace('#FaultCode := 41;', '#FaultCode := 42;')
  const codeOnly = compare(original, { ...station, source: other })
  assert.equal(codeOnly.count, 1)
  assert.deepEqual(codeOnly.changes, [{ ms: 14000, key: 'FaultCode', recorded: 41, actual: 42 }])
  assert.equal(original.frame.du!.limitPa, 30)
  assert.equal(original.frame.du!.fault, 41)
})

test('DU 记录中的非默认扭矩和有符号压降按原样重放，不用设备模型补值', () => {
  for (const record of [capture(200, { torques: [90, 110, 89, 101] }), capture(320, { decayPa: -1 })]) {
    validateEvidence(record)
    const result = compare(record, station)
    assert.equal(result.count, 0)
    assert.equal(result.last.du!.fault, record.frame.tick === 200 ? 31 : 41)
    assert.deepEqual(result.last, record.frame)
    assert.equal(result.last.io.Release, false)
  }
})

test('DU 交接重新核验原程序，拒绝首报之前篡改的状态、结果、放行位与阈值', () => {
  const replacements: ((f: Frame) => void)[] = [
    (f) => {
      f.du!.fault = 41
    },
    (f) => {
      f.du!.limitPa = 60
    },
    (f) => {
      f.io.Release = true
    },
    (f) => {
      f.io.Alarm = true
    },
    (f) => {
      f.step = 50
    },
    (f) => {
      f.elapsed += 20
    },
  ]
  for (const edit of replacements) assert.throws(() => validateEvidence(change(222, edit)), /222.*复算/)
  const altered = change(700, (f) => {
    f.du!.fault = 7
    f.du!.limitPa = 99
  })
  assert.throws(() => validateEvidence(altered), /700.*复算/)
  const result = compare(altered, station)
  assert.equal(result.last.du!.limitPa, 30)
  assert.equal(result.last.du!.fault, 41)
  assert.deepEqual(result.changes, [{ ms: 14000, key: 'FaultCode', recorded: 7, actual: 41 }])
  const changed = {
    ...station,
    source: station.source.replace('LimitPa : DINT := 30;', 'LimitPa : DINT := 25;'),
  }
  assert.throws(() => validateEvidence({ ...original, station: changed }), /0.*复算/)
})

test('DU 不接受缺帧、残缺测量、越界 DINT、异常序列号和不一致的强制记录', () => {
  const valid = original.trace[1].du!
  const invalidValues = [
    undefined,
    null,
    { ...valid, decayPa: 1.5 },
    { ...valid, decayPa: 2147483648 },
    { ...valid, serial: 0 },
    { ...valid, serial: 2402 },
    { ...valid, limitPa: 0 },
    { ...valid, limitPa: '30' },
    { ...valid, fault: -1 },
    { ...valid, fault: NaN },
    ...[
      [],
      [99, 99, 99],
      [99, 99, 99, 99, 99],
      [98, 99, 100, null],
      [90, '99', 90, 90],
      [90, 90, 90, -2147483649],
      new Array(4),
    ].map((torques) => ({ ...valid, torques })),
  ]
  for (const du of invalidValues)
    invalid(
      change(1, (f) => {
        f.du = du as DuFrame
      }),
    )
  invalid(
    change(0, (f) => {
      f.du!.decayPa = 1
    }),
  )
  invalid(
    change(0, (f) => {
      f.du!.torques[0] = 98
    }),
  )
  invalid(
    change(64, (f) => {
      f.forced = { PartPresent: false }
    }),
  )
  invalid(
    change(99, (f) => {
      f.tick++
    }),
  )
  invalid({ ...original, trace: original.trace.filter((f) => f.tick !== 180) })
})

test('DU 游标逐项比对序列、判定、压降、四轴和当前已生效的强制', () => {
  const edits: ((f: Frame) => void)[] = [
    (f) => {
      delete f.du
    },
    (f) => {
      f.du!.serial++
    },
    (f) => {
      f.du!.limitPa--
    },
    (f) => {
      f.du!.decayPa--
    },
    (f) => {
      f.du!.fault = 31
    },
    (f) => {
      f.forced = { ScanOK: true }
    },
    (f) => {
      f.io.Release = true
    },
    ...[0, 1, 2, 3].map((axis) => (f: Frame) => {
      f.du!.torques[axis]++
    }),
  ]
  for (const edit of edits) {
    const frame = structuredClone(original.frame)
    edit(frame)
    invalid({ ...original, frame })
  }
  const valid = change(700, (f) => {
    f.forced = { ScanOK: true }
  })
  validateEvidence({ ...valid, overrides: { ScanOK: false } })
  assert.equal(compare(valid, station).count, 0)
})

test('普通工位、SIL 与现场离散记录不能充当 DU 测量，滚动窗口只能回看', () => {
  const ordinary = freshStation()
  const frame = createSimulation(ordinary.source, ordinary.settings).frame
  const base = { station: ordinary, trace: [frame], frame, overrides: {} }
  validateEvidence(base)
  assert.throws(() => compare(base, station), /DU/)
  assert.throws(() => compare(original, ordinary), /DU/)
  invalid({ ...original, station: ordinary })
  invalid({ ...base, station })
  invalid({ ...original, sil: {} as Snapshot['sil'] })
  const attachment = { ...original, field: { samples: demoSamples } }
  validateEvidence(attachment)
  assert.throws(() => compare(attachment, station), /缺少 DU/)
  const partial = { ...original, trace: original.trace.slice(350) }
  validateEvidence(partial)
  assert.throws(() => compare(partial, station), /初始状态/)
})
