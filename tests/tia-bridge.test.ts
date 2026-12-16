import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { join } from 'node:path'
import { afterEach, test, type TestContext } from 'node:test'
import { makeHandler, runWorker } from '../bridge/host.ts'
import {
  checkTiaQuery,
  checkTiaReply,
  MAX_SOURCE,
  MAX_TIA_QUERY,
  MAX_TIA_REPLY,
  ROUTE,
  TIA_ROUTE,
  type TiaItem,
  type TiaQuery,
} from '../bridge/protocol.ts'
import { compileVendor, requestTiaSources } from '../server/vendor.ts'

const token = 'local-tia-bridge-test-only-'.repeat(2)
const bytes = Buffer.from([80, 75, 3, 4, 0, 255, 0, 160])
const digest = createHash('sha256').update(bytes).digest('hex')
const archive = { filename: '测试站.ZAP20', bytes }
const target = { plc: '装配 PLC_1', groups: ['电池包装配', '工位组 20'], block: 'FB_紧固' }
const catalog = { action: 'catalog' } as const
const read = { action: 'read', ...target } as const
const item: TiaItem = { ...target, language: 'SCL', readable: true, note: '' }
const blocked = { ...item, block: 'Main', language: 'LAD', readable: false, note: '仅显示' }
const listing = { ...catalog, items: [item, blocked] }
const source = 'FUNCTION_BLOCK "FB_紧固"\r\nBEGIN\r\n // 冷却回路\r\nEND_FUNCTION_BLOCK\r\n'
const exported = { action: 'read', item, source }
const report = { ok: true, applied: false, log: '原工程' }
const original = { ...process.env }
afterEach(() => {
  for (const key of ['PLC_BRIDGE_URL', 'PLC_BRIDGE_TOKEN', 'PLC_BRIDGE_TIMEOUT_MS']) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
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
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port
  process.env.PLC_BRIDGE_URL = url
  process.env.PLC_BRIDGE_TOKEN = token
  process.env.PLC_BRIDGE_TIMEOUT_MS = '5000'
  return url
}

test('只读协议只接受目录或结构化块路径，拒绝额外参数和歧义名称', () => {
  assert.deepEqual(checkTiaQuery(catalog), catalog)
  for (const groups of [[], target.groups, Array(32).fill('层'.repeat(256))])
    assert.deepEqual(checkTiaQuery({ ...read, groups }), { ...read, groups })
  const names = [
    '',
    ' ',
    ' 头部',
    '尾部 ',
    '\0',
    'x\ny',
    '\x7f',
    '\x9f',
    '\ud800',
    '..',
    '.',
    'A/B',
    'A\\B',
    'C:',
    '*',
    '?',
    '"',
    '<',
    '>',
    '|',
    'x'.repeat(257),
  ]
  for (const invalid of [
    null,
    [],
    {},
    report,
    { action: 'build' },
    { ...catalog, target: 'main' },
    { ...read, target: 'Main' },
    { ...read, source: 'BEGIN' },
    { ...read, groups: 'A/B' },
    { ...read, groups: Array(33).fill('组') },
    { ...read, plc: 1 },
    { ...read, groups: [null] },
    { ...read, block: false },
    ...names.flatMap((name) => [
      { ...read, plc: name },
      { ...read, groups: [name] },
      { ...read, block: name },
    ]),
  ])
    assert.throws(() => checkTiaQuery(invalid), /只读/)
})

test('目录上限 2000，重复项全部不可读才允许显示，严查语言、标识和附加内容', () => {
  const boundary = {
    ...catalog,
    items: Array.from({ length: 2000 }, (_, i) => ({ ...item, block: 'FB_' + i })),
  }
  assert.deepEqual(checkTiaReply(boundary, catalog), boundary)
  const ambiguous = { ...catalog, items: [blocked, blocked] }
  assert.deepEqual(checkTiaReply(ambiguous, catalog), ambiguous)
  for (const items of [
    null,
    {},
    new Array(1),
    [...boundary.items, item],
    [item, item],
    [item, { ...item, readable: false }],
    [{ ...item, readable: false }, item],
    [{ ...blocked, readable: true }],
    [{ ...item, language: 'scl' }],
    [{ ...item, readable: 'true' }],
    [{ ...item, note: 'x'.repeat(1025) }],
    [{ ...item, language: ' ' }],
    [{ ...item, groups: ['..'] }],
    [{ ...item, source }],
    [{ ...item, note: '\0' }],
  ])
    assert.throws(() => checkTiaReply({ ...catalog, items }, catalog))
  for (const value of [exported, report, { ...listing, source }, { ...listing, error: 'partial' }])
    assert.throws(() => checkTiaReply(value, catalog))
})

test('单块回执精确匹配 PLC、块组顺序和名称，按 UTF-8 字节校验源码', () => {
  const full = '甲'.repeat(Math.floor(MAX_SOURCE / 3)) + 'x'
  assert.equal(Buffer.byteLength(full), MAX_SOURCE)
  assert.deepEqual(checkTiaReply({ ...exported, source: full }, read), { ...exported, source: full })
  for (const invalid of [
    listing,
    report,
    { ...exported, error: '意外失败' },
    ...['', ' \r\n ', null, '\0xx', 'x\udfff', full + 'x'].map((source) => ({ ...exported, source })),
    ...[
      { plc: target.plc.toLowerCase() },
      { block: '另一块' },
      { groups: [...target.groups].reverse() },
      { groups: [] },
      { groups: [target.groups.join('')] },
      { readable: false },
      { language: 'LAD' },
    ].map((v) => ({ ...exported, item: { ...item, ...v } })),
  ])
    assert.throws(() => checkTiaReply(invalid, read))
})

test('HTTP 闭环经独立 tia-read 入口生成临时工作副本，保留 Unicode 与 CRLF，清理成功和失败目录', async (t) => {
  const seen: string[] = []
  const dirs: string[] = []
  let builds = 0
  await serve(
    t,
    makeHandler(
      token,
      [digest.toUpperCase()],
      async () => {
        builds++
        return report
      },
      async (job) =>
        runWorker(job, async (mode, dir) => {
          seen.push(mode)
          dirs.push(dir)
          const input = job.kind === 'zap20' ? 'input.zap20' : 'input.zip'
          assert.deepEqual((await readdir(dir)).sort(), [input, 'query.json', 'target.txt'])
          assert.deepEqual(await readFile(join(dir, input)), bytes)
          assert.equal((await readFile(join(dir, 'target.txt'))).length, 0)
          const query = JSON.parse(await readFile(join(dir, 'query.json'), 'utf8'))
          assert.deepEqual(query, job.query)
          if (seen.length === 1) {
            assert.equal(input, 'input.zap20')
            assert.deepEqual(query, catalog)
            return writeFile(join(dir, 'report.json'), JSON.stringify(listing))
          }
          if (seen.length === 2) {
            assert.equal(input, 'input.zip')
            assert.deepEqual(query, read)
            return writeFile(join(dir, 'report.json'), JSON.stringify(exported))
          }
          if (seen.length === 3) throw Error('旧程序拒绝 tia-read')
          if (seen.length === 4)
            return writeFile(join(dir, 'report.json'), JSON.stringify({ error: '受保护' }))
          if (seen.length === 5)
            return writeFile(join(dir, 'report.json'), Buffer.alloc(MAX_TIA_REPLY + 1))
          return writeFile(join(dir, 'report.json'), JSON.stringify(report))
        }),
    ),
  )
  assert.deepEqual(await requestTiaSources(archive, catalog), listing)
  assert.deepEqual(await requestTiaSources({ ...archive, filename: 'Station.Zip' }, read), exported)
  await assert.rejects(requestTiaSources(archive, read), /422.*旧程序/)
  await assert.rejects(requestTiaSources(archive, read), /422.*受保护/)
  await assert.rejects(requestTiaSources(archive, read), /422.*过大/)
  await assert.rejects(requestTiaSources(archive, read), /422.*不符/)
  assert.equal(builds, 0)
  assert.deepEqual(seen, Array(6).fill('tia-read'))
  assert.equal(
    dirs.some((dir) => existsSync(dir)),
    false,
  )
})

test('沿用工程站认证与原包摘要，拒绝明文远端、错平台、空包以及未审查归档', async (t) => {
  let calls = 0
  const fail = async () => {
    calls++
    throw Error('不应调用')
  }
  const url = await serve(t, makeHandler(token, [digest], fail, fail))
  for (const filename of ['a.zap19', 'a.zap21', 'a.ap20', 'a.tszip', 'a.scl', 'a.zip.exe'])
    await assert.rejects(requestTiaSources({ filename, bytes }, catalog), /V20/)
  await assert.rejects(requestTiaSources({ ...archive, bytes: Buffer.alloc(0) }, catalog), /不能为空/)
  await assert.rejects(requestTiaSources(archive, { ...read, groups: ['..'] }), /目标/)
  await assert.rejects(
    requestTiaSources({ ...archive, bytes: Buffer.concat([bytes, bytes]) }, read),
    /403.*SHA-256/,
  )
  process.env.PLC_BRIDGE_TOKEN = 'Z'.repeat(48)
  await assert.rejects(requestTiaSources(archive, catalog), /401/)
  process.env.PLC_BRIDGE_TOKEN = token
  for (const bad of [
    'http://bridge.example.invalid',
    'https://user@localhost',
    url + '/v1/compile',
    url + '/?query=1',
  ]) {
    process.env.PLC_BRIDGE_URL = bad
    await assert.rejects(requestTiaSources(archive, catalog), /HTTPS/)
  }
  delete process.env.PLC_BRIDGE_URL
  await assert.rejects(requestTiaSources(archive, catalog), /未配置/)
  assert.equal(calls, 0)
})

test('直接 POST 也不能混入编译参数，拒绝错误消息长度、UTF-8 和越界只读目标', async (t) => {
  let calls = 0
  const fail = async () => {
    calls++
    throw Error('不应调用')
  }
  const url = await serve(t, makeHandler(token, [digest], fail, fail))
  async function post(
    meta: object,
    query: unknown = catalog,
    route = TIA_ROUTE,
    content = 'application/octet-stream',
  ) {
    const payload = Buffer.isBuffer(query) ? query : Buffer.from(JSON.stringify(query))
    const header = { vendor: 'tia', kind: 'zip', querySize: payload.length, ...meta }
    const r = await fetch(url + route, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': content,
        'x-plc-meta': Buffer.from(JSON.stringify(header)).toString('base64'),
      },
      body: Buffer.concat([bytes, payload]),
    })
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(typeof ((await r.json()) as { error: unknown }).error, 'string')
    return r.status
  }
  assert.equal(TIA_ROUTE, '/v1/tia-sources')
  assert.equal((await fetch(url + TIA_ROUTE)).status, 404)
  assert.equal(await post({}, catalog, TIA_ROUTE, 'text/plain'), 415)
  assert.equal(await post({ codeSize: 0 }, catalog, ROUTE), 400)
  for (const override of [
    { vendor: 'twincat' },
    { kind: 'ap20' },
    { codeSize: 0 },
    { source: 'x' },
    { target: 'main' },
    { querySize: -1 },
    { querySize: 0 },
    { querySize: 2.5 },
    { querySize: MAX_TIA_QUERY + 1 },
  ])
    assert.equal(await post(override), 400)
  for (const query of [
    { ...catalog, source: 'x' },
    { ...read, groups: ['..'] },
    Buffer.alloc(MAX_TIA_QUERY + 1),
    Buffer.from([0xff]),
    Buffer.from('{'),
  ])
    assert.equal(await post({}, query), 400)
  assert.equal(calls, 0)
})

