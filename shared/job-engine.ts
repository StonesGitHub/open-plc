import { sampledInputs } from './job-samples.ts'
import { createBlock } from './block.ts'
import { type Vendor, type ScenarioResult } from './contract.ts'
import {
  faults,
  jobDefaults,
  emptyFeedback,
  validateConfig,
  validFeedback,
  validCommand,
  profiles,
  dint,
  type JobCommand,
  type JobConfig,
  type JobFeedback,
  type JobRecord,
  type JobFrame,
  type JobOutput,
  type Fault,
  type JobExchange,
} from './job-contract.ts'

export const faultLabels: Record<Fault, string> = {
  none: '正常完成',
  noAck: '未确认请求',
  noResult: '已确认但未完成',
  stale: '旧任务回执',
  part: '工件号错配',
  recipe: '配方错配',
  reject: '工艺判定 NG',
  range: '测量值越界',
  error: '设备异常',
  duplicate: '重复完成信号',
}
export const reasons = [
  '正常完成',
  '等待接收确认超时',
  '等待完成超时',
  '任务号不匹配',
  '工件号不匹配',
  '配方号不匹配',
  '完成早于确认',
  '设备判定 NG',
  '测量值越界',
  '设备异常码',
  '启动参数无效',
]
export const checks = [
  '本次测量和标识均匹配。请再复测换型与反馈缺失场景。',
  '核对设备是否收到请求、任务队列和通信记录。缺少确认不能说明机械故障。',
  '请求已确认。请比对设备端作业日志与完成信号的时间，检查反馈通道。',
  '比对任务队列，检查上一件的完成回执是否延迟到达。',
  '核对托盘追溯码与最近一次换件记录，确认回执属于当前工件。',
  '核对换型时使用的配方版本和设备端实际加载的程序号。',
  '核实接收和完成的采样顺序，检查是否遗漏确认事件。',
  '设备返回不合格。请保留本件测量记录，按工艺判定流程复核。',
  '设备声明合格，但测量超出示范范围。核对单位、配方和原始数据。',
  '保留设备原始状态码，并向设备侧核对同任务的事件记录。',
  '核对启动参数和有效的工件与配方编号。',
]
const alter = (v: number) => (v === 1 ? 2 : v - 1)
export function createDevice(c: JobConfig) {
  validateConfig(c)
  c = { ...c }
  let order: JobCommand | undefined,
    started = 0,
    previous = 0,
    last = emptyFeedback()
  return (command: JobCommand, tick: number): JobFeedback => {
    if (!validCommand(command) || tick !== previous + 1)
      throw Error('模拟设备收到不连续的扫描或无效命令')
    previous = tick
    if (!command.request) {
      if (c.fault === 'duplicate' && last.done) return { ...last }
      order = undefined
      return emptyFeedback()
    }
    if (!order) {
      order = { ...command }
      started = tick - 1
    }
    const ms = (tick - started) * 20
    if (ms < c.ackMs || c.fault === 'noAck') return emptyFeedback()
    const done = ms >= c.ackMs + c.durationMs && c.fault !== 'noResult'
    const p = profiles[c.operation]
    last = {
      ack: true,
      done,
      jobId: done && c.fault === 'stale' ? alter(order.jobId) : order.jobId,
      partId: done && c.fault === 'part' ? alter(order.partId) : order.partId,
      recipeId: done && c.fault === 'recipe' ? alter(order.recipeId) : order.recipeId,
      resultCode: done ? (c.fault === 'reject' ? 1 : c.fault === 'error' ? 42 : 0) : 0,
      value: !done ? 0 : c.fault === 'range' ? p.max + 1 : p.nominal,
    }
    return { ...last }
  }
}

