import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { test, afterEach, beforeEach, type TestContext } from 'node:test'
import { Aedes } from 'aedes'
import { connectAsync } from 'mqtt'
import { labReady, labVersion, withLab } from '../server/job-lab.ts'
import { emptyFeedback, jobDefaults, jobTopic, operations } from '../shared/job-contract.ts'
import { driveJob, simulateJob, assess, validateRecord } from '../shared/job-engine.ts'
import { jobSource } from '../shared/job-code.ts'

const keys = [
  'PLC_LAB_ENABLED',
  'PLC_LAB_MQTT_URL',
  'PLC_LAB_MQTT_USER',
  'PLC_LAB_MQTT_PASSWORD',
  'PLC_LAB_MQTT_CA',
  'PLC_MQTT_URL',
  'PLC_MQTT_TOPIC',
  'PLC_MQTT_USERNAME',
  'PLC_MQTT_PASSWORD',
  'PLC_MQTT_CA',
  'MQTTJS_SOCKS_PROXY',
]
const original = { ...process.env }
beforeEach(() => {
  for (const key of keys) delete process.env[key]
})
afterEach(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
  }
})

const cfg = jobDefaults('robot')
const command = { request: true, jobId: cfg.jobId, recipeId: cfg.recipeId, partId: cfg.partId }
const step = jobTopic + '/robot/step',
  feedback = jobTopic + '/robot/feedback'
const signal = () => new AbortController().signal

async function broker(t: TestContext) {
  const instance = await Aedes.createBroker()
  const server = createServer((socket) => {
    socket.setNoDelay(true)
    instance.handle(socket)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const url = 'mqtt://127.0.0.1:' + address.port
  process.env.PLC_LAB_ENABLED = '1'
  process.env.PLC_LAB_MQTT_URL = url
  t.after(async () => {
    server.close()
    await new Promise<void>((resolve) => instance.close(resolve))
  })
  return { instance, url }
}

async function startDevice(t: TestContext) {
  const child = spawn(process.execPath, ['scripts/lab-device.ts'])
  let error = ''
  child.stderr.on('data', (chunk) => (error += chunk))
  t.after(() => {
    if (child.exitCode === null) child.kill()
  })
  const line = await Promise.race([
    once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) }).then(([data]) => String(data)),
    once(child, 'exit').then(() => error),
  ])
  assert.match(line, /READY/)
  return child
}

test('实验室显式启用、独立地址、连接参数和本机明文限制', async () => {
  process.env.PLC_MQTT_URL = 'mqtt://127.0.0.1:1883'
  process.env.PLC_MQTT_TOPIC = 'plant/read-only'
  assert(!labReady())
  await assert.rejects(
    withLab(cfg, signal(), async () => {}),
    /未启用/,
  )
  process.env.PLC_LAB_ENABLED = '1'
  assert(!labReady())
  for (const invalid of [
    'mqtt://127.0.0.1',
    'mqtts://127.0.0.1:1883',
    'mqtts://LOCALHOST.:1883',
    'mqtt://[::1]:1883',
    'mqtt://192.0.2.10',
    'mqtts://user:pw@broker',
    'mqtts://broker/step',
    'mqtts://broker?q=1',
    'mqtts://broker#topic',
    'mqtts://broker:0',
    'ws://broker',
  ]) {
    process.env.PLC_LAB_MQTT_URL = invalid
    assert.equal(labReady(), false, invalid)
  }
  process.env.PLC_MQTT_URL = 'mqtts://PLANT.EXAMPLE.invalid'
  process.env.PLC_LAB_MQTT_URL = 'mqtts://plant.example.invalid.:8883'
  await assert.rejects(
    withLab(cfg, signal(), async () => {}),
    /现场网关/,
  )
  process.env.PLC_LAB_MQTT_URL = 'mqtts://lab.example.invalid'
  assert(labReady())
  process.env.MQTTJS_SOCKS_PROXY = 'socks5://proxy'
  assert(!labReady())
  delete process.env.MQTTJS_SOCKS_PROXY
  process.env.PLC_LAB_MQTT_URL = 'mqtt://[::1]:1884'
  assert(labReady())
  delete process.env.PLC_LAB_ENABLED
  assert(!labReady())
  await assert.rejects(
    withLab(cfg, signal(), async () => {}),
    /未启用/,
  )
})

