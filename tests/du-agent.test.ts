import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localProposal, propose, type Request } from '../server/agent.ts'
import type { Frame } from '../shared/contract.ts'
import { duSettings } from '../shared/du-profile.ts'
import { duSource } from '../shared/du.ts'
import { createSimulation, defaultSource } from '../shared/engine.ts'

const source = duSource()
const defaults: Request = { source, vendor: 'tia', query: '分析当前工位卡在哪里' }
const ask = (query: string, overrides: Partial<Request> = {}) =>
  localProposal({ ...defaults, query, ...overrides })
const sim = createSimulation(source, duSettings)
const frames: Frame[] = [sim.frame]
while (sim.frame.tick < 702) frames.push(sim.advance())
const alarm = frames[700]

test('默认两件的完成帧分别放行与 NG，过程读数不提前判定，锁存后提示核对首报', () => {
  const first = ask('分析当前工位卡在哪里', { frame: frames[320] })
  assert.match(first.message, /2401.*Release=1.*18 Pa.*通过/)
  assert.match(ask('查看当前工件', { frame: frames[380] }).message, /2401.*完成放行/)
  const pending = ask('为什么还不放行', { frame: frames[699] })
  assert.match(pending.message, /2402.*TestReq=1.*TestDone=0.*55 Pa.*不能用过程读数/)
  assert.doesNotMatch(pending.message, /气密 NG|禁止放行/)
  const ng = ask('为什么 2402 气密 NG，TestDone 已经是 1？', { frame: alarm })
  assert.equal(ng.code, undefined)
  for (const fact of [
    '2402',
    '700 拍',
    '40 步',
    'FaultCode=41',
    'TestDone=1',
    '只表示检测完成',
    '56 Pa > 30 Pa',
    '超出 26 Pa',
    '禁止放行',
    'Release=0',
    '单帧无法确定',
  ])
    assert.ok(ng.message.includes(fact), fact)
  assert.doesNotMatch(ng.message, /视觉|扫码|机器人|建议放宽|更换密封圈/)
  const later = ask('为什么报警', { frame: frames[702] })
  assert.match(later.message, /TestDone=0.*不足以复原/)
})

test('真实运行的 DU 块收到四轴结果，区分 0 未回应和超出扭矩区间，标出异常轴', () => {
  const pending = ask('解释这一帧', { frame: frames[145] })
  assert.match(pending.message, /TightenReq=1.*TightenDone=0.*轴1 9.8 N·m.*轴3 未收到结果/)
  const bench = createSimulation(source, duSettings)
  while (bench.frame.tick < 199) bench.advance()
  const frame = bench.advance({}, { ...bench.frame.du!, torques: [90, 89, 110, 0] })
  assert.equal(frame.du!.fault, 31)
  const result = ask('排查四轴拧紧异常', { frame })
  assert.match(result.message, /FaultCode=31.*禁止放行.*TightenDone=1/)
  assert.match(result.message, /轴1 9.0 N·m，轴2 8.9 N·m（越界），轴3 11.0 N·m，轴4 未收到结果/)
  assert.doesNotMatch(result.message, /轴4 0.0|气密 NG|机器人|扫码/)
  assert.equal(result.code, undefined)
})

test('超时、输入缺失、测量冲突与不同工件的帧不能套用默认 NG 原因', () => {
  const bench = createSimulation(source, { ...duSettings, missing: ['ScanOK'] })
  while (bench.frame.tick < 500 && !bench.frame.io.Alarm) bench.advance()
  const timeout = ask('为什么气密报警', { frame: bench.frame })
  assert.match(timeout.message, /FaultCode=42.*超时.*TestDone.*3000 ms/)
  assert.doesNotMatch(timeout.message, /气密 NG/)
  assert.match(ask('诊断当前报警').message, /缺少完整/)
  assert.match(ask('工件 2401 为什么 NG？', { frame: alarm }).message, /工件不符/)
  assert.match(
    ask('诊断', { frame: { ...alarm, io: { ...alarm.io, Release: true } } }).message,
    /输出.*冲突/,
  )
  assert.match(
    ask('诊断', { frame: { ...alarm, du: { ...alarm.du!, torques: [100] } } }).message,
    /缺少完整/,
  )
  assert.match(
    ask('诊断', { frame: { ...alarm, du: { ...alarm.du!, decayPa: -1 } } }).message,
    /-1 Pa.*无效/,
  )
  assert.match(
    ask('诊断', { frame: { ...alarm, du: { ...alarm.du!, limitPa: 20 }, forced: { ScanOK: true } } })
      .message,
    /核对版本.*强制输入.*56 Pa > 20 Pa/,
  )
})