const pins = {
  Start: 'BOOL',
  OrderId: 'DINT',
  PartId: 'DINT',
  RecipeId: 'DINT',
  MinValue: 'DINT',
  MaxValue: 'DINT',
  TimeoutMs: 'DINT',
  DeviceAck: 'BOOL',
  DeviceDone: 'BOOL',
  ReplyJob: 'DINT',
  ReplyPart: 'DINT',
  ReplyRecipe: 'DINT',
  ResultCode: 'DINT',
  Measured: 'DINT',
}
const ports = {
  request: 'Request',
  jobId: 'CmdJob',
  partId: 'CmdPart',
  recipeId: 'CmdRecipe',
  passed: 'Passed',
  alarm: 'Alarm',
  reason: 'Reason',
  elapsedMs: 'ElapsedMs',
}
const keys = Object.keys(ports) as (keyof JobOutput)[]
export function isJobSource(source: string) {
  return /\bFUNCTION_BLOCK\s+"?FB_TraceJob\b/i.test(source.replace(/\/\/[^\n]*|\(\*[\s\S]*?\*\)/g, ' '))
}
export function jobController(c: JobConfig, source: string) {
  validateConfig(c)
  c = { ...c }
  const block = createBlock(source)
  if (block.inputs.length !== Object.keys(pins).length)
    throw Error('设备联调需要 FB_TraceJob 的完整输入接口')
  const lookup = (name: string, scope: string, type: string) => {
    const v = block.variables.find((v) => v.name.toUpperCase() === name.toUpperCase())
    if (!v || v.scope !== scope || v.type !== type)
      throw Error('联调程序需要 ' + scope + ' 中的 ' + name + ' : ' + type)
    return v.index
  }
  for (const [name, type] of Object.entries(pins)) lookup(name, 'VAR_INPUT', type)
  const indices = keys.map((k) =>
    lookup(ports[k], 'VAR_OUTPUT', ['alarm', 'passed', 'request'].includes(k) ? 'BOOL' : 'DINT'),
  )
  if (block.limit < c.timeoutMs / 20 + 6) throw Error('当前功能块记录容量不足，请缩短超时时间')
  const p = profiles[c.operation]
  return (feedback: JobFeedback): JobFrame => {
    if (!validFeedback(feedback)) throw Error('设备回执字段或类型无效')
    const tick = block.frame.tick
    const frame = block.advance({
      Start: tick === 0,
      OrderId: c.jobId,
      PartId: c.partId,
      RecipeId: c.recipeId,
      MinValue: p.min,
      MaxValue: p.max,
      TimeoutMs: c.timeoutMs,
      DeviceAck: feedback.ack,
      DeviceDone: feedback.done,
      ReplyJob: feedback.jobId,
      ReplyPart: feedback.partId,
      ReplyRecipe: feedback.recipeId,
      ResultCode: feedback.resultCode,
      Measured: feedback.value,
    })
    const output = Object.fromEntries(keys.map((k, i) => [k, frame.values[indices[i]]])) as JobOutput
    return { tick, output, feedback: { ...feedback } }
  }
}
function command(o: JobOutput): JobCommand {
  return { request: o.request, jobId: o.jobId, partId: o.partId, recipeId: o.recipeId }
}
function terminal(o: JobOutput) {
  return o.passed || o.alarm
}
function traceSession(c: JobConfig, vendor: Vendor, source: string, origin: JobRecord['origin']) {
  if (!['tia', 'twincat'].includes(vendor)) throw Error('联调平台无效')
  c = { ...c }
  const scan = jobController(c, source)
  const frames = [scan(emptyFeedback())]
  let stopAt = terminal(frames[0].output) ? 5 : c.timeoutMs / 20 + 5
  return {
    record: { version: 'openplc-job/1', config: c, vendor, source, frames, origin } as JobRecord,
    get next() {
      return frames.length <= stopAt
        ? { tick: frames.length, command: command(frames.at(-1)!.output) }
        : undefined
    },
    push(f: JobFeedback) {
      const frame = scan(f)
      frames.push(frame)
      if (terminal(frame.output)) stopAt = Math.min(stopAt, frame.tick + 5)
    },
  }
}
export function simulateJob(c: JobConfig, vendor: Vendor, source: string) {
  const sim = traceSession(c, vendor, source, 'local')
  const device = createDevice(c)
  for (let step = sim.next; step; step = sim.next) sim.push(device(step.command, step.tick))
  return sim.record
}
export async function driveJob(
  c: JobConfig,
  vendor: Vendor,
  source: string,
  exchange: JobExchange,
  signal: AbortSignal,
) {
  c = { ...c }
  const sim = traceSession(c, vendor, source, 'lab')
  for (let step = sim.next; step; step = sim.next) {
    signal.throwIfAborted()
    const out = step.command
    if (out.jobId !== c.jobId || out.partId !== c.partId || out.recipeId !== c.recipeId)
      throw Error('程序输出标识偏离任务，已停止联调')
    const f = await exchange(out, step.tick, signal)
    signal.throwIfAborted()
    sim.push(f)
  }
  return sim.record
}
function equalOutput(a: JobOutput, b: JobOutput) {
  return keys.every((k) => a[k] === b[k])
}
function equalFeedback(a: JobFeedback, b: JobFeedback) {
  return (Object.keys(emptyFeedback()) as (keyof JobFeedback)[]).every((k) => a[k] === b[k])
}
export function sampledJob(raw: unknown, vendor: Vendor, source: string): JobRecord {
  const { config, feedback, samples } = sampledInputs(raw)
  const scan = jobController(config, source)
  return {
    version: 'openplc-job/1',
    config,
    source,
    vendor,
    origin: 'sample',
    samples,
    frames: feedback.map(scan),
  }
}
export function validateRecord(r: JobRecord) {
  if (
    !r ||
    r.version !== 'openplc-job/1' ||
    !['local', 'lab', 'sample'].includes(r.origin) ||
    !['tia', 'twincat'].includes(r.vendor) ||
    typeof r.source !== 'string' ||
    !Array.isArray(r.frames) ||
    r.frames.length < 2 ||
    r.frames.length > 506
  )
    throw Error('设备联调记录格式无效')
  if (
    r.site !== undefined &&
    (!r.site ||
      Object.keys(r.site).length !== 3 ||
      ![r.site.factory, r.site.line, r.site.name].every(
        (v) => typeof v === 'string' && v.trim() && v.length <= 80,
      ))
  )
    throw Error('联调记录的工位路径无效')
  if (r.origin === 'sample') {
    validateConfig(r.config)
    const original = sampledJob(r.samples, r.vendor, r.source)
    if (
      original.frames.length !== r.frames.length ||
      !Array.isArray(r.samples) ||
      original.samples!.length !== r.samples.length ||
      (Object.keys(original.config) as (keyof JobConfig)[]).some(
        (k) => original.config[k] !== r.config[k],
      ) ||
      original.frames.some(
        (f, i) =>
          !r.frames[i] ||
          i !== r.frames[i].tick ||
          !validFeedback(r.frames[i].feedback) ||
          !equalFeedback(f.feedback, r.frames[i].feedback) ||
          !r.frames[i].output ||
          !equalOutput(f.output, r.frames[i].output),
      )
    )
      throw Error('重建波形与原始采样不符')
    return
  }
  if (r.samples !== undefined) throw Error('普通联调记录不应附带现场采样')
  const sim = traceSession(r.config, r.vendor, r.source, r.origin)
  const device = r.origin === 'local' ? createDevice(r.config) : undefined
  for (let i = 0; i < r.frames.length; i++) {
    const f = r.frames[i]
    if (!f || f.tick !== i || !validFeedback(f.feedback) || !f.output) throw Error('缺帧或回执无效')
    if (i === 0) {
      if (!equalFeedback(emptyFeedback(), f.feedback)) throw Error('需要空白起始回执')
    } else {
      const s = sim.next
      if (!s || s.tick !== i) throw Error('任务终止后存在多余记录')
      if (device && !equalFeedback(device(s.command, i), f.feedback))
        throw Error('设备回执与模拟条件不一致')
      sim.push(f.feedback)
    }
    if (!equalOutput(f.output, sim.record.frames[i].output))
      throw Error('第 ' + i + ' 拍的程序输出与证据不一致')
  }
  if (sim.next) throw Error('设备联调记录不完整')
}
export function replayJob(r: JobRecord, source: string) {
  validateRecord(r)
  const scan = jobController(r.config, source)
  const next = r.frames.map((f) => scan(f.feedback))
  const changes = next.filter((f, i) => !equalOutput(f.output, r.frames[i].output))
  return { changes: changes.length, first: changes[0], frames: next }
}
// Independent process oracle. It uses only the expected order and device data,
// never the program's own verdict to decide whether a result is admissible.
export function assess(r: JobRecord) {
  const { config: c, frames } = r
  const p = profiles[c.operation]
  let ack: number | undefined,
    done: number | undefined,
    end: number | undefined,
    reason = 0,
    conflict: number | undefined
  for (const { feedback: f, output: o, tick } of frames) {
    if (end === undefined) {
      if (f.ack || f.done) {
        if (f.jobId !== c.jobId) reason = 3
        else if (f.partId !== c.partId) reason = 4
        else if (f.recipeId !== c.recipeId) reason = 5
        else if (f.done) {
          done = tick
          reason =
            ack === undefined
              ? 6
              : f.resultCode === 1
                ? 7
                : f.resultCode >= 2
                  ? 9
                  : f.value < p.min || f.value > p.max
                    ? 8
                    : 0
        } else if (f.ack) ack ??= tick
        if (f.done || reason) end = tick
      }
      if (end === undefined && tick * 20 >= c.timeoutMs) {
        end = tick
        reason = ack === undefined ? 1 : 2
      }
    }
    if (
      o.jobId !== c.jobId ||
      o.partId !== c.partId ||
      o.recipeId !== c.recipeId ||
      o.request !== (end === undefined) ||
      o.passed !== (end !== undefined && reason === 0) ||
      o.alarm !== (reason !== 0) ||
      o.reason !== reason ||
      !dint(o.elapsedMs) ||
      o.elapsedMs !== (end ?? tick) * 20
    )
      conflict ??= tick
  }
  return { ack, done, end, reason, conflict, ok: conflict === undefined && end !== undefined }
}
export function jobSuite(
  source: string,
  vendor: Vendor,
  operation: JobConfig['operation'] = 'tightener',
): ScenarioResult[] {
  return faults.map((fault) => {
    const c = { ...jobDefaults(operation), fault }
    const result = assess(simulateJob(c, vendor, source))
    return {
      name: faultLabels[fault],
      ok: result.ok,
      tick: result.conflict ?? result.end ?? 0,
      detail: result.ok ? '符合预期 · ' + reasons[result.reason] : '程序偏离任务约定',
    }
  })
}
