import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from '../server/importer.ts'
import { defaultSource, defaultSettings, createSimulation, runSuite, toTcPou } from '../shared/engine.ts'
import { parseST } from '../shared/st.ts'
import { inputs, outputs, type Input, type Overrides, type Simulation } from '../shared/contract.ts'

const scl = defaultSource('tia')
const st = defaultSource('twincat')
function advance(sim: Simulation, count: number, overrides?: Overrides) {
  for (let i = 0; i < count; i++) sim.advance(overrides)
  return sim.frame
}
function withDelay(signal: Input, ms: number) {
  return { ...defaultSettings, delays: { ...defaultSettings.delays, [signal]: ms } }
}
function missing(signal: Input) {
  return { ...defaultSettings, missing: [signal] }
}

test('TIA and TwinCAT run the same two cycles, one scan at a time', () => {
  assert.match(scl, /^[\x00-\x7f]+$/)
  const a = createSimulation(scl, defaultSettings)
  const b = createSimulation(st, defaultSettings)
  const events: [number, number][] = []
  for (let tick = 0; tick <= 690; tick++) {
    const frame = a.frame
    assert.deepEqual(frame, b.frame)
    assert.equal(frame.tick, tick)
    if (frame.elapsed === 0) events.push([tick, frame.step])
    assert.equal(frame.io.Alarm, false)
    assert.equal(frame.io.Conveyor, frame.step === 10)
    assert.equal(frame.io.Clamp, frame.step >= 20 && frame.step <= 40)
    assert.equal(frame.io.RobotReq, frame.step === 30)
    assert.equal(frame.io.ScanReq, frame.step === 40)
    assert.equal(frame.io.Release, frame.step === 50)
    assert.equal(frame.cycles, Math.floor(tick / 345))
    a.advance()
    b.advance()
  }
  assert.deepEqual(events, [
    [0, 10],
    [70, 20],
    [110, 30],
    [225, 40],
    [270, 50],
    [345, 10],
    [415, 20],
    [455, 30],
    [570, 40],
    [615, 50],
    [690, 10],
  ])
})

test('the sampled feedback has priority at the exact 3000 ms deadline', () => {
  for (const ms of [2980, 2981, 3000, 3001, 3020]) {
    const sim = createSimulation(scl, withDelay('RobotDone', ms))
    const transition = Math.min(Math.ceil(ms / 20), 150)
    advance(sim, 110 + transition - 1)
    assert.equal(sim.frame.step, 30)
    assert.equal(sim.frame.io.Alarm, false)
    const f = sim.advance()
    assert.equal(f.io.Alarm, ms > 3000)
    assert.equal(f.step, ms > 3000 ? 30 : 40)
    assert.equal(f.elapsed, ms > 3000 ? 3000 : 0)
  }
})

test('each absent feedback latches an alarm at its own step and never counts a tray', () => {
  inputs.forEach((key, i) => {
    const sim = createSimulation(st, missing(key))
    const tick = [150, 220, 260, 375, 420][i]
    const f = advance(sim, tick - 1)
    assert.equal(f.io.Alarm, false)
    assert.equal(f.elapsed, 2980)
    const alarm = sim.advance()
    assert.equal(alarm.io.Alarm, true)
    assert.equal(alarm.elapsed, 3000)
    assert.equal(alarm.step, 10 * (i + 1))
    assert.equal(alarm.cycles, 0)
    for (const output of outputs) assert.equal(alarm.io[output], output === 'Alarm')
    const later = advance(sim, 40, { [key]: true })
    assert.equal(later.io.Alarm, true)
    assert.equal(later.step, alarm.step)
    assert.equal(later.cycles, 0)
    assert.equal(alarm.io[key], false)
    assert.equal(later.io[key], true)
  })
})

test('manual overrides affect the next input image only and do not mutate prior traces', () => {
  const sim = createSimulation(st, missing('RobotDone'))
  const awaiting = advance(sim, 135)
  assert.equal(awaiting.step, 30)
  const completed = sim.advance({ RobotDone: true })
  assert.equal(completed.step, 40)
  assert.equal(completed.io.RobotDone, true)
  assert.equal(sim.advance().io.RobotDone, false)
  assert.deepEqual([awaiting.tick, awaiting.step, awaiting.io.RobotDone], [135, 30, false])
  assert.ok(Object.isFrozen(awaiting) && Object.isFrozen(awaiting.io))
  const other = createSimulation(scl, defaultSettings)
  assert.equal(advance(other, 225, { RobotDone: false }).step, 30)
  assert.equal(other.advance().step, 40)
})

test('stale done is ignored until the next low to high transition', () => {
  const sim = createSimulation(scl, defaultSettings)
  assert.equal(advance(sim, 120, { RobotDone: true }).step, 30)
  assert.equal(sim.advance({ RobotDone: false }).step, 30)
  assert.equal(sim.advance({ RobotDone: true }).step, 40)
})

test('immediate loss of clamp or tray during robot motion blocks subsequent requests', () => {
  for (const key of ['PartPresent', 'Clamped']) {
    const sim = createSimulation(st, defaultSettings)
    assert.equal(advance(sim, 110).io.RobotReq, true)
    const f = sim.advance({ [key]: false, RobotDone: true })
    assert.equal(f.step, 30)
    assert.ok(f.io.Alarm && !f.io.RobotReq && !f.io.ScanReq && !f.io.Release)
  }
})

