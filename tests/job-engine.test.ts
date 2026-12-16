import assert from 'node:assert/strict'
import test from 'node:test'
import { jobSource } from '../shared/job-code.ts'
import {
  emptyFeedback,
  faults,
  jobDefaults,
  operations,
  type Fault,
  type JobConfig,
  type JobFeedback,
  type JobRecord,
} from '../shared/job-contract.ts'
import {
  assess,
  driveJob,
  faultLabels,
  jobSuite,
  replayJob,
  simulateJob,
  validateRecord,
} from '../shared/job-engine.ts'

const st = jobSource('twincat')
const scl = jobSource('tia')
const expectedReason: Record<Fault, number> = {
  none: 0,
  noAck: 1,
  noResult: 2,
  stale: 3,
  part: 4,
  recipe: 5,
  reject: 7,
  range: 8,
  error: 9,
  duplicate: 0,
}
const completion = { robot: 72, tightener: 47, vision: 25 }

function ids({ jobId, partId, recipeId }: JobConfig) {
  return { jobId, partId, recipeId }
}

for (const vendor of ['tia', 'twincat'] as const) {
  const source = jobSource(vendor)
  for (const operation of operations) {
    test(vendor + ' / ' + operation + ' 十种场景逐拍校验，终态保持五拍', () => {
      const suite = jobSuite(source, vendor, operation)
      assert.equal(suite.length, faults.length)
      for (const [index, fault] of faults.entries()) {
        const config = { ...jobDefaults(operation), fault }
        const record = simulateJob(config, vendor, source)
        const { frames } = record
        assert.equal(record.origin, 'local')
        assert.equal(record.vendor, vendor)
        validateRecord(JSON.parse(JSON.stringify(record)))
        const reason = expectedReason[fault]
        const end = fault === 'noAck' || fault === 'noResult' ? 150 : completion[operation]
        const verdict = assess(record)
        assert.equal(verdict.ok, true, fault)
        assert.equal(verdict.conflict, undefined)
        assert.equal(verdict.ack, fault === 'noAck' ? undefined : 4)
        assert.equal(verdict.end, end, fault)
        assert.equal(verdict.reason, reason, fault)
        assert.equal(suite[index].name, faultLabels[fault])
        assert.equal(suite[index].ok, true, fault)
        assert.equal(suite[index].tick, end, fault)
        assert.equal(frames.length, end + 6)
        assert.deepEqual(frames[0].feedback, emptyFeedback())
        for (const [tick, frame] of frames.entries()) {
          assert.equal(frame.tick, tick)
          assert.deepEqual(
            frame.output,
            {
              ...ids(config),
              request: tick < end,
              passed: tick >= end && reason === 0,
              alarm: tick >= end && reason !== 0,
              reason: tick < end ? 0 : reason,
              elapsedMs: Math.min(tick, end) * 20,
            },
            fault + ' / ' + tick,
          )
          if (tick > end) {
            assert.deepEqual(
              frame.feedback,
              fault === 'duplicate' ? frames[end].feedback : emptyFeedback(),
            )
          }
        }
        if (fault === 'duplicate') assert.equal(frames[end].feedback.done, true)
      }
    })
  }

  test(vendor + ' 截止拍优先处理已到达的 ACK 和 DONE，覆盖最短和最长超时', () => {
    const config = { ...jobDefaults('vision'), jobId: 1, recipeId: 1, partId: 2147483647 }
    for (const [ackMs, durationMs, timeoutMs, reason] of [
      [20, 40, 60, 0],
      [20, 60, 60, 2],
      [60, 20, 60, 2],
      [80, 20, 60, 1],
      [20, 20, 20, 2],
      [10000, 10000, 20, 1],
      [20, 9980, 10000, 0],
    ]) {
      const record = simulateJob({ ...config, ackMs, durationMs, timeoutMs }, vendor, source)
      validateRecord(record)
      const result = assess(record)
      assert.equal(result.ok, true)
      assert.equal(result.reason, reason)
      assert.equal(result.end, timeoutMs / 20)
      assert.equal(record.frames.length, timeoutMs / 20 + 6)
      assert.equal(record.frames.at(-1)!.output.reason, reason)
    }
  })
}

