import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Aedes } from 'aedes'
import { fieldStatus, startField } from '../server/field.ts'
import { diagnose, parseSamples, type FieldSample } from '../shared/field.ts'

const recording = readFileSync(new URL('../examples/field-job-ng.json', import.meta.url), 'utf8')
const trace = parseSamples(recording)
const done = trace.at(-1)!
const task = done.job!

test('拧紧 NG 的合成记录完整往返，回执关联到请求与前序 ACK', () => {
  assert.deepEqual(trace, JSON.parse(recording))
  assert.deepEqual(done.io, {})
  assert.equal(task.command.request, false)
  const ack = diagnose(trace.slice(0, 4))
  assert.equal(ack.title, 'ACK 标识匹配')
  assert.doesNotMatch(ack.detail, /终拧扭矩/)
  const analysis = diagnose(trace)
  assert.equal(analysis.level, 'warning')
  assert.match(analysis.title, /NG/)
  for (const fact of ['任务号 1024', '工件号 88031', '配方号 22', '结果码 1', '104 N·m', '序号 513'])
    assert.ok(analysis.detail.includes(fact), fact)
  const alarm = diagnose([{ ...done, io: { Alarm: true } }])
  assert.equal(alarm.level, 'alarm')
  assert.equal(alarm.signal, 'Alarm')
  assert.match(alarm.detail, /Alarm.*NG.*104 N·m/)
})

test('job 仅保留契约字段，拒绝缺项、非法类型、未知设备、越界数字和伪布尔值', () => {
  const { command, feedback } = task
  const [result] = parseSamples([
    {
      ...done,
      job: {
        ...task,
        extra: 'raw',
        command: { ...command, extra: 1 },
        feedback: { ...feedback, extra: 2 },
      },
    },
  ])
  assert.deepEqual(result, done)
  for (const job of [
    null,
    [],
    {},
    { ...task, operation: 'welder' },
    { ...task, command: null },
    { ...task, feedback: undefined },
    ...[{ request: 1 }, { jobId: -1 }, { recipeId: '22' }, { partId: 2147483648 }].map((v) => ({
      ...task,
      command: { ...command, ...v },
    })),
    ...[
      { ack: 'false' },
      { done: 0 },
      { jobId: NaN },
      { recipeId: 1.2 },
      { partId: -1 },
      { resultCode: -1 },
      { resultCode: 2147483648 },
      { value: -2147483649 },
      { value: 1.1 },
      { value: undefined },
    ].map((v) => ({ ...task, feedback: { ...feedback, ...v } })),
  ]) {
    assert.throws(() => parseSamples([done, { ...done, job }]), /第 2 条记录/)
  }
  assert.throws(() => parseSamples([{ ...done, io: undefined }]), /io/)
  assert.throws(() => parseSamples([{ ...done, io: { Alarm: 1 } }]), /非布尔/)
})

test('三种实体设备采用网关的判定和物理量，不套用训练台工艺区间', () => {
  for (const [operation, value, unit] of [
    ['robot', 39, '到达位置 39 号位'],
    ['tightener', -2147483648, '终拧扭矩 -2147483648 N·m'],
    ['vision', 11, '识读评分 11 分'],
  ] as const) {
    for (const [resultCode, level, title] of [
      [0, 'ok', /OK/],
      [1, 'warning', /NG/],
      [2, 'alarm', /设备异常/],
      [2147483647, 'alarm', /设备异常/],
    ] as const) {
      const job = { ...task, operation, feedback: { ...task.feedback, value, resultCode } }
      const analysis = diagnose(parseSamples([{ ...done, job }]))
      assert.equal(analysis.level, level)
      assert.match(analysis.title, title)
      assert.ok(analysis.detail.includes(unit))
    }
  }
})

test('仅在 ACK 或 DONE 有效时比对任务、工件与配方，拒绝将不匹配的回执归给当前工件', () => {
  for (const [key, label] of [
    ['jobId', '任务号'],
    ['partId', '工件号'],
    ['recipeId', '配方号'],
  ] as const) {
    for (const pin of ['ack', 'done'] as const) {
      const row = structuredClone(pin === 'ack' ? trace[2] : done)
      const { command, feedback } = row.job!
      feedback[key] = command[key] + 1
      feedback.resultCode = 2
      const analysis = diagnose([row])
      assert.equal(analysis.level, 'warning')
      assert.equal(analysis.title, pin.toUpperCase() + ' ' + label + '不匹配')
      assert.ok(analysis.detail.includes(command[key] + ' → ' + feedback[key]))
      assert.match(analysis.detail, /不能把回执归到当前工件/)
      command[key] = 0
      assert.equal(diagnose([row]).level, 'unknown')
      feedback[pin] = false
      assert.equal(diagnose([row]).level, 'ok')
    }
  }
})

