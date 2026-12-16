import { unpack, validateRun } from './sil.ts'
import {
  inputs,
  outputs,
  signals,
  type DuFrame,
  type Frame,
  type Input,
  type Signal,
} from './contract.ts'
import { dint } from './job-contract.ts'
import { type Snapshot, type Station } from './workspace.ts'
import { parseSamples } from './field.ts'
import { createSimulation } from './engine.ts'

type Observation = { ms: number; io: Partial<Record<Signal, boolean>>; du?: DuFrame }
type Change =
  | { ms: number; key: Signal; recorded: boolean; actual: boolean }
  | { ms: number; key: 'FaultCode'; recorded: number; actual: number }
export interface Comparison {
  observed: number
  checks: number
  count: number
  changes: Change[]
  alarmMs?: number
  last: Frame
  interval: number
}

function duFrameOK(f: Frame) {
  const d = f?.du
  return (
    !!d &&
    !Array.isArray(d) &&
    dint(d.serial) &&
    d.serial > 0 &&
    dint(d.limitPa) &&
    d.limitPa > 0 &&
    dint(d.fault) &&
    d.fault >= 0 &&
    dint(d.decayPa) &&
    Array.isArray(d.torques) &&
    d.torques.length === 4 &&
    [0, 1, 2, 3].every((i) => dint(d.torques[i])) &&
    [f.tick, f.cycles, f.step, f.elapsed].every(Number.isSafeInteger) &&
    f.tick >= 0 &&
    f.cycles >= 0 &&
    f.elapsed >= 0 &&
    signals.every((k) => typeof f.io?.[k] === 'boolean') &&
    (f.forced === undefined ||
      (!!f.forced &&
        typeof f.forced === 'object' &&
        !Array.isArray(f.forced) &&
        Object.keys(f.forced).every((key) => inputs.some((k) => k === key && f.forced![k] === f.io[k]))))
  )
}

// A cursor may point to any individual scan. The force controls in the UI
// can have pending edits, so only compare forces applied during that scan.
export function sameDuFrame(a: Frame, b: Frame) {
  return (
    a.tick === b.tick &&
    a.step === b.step &&
    a.cycles === b.cycles &&
    a.elapsed === b.elapsed &&
    signals.every((k) => a.io[k] === b.io[k]) &&
    a.du!.serial === b.du!.serial &&
    a.du!.decayPa === b.du!.decayPa &&
    a.du!.limitPa === b.du!.limitPa &&
    a.du!.fault === b.du!.fault &&
    a.du!.torques.every((v, i) => v === b.du!.torques[i])
  )
}

export function validateDuTrace({ station, trace, frame, sil, job }: Snapshot) {
  const profile = station.settings.du
  if (profile === undefined) {
    if (frame?.du !== undefined || trace.some((f) => f?.du !== undefined))
      throw Error('普通工位不能混入 DU 测量记录')
    return
  }
  if (!profile || job !== undefined || sil !== undefined) throw Error('DU 工位不能混用其他联调记录')
  if (!trace.length || trace.length > 6001 || !duFrameOK(frame))
    throw Error('DU 记录或游标缺少完整的测量值')
  for (const [i, f] of trace.entries()) {
    if (!duFrameOK(f) || f.tick !== trace[0].tick + i)
      throw Error('第 ' + (i + 1) + ' 帧 DU 数据不连续或不完整')
    // The scan that increments CycleCount still belongs to the exiting part.
    if ((i || f.tick === 0) && f.du!.serial !== profile.firstSerial + (i ? trace[i - 1].cycles : 0))
      throw Error('第 ' + (i + 1) + ' 帧 DU 工件序列号与循环计数不符')
    if (f.tick === 0 && (f.du!.decayPa !== 0 || f.du!.torques.some((v) => v !== 0)))
      throw Error('DU 冷启动记录应从压降和四轴扭矩均为零开始')
  }
  const selected = trace[frame.tick - trace[0].tick]
  if (
    !selected ||
    !sameDuFrame(selected, frame) ||
    inputs.some((k) => selected.forced?.[k] !== frame.forced?.[k])
  )
    throw Error('DU 游标与轨迹不匹配')
}