test('拒绝非整拍时间、越界标识和不兼容的功能块接口', () => {
  const config = jobDefaults('tightener')
  for (const field of ['ackMs', 'durationMs', 'timeoutMs']) {
    for (const value of [0, 19, 21, 40.5, 10020, NaN, Infinity]) {
      assert.throws(() => simulateJob({ ...config, [field]: value }, 'twincat', st), /时间参数/)
    }
  }
  for (const field of ['jobId', 'recipeId', 'partId']) {
    for (const value of [-1, 0, 1.1, 2147483648, '5']) {
      assert.throws(() => simulateJob({ ...config, [field]: value }, 'twincat', st), /任务/)
    }
  }
  for (const name of ['CmdRecipe', 'ReplyPart']) {
    const changed = st.replaceAll(name, 'UnusedPin')
    assert.throws(() => simulateJob(config, 'twincat', changed), new RegExp(name))
  }
})

test('验真拒绝修改过的版本、时序、配置、回执、源码和程序输出，回放前同样拦截', () => {
  const record = simulateJob(jobDefaults('vision'), 'twincat', st)
  const mutations: Array<(r: JobRecord) => void> = [
    (r) => {
      Object.assign(r, { version: 'unknown' })
    },
    (r) => {
      Object.assign(r, { origin: 'unknown' })
    },
    (r) => {
      Object.assign(r, { vendor: 'unknown' })
    },
    (r) => {
      r.frames.splice(2, 1)
    },
    (r) => {
      r.frames.pop()
    },
    (r) => {
      r.frames.push({ ...r.frames.at(-1)!, tick: r.frames.length })
    },
    (r) => {
      r.config.durationMs += 20
    },
    (r) => {
      r.frames[0].feedback.ack = true
    },
    // The FB ignores this sample. Only an independent device replay can detect the edit.
    (r) => {
      r.frames[1].feedback.value = 1
    },
    (r) => {
      r.frames[4].feedback.jobId = -1
    },
    (r) => {
      r.frames[2].output.elapsedMs += 20
    },
    (r) => {
      r.frames.at(-1)!.output.passed = false
    },
    (r) => {
      r.source = r.source.replace('Passed := TRUE;', 'Passed := FALSE;')
    },
  ]
  for (const mutate of mutations) {
    const copy = structuredClone(record)
    mutate(copy)
    assert.throws(() => validateRecord(copy), String(mutate))
    assert.throws(() => replayJob(copy, st), String(mutate))
  }
  validateRecord(record)
})

test('源码误接收旧任务时，独立判定和双向回放均定位到第一拍错误', () => {
  const config = { ...jobDefaults('tightener'), fault: 'stale' as const }
  const broken = st.replace('IF ReplyJob <> CmdJob THEN', 'IF FALSE THEN')
  assert.notEqual(broken, st)
  const bad = simulateJob(config, 'twincat', broken)
  const good = simulateJob(config, 'twincat', st)
  validateRecord(bad)
  assert.equal(bad.frames[47].output.passed, true)
  assert.equal(good.frames[47].output.reason, 3)
  const diagnosis = assess(bad)
  assert.equal(diagnosis.ok, false)
  assert.equal(diagnosis.reason, 3)
  assert.equal(diagnosis.conflict, 47)
  const failed = jobSuite(broken, 'twincat').filter((t) => !t.ok)
  assert.deepEqual(
    failed.map((t) => [t.name, t.tick]),
    [[faultLabels.stale, 47]],
  )
  for (const [record, source, expected] of [
    [good, broken, bad],
    [bad, st, good],
  ] as const) {
    const replay = replayJob(record, source)
    assert.equal(replay.changes, 6)
    assert.deepEqual(replay.first, expected.frames[47])
    assert.deepEqual(replay.frames, expected.frames)
  }
  const crossVendor = replayJob(good, scl)
  assert.equal(crossVendor.changes, 0)
  assert.equal(crossVendor.first, undefined)
  assert.deepEqual(crossVendor.frames, good.frames)
})

test('实验室以适配器回执为准，允许 ACK 撤回，扭矩上下限闭区间且截止拍有效', async () => {
  const config = { ...jobDefaults('tightener'), timeoutMs: 40 }
  for (const [value, reason] of [
    [109, 8],
    [110, 0],
    [130, 0],
    [131, 8],
  ]) {
    const controller = new AbortController()
    let calls = 0
    const record = await driveJob(
      config,
      'tia',
      scl,
      async (command, tick, signal) => {
        assert.equal(tick, ++calls)
        assert.equal(signal, controller.signal)
        assert.deepEqual(command, { ...ids(config), request: tick <= 2 })
        if (tick > 2) return emptyFeedback()
        return { ...ids(config), ack: tick === 1, done: tick === 2, resultCode: 0, value }
      },
      controller.signal,
    )
    assert.equal(calls, 7)
    assert.equal(record.origin, 'lab')
    validateRecord(record)
    assert.deepEqual(assess(record), { ok: true, ack: 1, done: 2, end: 2, reason, conflict: undefined })
    assert.equal(record.frames[2].output.reason, reason)
    assert.equal(replayJob(record, st).changes, 0)
  }
})

