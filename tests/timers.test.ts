import assert from 'node:assert/strict'
import test from 'node:test'
import { blockPeriodMs, createBlock, type BlockRunner } from '../shared/block.ts'
import { createSimulation, defaultSettings, defaultSource } from '../shared/engine.ts'
import { probe } from '../shared/probe.ts'

function output(r: BlockRunner, name: string) {
  const slot = r.variables.find((v) => v.name.toUpperCase() === name.toUpperCase())
  assert.ok(slot, 'Expected observable variable ' + name)
  return r.frame.values[slot.index]
}

function timer(type: string, pt = 'T#60ms') {
  return `FUNCTION_BLOCK FB_Timer
VAR_INPUT Run : BOOL; END_VAR
VAR_OUTPUT Busy : BOOL; Elapsed : TIME; END_VAR
VAR Delay : ${type}; END_VAR
Delay(IN := Run, PT := ${pt});
Busy := Delay.Q;
Elapsed := Delay.ET;
END_FUNCTION_BLOCK`
}

function sequence(source: string, levels: boolean[]) {
  const r = createBlock(source)
  return levels.map((Run) => {
    r.advance({ Run })
    return [output(r, 'Busy'), output(r, 'Elapsed')]
  })
}

test('TON starts at ET=0 and asserts on the first sample at or beyond PT', () => {
  assert.equal(blockPeriodMs, 20)
  for (const ms of [1, 19, 20, 21, 39, 40, 41, 60, 61, 1500]) {
    const r = createBlock(timer('TON', 'T#' + ms + 'ms'))
    const due = Math.ceil(ms / 20)
    for (let offset = 0; offset <= due + 1; offset++) {
      r.advance({ Run: true })
      const expected = [offset >= due, Math.min(ms, offset * 20)]
      assert.deepEqual([output(r, 'Busy'), output(r, 'Elapsed')], expected)
      assert.deepEqual([output(r, 'Delay.Q'), output(r, 'Delay.ET')], expected)
    }
    r.advance({ Run: false })
    assert.deepEqual([output(r, 'Busy'), output(r, 'Elapsed')], [false, 0])
  }
  assert.deepEqual(sequence(timer('TON', 'T#40ms'), [true, true, false, true, true, true]), [
    [false, 0],
    [false, 20],
    [false, 0],
    [false, 0],
    [false, 20],
    [true, 40],
  ])
})

test('TOF delays a falling edge, cancels when high and does not time initial low', () => {
  const trace = sequence(timer('TOF', 'T#25ms'), [
    false,
    true,
    false,
    false,
    true,
    false,
    false,
    false,
    false,
    true,
  ])
  assert.deepEqual(trace, [
    [false, 0],
    [true, 0],
    [true, 0],
    [true, 20],
    [true, 0],
    [true, 0],
    [true, 20],
    [false, 25],
    [false, 25],
    [true, 0],
  ])
})

test('TP ignores input changes within its pulse and requires a new rising edge to rearm', () => {
  const trace = sequence(timer('TP', 'T#45ms'), [
    false,
    true,
    false,
    true,
    true,
    true,
    false,
    true,
    false,
    false,
    false,
  ])
  assert.deepEqual(trace, [
    [false, 0],
    [true, 0],
    [true, 20],
    [true, 40],
    [false, 45],
    [false, 45],
    [false, 0],
    [true, 0],
    [true, 20],
    [true, 40],
    [false, 0],
  ])
})

test('rising and falling edge memory is instance-local and resets with the block', () => {
  const r = createBlock(`FUNCTION_BLOCK FB_Edges
VAR_INPUT Pulse : BOOL; END_VAR
VAR_OUTPUT Rising, Falling : BOOL; END_VAR
VAR Up : R_TRIG; Down : F_TRIG; END_VAR
Up(CLK := Pulse, Q => Rising);
Down(CLK := Pulse);
Falling := Down.Q;
END_FUNCTION_BLOCK`)
  function capture(Pulse: boolean) {
    r.advance({ Pulse })
    assert.equal(output(r, 'Rising'), output(r, 'Up.Q'))
    assert.equal(output(r, 'Falling'), output(r, 'Down.Q'))
    return [output(r, 'Rising'), output(r, 'Falling')]
  }
  // MatIEC F_TRIG starts with M=FALSE, so the first low produces a pulse.
  assert.deepEqual([false, false, true, true, false, true].map(capture), [
    [false, true],
    [false, false],
    [true, false],
    [false, false],
    [false, true],
    [true, false],
  ])
  r.reset()
  assert.deepEqual(capture(true), [true, false])
  r.reset()
  assert.deepEqual(capture(false), [false, true])
})

