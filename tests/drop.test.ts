import test from 'node:test'
import assert from 'node:assert/strict'
import { createSimulation, defaultSource, defaultSettings } from '../shared/engine.ts'
test('第二个托盘模拟机器人应答缺失，强制输入只改变本机模拟', () => {
  const src = defaultSource('tia'),
    settings = { ...defaultSettings, dropEvery: { RobotDone: 2 } }
  const a = createSimulation(src, settings),
    b = createSimulation(src, settings)
  for (let i = 0; i < 605; i++) {
    a.advance()
    b.advance(i === 569 ? { RobotDone: true } : {})
  }
  assert.equal(a.frame.cycles, 1)
  assert.equal(a.frame.step, 30)
  assert.equal(a.frame.io.Alarm, true)
  assert.equal(b.frame.io.Alarm, false)
  assert.equal(b.frame.step, 40)
})
