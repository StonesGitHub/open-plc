import {
  inputs,
  outputs,
  signals,
  type Vendor,
  type Settings,
  type Frame,
  type Signal,
} from './contract.ts'
import { createSimulation, plant, defaultSettings } from './engine.ts'

export const silVersion = 'openplc-sil/1'
export const silLimit = 6001
export type Plan =
  { kind: 'plant'; settings: Settings; scans: number } | { kind: 'replay'; stimulus: number[] }
export type SilJob = {
  version: typeof silVersion
  vendor: Vendor
  digest: string
  id: string
  plan: Plan
}
export type SilRun = {
  version: typeof silVersion
  vendor: Vendor
  digest: string
  id: string
  identity: string
  input: number[]
  output: number[]
}
export type SilEvidence = { job: SilJob; run: SilRun }
export type SilDiff = { tick: number; key: (typeof outputs)[number]; expected: boolean; actual: boolean }
export type SilComparison = {
  scans: number
  checks: number
  differentScans: number
  differences: number
  firstDifferences: SilDiff[]
  expected: number[]
  firstAlarm?: number
  firstExpectedAlarm?: number
}
export const runtimes = { tia: 'S7-PLCSIM Advanced', twincat: 'TwinCAT Usermode' }
const isMask = (v: number, max: number) => Number.isInteger(v) && v >= 0 && v <= max
export const scanCount = (p: Plan) => (p.kind === 'plant' ? p.scans : p.stimulus.length)

// Version the instrumented code generator together with the source. The
// fingerprint is for binding a run to a reviewed test build, not attestation.
export function silContent(vendor: Vendor, source: string) {
  const normalized = source.replace(/\r\n?/g, '\n').trim()
  return JSON.stringify([silVersion, vendor, normalized])
}
export async function silDigest(vendor: Vendor, source: string) {
  const data = new TextEncoder().encode(silContent(vendor, source))
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
}
export function validateJob(job: SilJob) {
  if (
    !job ||
    job.version !== silVersion ||
    !['tia', 'twincat'].includes(job.vendor) ||
    typeof job.id !== 'string' ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.id) ||
    typeof job.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(job.digest)
  )
    throw Error('仿真任务标识或版本无效')
  const p = job.plan
  if (
    Object.keys(job).some((k) => !['version', 'id', 'vendor', 'digest', 'plan'].includes(k)) ||
    (p &&
      Object.keys(p).some(
        (k) => !(p.kind === 'plant' ? ['kind', 'settings', 'scans'] : ['kind', 'stimulus']).includes(k),
      ))
  )
    throw Error('联调任务包含多余参数')
  if (p?.kind === 'plant') {
    const { settings: s } = p
    if (
      !s ||
      Object.keys(s).some((k) => !['missing', 'delays', 'dropEvery'].includes(k)) ||
      [s.delays, s.dropEvery ?? {}].some(
        (v) =>
          !v ||
          typeof v !== 'object' ||
          Array.isArray(v) ||
          Object.keys(v).some((k) => !inputs.some((i) => i === k)),
      ) ||
      !Array.isArray(s.missing) ||
      !Array.from(s.missing).every((k) => inputs.includes(k)) ||
      !inputs.every((k) => isMask(s.delays?.[k], 120000) && isMask(s.dropEvery?.[k] ?? 0, 10000))
    )
      throw Error('设备延时或故障配置无效')
  } else if (
    p?.kind !== 'replay' ||
    !Array.isArray(p.stimulus) ||
    p.stimulus[0] !== 0 ||
    p.stimulus.length > silLimit ||
    !Array.from(p.stimulus).every((v) => isMask(v, 31))
  )
    throw Error('输入记录必须由全零起始帧及有效输入位组成')
  if (!isMask(scanCount(p), silLimit) || scanCount(p) < 2) throw Error('联调需要 2 至 6001 帧')
}

export function pack(keys: readonly Signal[], io: Partial<Frame['io']>) {
  return keys.reduce((mask, k, i) => mask | (io[k] ? 1 << i : 0), 0)
}
export function unpack(input: number, output: number): Frame['io'] {
  return Object.fromEntries(
    signals.map((k, i) => [k, i < 5 ? !!(input & (1 << i)) : !!(output & (1 << (i - 5)))]),
  ) as Frame['io']
}
export function fromRecording(trace: Frame[]): Plan {
  if (
    !Array.isArray(trace) ||
    trace.length < 2 ||
    trace.length > silLimit ||
    Array.from(trace).some((f, i) => f?.tick !== i || inputs.some((k) => typeof f.io?.[k] !== 'boolean'))
  )
    throw Error('需要从复位开始、无缺帧的记录，请重新录制不超过 120 秒的操作')
  return { kind: 'replay', stimulus: trace.map((f) => pack(inputs, f.io)) }
}

