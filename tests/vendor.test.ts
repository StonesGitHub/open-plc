import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { afterEach, test, type TestContext } from 'node:test'
import { makeHandler } from '../bridge/host.ts'
import { MAX_REPLY } from '../bridge/protocol.ts'
import { compileVendor, vendorReady } from '../server/vendor.ts'

const token = 'test-only-token-'.repeat(3)
const bytes = Buffer.from([80, 75, 3, 4, 0, 0, 248, 22])
const digest = createHash('sha256').update(bytes).digest('hex')
const tia = { vendor: 'tia' as const, filename: '主线.ZAP20', bytes }
const tc = {
  vendor: 'twincat' as const,
  filename: 'station.tnzip',
  bytes,
  target: '车间/PLC/POUs/MAIN.TcPOU',
  source: 'PROGRAM MAIN\nVAR a: INT; END_VAR\na:=3; // 验证\nEND_PROGRAM',
}

const env = { ...process.env }
afterEach(() => {
  for (const key of ['PLC_BRIDGE_URL', 'PLC_BRIDGE_TOKEN', 'PLC_BRIDGE_TIMEOUT_MS']) {
    if (env[key] === undefined) delete process.env[key]
    else process.env[key] = env[key]
  }
})

async function serve(t: TestContext, listener: RequestListener) {
  const server = createServer(listener)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address !== 'string')
  process.env.PLC_BRIDGE_URL = 'http://127.0.0.1:' + address.port
  process.env.PLC_BRIDGE_TOKEN = token
  process.env.PLC_BRIDGE_TIMEOUT_MS = '2000'
}

test('未配置、明文远端、弱令牌和未登记工程的桥拒绝执行', async () => {
  delete process.env.PLC_BRIDGE_URL
  assert.equal(vendorReady(), false)
  await assert.rejects(compileVendor(tia), /未配置/)
  process.env.PLC_BRIDGE_TOKEN = token
  for (const url of [
    'http://example.net',
    'https://user@site.cn',
    'https://site.cn/path',
    'https://site.cn/?q=1',
  ]) {
    process.env.PLC_BRIDGE_URL = url
    assert.equal(vendorReady(), false)
  }
  process.env.PLC_BRIDGE_URL = 'https://site.cn'
  assert.equal(vendorReady(), true)
  process.env.PLC_BRIDGE_TOKEN = '1234'
  assert.equal(vendorReady(), false)
  assert.throws(() => makeHandler(token, []))
  assert.throws(() => makeHandler(token, ['*']))
})

test('编译桥传输原始工程二进制和独立源码，保留真实报告的成败与范围', async (t) => {
  const jobs: unknown[] = []
  await serve(
    t,
    makeHandler(token, [digest.toUpperCase()], async (job) => {
      jobs.push(job)
      return job.source
        ? { ok: false, log: '示例诊断', applied: true }
        : { ok: true, log: '原工程', applied: false }
    }),
  )
  assert.deepEqual(await compileVendor(tia), { ok: true, log: '原工程', applied: false })
  assert.deepEqual(await compileVendor(tc), { ok: false, log: '示例诊断', applied: true })
  assert.deepEqual(jobs, [
    { kind: 'zap20', vendor: 'tia', bytes, source: undefined, target: undefined },
    { kind: 'zip', vendor: 'twincat', bytes, target: tc.target, source: tc.source },
  ])
})

test('错误令牌、未审查摘要、交叉平台归档、目标越界等均不能启动厂商进程', async (t) => {
  let calls = 0
  await serve(
    t,
    makeHandler(token, [digest], async () => {
      calls++
      return {}
    }),
  )
  process.env.PLC_BRIDGE_TOKEN = 'B'.repeat(48)
  await assert.rejects(compileVendor(tia), /401/)
  process.env.PLC_BRIDGE_TOKEN = token
  await assert.rejects(compileVendor({ ...tia, bytes: Buffer.from('another') }), /403/)
  await assert.rejects(compileVendor({ ...tia, filename: 'line.zap21' }), /V20/)
  await assert.rejects(compileVendor({ ...tia, source: '中文' }), /ASCII/)
  await assert.rejects(compileVendor({ ...tc, filename: 'mix.zap20' }), /上传/)
  await assert.rejects(compileVendor({ ...tc, target: '../PLC/main.TcPOU' }), /目标/)
  await assert.rejects(compileVendor({ ...tc, target: 'C:\\main.TcPOU' }), /目标/)
  await assert.rejects(compileVendor({ ...tc, target: undefined }), /相对路径/)
  await assert.rejects(compileVendor({ ...tc, source: '' }), /候选源码/)
  assert.equal(calls, 0)
})

test('桥不伪造成功，拒绝错误的源码范围、异常响应、过长输出、超时和重定向', async (t) => {
  let call = 0
  await serve(t, (_, res) => {
    switch (++call) {
      case 1:
        return res.end(JSON.stringify({ ok: true, log: '原工程', applied: false }))
      case 2:
        return res.end('{"ok":true}')
      case 3:
        return res.end('X'.repeat(MAX_REPLY + 1))
      case 4:
        res.writeHead(307, { location: '/evil' })
        return res.end()
      default:
        return
    }
  })
  await assert.rejects(compileVendor(tc), /范围/)
  await assert.rejects(compileVendor(tc), /格式/)
  await assert.rejects(compileVendor(tc), /连接失败/)
  await assert.rejects(compileVendor(tc), /连接失败/)
  assert.equal(call, 4)
  process.env.PLC_BRIDGE_TIMEOUT_MS = '40'
  await assert.rejects(compileVendor(tc), /超时/)
})

test('同一工程站串行执行，进程异常不会永久占用编译锁', async (t) => {
  const events = new EventEmitter()
  const started = once(events, 'start')
  let first = true
  await serve(
    t,
    makeHandler(token, [digest], async () => {
      if (first) {
        first = false
        events.emit('start')
        await once(events, 'unlock')
        throw Error('SDK 未就绪')
      }
      return { ok: true, applied: false, log: '完成' }
    }),
  )
  const task = assert.rejects(compileVendor(tia), /SDK 未就绪/)
  await started
  await assert.rejects(compileVendor(tia), /409/)
  events.emit('unlock')
  await task
  assert((await compileVendor(tia)).ok)
})
