import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultSource } from '../shared/engine.ts'
import { exampleLine, maxLineMs, maxStations, runLine, scanMs } from '../shared/line.ts'

test('two-station example is repeatable, uses both FBs and counts only final exits', () => {
  const stations = exampleLine()
  const before = structuredClone(stations)
  const run = runLine(stations)
  assert.equal(run.ticks, 3000)
  assert.equal(run.finished, 7)
  assert.equal(run.perHour, 420)
  assert.equal(run.firstAlarm, undefined)
  assert.deepEqual(
    run.rows.map((r) => r.frames.at(-1)!.cycles),
    [9, 7],
  )
  assert.equal(run.rows[0].durationMs.blocked, 10440)
  assert.equal(run.rows[1].durationMs.starved, 5400)
  assert.deepEqual(runLine(stations), run)
  assert.deepEqual(stations, before)
})

test('simultaneous scans cannot transfer a tray through an empty buffer twice', () => {
  const [, s] = exampleLine()
  const stations = [0, 1, 2].map((i) => ({ ...s, id: String(i) }))
  const { rows, buffers, finished, firstAlarm } = runLine(stations, 20_700)
  assert.equal(firstAlarm, undefined)
  assert.equal(finished, 1)
  assert.deepEqual(
    rows.map((r) => r.durationMs.starved),
    [0, 6900, 13800],
  )
  assert.deepEqual(
    rows.map((r) => r.frames.at(-1)!.cycles),
    [3, 2, 1],
  )
  for (let i = 0; i < 2; i++) {
    const delivery = (i + 1) * 345
    const receiver = rows[i + 1]
    assert.equal(buffers[i][delivery - 1], false)
    assert.equal(buffers[i][delivery], true)
    assert.equal(buffers[i][delivery + 1], false)
    assert.equal(receiver.frames[delivery].tick, 0)
    assert.equal(receiver.frames[delivery + 1].tick, 1)
  }
})

test('an empty inlet pauses only between cycles, then resumes with the correct local clock', () => {
  const stations = exampleLine().reverse()
  const { rows, firstAlarm } = runLine(stations, 30_000)
  assert.equal(firstAlarm, undefined)
  const r = rows[1]
  // The inlet empties just after the tray is taken. It must not pause the cycle.
  assert.equal(r.frames[345 + 270].cycles, 1)
  assert.equal(r.states[345 + 270], 'starved')
  assert.equal(r.frames[690], r.frames[345 + 270])
  assert.equal(r.states[690], 'running')
  assert.equal(r.frames[691].tick, 271)
  assert.equal(r.frames[690 + 270].cycles, 2)
  assert.equal(rows[0].durationMs.blocked, 0)
})

test('single-slot buffers preserve material and never signal free space during a full scan', () => {
  const [a, b] = exampleLine()
  const { rows, buffers, ticks, firstAlarm } = runLine([a, b, { ...a, id: 'third' }], 90_000)
  assert.equal(firstAlarm, undefined)
  assert.ok(rows[0].durationMs.blocked > 0)
  assert.ok(rows[2].durationMs.starved > 0)
  for (const r of rows) {
    assert.equal(
      Object.values(r.durationMs).reduce((a, b) => a + b),
      ticks * scanMs,
    )
    assert.equal(r.frames.length, ticks + 1)
  }
  for (let i = 0; i < buffers.length; i++) {
    const up = rows[i],
      down = rows[i + 1]
    for (let t = 0; t < ticks; t++) {
      const held = up.frames[t].cycles - down.frames[t].cycles - Number(buffers[i][t])
      assert.ok(held === 0 || held === 1)
      if (buffers[i][t]) {
        assert.equal(up.frames[t + 1].io.ExitClear, false)
        assert.equal(up.frames[t + 1].cycles, up.frames[t].cycles)
      }
      if (up.states[t] === 'blocked') {
        assert.equal(up.frames[t].io.Release, true)
        assert.equal(up.frames[t + 1].tick, up.frames[t].tick + 1)
      }
      if (down.states[t] === 'starved') {
        assert.equal(held, 0)
        assert.equal(down.frames[t + 1], down.frames[t])
      }
    }
  }
})

test('a missing downstream acknowledgement latches there first, then blocks and trips the upstream station', () => {
  const stations = exampleLine()
  stations[1].settings.missing = ['RobotDone']
  const { rows, firstAlarm, finished, buffers } = runLine(stations)
  assert.equal(finished, 0)
  assert.deepEqual(firstAlarm, { index: 1, tick: 530, step: 30, blocked: false })
  assert.equal(rows[1].frames[530].io.Alarm, true)
  assert.equal(rows[1].frames[530].io.RobotDone, false)
  assert.equal(rows[0].states[914], 'blocked')
  assert.equal(rows[0].states[915], 'alarm')
  assert.equal(rows[0].frames[915].step, 50)
  assert.equal(rows[0].durationMs.blocked, 3000)
  assert.equal(rows[0].frames.at(-1)!.cycles, 2)
  assert.equal(buffers[0].at(-1), true)
})