// Drive the plant with the vendor output from the last acknowledged cycle.
// A mismatch must not switch the feedback path back to the local interpreter.
function stimulus(plan: Plan) {
  const feedback = plan.kind === 'plant' ? plant(plan.settings) : undefined
  let cycle = 1
  return (i: number, input: number, output: number) => {
    if (plan.kind === 'replay') return plan.stimulus[i]
    if (i === 0) return 0
    const io = unpack(input, output)
    const next = feedback!(io, {}, cycle)
    if (io.Release && next.ExitClear) cycle++
    return pack(inputs, next)
  }
}
export async function runScans(
  job: SilJob,
  identity: string,
  exchange: (value: number, index: number) => Promise<number>,
): Promise<SilRun> {
  validateJob(job)
  const { id, version, vendor, digest, plan } = job
  const next = stimulus(plan),
    input: number[] = [],
    output: number[] = []
  for (let i = 0; i < scanCount(plan); i++) {
    const value = next(i, input[i - 1], output[i - 1])
    const result = await exchange(value, i)
    if (!isMask(result, 63)) throw Error('虚拟 PLC 输出位无效 · 第 ' + i + ' 拍')
    input.push(value)
    output.push(result)
  }
  return { id, version, vendor, digest, identity, input, output }
}
export function validateRun(job: SilJob, run: SilRun) {
  validateJob(job)
  if (
    !run ||
    run.id !== job.id ||
    run.vendor !== job.vendor ||
    run.digest !== job.digest ||
    run.version !== job.version ||
    !Array.isArray(run.input) ||
    !Array.isArray(run.output) ||
    typeof run.identity !== 'string' ||
    !run.identity.trim() ||
    run.identity.length > 256
  )
    throw Error('联调回执的任务、源码或运行时标识不匹配')
  if (run.input.length !== scanCount(job.plan) || run.output.length !== run.input.length)
    throw Error('联调回执不完整，不能据此判断一致性')
  const next = stimulus(job.plan)
  for (let i = 0; i < run.input.length; i++) {
    if (!isMask(run.output[i], 63) || run.input[i] !== next(i, run.input[i - 1], run.output[i - 1]))
      throw Error('第 ' + i + ' 拍输入与测试条件不符或输出越界')
  }
}
export async function previewScans(job: SilJob, source: string) {
  const sim = createSimulation(source, defaultSettings)
  return runScans(job, '本地参考', async (value, i) =>
    pack(outputs, (i ? sim.advance(unpack(value, 0)) : sim.frame).io),
  )
}
export function referenceTrace(source: string, values: number[]) {
  const sim = createSimulation(source, defaultSettings)
  return values.map((value, i) => (i ? sim.advance(unpack(value, 0)) : sim.frame))
}

export async function compareRun(job: SilJob, run: SilRun, source: string): Promise<SilComparison> {
  validateRun(job, run)
  if ((await silDigest(job.vendor, source)) !== job.digest)
    throw Error('当前代码已变化，无法复用旧版报告')
  const sim = createSimulation(source, defaultSettings)
  const result: SilComparison = {
    scans: run.input.length,
    checks: run.input.length * outputs.length,
    differentScans: 0,
    differences: 0,
    firstDifferences: [],
    expected: [],
  }
  for (let i = 0; i < run.input.length; i++) {
    const actual = unpack(run.input[i], run.output[i])
    const frame = i === 0 ? sim.frame : sim.advance(actual)
    const expected = pack(outputs, frame.io)
    result.expected.push(expected)
    if (actual.Alarm) result.firstAlarm ??= i
    if (frame.io.Alarm) result.firstExpectedAlarm ??= i
    if (expected === run.output[i]) continue
    result.differentScans++
    for (const k of outputs)
      if (actual[k] !== frame.io[k]) {
        result.differences++
        if (result.firstDifferences.length < 60)
          result.firstDifferences.push({ tick: i, key: k, expected: frame.io[k], actual: actual[k] })
      }
  }
  return result
}