test('质量不佳、时钟异常、丢帧与乱序均优先于设备结果和报警位', () => {
  const alarm = { ...done, io: { Alarm: true } }
  const prev = trace.at(-2)!
  for (const quality of ['bad', 'uncertain'] as const)
    assert.equal(diagnose([{ ...alarm, quality }]).level, 'unknown')
  for (const now of [done.ts - 501, done.ts + 2001])
    assert.equal(diagnose([alarm], now).level, 'unknown')
  for (const v of [
    { seq: prev.seq },
    { seq: prev.seq - 1 },
    { seq: prev.seq + 2 },
    { ts: prev.ts },
    { ts: prev.ts - 1 },
    { ts: prev.ts + 501 },
  ])
    assert.equal(diagnose([prev, { ...alarm, ...v }]).level, 'unknown')
})

test('前序 ACK 必须在同一连续任务内，证据间断不会被误判为未应答', () => {
  const breaks: ((v: FieldSample) => void)[] = [
    (v) => {
      v.quality = 'uncertain'
    },
    (v) => {
      v.seq++
    },
    (v) => {
      v.ts -= 500
    },
    (v) => {
      v.job!.operation = 'robot'
    },
    (v) => {
      v.job!.command.partId++
    },
    (v) => {
      v.job!.command.request = false
    },
    (v) => {
      v.job!.feedback.done = true
    },
    (v) => {
      v.job = undefined
      v.io = { Alarm: false }
    },
    (v) => {
      v.job!.feedback.ack = true
      v.job!.feedback.jobId = 99
    },
  ]
  for (const change of breaks) {
    const rows = structuredClone(trace)
    change(rows[4])
    const result = diagnose(rows)
    assert.match(result.title, /NG/)
    assert.match(result.detail, /无法断定设备是否应答/)
    assert.doesNotMatch(result.detail, /序号 513/)
  }
  const together = structuredClone(done)
  together.job!.feedback.ack = true
  assert.match(diagnose([together]).detail, /同帧有效/)
  const request = Array.from({ length: 40 }, (_, i) => ({ ...trace[1], seq: i, ts: done.ts + i * 200 }))
  const result = diagnose(request)
  assert.match(result.detail, /无法判断/)
  assert.doesNotMatch(result.title, /超时|未应答/)
})

test('本机 MQTT 订阅与离线回放给出相同任务诊断，无效帧截断证据且客户端不发布', async (t) => {
  const broker = await Aedes.createBroker()
  const server = createServer((socket) => broker.handle(socket))
  const published: string[] = []
  broker.on('publish', (packet, client) => {
    if (client) published.push(packet.topic)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const keys = [
    'PLC_MQTT_URL',
    'PLC_MQTT_TOPIC',
    'PLC_MQTT_USERNAME',
    'PLC_MQTT_PASSWORD',
    'PLC_MQTT_CA',
    'MQTTJS_SOCKS_PROXY',
  ]
  const old = { ...process.env }
  for (const key of keys) delete process.env[key]
  const topic = 'synthetic/st20/telemetry'
  process.env.PLC_MQTT_URL = 'mqtt://127.0.0.1:' + addr.port
  process.env.PLC_MQTT_TOPIC = topic
  const stop = startField()
  t.after(async () => {
    stop()
    server.close()
    await new Promise<void>((resolve) => broker.close(resolve))
    for (const key of keys) {
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    }
  })
  async function until(check: () => boolean) {
    for (let i = 0; i < 200; i++) {
      if (check()) return
      await wait(10)
    }
    assert.fail('等待只读网关超时，' + fieldStatus().message)
  }
  function feed(value: unknown) {
    return new Promise<void>((resolve, reject) =>
      broker.publish(
        {
          cmd: 'publish',
          topic,
          payload: Buffer.from(JSON.stringify(value)),
          qos: 0,
          retain: false,
          dup: false,
        },
        (err) => (err ? reject(err) : resolve()),
      ),
    )
  }
  await until(() => fieldStatus().state === 'online')
  const now = Date.now()
  const rows = trace.map((row) => ({ ...row, ts: now + (row.ts - done.ts) }))
  for (const row of rows) await feed(row)
  await until(() => fieldStatus().samples.length === trace.length)
  assert.deepEqual(fieldStatus().analysis, diagnose(trace))
  await feed({ ...done, job: { operation: 'robot' } })
  await until(() => fieldStatus().analysis.level === 'unknown')
  assert.match(fieldStatus().message, /无效/)
  await feed({ ...done, ts: Date.now() })
  await until(() => fieldStatus().samples.length === 1)
  assert.match(fieldStatus().analysis.detail, /无法断定设备是否应答/)
  assert.deepEqual(published, [])
})