test('本机 Aedes 代理、独立设备进程和三种作业完整往返，现场凭据与源码不出站', async (t) => {
  const { instance } = await broker(t)
  process.env.PLC_MQTT_TOPIC = 'plant/read-only'
  process.env.PLC_MQTT_USERNAME = 'site-only'
  process.env.PLC_MQTT_PASSWORD = 'never-use'
  process.env.PLC_MQTT_CA = '/missing/field.pem'
  process.env.PLC_LAB_MQTT_USER = 'lab-user'
  process.env.PLC_LAB_MQTT_PASSWORD = 'lab-password'
  const auth: string[] = []
  instance.authenticate = (_client, user, pw, done) => {
    auth.push(user ?? '')
    done(null, user === 'lab-user' && pw?.toString() === 'lab-password')
  }
  const packets: { topic: string; payload: string; qos: number; retain: boolean }[] = []
  // Observe ingress before forwarding. Aedes' publish event can trail the client's receipt.
  instance.authorizePublish = (client, packet, done) => {
    if (client)
      packets.push({
        topic: packet.topic,
        payload: packet.payload.toString(),
        qos: packet.qos,
        retain: !!packet.retain,
      })
    done(null)
  }
  await startDevice(t)
  let exchanges = 0
  for (const [i, operation] of operations.entries()) {
    const s = signal()
    const vendor = operation === 'tightener' ? 'twincat' : 'tia'
    const source = jobSource(vendor)
    const config = {
      ...jobDefaults(operation),
      ackMs: 20,
      durationMs: 40,
      fault: (['stale', 'none', 'duplicate'] as const)[i],
    }
    const extra = { ...config, source: 'SECRET_SOURCE', topic: 'plant/read-only', address: '192.0.2.1' }
    const record = await withLab(extra, s, (ex) => driveJob(config, vendor, source, ex, s))
    validateRecord(record)
    assert.equal(record.origin, 'lab')
    assert.deepEqual(record.frames, simulateJob(config, vendor, source).frames)
    assert.equal(assess(record).reason, i === 0 ? 3 : 0)
    if (i === 2) assert.equal(record.frames.at(-1)!.feedback.done, true)
    exchanges += record.frames.length - 1
  }
  assert.equal(auth.length, 4)
  assert(auth.every((name) => name === 'lab-user'))
  assert.equal(packets.length, exchanges * 2)
  const sessions = new Map<string, number>()
  for (const p of packets) {
    assert.equal(p.retain, false)
    assert.equal(p.qos, 0)
    assert.doesNotMatch(p.payload, /SECRET_SOURCE|plant\/|192\.0|lab-password|never-use|source|address/)
    const body = JSON.parse(p.payload)
    assert.equal(body.version, labVersion)
    assert.match(body.session, /^[0-9a-f-]{36}$/)
    assert.equal(p.topic, jobTopic + '/' + body.operation + (body.command ? '/step' : '/feedback'))
    if (body.command) {
      assert.equal(body.tick, (sessions.get(body.session) ?? 0) + 1)
      sessions.set(body.session, body.tick)
      assert.deepEqual(Object.keys(body.command).sort(), ['jobId', 'partId', 'recipeId', 'request'])
    } else assert.equal(body.tick, sessions.get(body.session))
  }
  assert.equal(sessions.size, 3)
})

test('忽略过期会话、错拍及重复报文，保留实际设备报出的旧任务号', async (t) => {
  const { url } = await broker(t)
  const device = await connectAsync(url, { reconnectPeriod: 0 })
  t.after(() => device.end(true))
  await device.subscribeAsync(step)
  device.on('message', (_, payload) => {
    const { operation, session, version, tick } = JSON.parse(payload.toString())
    const reply = {
      operation,
      session,
      version,
      tick,
      feedback: { ...emptyFeedback(), ack: true, jobId: cfg.jobId - 1, value: tick },
    }
    const bad = { ...reply, feedback: emptyFeedback() }
    device.publish(feedback, 'not-json')
    device.publish(feedback, JSON.stringify({ ...bad, session: randomUUID() }))
    device.publish(feedback, JSON.stringify({ ...bad, tick: tick - 1 }))
    device.publish(feedback, JSON.stringify({ ...bad, tick: tick + 1 }))
    device.publish(feedback, JSON.stringify(reply))
    device.publish(feedback, JSON.stringify(bad))
  })
  const s = signal()
  await withLab(cfg, s, async (exchange) => {
    for (let tick = 1; tick <= 3; tick++) {
      const f = await exchange(command, tick, s)
      assert.equal(f.jobId, cfg.jobId - 1)
      assert.equal(f.value, tick)
    }
  })
})

