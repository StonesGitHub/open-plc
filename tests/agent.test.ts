import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { localProposal, modelReady, propose, type Request } from '../server/agent.ts'
import { createSimulation, defaultSettings, defaultSource } from '../shared/engine.ts'

const source = defaultSource('tia')
const request: Request = { source, vendor: 'tia', query: '把全局超时改到 4 秒' }
const local = (query: string) => localProposal({ ...request, query })
function mockSettings(t: TestContext) {
  for (const variable of ['PLC_MODEL_URL', 'PLC_MODEL', 'PLC_MODEL_KEY']) {
    const value = process.env[variable]
    delete process.env[variable]
    t.after(() => {
      if (value === undefined) delete process.env[variable]
      else process.env[variable] = value
    })
  }
}

test('本地生成两种工位模板，单位换算准确且不会改动原文', () => {
  const twin = local('用 TwinCAT 生成电池托盘工位，超时 4.2 秒')
  assert.equal(twin.vendor, 'twincat')
  assert.equal(twin.code, defaultSource('twincat', 4200))
  const tia = localProposal({
    vendor: 'twincat',
    source: twin.code!,
    query: '生成西门子博图电池工位，超时 3600 毫秒',
  })
  assert.equal(tia.vendor, 'tia')
  assert.equal(tia.code, defaultSource('tia', 3600))
  assert.equal(local('全局等待时限设为 2000 ms').code, defaultSource('tia', 2000))
  assert.ok(source.includes('TimeoutMs : DINT := 3000;'))
})

test('点名 ST-20 工位不应改变厂商，超时修改保留自定义源码并跳过示例注释', () => {
  const before =
    '// TimeoutMs : DINT := 7000;\n(* TimeoutMs : DINT := 6000; *)\n' + source + '\n// custom logic'
  const proposal = localProposal({ ...request, source: before, query: '把 ST-20 工位超时改为 4 秒' })
  assert.equal(proposal.vendor, 'tia')
  assert.equal(proposal.code, before.replace('DINT := 3000;', 'DINT := 4000;'))
})

test('不支持的工艺与超时输入不给出可应用提案', () => {
  for (const msg of [
    '超时改为 21 ms',
    '超时改为 0 s',
    '超时改为 -1 秒',
    '超时改为 80 秒',
    '写一个温度 PID 控制器',
    '生成屏蔽安全门的工位程序',
    '解释当前逻辑',
  ]) {
    assert.equal(local(msg).code, undefined, msg)
  }
  assert.equal(
    localProposal({ ...request, source: 'FUNCTION_BLOCK Other END_FUNCTION_BLOCK' }).code,
    undefined,
  )
})

test('离线诊断按当前仿真帧提供阻塞信号、实际等待时间和报警状态', () => {
  const sim = createSimulation(source, { ...defaultSettings, missing: ['RobotDone'] })
  for (let i = 0; i < 260; i++) sim.advance()
  const result = localProposal({ ...request, query: '为什么卡住了？', frame: sim.frame })
  assert.equal(result.code, undefined)
  assert.match(result.message, /RobotDone/)
  assert.match(result.message, /3000 ms/)
  assert.match(result.message, /报警/)
  assert.match(result.message, /仿真/)
})

test('未配置模型时使用本地规则，非法请求会被拒绝', async (t) => {
  mockSettings(t)
  assert.equal(modelReady(), false)
  t.mock.method(globalThis, 'fetch', async () => {
    throw Error('本地规则不应访问网络')
  })
  assert.deepEqual(await propose(request), localProposal(request))
  await assert.rejects(propose({ ...request, query: ' ' }))
  await assert.rejects(propose({ ...request, query: 'x'.repeat(4001) }))
  await assert.rejects(propose({ ...request, vendor: 'other' as Request['vendor'] }))
})

test('外部模型接入使用受限上下文、鉴权和明确的响应结构，测试仅用本地桩', async (t) => {
  mockSettings(t)
  process.env.PLC_MODEL = 'fixture'
  process.env.PLC_MODEL_KEY = 'test-only'
  process.env.PLC_MODEL_URL = 'https://example.invalid/chat/completions'
  let replies = 0
  const code = defaultSource('twincat')
  const fence = '```'
  const messages = [
    fence + 'json\n' + JSON.stringify({ message: '离线候选', vendor: 'twincat', code }) + '\n' + fence,
    JSON.stringify({ code: 42 }),
    'invalid',
  ]
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(String(url), process.env.PLC_MODEL_URL)
    assert.equal(init.method, 'POST')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-only')
    const payload = JSON.parse(String(init.body))
    assert.equal(payload.model, 'fixture')
    assert.equal(payload.messages[0].role, 'system')
    const context = JSON.parse(payload.messages[1].content)
    assert.equal(context.source, source)
    assert.equal(context.query, request.query)
    assert.equal(context.history.length, 8)
    assert.equal(context.history.at(-1).text, '9')
    const content = messages[replies++]
    return content
      ? Response.json({ choices: [{ message: { content } }] })
      : new Response('', { status: 503 })
  })
  const input = {
    ...request,
    history: Array.from({ length: 10 }, (_, i) => ({ role: 'user', text: String(i) })),
  }
  assert.ok(modelReady())
  const proposal = await propose(input)
  assert.equal(proposal.message, '离线候选')
  assert.equal(proposal.vendor, 'twincat')
  assert.equal(proposal.code, code)
  await assert.rejects(propose(input))
  await assert.rejects(propose(input))
  await assert.rejects(propose(input), /503/)
  await assert.rejects(propose({ ...input, source: 'x'.repeat(60001) }))
  process.env.PLC_MODEL_URL = 'http://example.invalid/chat/completions'
  await assert.rejects(propose(input), /HTTPS/)
  assert.equal(replies, 4)
})