test('只读请求与编译双向互斥，工作进程失败时释放同一把锁', async (t) => {
  const events = new EventEmitter()
  async function occupy() {
    events.emit('start')
    await once(events, 'unlock')
    throw Error('模拟进程失败')
  }
  let count = 0
  await serve(
    t,
    makeHandler(token, [digest], occupy, async () => (count++ === 0 ? occupy() : listing)),
  )
  const build = () => compileVendor({ ...archive, vendor: 'tia' })
  const list = () => requestTiaSources(archive, catalog)
  for (const task of [list, build]) {
    const started = once(events, 'start', { signal: AbortSignal.timeout(5000) })
    const done = assert.rejects(task(), /模拟进程失败/)
    await started
    try {
      await assert.rejects(build(), /409/)
      await assert.rejects(list(), /409/)
    } finally {
      events.emit('unlock')
      await done
    }
  }
  assert.deepEqual(await list(), listing)
})

test('独立客户端复核响应身份、目录上限、4 MiB 总量、重定向和请求超时', async (t) => {
  const full = { ...exported, source: 'X'.repeat(MAX_SOURCE) }
  const replies = [
    full,
    { ...exported, item: { ...item, block: 'other' } },
    report,
    { ...catalog, items: Array(2001).fill(blocked) },
  ]
  let count = 0
  await serve(t, (req, res) => {
    assert.equal(req.url, '/v1/tia-sources')
    count++
    if (count <= replies.length) return res.end(JSON.stringify(replies[count - 1]))
    if (count === 5) return res.end(Buffer.alloc(MAX_TIA_REPLY + 1))
    if (count === 6) return res.end(Buffer.from([0xff]))
    if (count === 7) return res.end('{')
    if (count === 8) {
      res.writeHead(307, { location: ROUTE })
      return res.end()
    }
  })
  assert.deepEqual(await requestTiaSources(archive, read), full)
  const invalid: [TiaQuery, RegExp][] = [
    [read, /匹配/],
    [catalog, /不符/],
    [catalog, /2000/],
    [catalog, /响应异常/],
    [read, /响应异常/],
    [read, /JSON/],
    [read, /响应异常/],
  ]
  for (const [query, pattern] of invalid)
    await assert.rejects(requestTiaSources(archive, query), pattern)
  assert.equal(count, 8)
  process.env.PLC_BRIDGE_TIMEOUT_MS = '50'
  await assert.rejects(requestTiaSources(archive, read), /超时/)
})
