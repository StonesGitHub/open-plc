import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { freshStation } from '../src/lib.ts'
import { validateEvidence } from '../server/evidence.ts'
import { createSimulation } from '../shared/engine.ts'
import { createBlock } from '../shared/block.ts'
import { parseSamples, diagnose } from '../shared/field.ts'
import { inspect } from '../server/importer.ts'
import { verify } from '../shared/recipes.ts'

test('交接快照拒绝缺帧、游标与采样不一致、错误的输入强制和不完整采集记录', () => {
  const station = freshStation()
  const sim = createSimulation(station.source, station.settings)
  const a = sim.frame,
    b = sim.advance(),
    c = sim.advance()
  const s = { station, trace: [a, b, c], frame: b, overrides: {} }
  validateEvidence(s)
  assert.throws(() => validateEvidence({ ...s, trace: [a, c] }))
  assert.throws(() => validateEvidence({ ...s, frame: { ...b, step: 50 } }))
  assert.throws(() => validateEvidence({ ...s, overrides: { Alarm: true } as never }))
  assert.throws(() => validateEvidence({ ...s, field: { samples: [{ quality: 'bad' }] } }))
})
test('仓库内 SCL、TcPOU、手动激励及现场示例可以直接使用', () => {
  for (const name of ['FB_PackCell.scl', 'FB_PackCell.TcPOU']) {
    const project = inspect(name, readFileSync('examples/' + name))
    const suite = verify(project.sources[0].text, freshStation().settings)
    assert.equal(suite.length, 11)
    assert.ok(suite.every((t) => t.ok))
  }
  const lab = createBlock(readFileSync('examples/FB_JobHandshake.st', 'utf8'))
  lab.load(readFileSync('examples/handshake-scans.json', 'utf8'))
  while (!lab.complete) lab.advance()
  assert.equal(lab.failures, 0)
  assert.equal(lab.frame.tick, 5)
  const samples = parseSamples(readFileSync('examples/robot-timeout.json', 'utf8'))
  assert.equal(diagnose(samples).signal, 'RobotDone')
})

import { compareRun, referenceTrace, type SilEvidence } from '../shared/sil.ts'
import { compare } from '../shared/compare.ts'

for (const vendor of ['tia', 'twincat'] as const) {
  test(vendor + ' · 独立 IEC 回执可用默认模板及导入源码核验，拒绝篡改的参考波形或版本', async () => {
    const sil: SilEvidence = JSON.parse(readFileSync('examples/sil-' + vendor + '-matiec.json', 'utf8'))
    const { job, run } = sil
    assert.equal(job.vendor, vendor)
    const station = freshStation(vendor)
    const name = vendor === 'tia' ? 'FB_PackCell.scl' : 'FB_PackCell.TcPOU'
    const project = inspect(name, readFileSync('examples/' + name))
    for (const source of [station.source, project.sources[0].text]) {
      const comparison = await compareRun(job, run, source)
      assert.equal(comparison.differences, 0)
      assert.equal(comparison.checks, 4206)
      assert.equal(comparison.firstExpectedAlarm, 260)
      assert.equal(comparison.firstAlarm, 260)
    }
    const trace = referenceTrace(station.source, run.input)
    const snapshot = { station, trace, frame: trace[260], overrides: {}, sil }
    validateEvidence(snapshot)
    assert.equal(compare(snapshot, station).count, 0)
    const changed = { ...station, source: station.source.replace('3000', '2000') }
    assert.equal(compare(snapshot, changed).changes[0].ms, 4200)
    await assert.rejects(compareRun(job, run, changed.source), /变化/)
    assert.throws(() => validateEvidence({ ...snapshot, station: changed }), /不符/)
    const copy = structuredClone(trace)
    copy[133].io.Alarm = true
    assert.throws(() => validateEvidence({ ...snapshot, trace: copy }), /参考波形/)
    assert.throws(() => validateEvidence({ ...snapshot, field: {} }), /不符/)
  })
}
