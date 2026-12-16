import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { demoSamples, diagnose, parseSamples, type FieldSample } from '../shared/field.ts'
import { fieldStatus, startField } from '../server/field.ts'

const sample = demoSamples[0]

test('现场数据导入只接受已映射的布尔快照，不把缺失值转换为 false', () => {
  assert.deepEqual(parseSamples(JSON.stringify(demoSamples)), demoSamples)
  assert.deepEqual(parseSamples([{ ...sample, io: { RobotDone: true } }])[0].io, { RobotDone: true })
  for (const bad of [
    [],
    'invalid',
    sample,
    [null],
    [{ ...sample, ts: 12345 }],
    [{ ...sample, seq: -1 }],
    [{ ...sample, quality: 'unverified' }],
    [{ ...sample, io: { RobotDone: 1 } }],
    [{ ...sample, io: { ArmOn: true } }],
    [{ ...sample, io: {} }],
    Array(2001).fill(sample),
  ])
    assert.throws(() => parseSamples(bad))
})

test('回放按光标时刻计算等待，显式报警与观察超时分开', () => {
  const waiting = diagnose(demoSamples.slice(0, 26))
  assert.equal(waiting.elapsedMs, 2800)
  assert.equal(waiting.level, 'ok')
  assert.equal(waiting.signal, 'RobotDone')
  const timeout = structuredClone(demoSamples.slice(0, 27))
  timeout.at(-1)!.io.Alarm = false
  assert.equal(diagnose(timeout).level, 'warning')
  assert.equal(diagnose(timeout).elapsedMs, 3000)
  assert.equal(diagnose(demoSamples).level, 'alarm')
  assert.equal(diagnose(demoSamples).signal, 'RobotDone')
  assert.equal(diagnose(demoSamples).elapsedMs, 3800)
  assert.equal(diagnose(demoSamples).detail.includes('RobotDone'), true)
  assert.equal(diagnose(demoSamples, demoSamples.at(-1)!.ts + 2001).level, 'unknown')
  assert.equal(diagnose(demoSamples, demoSamples.at(-1)!.ts - 501).level, 'unknown')
})

test('缺失、质量不良、间断、乱序或重复样本不能证实连续握手超时', () => {
  const makeTrace = () => structuredClone(demoSamples.slice(0, 26))
  for (const mutate of [
    (row: FieldSample) => {
      row.ts += 1000
    },
    (row: FieldSample) => {
      row.quality = 'bad'
    },
    (row: FieldSample) => {
      row.quality = 'uncertain'
    },
    (row: FieldSample) => {
      row.seq += 1
    },
    (row: FieldSample) => {
      delete row.io.RobotDone
    },
  ]) {
    const trace = makeTrace()
    mutate(trace[16])
    assert.equal(diagnose(trace).level, 'unknown')
  }
  const trace = makeTrace()
  trace.splice(15, 1)
  assert.equal(diagnose(trace).level, 'unknown')
  assert.equal(diagnose([]).level, 'unknown')
  assert.equal(diagnose([sample, sample]).level, 'unknown')
  assert.equal(diagnose([demoSamples[1], sample]).level, 'unknown')
  assert.equal(diagnose([{ ...sample, io: { RobotReq: true } }]).level, 'unknown')
  assert.equal(diagnose([{ ...sample, quality: 'bad' }]).level, 'unknown')
})

test('残留完成位、扫码未响应给出不同核查建议', () => {
  const previous = { ...sample, io: { RobotReq: false, RobotDone: true } }
  const current = { ...demoSamples[1], io: { RobotReq: true, RobotDone: true } }
  assert.equal(diagnose([previous, current]).level, 'warning')
  assert.equal(
    diagnose([{ ...sample, io: { ScanReq: true, ScanOK: false } }]).checks.some((x) =>
      x.includes('不合格'),
    ),
    true,
  )
  assert.equal(diagnose([{ ...sample, io: { Alarm: true } }]).level, 'alarm')
})

const envKeys = [
  'PLC_MQTT_URL',
  'PLC_MQTT_TOPIC',
  'PLC_MQTT_CA',
  'PLC_MQTT_USERNAME',
  'PLC_MQTT_PASSWORD',
  'MQTTJS_SOCKS_PROXY',
]
function isolateEnv() {
  const before = envKeys.map((key) => process.env[key])
  envKeys.forEach((k) => {
    delete process.env[k]
  })
  return () =>
    envKeys.forEach((key, i) => {
      if (before[i] === undefined) delete process.env[key]
      else process.env[key] = before[i]
    })
}

