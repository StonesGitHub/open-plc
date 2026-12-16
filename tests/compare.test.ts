import test from 'node:test'
import assert from 'node:assert/strict'
import { compare } from '../shared/compare.ts'
import { demoSamples } from '../shared/field.ts'
import { createSimulation, defaultSource } from '../shared/engine.ts'
import { freshStation } from '../src/lib.ts'
const s = freshStation()
function capture() {
  const sim = createSimulation(s.source, s.settings)
  const trace = [sim.frame]
  for (let i = 0; i < 400; i++) trace.push(sim.advance())
  return { station: s, frame: sim.frame, trace, overrides: {} }
}
test('同一激励跨平台复验，缩短超时后第 4200 ms 出现首个输出差异', () => {
  const snap = capture()
  const original = compare(snap, { ...s, vendor: 'twincat', source: defaultSource('twincat') })
  assert.equal(original.count, 0)
  assert.equal(original.checks, 401 * 6)
  const changed = compare(snap, { ...s, source: defaultSource('tia', 2000) })
  assert.equal(changed.alarmMs, 4200)
  assert.equal(changed.changes[0].ms, 4200)
  assert.ok(changed.changes.some((v) => v.key === 'Alarm'))
})
test('现场采样零阶保持，只对采集时刻比较，并拒绝质量异常、缺帧或缺测', () => {
  const snap = { ...capture(), field: { samples: demoSamples } }
  const r = compare(snap, s)
  assert.equal(r.interval, 200)
  assert.equal(r.alarmMs, 5200)
  assert.equal(r.changes[0].ms, 5200)
  for (const sample of [{ quality: 'bad' }, { seq: 998 }, { io: {} }]) {
    const samples = demoSamples.map((v, i) => (i === 2 ? { ...v, ...sample } : v))
    assert.throws(() => compare({ ...snap, field: { samples } }, s))
  }
  const missing = capture()
  missing.trace.shift()
  assert.throws(() => compare(missing, s), /初始状态/)
})
