import assert from 'node:assert/strict'
import test from 'node:test'
import { createBlock, fileLimit } from '../shared/block.ts'
import { parseST } from '../shared/st.ts'

const sample = `FUNCTION_BLOCK FB_Accumulator
VAR_INPUT
    Enable : BOOL;
    Delta : DINT := 1;
END_VAR
VAR_OUTPUT
    Total : DINT;
END_VAR
VAR
    WasEnabled : BOOL;
END_VAR
IF Enable THEN
    Total := Total + Delta;
END_IF;
WasEnabled := Enable;
END_FUNCTION_BLOCK`

test('单块台无工位接口依赖，暴露原始标识符，初始帧与第一拍分开', () => {
  const st = parseST(sample)
  assert.deepEqual(
    st.variables.map((v) => [v.index, v.name, v.type, v.scope]),
    [
      [0, 'Enable', 'BOOL', 'VAR_INPUT'],
      [1, 'Delta', 'DINT', 'VAR_INPUT'],
      [2, 'Total', 'DINT', 'VAR_OUTPUT'],
      [3, 'WasEnabled', 'BOOL', 'VAR'],
    ],
  )
  const r = createBlock(sample)
  assert.equal(r.frame.tick, 0)
  assert.deepEqual(r.frame.values, [false, 1, 0, false])
  const first = r.advance({ enable: true, delta: -3 })
  assert.equal(first.tick, 1)
  assert.deepEqual(first.values, [true, -3, -3, true])
  assert.deepEqual(r.advance().values, [true, -3, -6, true])
  assert.deepEqual(r.advance({ Enable: false }).values, [false, -3, -6, false])
  assert.equal(r.trace.length, 4)
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.values))
  assert.deepEqual(r.reset().values, [false, 1, 0, false])
  assert.equal(r.trace.length, 1)
})

test('SCL 块支持带 # 的局部变量，多个输入可分别设置，输出和内部状态只读', () => {
  const r = createBlock(`FUNCTION_BLOCK "FB_Ack"
VAR_INPUT Request, Ready : BOOL; END_VAR
VAR_OUTPUT Done : BOOL; END_VAR
VAR Held : DINT; END_VAR
BEGIN
IF #Request THEN #Held := #Held + 1; END_IF;
#Done := #Ready AND #Request;
END_FUNCTION_BLOCK`)
  r.advance({ Ready: true })
  assert.deepEqual(r.advance({ Request: true }).values, [true, true, true, 1])
  assert.throws(() => r.advance({ Done: false }), /不可写/)
  assert.throws(() => r.advance({ Held: 10 }), /不可写/)
  assert.equal(r.frame.tick, 2)
  assert.deepEqual(r.advance().values, [true, true, true, 2])
})

test('手动记录可直接重放并作为变更回归预期，定位第一处差异', () => {
  const r = createBlock(sample)
  r.advance({ Enable: true, Delta: 2 })
  r.advance({ Delta: 3 })
  r.advance({ Enable: false })
  const saved = r.exportTrace()
  assert.deepEqual(saved.scans[2], {
    tick: 3,
    inputs: { Enable: false, Delta: 3 },
    actual: { Total: 5, WasEnabled: false },
  })
  const other = createBlock(sample)
  other.load(JSON.stringify(saved))
  assert.equal(other.length, 3)
  assert.throws(() => other.advance({ Enable: false }), /重放/)
  while (!other.complete) other.advance()
  assert.equal(other.failures, 0)
  assert.equal(other.checks, 6)
  assert.deepEqual(
    other.trace.map((f) => f.values),
    r.trace.map((f) => f.values),
  )
  assert.throws(() => other.advance(), /完成/)
  other.reset()
  assert.equal(other.length, 3)
  assert.equal(other.checks, 0)
  other.reset(true)
  assert.equal(other.length, 0)
  const changed = createBlock(sample.replace('Total + Delta', 'Total - Delta'))
  changed.load(JSON.stringify(saved))
  assert.match(changed.advance().mismatch!, /第 1 拍 · Total 期望 2，实际 -2/)
  assert.equal(changed.failures, 1)
  const regression = changed.exportTrace().scans[0]
  assert.equal(regression.actual.Total, -2)
  assert.equal(regression.expect?.Total, 2)
})