test('the interpreter follows edited logic including actual actuator commands', () => {
  const short = defaultSource('twincat', 2000)
  assert.equal(advance(createSimulation(short, defaultSettings), 210).io.Alarm, true)
  const broken = st.replace('Conveyor := (StepNo = 10)', 'Conveyor := FALSE')
  const f = advance(createSimulation(broken, defaultSettings), 150)
  assert.equal(f.io.PartPresent, false)
  assert.ok(f.io.Alarm)
  const result = runSuite(broken, defaultSettings)
  assert.ok(!result[0].ok && result[0].detail.includes('输出'))
  assert.ok(!runSuite(st, missing('ScanOK'))[0].ok)
  const unplugged = st.replace('IF ElapsedMs >= TimeoutMs THEN', 'IF FALSE THEN')
  assert.ok(!runSuite(unplugged, defaultSettings)[1].ok)
})

test('regression suite identifies the same event ticks on both platforms', () => {
  const report = runSuite(st, defaultSettings)
  assert.deepEqual(report, runSuite(scl, defaultSettings))
  assert.ok(report.every((x) => x.ok))
  assert.deepEqual(
    report.map((x) => x.tick),
    [690, 150, 220, 260, 375, 420, 260, 111, 259, 260, 260],
  )
  const later = runSuite('// TimeoutMs : DINT := 3000;\n' + defaultSource('tia', 4000), defaultSettings)
  assert.deepEqual(
    later.slice(-3).map((x) => x.tick),
    [309, 310, 310],
  )
  assert.ok(later.every((x) => x.ok))
  const early = runSuite(
    st.replace('ElapsedMs >= TimeoutMs', 'ElapsedMs >= TimeoutMs - 20'),
    defaultSettings,
  )
  assert.ok(early[0].ok && !early[1].ok && !early.at(-2)?.ok)
})

test('standalone TwinCAT POU export keeps declaration separate and survives project import', () => {
  const xml = toTcPou(st)
  assert.match(xml, /<POU Name="FB_PackCell" Id="\{[a-f0-9-]{36}\}"/)
  assert.match(xml, /<Declaration><!\[CDATA\[FUNCTION_BLOCK/)
  assert.match(xml, /<ST><!\[CDATA\[IF NOT Alarm THEN/)
  const parsed = inspect('FB_PackCell.TcPOU', Buffer.from(xml))
  assert.equal(parsed.vendor, 'twincat')
  assert.equal(parsed.sources.length, 1)
  assert.deepEqual(runSuite(parsed.sources[0].text, defaultSettings), runSuite(st, defaultSettings))
  assert.throws(() => toTcPou(scl), /TwinCAT/)
})

test('local DINT arithmetic, comparisons, case-insensitive variable names and comments', () => {
  const program = parseST(`FUNCTION_BLOCK Sample
    VAR a, b : DINT := -1; result : BOOL; END_VAR
    (* one scan *)
    A := 6 / 4 + 10 MOD 3 * 2;
    b := -a + 4;
    result := b = 1 AND (NOT FALSE XOR FALSE) AND (a <> b);
    END_FUNCTION_BLOCK`)
  const memory = program.initial.slice()
  program.execute(memory)
  assert.deepEqual(memory, [3, 1, true])
  assert.deepEqual(program.initial, [-1, -1, false])
})

test('read-only inputs, invalid syntax, loops, unsupported interfaces and oversized programs fail explicitly', () => {
  const assignment = (line: string) => st.replace('Started := TRUE;', line)
  for (const [code, message] of [
    [assignment('RobotDone := TRUE;'), /输入只读/],
    [assignment('UnknownTag := TRUE;'), /未声明/],
    [assignment('Started := 1;'), /类型不匹配/],
    [assignment('WHILE TRUE DO END_WHILE;'), /第 \d+ 行/],
    [assignment('Started := RobotDone();'), /第 \d+ 行/],
    [assignment('Started := ' + 'NOT '.repeat(30) + 'TRUE;'), /嵌套/],
    [st.replaceAll('RobotDone', 'Moved'), /接口要求/],
    [st.replace('20:\n', '10:\n'), /标签/],
    [st.replace('END_FUNCTION_BLOCK', ''), /缺少/],
    ['(* unclosed', /注释/],
    ['x '.repeat(4200), /4096/],
    [' '.repeat(49_000), /48,000/],
  ] as const)
    assert.throws(() => createSimulation(code, defaultSettings), message)
  assert.throws(() => createSimulation(scl, withDelay('ScanOK', -1)), /延时/)
  assert.throws(() => defaultSource('tia', 0), /超时/)
})

test('runtime errors halt the instance without replacing its last good frame', () => {
  for (const [expr, message] of [
    ['1 / 0', /除数/],
    ['2147483647 + 1', /溢出/],
  ] as const) {
    const sim = createSimulation(st.replace('ElapsedMs + 20', expr), defaultSettings)
    const first = sim.frame
    assert.throws(() => sim.advance(), message)
    assert.equal(sim.frame, first)
    assert.throws(() => sim.advance(), /复位/)
  }
})
