import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jobSource } from '../shared/job-code.ts'
import { assess, replayJob, sampledJob, validateRecord } from '../shared/job-engine.ts'
import { sampledInputs } from '../shared/job-samples.ts'
import { parseSamples, type FieldSample } from '../shared/field.ts'
import { freshStation, blankFrame } from '../src/lib.ts'
import { validateEvidence } from '../server/evidence.ts'
import { localProposal } from '../server/agent.ts'
import { verify } from '../shared/recipes.ts'
import { defaultSettings } from '../shared/engine.ts'

const raw = () => parseSamples(readFileSync('examples/field-job-ng.json', 'utf8'))
test('重建设备回执时保留原始采样，其他点只保持上次值，从请求拍到完成拍为止', () => {
  const samples = raw()
  const { feedback, samplesAt } = sampledInputs(samples)
  assert.deepEqual(samplesAt, [0, 8, 16, 24, 32, 40, 48])
  assert.equal(feedback.length, 49)
  assert.equal(feedback[7].ack, false)
  assert.equal(feedback[8].ack, true)
  assert.equal(feedback[23].ack, true)
  assert.equal(feedback[24].ack, false)
  assert.equal(feedback[47].done, false)
  assert.equal(feedback[48].done, true)
  assert.equal(feedback[48].value, 104)
  const record = sampledJob(samples, 'tia', jobSource('tia'))
  assert.deepEqual(assess(record), {
    ack: 8,
    done: 48,
    end: 48,
    reason: 7,
    ok: true,
    conflict: undefined,
  })
  assert.equal(replayJob(record, jobSource('twincat')).changes, 0)
  const station = { ...freshStation(), source: record.source, jobConfig: record.config }
  const snapshot = { frame: blankFrame(), station, job: record, trace: [], overrides: {} }
  validateEvidence(snapshot)
  assert.throws(() => validateEvidence({ ...snapshot, field: { samples } }))
  assert.throws(() => validateEvidence({ ...snapshot, station: freshStation() }))
  const altered = structuredClone(record)
  altered.frames[47].feedback.value = 150
  assert.throws(() => validateRecord(altered))
  const forged = structuredClone(record)
  forged.config.timeoutMs = 600
  assert.throws(() => validateRecord(forged))
  const tamper = structuredClone(record)
  ;(tamper.samples as FieldSample[])[4].job!.feedback.ack = true
  assert.throws(() => validateRecord(tamper))
})
test('拒绝低质量、覆盖盲区、顺序错误、非整拍和不同工件的采样', () => {
  const edits: ((s: FieldSample[]) => void)[] = [
    (s) => s.shift(),
    (s) => s.splice(3, 1),
    (s) => s.pop(),
    (s) => s[4].seq++,
    (s) => (s[2].quality = 'uncertain'),
    (s) => s[3].ts++,
    (s) => s[4].job!.command.partId++,
    (s) => (s[5].job!.operation = 'robot'),
    (s) => (s[5].job!.feedback.done = true),
    (s) => (s[1].job!.feedback.ack = true),
    (s) => (s[0].job!.feedback.done = true),
    (s) => s.forEach((v) => (v.job!.feedback.ack = false)),
    (s) => (s.at(-1)!.ts += 500),
  ]
  for (const edit of edits) {
    const samples = raw()
    edit(samples)
    assert.throws(() => sampledInputs(samples), String(edit))
  }
})
test('自然语言生成跨设备追溯握手，预览验证 10 项并传递任务参数', () => {
  for (const [name, op] of [
    ['机器人', 'robot'],
    ['拧紧轴', 'tightener'],
    ['视觉读码', 'vision'],
  ]) {
    const r = localProposal({
      query: '使用 TwinCAT 生成' + name + '追溯程序，工件号 8841 配方号 6 任务号 123 超时 2 秒',
      vendor: 'tia',
      source: '',
    })
    assert.equal(r.jobConfig?.operation, op)
    assert.equal(r.jobConfig?.partId, 8841)
    assert.equal(r.jobConfig?.recipeId, 6)
    assert.equal(r.jobConfig?.jobId, 123)
    assert.equal(r.jobConfig?.timeoutMs, 2000)
    assert.equal(r.code, jobSource('twincat'))
    const results = verify(r.code!, defaultSettings)
    assert.equal(results.length, 10)
    assert.ok(results.every((x) => x.ok))
  }
})
