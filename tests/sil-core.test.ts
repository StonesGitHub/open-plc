import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { inputs, outputs, type Frame, type Settings, type Vendor } from '../shared/contract.ts'
import { defaultSettings, defaultSource } from '../shared/engine.ts'
import { probe } from '../shared/probe.ts'
import {
  compareRun,
  fromRecording,
  pack,
  runScans,
  scanCount,
  silDigest,
  silLimit,
  silVersion,
  unpack,
  validateJob,
  validateRun,
  type Plan,
  type SilJob,
} from '../shared/sil.ts'

const source = defaultSource('twincat')
const vendorName = 'synthetic mailbox'
const compactCycle = [0, 1, 3, 7, 11, 16]
const compactOutputs = [1, 2, 6, 10, 16, 1]
const fast: Settings = {
  missing: [],
  delays: { PartPresent: 20, Clamped: 20, RobotDone: 20, ScanOK: 20, ExitClear: 20 },
}

async function job(plan: Plan, vendor: Vendor = 'twincat'): Promise<SilJob> {
  return {
    id: randomUUID(),
    version: silVersion,
    vendor,
    digest: await silDigest(vendor, defaultSource(vendor)),
    plan,
  }
}

// Independent output oracle for the demonstration station's 20 ms task.
// 70 scans of transport, 40 clamp, 115 robot, 45 scanner and 75 release.
function nominal(i: number) {
  const t = i % 345
  return t < 70 ? 1 : t < 110 ? 2 : t < 225 ? 6 : t < 270 ? 10 : 16
}

test('SIL wire images have a stable bit order and round-trip all 2,048 valid combinations', () => {
  assert.deepEqual(inputs, ['PartPresent', 'Clamped', 'RobotDone', 'ScanOK', 'ExitClear'])
  assert.deepEqual(outputs, ['Conveyor', 'Clamp', 'RobotReq', 'ScanReq', 'Release', 'Alarm'])
  for (let i = 0; i < 32; i++)
    for (let o = 0; o < 64; o++) {
      const io = unpack(i, o)
      assert.equal(pack(inputs, io), i)
      assert.equal(pack(outputs, io), o)
      assert.equal(io.RobotDone, Boolean(i & 4))
      assert.equal(io.Alarm, Boolean(o & 32))
    }
})

test('SIL source fingerprint binds version, vendor and normalized code', async () => {
  const expected = createHash('sha256')
    .update(JSON.stringify([silVersion, 'twincat', source]))
    .digest('hex')
  assert.equal(await silDigest('twincat', '  ' + source.replaceAll('\n', '\r\n') + '\r\n'), expected)
  assert.notEqual(await silDigest('tia', source), expected)
  assert.notEqual(await silDigest('twincat', defaultSource('twincat', 3020)), expected)
})

