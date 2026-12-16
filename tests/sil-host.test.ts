import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { afterEach, test, type TestContext } from 'node:test'
import { exchangeWithWorker, makeSilHandler } from '../bridge/sil-host.ts'
import { requestSil, silReady } from '../server/sil.ts'
import { defaultSource } from '../shared/engine.ts'
import { silDigest, silVersion, type SilJob, type SilRun } from '../shared/sil.ts'

const token = 'sil-test-only-'.repeat(3)
const source = defaultSource('twincat')
const job: SilJob = {
  vendor: 'twincat',
  version: silVersion,
  id: randomUUID(),
  digest: await silDigest('twincat', source),
  plan: { kind: 'replay', stimulus: [0, 1, 3] },
}
const result: SilRun = {
  id: job.id,
  vendor: job.vendor,
  digest: job.digest,
  version: job.version,
  identity: 'stub',
  input: [0, 1, 3],
  output: [1, 2, 6],
}
const before = { PLC_SIL_URL: process.env.PLC_SIL_URL, PLC_SIL_TOKEN: process.env.PLC_SIL_TOKEN }
afterEach(() => {
  for (const [key, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

function request(signal = AbortSignal.timeout(10000)) {
  return requestSil(job, source, signal)
}

async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  process.env.PLC_SIL_URL = base
  process.env.PLC_SIL_TOKEN = token
  return base + '/v1/sil'
}

test('SIL stays offline without credentials and requires HTTPS off loopback', async () => {
  delete process.env.PLC_SIL_URL
  delete process.env.PLC_SIL_TOKEN
  assert.equal(silReady(), false)
  await assert.rejects(request(), /未配置/)
  process.env.PLC_SIL_TOKEN = token
  for (const url of [
    'http://plant.example.invalid',
    'https://user:pass@host.example.invalid',
    'https://host.example.invalid/other',
    'https://host.example.invalid/?route=remote',
    'https://host.example.invalid/#test',
    'file:///',
  ]) {
    process.env.PLC_SIL_URL = url
    assert.equal(silReady(), false)
    await assert.rejects(request(), /HTTPS/)
  }
  for (const url of [
    'https://host.example.invalid:9444',
    'http://[::1]:9444',
    'http://127.0.0.1:9444',
  ]) {
    process.env.PLC_SIL_URL = url
    assert.equal(silReady(), true)
  }
  process.env.PLC_SIL_TOKEN = 'weak'
  assert.equal(silReady(), false)
  const stub = async () => result
  assert.throws(() => makeSilHandler('weak', [job.digest], stub))
  assert.throws(() => makeSilHandler(token, [], stub))
  assert.throws(() => makeSilHandler(token, ['*'], stub))
  assert.throws(() => makeSilHandler(token, [job.digest, 'not-a-digest'], stub))
})

test('SIL host checks the route, token, media type, job and approved digest before invoking a worker', async (t) => {
  const received: SilJob[] = []
  const endpoint = await serve(
    t,
    makeSilHandler(token, [job.digest.toUpperCase()], async (task) => {
      received.push(task)
      return result
    }),
  )
  async function post(body: string, type = 'application/json', auth = 'Bearer ' + token) {
    const response = await fetch(endpoint, {
      method: 'POST',
      body,
      headers: { authorization: auth, 'content-type': type },
    })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    await response.json()
    return response.status
  }
  assert.equal((await fetch(endpoint)).status, 404)
  assert.equal(await post('{}', 'application/json', ''), 401)
  assert.equal(await post('{}', 'text/plain'), 415)
  assert.equal(await post('x'.repeat(65537)), 413)
  assert.equal(await post('{'), 422)
  assert.equal(await post(JSON.stringify({ ...job, source })), 422)
  assert.equal(await post(JSON.stringify({ ...job, plan: { ...job.plan, endpoint: 'other' } })), 422)
  assert.equal(await post(JSON.stringify({ ...job, plan: { kind: 'replay', stimulus: [0, 32] } })), 422)
  assert.equal(await post(JSON.stringify({ ...job, digest: '0'.repeat(64) })), 403)
  process.env.PLC_SIL_TOKEN = 'Z'.repeat(token.length)
  await assert.rejects(request(), /HTTP 401/)
  process.env.PLC_SIL_TOKEN = token
  const unexpected = { ...job, source }
  await assert.rejects(requestSil(unexpected, source, AbortSignal.timeout(5000)), /多余参数/)
  await assert.rejects(requestSil(job, source + ' // stale', AbortSignal.timeout(5000)), /版本不一致/)
  const next = defaultSource('twincat', 4000)
  const unapproved = { ...job, digest: await silDigest('twincat', next) }
  await assert.rejects(requestSil(unapproved, next, AbortSignal.timeout(5000)), /HTTP 403/)
  assert.deepEqual(received, [])
  assert.deepEqual(await request(), result)
  // No engineering source, controller address or credential is part of a normal job.
  assert.deepEqual(received, [job])
})

test('one active simulation owns the worker until failure, then the lock is reusable', async (t) => {
  const bus = new EventEmitter()
  const started = once(bus, 'start', { signal: AbortSignal.timeout(10000) })
  let calls = 0
  await serve(
    t,
    makeSilHandler(token, [job.digest], async () => {
      if (++calls === 1) {
        bus.emit('start')
        await once(bus, 'finish', { signal: AbortSignal.timeout(10000) })
        throw Error('synthetic runtime unavailable')
      }
      return result
    }),
  )
  const first = assert.rejects(request(), /HTTP 422.*synthetic runtime unavailable/)
  await started
  try {
    await assert.rejects(request(), /HTTP 409/)
    assert.equal(calls, 1)
  } finally {
    bus.emit('finish')
    await first
  }
  assert.deepEqual(await request(), result)
  assert.equal(calls, 2)
})

test('cancelling a client request aborts the host job and releases the single-worker lock', async (t) => {
  const bus = new EventEmitter()
  const started = once(bus, 'start', { signal: AbortSignal.timeout(10000) })
  const stopped = once(bus, 'stop', { signal: AbortSignal.timeout(10000) })
  const controller = new AbortController()
  let calls = 0
  await serve(
    t,
    makeSilHandler(token, [job.digest], async (_, signal) => {
      if (++calls === 1) {
        bus.emit('start')
        await once(signal, 'abort', { signal: AbortSignal.timeout(10000) })
        bus.emit('stop')
        signal.throwIfAborted()
      }
      return result
    }),
  )
  await assert.rejects(request(AbortSignal.abort()), /已取消/)
  assert.equal(calls, 0)
  const pending = assert.rejects(request(controller.signal), /已取消/)
  await started
  controller.abort()
  await Promise.all([pending, stopped])
  assert.deepEqual(await request(), result)
  assert.equal(calls, 2)
})

test('the host rejects incomplete or forged replies without keeping the worker busy', async (t) => {
  const answers = [
    { ...result, output: [1] },
    { ...result, input: [0, 1, 7] },
    { ...result, id: randomUUID() },
    result,
  ]
  await serve(
    t,
    makeSilHandler(token, [job.digest], async () => answers.shift()!),
  )
  await assert.rejects(request(), /HTTP 422.*不完整/)
  await assert.rejects(request(), /HTTP 422.*第 2 拍/)
  await assert.rejects(request(), /HTTP 422.*不匹配/)
  assert.deepEqual(await request(), result)
})

test('client validates even a 200 reply and fails closed on broken HTTP, oversized payloads and redirects', async (t) => {
  let calls = 0
  await serve(t, (req, res) => {
    req.resume()
    switch (++calls) {
      case 1:
        return res.end(JSON.stringify({ ...result, output: [1] }))
      case 2:
        return res.end(JSON.stringify({ ...result, output: [1, 2, 64] }))
      case 3:
        return res.end('invalid-json')
      case 4:
        return res.end('x'.repeat(65537))
      case 5:
        res.writeHead(307, { location: '/another' })
        return res.end()
      case 6:
        res.writeHead(200, { 'Content-Length': 2048 })
        res.write('{"partial":')
        return res.destroy()
      default:
        return res.end(JSON.stringify(result))
    }
  })
  await assert.rejects(request(), /不完整/)
  await assert.rejects(request(), /第 2 拍/)
  await assert.rejects(request(), /JSON/)
  for (let i = 0; i < 3; i++) await assert.rejects(request(), /不可达|异常/)
  assert.equal(calls, 6)
  assert.deepEqual(await request(), result)
})

// The substitute is a local Node process with the same line framing as SilWorker.
// Launch the executable directly; no shell, ADS or Siemens component is involved.

function fakeWorker(t: TestContext, mode: string) {
  const child = spawn(process.execPath, ['-e', workerLoop, mode], { shell: false, windowsHide: true })
  t.after(() => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
  })
  return child
}

const workerLoop = `
  const mode = process.argv[1]
  if (mode === 'error') {
    console.error('synthetic device missing')
    process.exitCode = 2
  } else {
    const lines = require('node:readline').createInterface({input:process.stdin})
    process.stdout.write(mode === 'init' ? 'NOT_READY\\n' : 'READY stub\\r\\n')
    let i = 0
    lines.on('line', line => {
      if (line === 'END') {
        if (mode === 'extra') console.log('EXTRA')
        if (i !== 3 || mode === 'status') process.exitCode = 2
        return
      }
      if (mode === 'disconnect' && i === 1) process.exit(0)
      if (mode === 'stall') {
        console.error('waiting for ACK')
        return
      }
      const seq = mode === 'order' ? i + 1 : i
      const echo = mode === 'echo' ? '31' : line
      const output = mode === 'overflow' ? 64 : mode === 'invalid' ? 'N/A' : [1,2,6][i]
      console.log('ACK',seq,echo,output)
      i++
    })
  }
`

test('worker exchange reads READY, validates each indexed ACK and requires clean termination', async (t) => {
  const child = fakeWorker(t, 'normal')
  const run = await exchangeWithWorker(job, child, AbortSignal.timeout(10000))
  assert.deepEqual(run, result)
  assert.equal(child.exitCode, 0)
})

test('worker exchange rejects failed initialization, stale sequence, wrong input echo and invalid output', async (t) => {
  for (const [mode, pattern] of [
    ['init', /未确认初始化/],
    ['order', /序号或输入/],
    ['echo', /序号或输入/],
    ['overflow', /输出位无效/],
    ['invalid', /序号或输入/],
    ['extra', /未正常结束/],
    ['status', /未正常结束/],
  ] as const) {
    await assert.rejects(
      exchangeWithWorker(job, fakeWorker(t, mode), AbortSignal.timeout(10000)),
      pattern,
    )
  }
})

test('a worker disappearing mid-run or reporting a runtime error cannot yield partial success', async (t) => {
  await assert.rejects(
    exchangeWithWorker(job, fakeWorker(t, 'disconnect'), AbortSignal.timeout(10000)),
    /意外断开/,
  )
  await assert.rejects(
    exchangeWithWorker(job, fakeWorker(t, 'error'), AbortSignal.timeout(10000)),
    /synthetic device missing/,
  )
})

test('cancelling while waiting for an ACK reaps the child before resolving', async (t) => {
  const child = fakeWorker(t, 'stall')
  const controller = new AbortController()
  const start = once(child.stderr, 'data', { signal: AbortSignal.timeout(10000) })
  const done = assert.rejects(exchangeWithWorker(job, child, controller.signal), /取消/)
  await start
  controller.abort()
  await done
  assert.ok(child.exitCode !== null || child.signalCode !== null)
})
