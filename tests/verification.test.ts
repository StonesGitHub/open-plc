import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defaultSource } from '../shared/engine.ts'
import { fromRecording, previewScans, silDigest, silVersion } from '../shared/sil.ts'
import { recommendDevices, runPlant, type PlantPlan } from '../shared/plant.ts'
import {
  blockReplay,
  checkInterlock,
  explain,
  planScenarios,
  regression,
  silFrames,
  silReplay,
  validateAdvice,
  type AdviserInput,
} from '../shared/verification.ts'
import { loadReplay } from '../shared/replay.ts'
import { parseReadings, calibrate, sampleReadings } from '../shared/calibration.ts'
import { advise } from '../server/agent.ts'

const source = defaultSource('tia')
const devices = recommendDevices(source)
const plan: PlantPlan = { devices, scans: 701 }
const rule = { output: 'RobotReq', requires: 'Clamped' }
const missing = { name: '机器人缺失', fault: { deviceId: 'RobotDone', kind: 'missing' as const } }

for (const vendor of ['tia', 'twincat'] as const) {
  test(vendor + ' 从设备闭环到图形回放、候选重放与模拟原厂回执统一拍次', async () => {
    const original = defaultSource(vendor)
    const { trial, result } = regression(original, defaultSource(vendor, 2980), plan, missing, rule)
    assert.equal(result.beforeAlarm, 260)
    assert.equal(result.afterAlarm, 259)
    assert.equal(result.fixed.first?.tick, 259)
    assert.equal(result.fixed.count, 442)
    assert.equal(result.beforeTriggered, true)
    assert.equal(result.after, undefined)
    const finding = explain(trial.reference, { ...plan, fault: missing.fault })
    assert.equal(finding.tick, 225)
    const { runner, tick, first } = loadReplay(
      original,
      blockReplay(original, trial.reference, 259, trial.replay),
    )
    assert.equal(tick, 260)
    assert.equal(first, 260)
    assert.equal(runner.failures, 442)
    const job: import('../shared/sil.ts').SilJob = {
      id: randomUUID(),
      digest: await silDigest(vendor, original),
      version: silVersion,
      vendor,
      plan: fromRecording(silFrames(original, trial.reference)),
    }
    const run = await previewScans(job, original)
    run.output[259] ^= 1
    const local = loadReplay(original, silReplay(original, { job, run }, 259))
    assert.equal(local.first, 260)
    assert.equal(local.runner.failures, 1)
    assert.throws(() => silFrames(original, trial.reference.slice(1)), /缺帧/)
    assert.throws(() => blockReplay(original, trial.reference.slice(1), 44), /连续/)
  })
}
test('延时窗口按有效动作计，不把本拍刚发出的命令当作上一拍的运动', () => {
  function variant(startTick: number, delayMs: number) {
    return regression(
      source,
      source,
      plan,
      {
        name: '单拍',
        fault: { deviceId: 'RobotDone', kind: 'delay', delayMs, startTick, endTick: startTick },
      },
      rule,
    )
  }
  assert.equal(variant(110, 6000).result.exercised, false)
  const at = variant(111, 20)
  assert.equal(at.result.exercised, true)
  assert.equal(at.trial.reference[111].values.RobotDone, true)
  assert.equal(variant(111, 2300).result.exercisedAfter, false)
  const untested = regression(source, source, { ...plan, scans: 8 }, missing, rule)
  assert.equal(untested.result.exercised, false)
  assert.equal(untested.result.beforeTriggered, false)
})
test('联锁独立于候选，输出和输入方向严格核对', () => {
  const frames = runPlant(source, plan)
  const test = { output: 'Conveyor', requires: 'Clamped' }
  assert.equal(checkInterlock(source, frames, test)?.tick, 0)
  assert.equal(explain(frames, plan, checkInterlock(source, frames, test)).signal, 'Conveyor')
  assert.throws(() => checkInterlock(source, frames, { output: 'Clamped', requires: 'RobotReq' }))
  assert.equal(planScenarios(source, devices).length, 31)
  const input = { source, query: '', plan, mode: 'mapping' as const }
  assert.deepEqual(validateAdvice(input, { message: 'a', devices, candidate: 'unexpected' }), {
    message: 'a',
    devices,
  })
  assert.throws(() =>
    validateAdvice(input, { message: 'a', devices: [{ ...devices[0], feedback: 'Alarm' }] }),
  )
  assert.throws(
    () =>
      validateAdvice(
        { ...input, mode: 'review' },
        { message: 'a', candidate: source.replaceAll('Alarm', 'Other') },
      ),
    /接口/,
  )
  assert.throws(() =>
    validateAdvice(
      { ...input, mode: 'scenarios' },
      { message: 'a', scenarios: [{ ...missing, fault: { ...missing.fault, deviceId: 'X' } }] },
    ),
  )
})
test('校准按反馈上升沿估计，独立留出一组并中断坏质量、跳号或断采', () => {
  const samples = sampleReadings()
  const robot = (rows: typeof samples) => calibrate(devices, rows)[2]
  const observed = robot(parseReadings(JSON.stringify(samples)))
  const example = readFileSync(new URL('../examples/robot-calibration.csv', import.meta.url), 'utf8')
  assert.deepEqual(robot(parseReadings(example)), observed)
  assert.deepEqual(observed.observedMs, [2080, 2120, 2100, 2140])
  assert.equal(observed.proposedMs, 2100)
  assert.equal(observed.holdoutMs, 2140)
  assert.equal(robot(samples.slice(0, 150)).proposedMs, undefined)
  for (const broken of [
    samples.filter((_, i) => i !== 10),
    samples.map((r, i) => (i === 10 ? { ...r, quality: 'bad' as const } : r)),
    samples.map((r, i) => (i === 10 ? { ...r, io: {} } : r)),
    samples.map((r, i) => (i > 10 ? { ...r, ts: r.ts + 1000 } : r)),
  ]) {
    assert.deepEqual(robot(parseReadings(broken)).observedMs, [2120, 2100, 2140])
  }
  const csv = 'ts,seq,quality,RobotReq,RobotDone\n20,0,good,0,0\n40,1,good,1,0\n80,2,good,0,1'
  assert.deepEqual(robot(parseReadings(csv)).missingSignals, ['PartPresent', 'Clamped'])
  assert.deepEqual(calibrate([{ ...devices[2], requires: [] }], parseReadings(csv))[0].observedMs, [40])
  assert.throws(() => parseReadings(csv.replace('80,2', '40,2')))
  assert.throws(() => parseReadings(csv.replace('good,1', 'good,yes')))
  assert.throws(() => parseReadings(csv.replace('RobotDone', 'RobotReq')))
})
test('模型接口只处理经确认的请求，验证映射、故障、修订，离线与电驱受限时零网络', async (t) => {
  const before = { ...process.env }
  const request: AdviserInput = { mode: 'mapping', query: '请给出建议', source, plan }
  const captured: string[] = []
  let content: unknown = { message: '推荐', devices }
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    captured.push(String(init.body))
    return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] })
  })
  try {
    process.env.PLC_MODEL_URL = ''
    await assert.rejects(advise(request), /未配置/)
    process.env.PLC_MODEL_URL = 'http://127.0.0.1:11434/v1/chat/completions'
    process.env.PLC_MODEL = 'fixture'
    await assert.rejects(advise({ ...request, query: '电驱' }), /电驱/)
    assert.equal(captured.length, 0)
    const result = await advise(request)
    assert.equal(result.devices?.length, 5)
    content = { message: '故障', scenarios: [missing] }
    assert.deepEqual((await advise({ ...request, mode: 'scenarios' })).scenarios, [missing])
    content = { message: '修订', candidate: defaultSource('tia', 2980) }
    assert.equal((await advise({ ...request, mode: 'review' })).candidate, defaultSource('tia', 2980))
    content = { message: '拒收', devices: [{ ...devices[0], feedback: 'NoSuchPin' }] }
    await assert.rejects(advise(request), /BOOL/)
    assert.equal(captured.length, 4)
    assert.equal(JSON.parse(captured[0]).model, 'fixture')
  } finally {
    for (const k of ['PLC_MODEL', 'PLC_MODEL_URL'])
      if (before[k] === undefined) delete process.env[k]
      else process.env[k] = before[k]
  }
})