test('Siemens timer instances and IEC_TIMER methods match IEC timers scan for scan', () => {
  const levels = [false, true, true, true, true, false, false, false, false, true]
  for (const kind of ['TON', 'TOF', 'TP']) {
    const expected = sequence(timer(kind), levels)
    for (const type of [kind + '_TIME', 'IEC_TIMER']) {
      const scl = `FUNCTION_BLOCK "FB_Hold"
VAR_INPUT Run : BOOL; END_VAR
VAR_OUTPUT Busy : BOOL; Elapsed : TIME; END_VAR
VAR Timer : ${type}; END_VAR
BEGIN
#Timer.${kind}(IN := #Run, PT := T#60ms, Q => #Busy, ET => #Elapsed);
END_FUNCTION_BLOCK`
      assert.deepEqual(sequence(scl, levels), expected)
    }
  }
})

test('skipped calls hold the last observation and catch up on the next actual call', () => {
  const r = createBlock(`FUNCTION_BLOCK FB_Conditional
VAR_INPUT Execute : BOOL; END_VAR
VAR_OUTPUT Busy : BOOL; Elapsed : TIME; END_VAR
VAR Delay : TON; END_VAR
IF Execute THEN
  Delay(IN := TRUE, PT := T#80ms);
  Delay(IN := TRUE, PT := T#80ms);
END_IF;
Busy := Delay.Q;
Elapsed := Delay.ET;
END_FUNCTION_BLOCK`)
  const rows = [false, true, true, false, false, false, true].map((Execute) => {
    r.advance({ Execute })
    return [output(r, 'Busy'), output(r, 'Elapsed')]
  })
  assert.deepEqual(rows, [
    [false, 0],
    [false, 0],
    [false, 20],
    [false, 20],
    [false, 20],
    [false, 20],
    [true, 80],
  ])
})

test('two delayed feedback inputs retain independent state across scans and block copies', () => {
  const code = `FUNCTION_BLOCK FB_Independent
VAR_INPUT A, B : BOOL; END_VAR
VAR First : TON; Second : TON; END_VAR
First(IN := A, PT := T#40ms);
Second(IN := B, PT := T#20ms);
END_FUNCTION_BLOCK`
  const first = createBlock(code),
    second = createBlock(code)
  first.advance({ A: true })
  first.advance({ B: true })
  second.advance({ B: true })
  assert.equal(output(first, 'First.ET'), 20)
  assert.equal(output(first, 'Second.ET'), 0)
  first.advance()
  assert.equal(output(first, 'First.Q'), true)
  assert.equal(output(first, 'Second.Q'), true)
  assert.equal(output(second, 'First.ET'), 0)
  assert.equal(output(second, 'Second.Q'), false)
  first.reset()
  first.advance({ A: true, B: true })
  assert.equal(output(first, 'First.Q'), false)
  assert.equal(output(first, 'Second.Q'), false)
})

test('TIME literals, conversions, arithmetic and comparisons retain exact integer milliseconds', () => {
  const r = createBlock(`FUNCTION_BLOCK FB_Duration
VAR_INPUT Offset : DINT; END_VAR
VAR_OUTPUT Duration : TIME; Ms : DINT; Valid : BOOL; END_VAR
VAR Base : TIME := TIME#1s500ms; Ceiling : TIME := T#2147483647ms; END_VAR
Duration := Base + DINT_TO_TIME(Offset) - T#20ms;
Ms := TIME_TO_DINT(Duration);
Valid := (Duration >= T#1s500ms) AND (Duration < Ceiling) AND (Base = T#1500ms);
END_FUNCTION_BLOCK`)
  assert.equal(output(r, 'Base'), 1500)
  assert.equal(output(r, 'Ceiling'), 2147483647)
  for (const offset of [0, 19, 20, 21, 1000]) {
    r.advance({ Offset: offset })
    assert.equal(output(r, 'Duration'), 1480 + offset)
    assert.equal(output(r, 'Ms'), 1480 + offset)
    assert.equal(output(r, 'Valid'), offset >= 20)
  }
})