test('配置缺失时无现场数据，拒绝外部明文连接、任意主题和 URL 嵌入凭据', (t) => {
  t.after(isolateEnv())
  startField()
  assert.equal(fieldStatus().state, 'disabled')
  assert.deepEqual(fieldStatus().samples, [])
  for (const [url, topic] of [
    ['mqtt://gateway.example', 'st20'],
    ['wss://gateway.example', 'st20'],
    ['mqtt://127.0.0.1', '#'],
    ['mqtts://gateway.example', 'site/+/telemetry'],
    ['mqtts://user:secret@gateway.example', 'st20'],
    ['mqtts://gateway.example/path', 'st20'],
  ]) {
    process.env.PLC_MQTT_URL = url
    process.env.PLC_MQTT_TOPIC = topic
    const stop = startField()
    assert.equal(fieldStatus().state, 'error')
    assert.equal(JSON.stringify(fieldStatus()).includes('secret'), false)
    stop()
  }
})

async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return
    await wait(10)
  }
  assert.fail('未等到网关状态变化，当前为 ' + JSON.stringify(fieldStatus()))
}

test('回环 MQTT 3.1.1 实测只订阅一个主题，丢弃保留包与异常数据，断线后不再报告实时结论', async (t) => {
  t.after(isolateEnv())
  const topic = 'st20'
  const packets: number[] = []
  let requested = ''
  let peer: Socket | undefined
  // A minimal local broker for CONNECT and one short SUBSCRIBE. No external service.
  const broker = createServer((socket) => {
    peer = socket
    let data = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk])
      while (data.length >= 2 && data.length >= data[1] + 2) {
        const packet = data.subarray(0, 2 + data[1])
        data = data.subarray(packet.length)
        const type = packet[0] >> 4
        packets.push(type)
        if (type === 1) socket.write(Buffer.from([0x20, 2, 0, 0]))
        if (type === 8) {
          requested = packet.subarray(6, -1).toString()
          socket.write(Buffer.from([0x90, 3, packet[2], packet[3], 0]))
        }
      }
    })
  })
  broker.listen(0, '127.0.0.1')
  await once(broker, 'listening')
  t.after(() => {
    peer?.destroy()
    broker.close()
  })
  const address = broker.address()
  assert.ok(address && typeof address === 'object')
  process.env.PLC_MQTT_URL = 'mqtt://127.0.0.1:' + address.port
  process.env.PLC_MQTT_TOPIC = topic
  const stop = startField()
  t.after(stop)
  await until(() => fieldStatus().state === 'online')
  assert.equal(requested, topic)
  function feed(value: unknown, retain = false, name = topic) {
    const body = Buffer.from(name + JSON.stringify(value))
    assert.ok(body.length + 2 < 128)
    peer!.write(
      Buffer.concat([Buffer.from([retain ? 0x31 : 0x30, body.length + 2, 0, name.length]), body]),
    )
  }
  const row = { ts: Date.now(), seq: 2, quality: 'good', io: { RobotReq: true, RobotDone: false } }
  feed({ ...row, seq: 0 }, true)
  feed({ ...row, seq: 1 }, false, 'else')
  feed(row)
  await until(() => fieldStatus().samples.length > 0)
  assert.deepEqual(fieldStatus().samples, [row])
  assert.equal(fieldStatus().analysis.level, 'ok')
  feed({ ...row, io: { unknown: 'yes' } })
  await until(() => fieldStatus().analysis.level === 'unknown')
  assert.match(fieldStatus().message, /无效/)
  const next = { ...row, seq: 4, ts: row.ts + 50 }
  feed(next)
  await until(() => fieldStatus().analysis.level === 'ok')
  assert.deepEqual(fieldStatus().samples, [next])
  peer!.destroy()
  await until(() => fieldStatus().state === 'offline')
  assert.equal(fieldStatus().analysis.level, 'unknown')
  assert.deepEqual(fieldStatus().samples, [next])
  assert.deepEqual(packets, [1, 8])
})
