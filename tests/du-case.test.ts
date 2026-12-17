import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import {
  audiPhoto,
  caseManifest,
  caseTrace,
  duPhoto,
  firstClampTick,
  scenarios,
  type CaseName,
} from '../shared/du-case.ts'
import { signals } from '../shared/contract.ts'
import { evMedia } from '../shared/ev-media.ts'
import { createSimulation } from '../shared/engine.ts'
import { duSource } from '../shared/du.ts'
import { duSettings } from '../shared/du-profile.ts'

test('DU 影像案例的夹紧反馈取决于行程，压降判定来自 SCL', () => {
  const run = (key: CaseName) =>
    caseTrace(duSource(), { ...duSettings, delays: { ...duSettings.delays, Clamped: 9000 } }, key)
  const normal = run('normal')
  assert.equal(normal[89].positionMm, 58)
  assert.equal(normal[89].io.Clamped, false)
  assert.equal(normal[90].io.RobotReq, true)
  assert.equal(normal[320].io.Release, true)
  assert.equal(normal[380].cycles, 1)
  for (const key of ['jam', 'lost'] as const) {
    const trace = run(key)
    assert.equal(trace.at(-1)?.du?.fault, 22)
    assert.equal(trace.at(-1)?.positionMm, key === 'jam' ? 0 : 60)
    assert.ok(!trace.some((f) => f.io.RobotReq || f.io.Release))
  }
  const fail = run('leak').at(-1)!
  assert.equal(fail.du?.fault, 41)
  assert.equal(fail.tick, 320)
  assert.equal(fail.io.Release, false)
  assert.deepEqual(run('retry'), normal)
})
test('上料时间改变时定位到首次夹紧拍，未夹紧时不伪造起点', () => {
  const run = (PartPresent: number) =>
    caseTrace(
      duSource(),
      {
        ...duSettings,
        delays: { ...duSettings.delays, PartPresent },
      },
      'normal',
      audiPhoto,
    )
  assert.equal(firstClampTick(run(1701)), 86)
  assert.equal(firstClampTick(run(9000)), undefined)
})

test('空夹和强制在位不能让仪表产生测量值或完成信号', () => {
  for (const jammed of [false, true]) {
    const sim = createSimulation(duSource(), duSettings, { ...duPhoto.axis, jammed })
    // In one case force the PLC to stop conveying before a tray arrives.
    // In the other, feed a genuine tray and force the switch on a jammed axis.
    for (let tick = 1; tick <= 240 && !sim.frame.io.Alarm; tick++) {
      const state = sim.advance({
        ...(!jammed && { PartPresent: true }),
        ...(jammed && tick >= 90 && { Clamped: true }),
      })
      if (tick === 120) assert.ok(state.io.RobotReq)
      assert.equal(state.io.RobotDone, false)
      assert.deepEqual(state.du!.torques, [0, 0, 0, 0])
    }
    assert.equal(sim.frame.du!.fault, 32)
    assert.equal(sim.frame.tick, jammed ? 240 : 181)
    assert.equal(sim.frame.positionMm, jammed ? 0 : 60)
  }
})

test('DU-SH 工程包内素材、标注、PLC 与五组逐拍数据一致', () => {
  const files = unzipSync(readFileSync('public/demo/DU-SH.zip'))
  assert.equal(strFromU8(files['PLC/FB_DUSeal.scl']), duSource())
  assert.deepEqual(JSON.parse(strFromU8(files['case.json'])), caseManifest)
  assert.deepEqual(Buffer.from(files['ev-media.md']), readFileSync('docs/ev-media.md'))
  assert.deepEqual(Buffer.from(files['README.txt']), readFileSync('docs/tesla-du.md'))
  for (const { file, source } of evMedia) {
    assert.deepEqual(Buffer.from(files['ev/' + file]), readFileSync('public/demo/ev/' + file))
    assert.equal(new URL(source).protocol, 'https:')
  }
  for (const p of [duPhoto, audiPhoto]) {
    assert.ok(p.outline.every(([x, y]) => x >= 0 && y >= 0 && x < p.pixels[0] && y < p.pixels[1]))
  }
  for (const name of [duPhoto.image, duPhoto.context])
    assert.deepEqual(Buffer.from(files['photos/' + name]), readFileSync('public/demo/du-sh/' + name))
  const rows = strFromU8(files['case-scans.csv']).split('\r\n').slice(1)
  assert.equal(rows.length, 1505)
  let index = 0
  for (const key of Object.keys(scenarios) as CaseName[]) {
    const frames = caseTrace(duSource(), duSettings, key)
    assert.deepEqual(caseTrace(duSource(), duSettings, key, audiPhoto), frames)
    for (const f of frames) {
      const d = f.du!
      assert.equal(
        rows[index++],
        [
          key,
          f.tick,
          f.tick * 20,
          d.serial,
          f.step,
          f.positionMm,
          ...signals.map((k) => +f.io[k]),
          ...d.torques,
          d.decayPa,
          d.limitPa,
          d.fault,
          f.cycles,
        ].join(','),
      )
    }
  }
  assert.equal(index, rows.length)
})