test('compound TIME literals cover zero through the last representable millisecond', () => {
  const r = createBlock(`FUNCTION_BLOCK FB_Range
VAR Zero : TIME := t#0ms; Maximum : TIME := time#24d_20h_31m_23s_647ms; END_VAR
VAR_OUTPUT Delta : DINT; END_VAR
Delta := TIME_TO_DINT(Maximum - Zero);
END_FUNCTION_BLOCK`)
  r.advance()
  assert.equal(output(r, 'Zero'), 0)
  assert.equal(output(r, 'Maximum'), 2147483647)
  assert.equal(output(r, 'Delta'), 2147483647)
})

test('the station runs its own timer, and unsupported vendor instrumentation is explicit', async () => {
  const code = defaultSource('twincat')
    .replace('Started : BOOL;', 'Started : BOOL; StartWatch : TON;')
    .replace(
      'END_FUNCTION_BLOCK',
      `StartWatch(IN := Conveyor, PT := T#80ms);
IF StartWatch.Q THEN Alarm := TRUE; END_IF;
END_FUNCTION_BLOCK`,
    )
  const sim = createSimulation(code, defaultSettings)
  for (let i = 0; i < 4; i++) {
    assert.equal(sim.frame.tick, i)
    assert.equal(sim.frame.io.Alarm, false)
    sim.advance()
  }
  assert.equal(sim.frame.io.Alarm, true)
  await assert.rejects(probe('twincat', code), /定时器|TIME/)
})

const dynamic = `FUNCTION_BLOCK FB_Dynamic
VAR_INPUT Run : BOOL; Preset : TIME := T#60ms; END_VAR
VAR_OUTPUT Busy : BOOL; Elapsed : TIME; END_VAR
VAR Delay : TON; END_VAR
Delay(IN := Run, PT := Preset, Q => Busy, ET => Elapsed);
END_FUNCTION_BLOCK`

test('changing PT while timing stops the scan without committing partial state', () => {
  const r = createBlock(dynamic)
  r.advance({ Run: true })
  const before = r.advance({ Preset: 60 })
  assert.equal(output(r, 'Elapsed'), 20)
  assert.throws(() => r.advance({ Preset: 40 }), /PT/)
  assert.equal(r.frame, before)
  assert.equal(r.trace.length, 3)
  assert.throws(() => r.advance(), /复位/)
  r.reset()
  r.advance({ Run: true, Preset: 40 })
  assert.equal(output(r, 'Elapsed'), 0)
  r.advance()
  r.advance()
  assert.equal(output(r, 'Busy'), true)
  assert.equal(output(r, 'Elapsed'), 40)
  r.reset()
  assert.throws(() => r.advance({ Run: true, Preset: 0 }))
  assert.equal(r.frame.tick, 0)
})

test('off-delay and pulse timers reject a PT edit during their active interval', () => {
  for (const kind of ['TOF', 'TP']) {
    const r = createBlock(dynamic.replace('Delay : TON;', 'Delay : ' + kind + ';'))
    r.advance({ Run: true })
    const before = r.advance({ Run: false })
    assert.equal(output(r, 'Busy'), true)
    assert.throws(() => r.advance({ Preset: 100 }), /PT/)
    assert.equal(r.frame, before)
  }
})

test('timer observations round-trip as replay evidence with no hidden state leaking between runs', () => {
  const r = createBlock(dynamic)
  for (const Run of [true, true, true, true, false, true]) r.advance({ Run })
  const saved = r.exportTrace()
  assert.equal(saved.scans[1].inputs.Preset, 60)
  assert.equal(saved.scans[1].actual['Delay.ET'], 20)
  assert.equal(saved.scans[3].actual['Delay.Q'], true)
  const expected = r.trace.map((f) => f.values)
  r.load(JSON.stringify(saved))
  for (let cycle = 0; cycle < 2; cycle++) {
    if (cycle) r.reset()
    while (!r.complete) r.advance()
    assert.equal(r.failures, 0)
    assert.equal(r.checks, 24)
    assert.deepEqual(
      r.trace.map((f) => f.values),
      expected,
    )
  }
  r.load(JSON.stringify([{ inputs: { Run: true }, expect: { 'Delay.ET': 20 } }]))
  assert.match(r.advance().mismatch!, /Delay\.ET/)
})

