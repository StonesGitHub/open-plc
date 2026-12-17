import assert from 'node:assert/strict'
import test from 'node:test'
import { createAxis, validateAxis, type AxisConfig } from '../shared/axis.ts'
import type { Simulation } from '../shared/contract.ts'
import { createSimulation, defaultSettings, defaultSource } from '../shared/engine.ts'

const axis: AxisConfig = { strokeMm: 10, speedMmS: 100, thresholdMm: 7, jammed: false }
const source = defaultSource('tia')
function until(sim: Simulation, tick: number) {
  while (sim.frame.tick < tick) sim.advance()
  assert.equal(sim.frame.tick, tick)
  return sim.frame
}

test('拒绝不可用尺寸、越界阈值、非法卡死标记', () => {
  for (const key of ['strokeMm', 'speedMmS', 'thresholdMm']) {
    for (const value of [0, -1, Infinity, NaN, '5']) {
      assert.throws(() => validateAxis({ ...axis, [key]: value }))
    }
  }
  assert.throws(() => validateAxis({ ...axis, jammed: 'false' } as unknown as AxisConfig))
  assert.throws(() => createSimulation(source, defaultSettings, { ...axis, thresholdMm: 11 }))
})

test('上一拍输出推进夹具，几何反馈在越过阈值的扫描生效，撤销输出后退回', () => {
  const sim = createSimulation(source, defaultSettings, axis)
  assert.equal(sim.frame.positionMm, 0)
  const start = until(sim, 70)
  assert.equal(start.io.Clamp, true)
  assert.equal(start.positionMm, 0)
  assert.equal(sim.advance().positionMm, 2)
  const before = until(sim, 73)
  assert.equal(before.io.Clamped, false)
  assert.equal(before.positionMm, 6)
  const edge = sim.advance()
  assert.equal(edge.positionMm, 8)
  assert.equal(edge.io.Clamped, true)
  assert.equal(edge.io.RobotReq, true)
  const release = until(sim, 234)
  assert.equal(release.positionMm, 10)
  assert.equal(release.io.Clamp, false)
  assert.equal(sim.advance().io.Clamped, true)
  assert.equal(sim.advance().io.Clamped, false)
  assert.equal(until(sim, 309).cycles, 1)
  assert.equal(sim.frame.positionMm, 0)
  assert.equal(edge.positionMm, 8)
})

test('改写 PLC 输出可在无托盘时驱动夹具，0.1 mm 步长累计十拍准时触发', () => {
  const changed = source.replace(/#Clamp := .*;/, '#Clamp := TRUE;')
  const sim = createSimulation(changed, defaultSettings, { ...axis, speedMmS: 5, thresholdMm: 1 })
  assert.equal(until(sim, 9).io.Clamped, false)
  const edge = sim.advance()
  assert.equal(edge.io.PartPresent, false)
  assert.equal(edge.io.Clamped, true)
})

test('机械卡死与电气丢反馈均使 PLC 在第 220 拍超时，物理位置不同', () => {
  for (const jammed of [true, false]) {
    const sim = createSimulation(
      source,
      { ...defaultSettings, missing: jammed ? [] : ['Clamped'] },
      { ...axis, jammed },
    )
    assert.equal(until(sim, 219).io.Alarm, false)
    const stop = sim.advance()
    assert.equal(stop.positionMm, jammed ? 0 : 10)
    assert.equal(stop.io.Clamped, false)
    assert.equal(stop.io.Alarm, true)
    assert.equal(stop.io.Clamp, false)
    assert.equal(stop.step, 20)
  }
})

test('空夹可触发位置开关，不能收到无工件的加工或检测完成信号', () => {
  const changed = source.replace(
    /#(Conveyor|Clamp|RobotReq|ScanReq) := .*;/g,
    (_, name) => '#' + name + ' := ' + (name === 'Conveyor' ? 'FALSE' : 'TRUE') + ';',
  )
  const sim = createSimulation(changed, defaultSettings, axis)
  for (let i = 0; i < 140; i++) {
    const { io } = sim.advance()
    assert.equal(io.PartPresent, false)
    assert.equal(io.RobotDone, false)
    assert.equal(io.ScanOK, false)
  }
  assert.equal(sim.frame.io.Clamped, true)
})

test('强制输入只改变采样结果，不能驱动卡死的几何体或生成机器人完成回执', () => {
  const sim = createSimulation(source, defaultSettings, { ...axis, jammed: true })
  until(sim, 70)
  assert.equal(sim.advance({ Clamped: true }).io.RobotReq, true)
  for (let i = 0; i < 120; i++) {
    const f = sim.advance({ Clamped: true })
    assert.equal(f.positionMm, 0)
    assert.equal(f.io.RobotDone, false)
  }
  assert.equal(sim.advance().io.Alarm, true)
})

test('按件丢反馈可复现，TwinCAT 与 SCL 逐拍重放相同', () => {
  const settings = { ...defaultSettings, dropEvery: { Clamped: 2 } }
  const a = createSimulation(source, settings, axis)
  const b = createSimulation(defaultSource('twincat'), settings, axis)
  for (let i = 0; i < 529; i++) assert.deepEqual(a.advance(), b.advance())
  assert.equal(a.frame.cycles, 1)
  assert.equal(a.frame.positionMm, 10)
  assert.equal(a.frame.io.Clamped, false)
  assert.equal(a.frame.io.Alarm, true)
})

test('中途反向不跳位，非整拍行程在端点限位后立即响应回程', () => {
  const model = createAxis({ ...axis, strokeMm: 5, thresholdMm: 5 })
  for (const [command, mm] of [
    [true, 2],
    [true, 4],
    [false, 2],
    [true, 4],
    [true, 5],
    [true, 5],
    [false, 3],
    [false, 1],
    [false, 0],
    [false, 0],
  ] as const) {
    assert.equal(model.advance(command), mm === 5)
    assert.equal(model.positionMm, mm)
  }
})