export function recordedInputs(io: Observation['io']) {
  return Object.fromEntries(inputs.map((k) => [k, io[k]])) as Record<Input, boolean>
}

// Replaying an observation is an open-loop test. Never feed the candidate's
// outputs back into the recorded inputs, or pretend unsampled outputs are known.
function observations(snapshot: Snapshot): Observation[] {
  if (snapshot.sil) {
    const { job, run } = snapshot.sil
    validateRun(job, run)
    return run.input.map((v, i) => ({ ms: i * 20, io: unpack(v, run.output[i]) }))
  }
  if (snapshot.field) {
    const samples = parseSamples((snapshot.field as { samples?: unknown }).samples)
    return samples.map((s, i) => {
      if (s.quality !== 'good') throw Error('第 ' + (i + 1) + ' 次采样质量异常，不能作为激励')
      if (
        i &&
        (samples[i - 1].seq + 1 !== s.seq || s.ts <= samples[i - 1].ts || s.ts - samples[i - 1].ts > 500)
      )
        throw Error('采样时钟或序号不连续，不能作为激励')
      return { ms: s.ts - samples[0].ts, io: s.io }
    })
  }
  if (!snapshot.trace.length || snapshot.trace[0].tick !== 0)
    throw Error('记录缺少初始状态，请从复位开始录制不超过 120 秒的仿真')
  return snapshot.trace.map((f) => ({ ms: f.tick * 20, io: f.io, du: f.du }))
}

export function compare(snapshot: Snapshot, station: Station): Comparison {
  validateDuTrace(snapshot)
  const du = station.settings.du
  if (!!du !== !!snapshot.station.settings.du) throw Error('DU 与普通工位的采样不能交叉复测')
  if (du && snapshot.field !== undefined) throw Error('现场离散采样缺少 DU 压降及四轴扭矩，无法复测')
  const events = observations(snapshot)
  // The captured serial also identifies scan zero, before the first advance.
  const settings = du
    ? { ...station.settings, du: { ...du, firstSerial: events[0].du!.serial } }
    : station.settings
  const sim = createSimulation(station.source, settings)
  const result: Comparison = {
    observed: events.length,
    checks: 0,
    count: 0,
    changes: [],
    last: sim.frame,
    interval: 0,
  }
  let previous = events[0]
  const keys = new Set<Change['key']>()
  function check(change: Change) {
    result.checks++
    if (change.recorded !== change.actual) {
      result.count++
      if (!keys.has(change.key)) result.changes.push(change)
      keys.add(change.key)
    } else keys.delete(change.key)
  }
  for (const e of events) {
    if (inputs.some((k) => typeof e.io[k] !== 'boolean'))
      throw Error('采样缺少五个输入中的至少一个，不能用 0 补齐')
    if (e.ms === 0 && inputs.some((k) => e.io[k])) throw Error('需要首帧所有输入为 0 的冷启动记录')
    if (e.ms % 20 || e.ms > 120000) throw Error('仅支持与 20 ms 扫描对齐且不超过 120 秒的时间窗')
    result.interval = Math.max(result.interval, e.ms - previous.ms)
    while (result.last.tick * 20 < e.ms) {
      const sample = (result.last.tick + 1) * 20 === e.ms ? e : previous
      result.last = sim.advance(recordedInputs(sample.io), sample.du)
      if (result.last.io.Alarm) result.alarmMs ??= result.last.tick * 20
    }
    for (const key of outputs) {
      const recorded = e.io[key],
        actual = result.last.io[key]
      if (recorded === undefined) continue
      check({ ms: e.ms, key, recorded, actual })
    }
    if (e.du) check({ ms: e.ms, key: 'FaultCode', recorded: e.du.fault, actual: result.last.du!.fault })
    previous = e
  }
  if (!result.checks) throw Error('记录无可比较的输出')
  return result
}
