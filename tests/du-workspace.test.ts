import assert from 'node:assert/strict'
import test from 'node:test'
import { duNames, duSettings } from '../shared/du-profile.ts'
import { duSource } from '../shared/du.ts'
import { createSimulation } from '../shared/engine.ts'
import { validateStation, type Station } from '../shared/workspace.ts'
import { freshStation, parseStation } from '../src/lib.ts'

const station: Station = {
  ...freshStation(),
  name: 'OP40',
  line: 'DU-01',
  factory: '电驱工厂',
  settings: duSettings,
  names: duNames,
  source: duSource(),
}

test('DU 工位导入与虚拟仪表采用相同的整数边界，普通工位仍可独立打开', () => {
  const max = 2147483647
  for (const [key, low, high] of [
    ['ngEvery', 0, 10000],
    ['firstSerial', 1, max],
    ['passPa', 0, max],
    ['rejectPa', 0, max],
  ] as const) {
    for (const value of [
      low,
      high,
      low - 1,
      high + 1,
      2.5,
      NaN,
      Infinity,
      '',
      '5',
      false,
      undefined,
      null,
    ]) {
      const settings = { ...duSettings, du: { ...duSettings.du, [key]: value } }
      const config = { ...station, settings }
      const check = () => validateStation(config)
      const simulate = () => createSimulation(config.source, settings)
      const id = key + ' = ' + value
      if (value === low || value === high) {
        assert.doesNotThrow(check, id)
        assert.doesNotThrow(simulate, id)
      } else {
        assert.throws(check, /DU/, id)
        assert.throws(simulate, /DU/, id)
      }
    }
  }
  for (const du of [null, false, 1, [], {}]) {
    assert.throws(
      () => parseStation(JSON.parse(JSON.stringify({ ...station, settings: { ...duSettings, du } }))),
      /DU/,
    )
  }
  assert.equal(parseStation(freshStation()).settings.du, undefined)
})

test('DU 模型往返保留复测序列和模拟压降，合格判定仍由 PLC 的 LimitPa 决定', () => {
  const du = { firstSerial: 2402, passPa: 58, rejectPa: 30, ngEvery: 1 }
  const copy = parseStation(JSON.parse(JSON.stringify({ ...station, settings: { ...duSettings, du } })))
  assert.notEqual(copy.id, station.id)
  assert.deepEqual(copy.settings.du, du)
  assert.deepEqual(copy.names, duNames)
  for (const ngEvery of [1, 0]) {
    const sim = createSimulation(copy.source, { ...copy.settings, du: { ...du, ngEvery } })
    while (sim.frame.tick < 320) sim.advance()
    const d = sim.frame.du!
    assert.equal(d.serial, 2402)
    assert.equal(d.limitPa, 30)
    assert.equal(d.decayPa, ngEvery ? 30 : 58)
    assert.equal(d.fault, ngEvery ? 0 : 41)
    assert.equal(sim.frame.io.Release, !!ngEvery)
  }
})