test('the selected source and equipment delays determine first alarm, without forcing a missing exit high', () => {
  const stations = exampleLine()
  stations[1].source = defaultSource('twincat', 2000)
  assert.deepEqual(runLine(stations, 10_000).firstAlarm, {
    index: 1,
    tick: 480,
    step: 30,
    blocked: false,
  })
  stations[1].settings.delays.RobotDone = 1500
  assert.equal(runLine(stations, 12_000).finished, 1)
  stations[0].settings.missing = ['ExitClear']
  const run = runLine(stations, 12_000)
  assert.deepEqual(run.firstAlarm, { index: 0, tick: 375, step: 50, blocked: false })
  assert.equal(run.rows[1].durationMs.starved, 12000)
  assert.equal(run.finished, 0)
})

test('a broken station reports its own name and cannot fabricate throughput', () => {
  const [a, b] = exampleLine()
  assert.throws(() => runLine([a, { ...b, source: 'invalid' }]), /ST-20 装配复检/)
  const source = b.source.replace('CycleCount := CycleCount + 1;', 'CycleCount := CycleCount + 2;')
  assert.throws(() => runLine([a, { ...b, source }]), /ST-20 装配复检 · 12300 ms 放行握手/)
  const badEntry = a.source.replace('StepNo : DINT := 10;', 'StepNo : DINT := 20;')
  assert.throws(() => runLine([{ ...a, source: badEntry }, b]), /初始工步/)
})

test('size, time, repeated identity and line boundaries are checked before running', () => {
  const [a, b] = exampleLine()
  assert.throws(() => runLine([a]), /工位数/)
  assert.throws(() => runLine([a, a]), /重复/)
  assert.throws(() => runLine([a, { ...b, line: 'elsewhere' }]), /同一产线/)
  assert.throws(() => runLine([a, { ...b, factory: 'elsewhere' }]), /同一工厂/)
  const many = Array.from({ length: maxStations + 1 }, (_, i) => ({ ...a, id: String(i) }))
  assert.throws(() => runLine(many), /工位数/)
  assert.equal(runLine(many.slice(1), scanMs).rows.length, maxStations)
  for (const ms of [0, 3.3, 21, -20, Infinity, NaN, maxLineMs + 20]) {
    assert.throws(() => runLine([a, b], ms), /仿真时长/)
  }
})

test('托盘身份跨越混合平台及单件缓冲，放行和占用只在下一采样画面生效', () => {
  const { trays, rows, bufferIds, finished } = runLine(exampleLine())
  assert.equal(trays.length, 10)
  assert.equal(trays.filter((t) => t.finished !== undefined).length, finished)
  assert.deepEqual(trays[0], {
    id: 1,
    visits: [
      { station: 0, enter: 0, exit: 270, blockedMs: 0 },
      { station: 1, enter: 271, exit: 615, blockedMs: 0 },
    ],
    finished: 615,
  })
  assert.deepEqual(
    rows.map((r) => r.trayIds.at(-1)),
    [10, 8],
  )
  assert.equal(bufferIds[0].at(-1), 9)
  assert.equal(trays[4].visits[0].firstBlocked, 1305)
  assert.equal(
    trays.reduce((n, t) => n + t.visits[0].blockedMs, 0),
    10440,
  )
  assert.equal(runLine(exampleLine(), 5400).trays.length, 1)
})

test('连续 8 站每拍工件唯一，在制加完工等于投入，报警冻结工位与上游缓冲的编号', () => {
  const [a, b] = exampleLine()
  for (const fault of [true, false]) {
    const list = Array.from({ length: 8 }, (_, i) => ({
      ...structuredClone(i % 2 ? a : b),
      id: 's' + i,
    }))
    if (fault) list[7].settings.missing = ['RobotDone']
    const { trays, rows, bufferIds, buffers, ticks } = runLine(list, 90000)
    let started = 0
    for (let i = 0; i <= ticks; i++) {
      if (trays[started]?.visits[0].enter === i) started++
      const occupied = [...rows.map((r) => r.trayIds[i]), ...bufferIds.map((b) => b[i])].filter(Boolean)
      assert.equal(new Set(occupied).size, occupied.length)
      const completed = rows.at(-1)!.frames[i].cycles
      assert.equal(occupied.length + completed, started)
      assert.ok(occupied.every((id) => id > completed && id <= started))
      assert.ok(buffers.every((b, k) => b[i] === !!bufferIds[k][i]))
    }
    for (const t of trays)
      for (const v of t.visits) {
        assert.equal(rows[v.station].trayIds[v.enter], t.id)
        if (v.alarm !== undefined) assert.equal(rows[v.station].trayIds[ticks], t.id)
        if (v.exit !== undefined) assert.notEqual(rows[v.station].trayIds[v.exit], t.id)
      }
  }
})
test('丢回执时末站 T-0001 首报、T-0002 待取、首站 T-0003 阻塞后报警', () => {
  const stations = exampleLine()
  stations[1].settings.missing = ['RobotDone']
  const { trays, bufferIds } = runLine(stations)
  assert.equal(trays[0].visits[1].alarm, 530)
  assert.equal(bufferIds[0].at(-1), 2)
  assert.equal(trays[1].visits.length, 1)
  assert.deepEqual(trays[2].visits, [
    { station: 0, enter: 540, firstBlocked: 765, blockedMs: 3000, alarm: 915 },
  ])
})