test('报警名称遵循 IEC 大小写规则，未声明 Alarm 的程序不声称已检查报警', () => {
  const renamed = source.replaceAll('Alarm', 'ALARM')
  const delayed = {
    ...plan,
    scans: 350,
    fault: { deviceId: 'RobotDone', kind: 'delay' as const, delayMs: 6000 },
  }
  const { trial, result } = regression(renamed, renamed, delayed, { name: '延时', fault: delayed.fault })
  assert.equal(result.beforeAlarm, 260)
  assert.equal(result.afterAlarm, 260)
  assert.equal(explain(trial.reference, delayed).tick, 260)
})

test('校准排除前置等待与复位中断，按实际扫描周期量化基线', () => {
  const d = { ...devices[2], delayMs: 301 }
  const sample = sampleReadings()
  const observed = calibrate([d], sample)[0]
  assert.equal(observed.effectiveMs, 320)
  const delayed = sample.map((x) => ({ ...x, io: { ...x.io, Clamped: !x.io.RobotReq || x.seq > 30 } }))
  assert.deepEqual(calibrate([d], delayed)[0].observedMs, [2120, 2100, 2140])
  const reset = sample.map((x) => ({ ...x, io: { ...x.io, Clear: x.seq === 30 } }))
  assert.deepEqual(calibrate([{ ...d, resetBy: 'Clear' }], reset)[0].observedMs, [2120, 2100, 2140])
})