test('紧凑激励序列支持部分输入和部分预期，空输入保持上拍数值', () => {
  const r = createBlock(sample)
  r.load(
    '\ufeff' +
      JSON.stringify([
        { inputs: { enable: true }, expect: { total: 1 } },
        { inputs: {}, expect: { total: 2, WasEnabled: true } },
        { inputs: { Delta: 6 } },
        { inputs: { Enable: false }, expect: { total: 8 } },
      ]),
  )
  while (!r.complete) r.advance()
  assert.equal(r.checks, 4)
  assert.equal(r.failures, 0)
  assert.deepEqual(r.frame.values, [false, 6, 8, false])
})

test('激励载入完整验证后才替换现有记录，拒绝错误名称、类型、周期和扫描号', () => {
  const r = createBlock(sample)
  r.load('[{"inputs":{"Enable":true}},{"inputs":{}}]')
  r.advance()
  const trace = r.exportTrace()
  const before = r.frame
  for (const malformed of [
    [],
    [null],
    [{ input: {} }],
    [{ inputs: [] }],
    [{ inputs: { Ready: true } }],
    [{ inputs: { Enable: true, ENABLE: false } }],
    [{ inputs: { Enable: 1 } }],
    [{ inputs: { Delta: '2' } }],
    [{ inputs: { Delta: 2.3 } }],
    [{ inputs: { Delta: 2147483648 } }],
    [{ inputs: { Delta: -2147483649 } }],
    [{ inputs: {}, expect: { Enable: true } }],
    [{ inputs: {}, expect: { WasEnabled: 1 } }],
    [{ inputs: {} }, { tick: 7, inputs: {} }],
    { ...trace, format: 'future' },
    { ...trace, periodMs: 10 },
    { ...trace, block: 'FB_Other' },
    Array(r.limit + 1).fill({ inputs: {} }),
  ])
    assert.throws(() => r.load(JSON.stringify(malformed)))
  assert.throws(() => r.load('{'), /JSON/)
  assert.throws(() => r.load(' '.repeat(fileLimit + 1)), /8 MiB/)
  assert.equal(r.frame, before)
  assert.equal(r.length, 2)
  assert.equal(r.advance().values[2], 2)
})

test('执行错误保留上一完整帧且要求复位，不提交部分赋值', () => {
  const r = createBlock(sample.replace('Total := Total + Delta;', 'Total := 100; Total := 5 / Delta;'))
  assert.equal(r.advance({ Enable: true }).values[2], 5)
  assert.throws(() => r.advance({ Delta: 0 }), /第 2 拍.*除数/)
  assert.equal(r.frame.tick, 1)
  assert.deepEqual(r.frame.values, [true, 1, 5, true])
  assert.equal(r.exportTrace().scans.length, 1)
  assert.throws(() => r.advance(), /复位/)
  r.reset()
  assert.equal(r.error, '')
  assert.throws(() => r.exportTrace(), /至少/)
  assert.deepEqual(r.advance({ Enable: true, Delta: 2 }).values, [true, 2, 2, true])
})

test('无输入块按拍运行，达到上限时不丢弃开头，完整导出与再次导入一致', () => {
  const src = 'FUNCTION_BLOCK Clock VAR Ticks : DINT; END_VAR Ticks := Ticks + 1; END_FUNCTION_BLOCK'
  const r = createBlock(src)
  while (!r.complete) r.advance()
  assert.equal(r.frame.values[0], r.limit)
  assert.equal(r.trace[0].tick, 0)
  assert.throws(() => r.advance(), /记录已满/)
  const text = JSON.stringify(r.exportTrace())
  assert.ok(Buffer.byteLength(text) <= fileLimit)
  r.load(text)
  while (!r.complete) r.advance()
  assert.equal(r.failures, 0)
  assert.equal(r.checks, r.limit)
})