test('a TIME pin accepts only nonnegative integer milliseconds and timer fields cannot be forced', () => {
  const r = createBlock(dynamic)
  for (const bad of [-1, 2147483648, 0.5, true, 'T#20ms', null]) {
    assert.throws(() => r.load(JSON.stringify([{ inputs: { Preset: bad } }])))
    assert.throws(() => r.load(JSON.stringify([{ inputs: {}, expect: { Elapsed: bad } }])))
  }
  for (const bad of [-1, 2147483648, Number.NaN, 0.5, true]) {
    assert.throws(() => r.advance({ Preset: bad }))
  }
  assert.throws(() => r.advance({ 'Delay.ET': 40 }))
  assert.throws(() => r.advance({ 'Delay.Q': false }))
  assert.equal(r.frame.tick, 0)
  r.advance({ Preset: 2147483647, Run: true })
  assert.equal(output(r, 'Preset'), 2147483647)
})

test('invalid timer declarations, calls, output bindings and assignments are rejected', () => {
  const call = 'Delay(IN := Run, PT := Preset, Q => Busy, ET => Elapsed);'
  const badCalls = [
    'Delay(IN := Run);',
    'Delay(PT := Preset);',
    'Delay(IN := Run, PT := 60);',
    'Delay(IN := 1, PT := Preset);',
    'Delay(IN := Run, IN := Run, PT := Preset);',
    'Delay(IN := Run, PT := Preset, CLK := Run);',
    'Delay(IN := Run, PT := Preset, Q => Run);',
    'Delay(IN := Run, PT := Preset, Q => Elapsed);',
    'Delay(IN := Run, PT := Preset, ET => Busy);',
    'Delay(IN := Run, PT := Preset, Q := Busy);',
    'Delay.Q := TRUE;',
    'Delay.ET := T#20ms;',
    'Busy := Delay.Unknown;',
    'Delay := TRUE;',
  ]
  for (const bad of badCalls) assert.throws(() => createBlock(dynamic.replace(call, bad)), bad)
  for (const bad of [
    dynamic.replace('VAR Delay : TON;', 'VAR_INPUT Delay : TON;'),
    dynamic.replace('VAR Delay : TON;', 'VAR_OUTPUT Delay : TON;'),
    dynamic.replace('Delay : TON;', 'Delay : IEC_TIMER;'),
    dynamic
      .replace('Delay : TON;', 'Delay : IEC_TIMER;')
      .replace(call, 'Delay.TON(IN:=Run,PT:=Preset);' + call),
    dynamic.replace('Delay : TON;', 'Delay : R_TRIG;').replace(call, 'Delay(CLK := Preset);'),
    dynamic.replace('Delay : TON;', 'Delay : R_TRIG;').replace(call, 'Elapsed := Delay.ET;'),
    dynamic
      .replace('Delay : TON;', 'Delay : TON_TIME;')
      .replace(call, 'Delay.TOF(IN := Run, PT := Preset);'),
  ])
    assert.throws(() => createBlock(bad))
})

test('out-of-range TIME expressions, malformed literals and implicit mixed arithmetic fail closed', () => {
  for (const expression of [
    'T#2147483648ms',
    'T#-1s',
    'TIME#1unknown',
    'T#20',
    'T#1msz',
    'T#24d20h31m23s648ms',
    'T#10ms1s',
    'TIME#1m1m',
    'T#10ms_',
    'T#2147483647ms + T#1ms',
    'T#1ms - T#2ms',
    'DINT_TO_TIME(-1)',
    'DINT_TO_TIME(TRUE)',
    'TIME_TO_DINT(40)',
    'T#1s + 20',
    'T#1s + FALSE',
    'T#1s * T#1s',
  ]) {
    const block = `FUNCTION_BLOCK FB_Invalid VAR Duration : TIME; END_VAR Duration := ${expression}; END_FUNCTION_BLOCK`
    assert.throws(() => createBlock(block).advance(), expression)
  }
})
