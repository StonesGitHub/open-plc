import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { duSource, duPins } from '../shared/du.ts'
import { duSettings, duNames } from '../shared/du-profile.ts'
import { validateStation, type Station } from '../shared/workspace.ts'
import { signals } from '../shared/contract.ts'
import { createSimulation } from '../shared/engine.ts'

test('DU-01 工程的源码、点表和两轮逐拍记录与本地执行器一致', () => {
  const zip = unzipSync(readFileSync(new URL('../public/demo/DU-01.zip', import.meta.url)))
  const s = JSON.parse(strFromU8(zip['OP40.json'])) as Station
  validateStation(s)
  assert.equal(s.source, duSource())
  assert.equal(strFromU8(zip['PLC/FB_DUSeal.scl']), s.source)
  assert.deepEqual(s.names, duNames)
  assert.deepEqual(s.settings, duSettings)
  const points = strFromU8(zip['IO.csv'])
  for (const k of signals) assert.ok(points.includes(',' + duPins[k] + ',' + s.addresses[k] + ','))
  const rows = strFromU8(zip['scans.csv']).split('\r\n').slice(1)
  assert.equal(rows.length, 701 + 381)
  let i = 0
  for (const retry of [false, true]) {
    const sim = createSimulation(
      s.source,
      retry ? { ...duSettings, du: { ...duSettings.du, ngEvery: 0, firstSerial: 2402 } } : s.settings,
    )
    for (let tick = 0; tick <= (retry ? 380 : 700); tick++) {
      const frame = tick ? sim.advance() : sim.frame
      const d = frame.du!
      assert.equal(
        rows[i++],
        [
          retry ? '复测' : '首测',
          tick * 20,
          'DU-' + d.serial,
          frame.step,
          ...signals.map((k) => +frame.io[k]),
          ...d.torques,
          d.decayPa,
          d.limitPa,
          d.fault,
        ].join(','),
      )
    }
  }
  const events = strFromU8(zip['events.csv'])
  assert.match(events, /首测,14000,DU-2402,40,TestDone,1/)
  assert.match(events, /复测,6400,DU-2402,50,Release,1/)
})