for (const platform of ['tia', 'twincat'] as const) {
  test(platform + ' probe binds a reviewed block to the test mailbox and manifest', async () => {
    const edited = defaultSource(platform, 4240).replace('IF NOT ', '(* omitted ]]> comment *) IF NOT ')
    const { files, digest, portable } = await probe(platform, edited)
    const manifest = JSON.parse(files['manifest.json'])
    const generated =
      platform === 'tia' ? ['FB_OpenPlcSil.scl'] : ['GVL_OpenPlcSil.TcGVL', 'PRG_OpenPlcSil.TcPOU']
    assert.deepEqual(manifest, {
      version: silVersion,
      vendor: platform,
      digest,
      block: 'FB_PackCell',
      periodMs: 20,
      inputs,
      outputs,
      generated,
    })
    assert.equal(digest, await silDigest(platform, edited))
    assert.ok(files['README.txt'].includes(digest))
    assert.match(portable, /FUNCTION_BLOCK FB_OpenPlcSil/)
    assert.match(portable, /SilIoRx4 XOR SilIoRx5/)
    assert.match(portable, /SilIoRx2 <> SilIoHi/)
    assert.match(portable, /SilIoRx3 <> SilIoLo/)
    assert.match(portable, /TimeoutMs := 4240;/)
    assert.doesNotMatch(portable, /omitted|%[IQ]B|GVL_OpenPlcSil|#SilIo/)
    const tia = platform === 'tia'
    let code: string
    if (tia) {
      code = files['FB_OpenPlcSil.scl']
      assert.match(code, /^FUNCTION_BLOCK "FB_OpenPlcSil"\r\n/)
      assert.match(code, /#TimeoutMs := 4240;/)
      assert.match(code, /^[\x00-\x7F]+$/)
      assert.equal(code.match(/%IB\d+/g)?.length, 8)
      assert.equal(code.match(/%QB\d+/g)?.length, 16)
      assert.doesNotMatch(code, /GVL_OpenPlcSil|omitted/)
    } else {
      const xml = new XMLParser()
      for (const key of generated) assert.equal(XMLValidator.validate(files[key]), true)
      const gvl = xml.parse(files[generated[0]]).TcPlcObject.GVL.Declaration
      assert.match(gvl, /Request : ARRAY\[0\.\.7\] OF BYTE;/)
      assert.match(gvl, /Response : ARRAY\[0\.\.15\] OF BYTE;/)
      const program = xml.parse(files[generated[1]]).TcPlcObject.POU
      assert.match(program.Declaration, /^PROGRAM PRG_OpenPlcSil/)
      code = program.Implementation.ST
      assert.match(code, /TimeoutMs := 4240;/)
      assert.doesNotMatch(code, /%[IQ]B|#SilIo|omitted/)
      assert.equal(code.match(/GVL_OpenPlcSil\.Request\[/g)?.length, 8)
      assert.equal(code.match(/GVL_OpenPlcSil\.Response\[/g)?.length, 16)
    }
    const sig = ['50', '31', ...digest.slice(0, 16).toUpperCase().match(/../g)!].map(
      (h) => 'BYTE#16#' + h,
    )
    const payload = [...sig, 'SilIoHi', 'SilIoLo', 'SilIoEcho', 'SilIoOut', 'SilIoHi', 'SilIoLo']
    for (let i = 0; i < 8; i++) {
      const addr = tia ? '%IB' + i : 'GVL_OpenPlcSil.Request[' + i + ']'
      assert.ok(code.includes('SilIoRx' + i + ' := ' + addr + ';'))
      assert.ok(portable.includes('SilIoRx' + i + ' := Req' + i + ';'))
    }
    payload.forEach((value, i) => {
      const addr = tia ? '%QB' + i : 'GVL_OpenPlcSil.Response[' + i + ']'
      assert.ok(code.includes(addr + ' := ' + (tia && i >= 10 ? '#' : '') + value + ';'))
      assert.ok(portable.includes('Res' + i + ' := ' + value + ';'))
    })
  })

  test(platform + ' closed loop runs two full cycles against a scripted PLC output trace', async () => {
    const task = await job({ kind: 'plant', settings: defaultSettings, scans: 691 }, platform)
    const result = await runScans(task, vendorName, async (_, tick) => nominal(tick))
    assert.deepEqual(
      [0, 70, 110, 225, 270, 345, 690].map((i) => result.input[i]),
      [0, 1, 3, 7, 11, 16, 16],
    )
    const report = await compareRun(task, result, defaultSource(platform))
    assert.equal(report.scans, 691)
    assert.equal(report.checks, 4146)
    assert.equal(report.firstAlarm, undefined)
    assert.equal(report.firstExpectedAlarm, undefined)
    assert.equal(report.differences, 0)
    assert.equal(report.differentScans, 0)
    assert.deepEqual(report.expected, result.output)
    assert.deepEqual(report.firstDifferences, [])
  })
}

test('probe rejects variables outside the mailbox contract', async () => {
  await assert.rejects(probe('twincat', source.replace('VAR_INPUT', 'VAR_INPUT\nExtra : BOOL;')))
  await assert.rejects(probe('twincat', source.replaceAll('RobotDone', 'CustomDone')))
  for (const output of ['StepNo', 'CycleCount']) {
    await assert.rejects(probe('twincat', source.replaceAll(output, 'Counter')))
  }
  for (const reserved of ['silIOEcho', 'Req0', 'res15', 'GVL_OpenPlcSil']) {
    await assert.rejects(probe('twincat', source.replaceAll('TimeoutMs', reserved)), /保留/)
  }
})

test('closed loop preserves the actual actuator divergence when synthesizing the next input', async () => {
  const task = await job({ kind: 'plant', settings: fast, scans: 6 })
  const base = await runScans(task, vendorName, async (_, i) => compactOutputs[i])
  const delayed = await runScans(task, vendorName, async (_, i) => (i === 0 ? 0 : compactOutputs[i - 1]))
  assert.deepEqual(base.input, compactCycle)
  assert.deepEqual(delayed.input, [0, 0, 1, 3, 7, 11])
  const report = await compareRun(task, delayed, source)
  assert.deepEqual(report.expected, [1, 1, 2, 6, 10, 16])
  assert.deepEqual(report.firstDifferences, [
    { tick: 0, key: 'Conveyor', expected: true, actual: false },
  ])
  assert.equal(report.differentScans, 1)
  assert.throws(() => validateRun(task, { ...delayed, input: base.input }), /第 1 拍/)
})

test('each missing feedback and intermittent robot loss are compared at their own alarm tick', async () => {
  const cases: [Settings, number, number][] = [
    [{ ...defaultSettings, missing: ['PartPresent'] }, 0, 150],
    [{ ...defaultSettings, missing: ['Clamped'] }, 70, 220],
    [{ ...defaultSettings, missing: ['RobotDone'] }, 110, 260],
    [{ ...defaultSettings, missing: ['ScanOK'] }, 225, 375],
    [{ ...defaultSettings, missing: ['ExitClear'] }, 270, 420],
    [{ ...defaultSettings, dropEvery: { RobotDone: 2 } }, 455, 605],
  ]
  for (const [settings, waiting, alarm] of cases) {
    const task = await job({ kind: 'plant', settings, scans: alarm + 6 })
    const run = await runScans(task, vendorName, async (_, i) =>
      i >= alarm ? 32 : nominal(Math.min(i, waiting)),
    )
    const report = await compareRun(task, run, source)
    assert.equal(report.firstAlarm, alarm)
    assert.equal(report.firstExpectedAlarm, alarm)
    assert.equal(report.differences, 0)
    assert.equal(run.output[alarm - 1] & 32, 0)
    assert.ok(run.output.slice(alarm).every((o) => o === 32))
  }
})

test('replay uses the recorded input sequence even when actual PLC outputs diverge', async () => {
  const trace: Frame[] = compactCycle.map((input, tick) => ({
    tick,
    step: 0,
    cycles: 0,
    elapsed: 0,
    io: unpack(input, 0),
  }))
  const plan = fromRecording(trace)
  assert.deepEqual(plan, { kind: 'replay', stimulus: compactCycle })
  const task = await job(plan)
  const actual = [1, 2, 34, 10, 0, 1]
  const run = await runScans(task, vendorName, async (input, i) => {
    assert.equal(input, compactCycle[i])
    return actual[i]
  })
  const report = await compareRun(task, run, source)
  assert.deepEqual(report.expected, compactOutputs)
  assert.equal(report.firstAlarm, 2)
  assert.equal(report.firstExpectedAlarm, undefined)
  assert.equal(report.differentScans, 2)
  assert.equal(report.differences, 3)
  assert.deepEqual(report.firstDifferences, [
    { tick: 2, key: 'RobotReq', expected: true, actual: false },
    { tick: 2, key: 'Alarm', expected: false, actual: true },
    { tick: 4, key: 'Release', expected: true, actual: false },
  ])
  assert.throws(() => fromRecording([]))
  assert.throws(() => fromRecording(trace.slice(0, 1)))
  assert.throws(() => fromRecording(trace.slice(1)))
  assert.throws(() => fromRecording(trace.filter((f) => f.tick !== 2)))
  const sparse = trace.slice()
  delete sparse[2]
  assert.throws(() => fromRecording(sparse))
  assert.throws(() => fromRecording([{ ...trace[0], io: {} as Frame['io'] }, ...trace.slice(1)]))
})

test('a missing expected alarm is distinguishable from a reported alarm, even after the detail cap', async () => {
  const task = await job({ kind: 'replay', stimulus: Array(155).fill(0) })
  const run = await runScans(task, vendorName, async () => 0)
  const report = await compareRun(task, run, source)
  assert.equal(report.firstExpectedAlarm, 150)
  assert.equal(report.firstAlarm, undefined)
  assert.equal(report.differences, 155)
  assert.equal(report.differentScans, 155)
  assert.equal(report.firstDifferences.length, 60)
  assert.equal(report.firstDifferences[59].tick, 59)
})

test('invalid plans, frame counts, settings and wire masks are rejected before scanning', async () => {
  const task = await job({ kind: 'replay', stimulus: [0, 31] })
  assert.equal(scanCount(task.plan), 2)
  validateJob(task)
  validateJob({ ...task, plan: { kind: 'plant', settings: fast, scans: silLimit } })
  const sparse = compactCycle.slice()
  delete sparse[2]
  assert.throws(() => validateJob({ ...task, plan: { kind: 'replay', stimulus: sparse } }))
  for (const stimulus of [[], [0], [1, 0], [0, -1], [0, 32], [0, 0.5], Array(silLimit + 1).fill(0)]) {
    assert.throws(() => validateJob({ ...task, plan: { kind: 'replay', stimulus } }))
  }
  for (const settings of [
    { ...fast, delays: { ...fast.delays, PartPresent: 120001 } },
    { ...fast, delays: { ...fast.delays, Clamped: 1.5 } },
    { ...fast, dropEvery: { RobotDone: 10001 } },
    { ...fast, dropEvery: { ExitClear: -1 } },
    { ...fast, missing: ['Unmapped'] as unknown as Settings['missing'] },
  ])
    assert.throws(() => validateJob({ ...task, plan: { kind: 'plant', scans: 2, settings } }))
  for (const field of [
    { id: 'abc' },
    { id: '-'.repeat(36) },
    { digest: 'a'.repeat(63) },
    { vendor: 'other' },
    { version: 'v0' },
  ]) {
    assert.throws(() => validateJob({ ...task, ...field } as SilJob))
  }
  let calls = 0
  await assert.rejects(
    runScans(
      { ...task, plan: { kind: 'plant', settings: fast, scans: 1 } },
      vendorName,
      async () => ++calls,
    ),
  )
  assert.equal(calls, 0)
  for (const result of [-1, 64, 3.14, NaN]) {
    await assert.rejects(
      runScans(task, vendorName, async (_, i) => (i === 0 ? 63 : result)),
      /第 1 拍/,
    )
  }
})

test('a report cannot be reassigned, shortened, edited to use new inputs or reused with stale code', async () => {
  const task = await job({ kind: 'replay', stimulus: compactCycle })
  const run = await runScans(task, vendorName, async (_, i) => compactOutputs[i])
  validateRun(task, run)
  for (const change of [
    { identity: ' ' },
    { identity: 'a'.repeat(257) },
    { id: randomUUID() },
    { digest: '0'.repeat(64) },
    { version: 'v0' },
    { vendor: 'tia' },
    { input: run.input.slice(1) },
    { output: run.output.slice(1) },
    { output: [...run.output, 0] },
    { output: [64, ...run.output.slice(1)] },
    { input: [...run.input.slice(0, -1), 15] },
  ])
    assert.throws(() => validateRun(task, { ...run, ...change } as typeof run))
  await assert.rejects(compareRun(task, run, defaultSource('twincat', 5000)), /代码已变化/)
})