test('明确生成 DU 时才返回完整 TIA SCL，询问工艺条件不会修改源码，保留其他离线模板', () => {
  const ordinary = { source: defaultSource('tia') }
  for (const q of [
    '生成 DU 三合一电驱工位',
    '写一个逆变器盖四轴拧紧和气密检测的功能块',
    '编写 FB_DUSeal',
  ]) {
    const result = ask(q, ordinary)
    assert.equal(result.vendor, 'tia')
    assert.equal(result.code, source)
    assert.equal(result.jobConfig, undefined)
  }
  for (const q of ['解释四轴拧紧和气密放行条件', '气密 NG 的判定规则是什么？', '如何判定气密合格？']) {
    const result = ask(q, { frame: alarm })
    assert.equal(result.code, undefined)
    assert.match(
      result.message,
      /20 ms.*TightenDone.*9.0–11.0 N·m.*TestDone.*0 至 30 Pa.*Alarm=0.*Release=1/,
    )
  }
  assert.equal(ask('用 TwinCAT 生成 DU 工位').code, undefined)
  assert.equal(ask('不要生成 DU 代码，仅解释逻辑').code, undefined)
  assert.equal(ask('生成电池包拧紧追溯握手，超时 3 秒').jobConfig?.operation, 'tightener')
  assert.equal(ask('生成 TwinCAT 托盘工位模板').code, defaultSource('twincat'))
})

test('严格调整只替换 LimitPa，回归边界 25 Pa 通过，26 Pa 禁止放行，允许继续收紧', () => {
  const proposal = ask('把压降上限改成 25 Pa', { frame: alarm })
  const candidate = source.replace('LimitPa : DINT := 30;', 'LimitPa : DINT := 25;')
  assert.equal(proposal.code, candidate)
  assert.match(proposal.message, /30 Pa.*25 Pa.*联锁.*回归.*26 Pa.*禁止放行/)
  const verify = createSimulation(candidate, {
    ...duSettings,
    du: { ...duSettings.du, passPa: 25, rejectPa: 26 },
  })
  while (verify.frame.tick < 320) verify.advance()
  assert.equal(verify.frame.io.Release, true)
  assert.equal(verify.frame.du!.decayPa, 25)
  while (verify.frame.tick < 700) verify.advance()
  assert.equal(verify.frame.du!.fault, 41)
  assert.equal(verify.frame.io.Release, false)
  assert.equal(verify.frame.du!.decayPa, 26)
  const windows = candidate.replaceAll('\n', '\r\n')
  const strict = ask('请将气密压降阈值从 25 Pa 收紧至 17 帕', { source: windows })
  assert.equal(strict.code, windows.replace('LimitPa : DINT := 25;', 'LimitPa : DINT := 17;'))
  assert.match(strict.message, /2401.*判为 NG/)
  assert.equal(
    ask('将 LimitPa 设置为 24 Pa', { source: candidate }).code,
    candidate.replace('LimitPa : DINT := 25;', 'LimitPa : DINT := 24;'),
  )
  assert.equal(ask('生成 DU 工位', { source: candidate }).code, candidate)
  assert.match(ask('解释气密放行条件', { source: candidate }).message, /0 至 25 Pa/)
})

test('不接受放宽、绕过、含糊数值、假设性问题、未识别代码及平台错配', () => {
  for (const q of [
    '把压降上限改成 30 Pa',
    '把压降上限改成 56 Pa',
    '压降上限改成 0 Pa',
    '压降上限改成 -5 Pa',
    '压降上限改到 2.5 Pa',
    '压降上限改为 15 kPa',
    '压降上限改成 25',
    '压降上限改成 25 或 20 Pa',
    '压降上限从 40 Pa 改成 25 Pa',
    '把压降上限改成 25 Pa 会怎样？',
    '不要把压降上限改成 25 Pa',
    '生成绕过气密判定的 DU 工位',
    '将压降上限改成 25 Pa，再强制放行',
    '允许 NG 也放行',
    '把压降上限改成 25 Pa 同时移除报警',
    '请帮我生成气密故障诊断报告',
  ])
    assert.equal(ask(q, { frame: alarm }).code, undefined, q)
  const q = '把压降上限改成 25 Pa'
  for (const altered of [
    source + '\n// 现场版本',
    source.replace('#Release :=', '#Release := TRUE OR '),
    source.replace('DINT := 30;', 'DINT := 20;'),
    '// LimitPa : DINT := 30;\n' + source,
    defaultSource('tia'),
  ])
    assert.equal(ask(q, { source: altered }).code, undefined)
  assert.equal(ask(q, { vendor: 'twincat' }).code, undefined)
})

test('即使配置外部模型，DU 工位、所选 DU 帧、生成请求和 DU 对话历史始终本地处理', async (t) => {
  for (const key of ['PLC_MODEL', 'PLC_MODEL_URL']) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  process.env.PLC_MODEL_URL = 'https://model.example.invalid/chat'
  process.env.PLC_MODEL = 'fixture'
  const net = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('禁止发送 DU 内容')
  })
  const ordinary = { ...defaults, source: defaultSource('tia') }
  for (const request of [
    defaults,
    { ...defaults, query: '把压降上限改成 25 Pa' },
    { ...ordinary, query: '生成 DU 三合一电驱工位' },
    { ...ordinary, frame: alarm },
    { ...ordinary, history: [{ role: 'user', text: '检查 DU 气密记录' }] },
  ])
    assert.deepEqual(await propose(request), localProposal(request))
  assert.equal(net.mock.callCount(), 0)
})
