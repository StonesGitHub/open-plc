import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inspect } from '../server/importer.ts'
import { createBlock } from '../shared/block.ts'
import { draw } from '../shared/diagram.ts'
import {
  guardResult,
  graphTemplate,
  loadGraphReplay,
  loadReplay,
  replayReads,
} from '../shared/replay.ts'
import type { ScanReads } from '../shared/st.ts'

const source = `FUNCTION_BLOCK FB_Observe
VAR_INPUT Ready:BOOL; Divisor:DINT; END_VAR
VAR_OUTPUT Motor:BOOL; Flash:BOOL; StepNo:DINT:=10; END_VAR
VAR Edge:R_TRIG; Delay:TON; END_VAR
Edge(CLK := Ready);
Delay(IN := Ready, PT := T#20ms);
Motor := Edge.Q AND NOT Flash;
Flash := Motor;
Motor := Delay.Q;
CASE StepNo OF
10:
 IF Ready THEN
  StepNo := 20;
 ELSIF (10 / Divisor) > 0 THEN
  StepNo := 40;
 END_IF;
20:
 IF NOT Ready THEN StepNo := 10; END_IF;
ELSE
 StepNo := 99;
END_CASE;
END_FUNCTION_BLOCK`
test('图形回放严格记录真实求值顺序，未执行的危险分支不求值，重复写保留每次写值', () => {
  const d = draw(source)
  const r = createBlock(source)
  r.advance({ Ready: true })
  r.advance()
  r.advance({ Ready: false })
  const snapshot = JSON.stringify(r.trace)
  const first = replayReads(d, r, 1)
  const [edge, delay, coil, flash, last, transition, fallback, other, unknown] = d.networks
  assert.ok(edge.row.kind === 'call' && delay.row.kind === 'call')
  assert.equal(first.get(edge.row.input), true)
  assert.equal(first.get(delay.row.pt!), 20)
  assert.ok(coil.row.kind === 'write' && flash.row.kind === 'write' && last.row.kind === 'write')
  assert.equal(first.get(coil.row.value), true)
  assert.equal(first.get(coil.row.value.right!), true)
  assert.equal(first.get(flash.row.value), true)
  assert.equal(first.get(last.row.value), false)
  assert.equal(r.trace[1].values[coil.row.dest.index], false)
  assert.deepEqual(
    transition.guards.map((g) => guardResult(g, first)),
    [true, true],
  )
  assert.deepEqual(
    fallback.guards.map((g) => guardResult(g, first)),
    [true, false, undefined],
  )
  assert.deepEqual(
    other.guards.map((g) => guardResult(g, first)),
    [false, undefined],
  )
  assert.equal(guardResult(unknown.guards[0], first), false)
  assert.equal(first.get(d.charts[0].sequence.selector), 10)
  assert.equal(r.trace[1].values[d.charts[0].state.index], 20)
  const second = replayReads(d, r, 2)
  assert.equal(second.get(last.row.value), true)
  assert.equal(second.get(coil.row.value), false)
  const third = replayReads(d, r, 3)
  assert.deepEqual(
    other.guards.map((g) => guardResult(g, third)),
    [true, true],
  )
  assert.equal(replayReads(d, r, 0).size, 0)
  assert.equal(JSON.stringify(r.trace), snapshot)
})
test('观察记录逐拍清空，普通运行与含观察的内部存储和定时器结果一致', () => {
  const { program, networks } = draw(source)
  const a = program.initial.slice(),
    b = a.slice()
  const reads: ScanReads = new Map()
  for (let i = 0; i < 50; i++) {
    a[0] = b[0] = i % 3 !== 2
    program.execute(a, reads)
    program.execute(b)
    assert.deepEqual(a, b)
    assert.equal(reads.has(networks[5].guards[1].test), i % 3 === 0)
  }
})
test('导入激励后默认定位第一拍偏差，显式回放拍次优先，禁止越界和损坏数据', () => {
  const r = createBlock(source)
  r.advance({ Ready: true })
  r.advance()
  const data = r.exportTrace()
  data.scans[1].actual.Motor = false
  const text = JSON.stringify(data)
  assert.equal(loadReplay(source, { text }).tick, 2)
  assert.equal(loadReplay(source, { text, tick: 1 }).tick, 1)
  assert.throws(() => loadReplay(source, { text, tick: 3 }), /范围/)
  assert.throws(() => loadReplay(source, { text: text.replace('FB_Observe', 'FB_Other') }), /不匹配/)
  assert.throws(() => loadReplay(source, { text: text.replace('"tick":2', '"tick":3') }), /不连续/)
  assert.throws(
    () => loadReplay(source, { text: JSON.stringify([{ inputs: { Ready: false } }]) }),
    /除数/,
  )
})
const graph = inspect('FB_Flow.GRAPH.xml', readFileSync('examples/FB_Flow.GRAPH.xml')).tiaSequences![0]
const graphSample = readFileSync('examples/FB_Flow.graph-replay.json', 'utf8')
test('原生 GRAPH 记录绑定拓扑，允许多步，区分未采集与无转移', () => {
  const sample = loadGraphReplay(graph, graphSample)
  assert.equal(sample.kind, 'synthetic')
  assert.deepEqual(sample.frames[1], { tick: 2, steps: ['S5'], transitions: ['T1'] })
  assert.deepEqual(sample.frames[0].transitions, [])
  assert.equal(sample.frames[2].transitions, undefined)
  const different = structuredClone(graph)
  different.nodes[0].links[0].target = 'T2'
  assert.throws(() => loadGraphReplay(different, graphSample), /拓扑/)
  const parallel = {
    ...graphTemplate(graph),
    origin: '工位三',
    periodMs: 10,
    scans: [{ tick: 1, steps: ['S1', 'S5'] }],
  }
  assert.deepEqual(loadGraphReplay(graph, JSON.stringify(parallel)).frames[0].steps, ['S1', 'S5'])
})
test('原生 GRAPH 轨迹拒收标识错误、步号冒充、缺拍、未知步骤、重复转移、异常周期', () => {
  const sample = JSON.parse(graphSample)
  for (const change of [
    { kind: 'true' },
    { periodMs: 0 },
    { origin: '' },
    { block: 'x' },
    { scans: [] },
    { more: true },
  ]) {
    assert.throws(() => loadGraphReplay(graph, JSON.stringify({ ...sample, ...change })))
  }
  for (const changes of [
    { steps: ['T1'] },
    { steps: ['S1', 'S1'] },
    { steps: ['S99'] },
    { transitions: ['T1', 'T1'] },
    { transitions: ['S1'] },
    { tick: 2 },
    { steps: [1] },
  ]) {
    assert.throws(() =>
      loadGraphReplay(
        graph,
        JSON.stringify({ ...sample, scans: [{ tick: 1, steps: ['S1'], ...changes }] }),
      ),
    )
  }
})
