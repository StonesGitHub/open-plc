import { validateRecord } from '../shared/job-engine.ts'
import { createHash } from 'node:crypto'
import { referenceTrace, validateRun, silContent } from '../shared/sil.ts'
import { inputs, signals, type Frame, type Overrides } from '../shared/contract.ts'
import { recordedInputs, sameDuFrame, validateDuTrace } from '../shared/compare.ts'
import { createSimulation } from '../shared/engine.ts'
import { parseSamples } from '../shared/field.ts'
import { validateStation, type Snapshot } from '../shared/workspace.ts'
function validForces(obj: Overrides) {
  return (
    !!obj &&
    !Array.isArray(obj) &&
    typeof obj === 'object' &&
    Object.keys(obj).every((key) => inputs.some((k) => k === key && typeof obj[k] === 'boolean'))
  )
}
function frameOK(f: Frame) {
  return (
    f &&
    [f.tick, f.step, f.elapsed, f.cycles].every(Number.isSafeInteger) &&
    f.tick >= 0 &&
    signals.every((k) => typeof f.io?.[k] === 'boolean') &&
    (!f.forced || validForces(f.forced))
  )
}
export function validateEvidence(s: Snapshot) {
  validateStation(s.station)
  const { project, path } = s.station
  if (path !== undefined && typeof path !== 'string') throw Error('工程路径无效')
  if (
    project &&
    (!/^[a-f0-9]{64}$/.test(project.id) ||
      typeof project.filename !== 'string' ||
      project.vendor !== s.station.vendor)
  )
    throw Error('工程标识无效')
  if (s.job !== undefined) {
    validateRecord(s.job)
    if (
      (s.job.site !== undefined &&
        (s.job.site.name !== s.station.name ||
          s.job.site.line !== s.station.line ||
          s.job.site.factory !== s.station.factory)) ||
      !s.station.jobConfig ||
      (Object.keys(s.job.config) as (keyof typeof s.job.config)[]).some(
        (k) => s.job!.config[k] !== s.station.jobConfig![k],
      ) ||
      s.job.source !== s.station.source ||
      s.job.vendor !== s.station.vendor ||
      !Array.isArray(s.trace) ||
      s.trace.length ||
      s.sil !== undefined ||
      s.field !== undefined ||
      s.suite !== undefined ||
      !frameOK(s.frame) ||
      s.station.settings.du !== undefined ||
      s.frame.du !== undefined ||
      s.frame.tick !== 0 ||
      !validForces(s.overrides) ||
      Object.keys(s.overrides).length
    )
      throw Error('设备联调证据不匹配')
    return
  }
  if (
    !validForces(s.overrides) ||
    !Array.isArray(s.trace) ||
    !s.trace.length ||
    s.trace.length > 6001 ||
    !s.trace.every((f, i) => frameOK(f) && f.tick === s.trace[0].tick + i) ||
    !frameOK(s.frame)
  )
    throw Error('仿真记录必须包含至多 6001 个连续有效帧')
  validateDuTrace(s)
  const f = s.trace[s.frame.tick - s.trace[0].tick]
  if (
    !f ||
    f.step !== s.frame.step ||
    f.elapsed !== s.frame.elapsed ||
    f.cycles !== s.frame.cycles ||
    signals.some((k) => f.io[k] !== s.frame.io[k])
  )
    throw Error('游标与证据不匹配')
  // A rolling window may begin after reset. Keep those frames for inspection,
  // but only replay a full cold start, where the PLC's initial memory is known.
  if (s.station.settings.du && s.trace[0].tick === 0) {
    const sim = createSimulation(s.station.source, s.station.settings)
    for (const sample of s.trace) {
      const actual = sample.tick === 0 ? sim.frame : sim.advance(recordedInputs(sample.io), sample.du)
      if (!sameDuFrame(actual, sample))
        throw Error('DU 第 ' + sample.tick + ' 拍输出、限值或故障与程序复算结果不符')
    }
  }
  if (
    s.suite !== undefined &&
    (!Array.isArray(s.suite) ||
      !s.suite.every(
        (r) =>
          typeof r.name === 'string' &&
          typeof r.detail === 'string' &&
          typeof r.ok === 'boolean' &&
          Number.isSafeInteger(r.tick),
      ))
  )
    throw Error('测试报告无效')
  if (s.sil !== undefined) {
    const { job, run } = s.sil
    validateRun(job, run)
    const digest = createHash('sha256')
      .update(silContent(s.station.vendor, s.station.source))
      .digest('hex')
    if (
      s.field !== undefined ||
      job.vendor !== s.station.vendor ||
      digest !== job.digest ||
      s.trace.length !== run.input.length
    )
      throw Error('联调记录与工位不符')
    const reference = referenceTrace(s.station.source, run.input)
    if (
      reference.some(
        (f, i) =>
          s.trace[i].tick !== i ||
          s.trace[i].step !== f.step ||
          s.trace[i].cycles !== f.cycles ||
          s.trace[i].elapsed !== f.elapsed ||
          signals.some((k) => s.trace[i].io[k] !== f.io[k]),
      )
    )
      throw Error('联调参考波形与源码不符')
  }
  if (s.field !== undefined) parseSamples((s.field as { samples: unknown }).samples)
}