test('更改下一工件参数或复用适配器回执对象，不会改写本次任务和已记录的拍', async () => {
  const original = jobDefaults('robot')
  const pending = { ...original }
  const local = simulateJob(pending, 'tia', scl)
  const feedback = emptyFeedback()
  const lab = await driveJob(
    pending,
    'tia',
    scl,
    async (command, tick) => {
      if (tick === 1) {
        pending.partId++
        pending.timeoutMs = 20
      }
      assert.equal(command.partId, original.partId)
      Object.assign(feedback, emptyFeedback())
      if (tick <= 2) Object.assign(feedback, ids(original), { ack: true, done: tick === 2, value: 3 })
      return feedback
    },
    new AbortController().signal,
  )
  for (const record of [local, lab]) {
    assert.deepEqual(record.config, original)
    validateRecord(record)
    assert.equal(record.frames.at(-1)!.output.passed, true)
  }
  assert.equal(lab.frames[1].feedback.ack, true)
  assert.equal(lab.frames[1].feedback.done, false)
  assert.equal(lab.frames[2].feedback.done, true)
})

test('首次确认与完成同拍、提前完成和错误确认不能放行', async () => {
  const config = jobDefaults('robot')
  const sample = { ...ids(config), ack: true, done: true, value: 3, resultCode: 0 }
  for (const [feedback, reason] of [
    [sample, 6],
    [{ ...sample, ack: false }, 6],
    [{ ...sample, done: false, jobId: config.jobId - 1 }, 3],
    [{ ...sample, done: false, recipeId: config.recipeId + 1 }, 5],
  ] as const) {
    const record = await driveJob(
      config,
      'twincat',
      st,
      async () => feedback,
      new AbortController().signal,
    )
    validateRecord(record)
    const result = assess(record)
    assert.equal(result.ok, true)
    assert.equal(result.end, 1)
    assert.equal(result.reason, reason)
    assert.equal(record.frames[1].output.alarm, true)
  }
})

test('MQTT 适配器返回无效报文或连接失败时立即停止，不生成虚假超时记录', async () => {
  const config = jobDefaults('vision')
  const signal = new AbortController().signal
  for (const invalid of [
    null,
    undefined,
    {},
    { ...emptyFeedback(), ack: 1 },
    { ...emptyFeedback(), done: 'FALSE' },
    { ...emptyFeedback(), jobId: -1 },
    { ...emptyFeedback(), partId: 2147483648 },
    { ...emptyFeedback(), recipeId: undefined },
    { ...emptyFeedback(), resultCode: -1 },
    { ...emptyFeedback(), value: -2147483649 },
    { ...emptyFeedback(), value: 0.1 },
  ]) {
    let calls = 0
    await assert.rejects(
      driveJob(
        config,
        'twincat',
        st,
        async () => {
          calls++
          return invalid as JobFeedback
        },
        signal,
      ),
      /回执/,
    )
    assert.equal(calls, 1)
  }
  const disconnected = new Error('MQTT disconnected')
  await assert.rejects(
    driveJob(
      config,
      'twincat',
      st,
      async () => {
        throw disconnected
      },
      signal,
    ),
    disconnected,
  )
})

test('任务标识偏离时不发送命令，取消发生在交换前或交换中时均停止', async () => {
  const config = jobDefaults('robot')
  const wrongPart = st.replace('CmdPart := PartId;', 'CmdPart := PartId + 1;')
  let calls = 0
  const controller = new AbortController()
  const exchange = async () => {
    calls++
    controller.abort(Error('cancel'))
    return emptyFeedback()
  }
  const run = (source: string) => driveJob(config, 'twincat', source, exchange, controller.signal)
  await assert.rejects(run(wrongPart), /标识/)
  assert.equal(calls, 0)
  await assert.rejects(run(st), /cancel/)
  assert.equal(calls, 1)
  await assert.rejects(run(st), /cancel/)
  assert.equal(calls, 1)
})