test('错误回执类型、跳拍、非法命令和订阅拒绝都中止任务', async (t) => {
  const { instance, url } = await broker(t)
  const device = await connectAsync(url, { reconnectPeriod: 0 })
  t.after(() => device.end(true))
  await device.subscribeAsync(step)
  device.on('message', (_, payload) => {
    const { operation, session, version, tick } = JSON.parse(payload.toString())
    device.publish(
      feedback,
      JSON.stringify({
        operation,
        session,
        version,
        tick,
        feedback: { ...emptyFeedback(), value: 1.5 },
      }),
    )
  })
  const s = signal()
  await assert.rejects(
    withLab(cfg, s, (x) => x(command, 1, s)),
    /格式无效/,
  )
  await assert.rejects(
    withLab(cfg, s, (x) => x(command, 2, s)),
    /序号/,
  )
  await assert.rejects(
    withLab(cfg, s, (x) => x({ ...command, partId: -1 }, 1, s)),
    /指令/,
  )
  await assert.rejects(
    withLab(cfg, s, (x) => x({ ...command, jobId: cfg.jobId + 1 }, 1, s)),
    /指令/,
  )
  instance.authorizeSubscribe = (_client, _sub, cb) => cb(null, null)
  await assert.rejects(
    withLab(cfg, s, (x) => x(command, 1, s)),
    /订阅/,
  )
})

test('单会话互斥，取消等待中的步骤后释放；断线和无响应均失败', async (t) => {
  const { instance } = await broker(t)
  const controller = new AbortController()
  const { signal: s } = controller
  let sent!: () => void
  const pending = new Promise<void>((resolve) => {
    sent = resolve
  })
  let drop = false
  instance.on('publish', (packet, client) => {
    if (packet.topic !== step) return
    if (drop) client?.conn.destroy()
    sent()
  })
  const task = assert.rejects(
    withLab(cfg, s, (x) => x(command, 1, s)),
    /已取消/,
  )
  await pending
  await assert.rejects(
    withLab(cfg, signal(), async () => {}),
    /已有联调任务/,
  )
  controller.abort()
  await task
  await assert.rejects(
    withLab(cfg, s, async () => {}),
    /已取消/,
  )
  drop = true
  await assert.rejects(
    withLab(cfg, signal(), (x) => x(command, 1, signal())),
    /断开|连接失败/,
  )
  drop = false
  await assert.rejects(
    withLab(cfg, signal(), (x) => x(command, 1, signal())),
    /未应答/,
  )
})

test('示例设备拒绝缓存请求、跳拍、改配方和历史会话重放', async (t) => {
  const { url } = await broker(t)
  const peer = await connectAsync(url, { reconnectPeriod: 0 })
  t.after(() => peer.end(true))
  await peer.subscribeAsync(feedback)
  const previous = randomUUID(),
    session = randomUUID(),
    next = randomUUID()
  const request = (session: string, tick: number, config = cfg) =>
    JSON.stringify({
      version: labVersion,
      operation: 'robot',
      session,
      tick,
      config,
      command,
    })
  await peer.publishAsync(step, request(previous, 1), { retain: true, qos: 1 })
  const replies: string[] = []
  let complete!: () => void
  const last = new Promise<void>((resolve) => {
    complete = resolve
  })
  peer.on('message', (_, payload) => {
    const r = JSON.parse(payload.toString())
    replies.push(r.session + '/' + r.tick)
    if (r.session === next && r.tick === 2) complete()
  })
  await startDevice(t)
  for (const message of [
    request(previous, 2),
    request(session, 1),
    request(session, 1),
    request(session, 3),
    request(session, 2, { ...cfg, durationMs: 400 }),
    request(session, 2),
    request(next, 1),
    request(session, 1),
    request(session, 3),
    request(next, 2),
  ])
    peer.publish(step, message)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    await Promise.race([
      last,
      once(controller.signal, 'abort').then(() => {
        throw Error('设备步骤未完成')
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
  assert.deepEqual(replies, [session + '/1', session + '/2', next + '/1', next + '/2'])
})
