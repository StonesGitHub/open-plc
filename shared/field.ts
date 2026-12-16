import { signals, type Input, type Signal } from './contract.ts'
import { operations, profiles, validCommand, validFeedback, type JobSample } from './job-contract.ts'
import { labels } from './workspace.ts'

export type FieldSample = {
  ts: number
  seq: number
  quality: 'good' | 'bad' | 'uncertain'
  io: Partial<Record<Signal, boolean>>
  job?: JobSample
}

export type Analysis = {
  level: 'ok' | 'warning' | 'alarm' | 'unknown'
  title: string
  detail: string
  checks: string[]
  signal?: Signal
  elapsedMs?: number
}

export type FieldStatus = {
  state: 'disabled' | 'connecting' | 'online' | 'offline' | 'error'
  message: string
  samples: FieldSample[]
  analysis: Analysis
}

// The gateway delivers sampled snapshots, never patches. Missing values are unknown.
export const sampleLimit = 2000
const waitLimit = 3000
const maxSampleInterval = 500
const maxAge = 2000
const pairs: [Signal, Input][] = [
  ['RobotReq', 'RobotDone'],
  ['ScanReq', 'ScanOK'],
  ['Clamp', 'Clamped'],
  ['Conveyor', 'PartPresent'],
  ['Release', 'ExitClear'],
]

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function parseJob(value: unknown, err: string): JobSample {
  if (!object(value) || !object(value.command) || !object(value.feedback))
    throw Error(err + ' 需要完整的 job.command 和 job.feedback')
  const { operation, command: c, feedback: f } = value as unknown as JobSample
  if (!operations.includes(operation)) throw Error(err + ' 的任务类型 operation 未映射')
  if (!validCommand(c) || !validFeedback(f))
    throw Error(err + ' 的任务标识、布尔信号、结果码或 DINT 测量值无效')
  // Keep only the normalized fields. Vendor metadata never enters a handoff.
  return {
    operation,
    command: { request: c.request, jobId: c.jobId, partId: c.partId, recipeId: c.recipeId },
    feedback: {
      ack: f.ack,
      done: f.done,
      jobId: f.jobId,
      partId: f.partId,
      recipeId: f.recipeId,
      resultCode: f.resultCode,
      value: f.value,
    },
  }
}

export function parseSamples(input: unknown): FieldSample[] {
  let raw: unknown = input
  if (typeof raw === 'string') {
    if (raw.length > 2_000_000) throw Error('记录文件过大，请分段导入')
    try {
      raw = JSON.parse(raw)
    } catch {
      throw Error('现场记录不是有效的 JSON')
    }
  }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > sampleLimit)
    throw Error('请提供 1 至 ' + sampleLimit + ' 条 JSON 数组记录')
  return raw.map((row, i) => {
    const err = '第 ' + (i + 1) + ' 条记录'
    if (!object(row) || !object(row.io)) throw Error(err + ' 需要 io 快照')
    const { ts, seq, quality, io } = row
    if (typeof ts !== 'number' || !Number.isSafeInteger(ts) || ts < 1e12 || ts > 8.64e15)
      throw Error(err + ' 的 ts 应为 Unix 毫秒时间戳')
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0)
      throw Error(err + ' 的 seq 应为非负整数')
    if (quality !== 'good' && quality !== 'bad' && quality !== 'uncertain')
      throw Error(err + ' 的 quality 只能为 good、bad 或 uncertain')
    const clean: FieldSample['io'] = {}
    for (const [name, value] of Object.entries(io)) {
      if (!(signals as readonly string[]).includes(name) || typeof value !== 'boolean')
        throw Error(err + ' 含未映射信号或非布尔值，请对照工位点表')
      clean[name as Signal] = value
    }
    if (row.job !== undefined) return { ts, seq, quality, io: clean, job: parseJob(row.job, err) }
    if (!Object.keys(clean).length && quality === 'good') throw Error(err + ' 未提供有效信号')
    return { ts, seq, quality, io: clean }
  })
}

function missing(detail: string, signal?: Signal): Analysis {
  return {
    level: 'unknown',
    title: '采集证据不足',
    detail,
    signal,
    checks: ['核对网关采样质量、递增序号与时钟同步。', '补全同一工位的请求和反馈快照后再判读。'],
  }
}

function discontinuity(a: FieldSample, b: FieldSample): string | undefined {
  if (b.ts <= a.ts || b.seq <= a.seq) return '时间戳或序号重复、乱序'
  if (b.seq !== a.seq + 1) return '采样序号不连续，缺少 ' + (b.seq - a.seq - 1) + ' 条记录'
  if (b.ts - a.ts > maxSampleInterval) return '采样间隔超过 ' + maxSampleInterval + ' ms'
}

export const identityFields = { jobId: '任务号', partId: '工件号', recipeId: '配方号' } as const
export const identityKeys = Object.keys(identityFields) as (keyof typeof identityFields)[]

export function conflictingIds({ command, feedback }: JobSample) {
  if (!feedback.ack && !feedback.done) return []
  return identityKeys.filter((key) => command[key] !== feedback[key])
}

function previousAck(samples: FieldSample[], current: JobSample) {
  // A missing capture cannot rule out a short ACK. Never cross a break in the
  // trace, a change of identity or the end of another job to find evidence.
  for (let i = samples.length - 2; i >= 0; i--) {
    const row = samples[i]
    const job = row.job
    if (
      !job ||
      row.quality !== 'good' ||
      discontinuity(row, samples[i + 1]) ||
      job.operation !== current.operation ||
      !job.command.request ||
      job.feedback.done ||
      identityKeys.some((k) => job.command[k] !== current.command[k])
    )
      break
    if (job.feedback.ack) {
      return identityKeys.every((k) => job.feedback[k] === current.command[k]) ? row.seq : undefined
    }
  }
}

function analyzeJob(job: JobSample, samples: FieldSample[]): Analysis {
  const { command: c, feedback: f } = job
  // Only presentation metadata is shared with the training bench. The gateway
  // supplies the equipment disposition; synthetic recipe limits never apply.
  const { name, unit, label } = profiles[job.operation]
  const identity =
    name + ' · 任务号 ' + c.jobId + '，工件号 ' + c.partId + '，配方号 ' + c.recipeId + '。'
  const checks = [
    '对照 PLC 与设备的任务日志，按任务号和工件号核对时间。',
    '核实网关的字段映射和采样间隔。',
  ]
  if (!f.ack && !f.done) {
    return {
      level: 'ok',
      title: c.request ? '已采集任务请求' : '当前未见任务请求',
      detail: identity + '该帧 ACK 和 DONE 均为 0，无法判断采样间隔内是否有回执。',
      checks,
    }
  }
  const pin = f.done ? 'DONE' : 'ACK'
  if (identityKeys.some((k) => c[k] === 0))
    return missing(name + ' 已采集 ' + pin + '，请求标识含 0，无法关联工件和任务。')
  const mismatches = conflictingIds(job)
  const outcome = f.resultCode >= 2 ? '设备异常' : f.resultCode === 1 ? 'NG' : 'OK'
  const code =
    '设备上报结果码 ' +
    f.resultCode +
    '（' +
    outcome +
    '），' +
    label +
    ' ' +
    f.value +
    ' ' +
    unit +
    '。'
  if (mismatches.length) {
    const conflict = mismatches.map((k) => identityFields[k] + ' ' + c[k] + ' → ' + f[k]).join('，')
    return {
      level: 'warning',
      title: pin + ' ' + mismatches.map((k) => identityFields[k]).join('、') + '不匹配',
      detail:
        identity +
        '请求与回执不符，' +
        conflict +
        '。' +
        (f.done ? code : '') +
        '不能把回执归到当前工件。',
      checks: ['核对上一轮任务是否残留，检查换型时的配方与工件绑定。', checks[0]],
    }
  }
  if (!f.done)
    return {
      level: 'ok',
      title: 'ACK 标识匹配',
      detail: identity + '已采到同一任务的 ACK，当前 DONE 为 0。',
      checks,
    }
  const ack = previousAck(samples, job)
  const detail =
    identity +
    code +
    (ack !== undefined
      ? '前序 ACK 与任务匹配，采样序号 ' + ack + '。'
      : f.ack
        ? 'ACK 与 DONE 同帧有效，无法确定先后顺序。'
        : '记录中未见可核实的前序 ACK，无法断定设备是否应答。')
  if (f.resultCode >= 2)
    return {
      level: 'alarm',
      title: '设备异常 · 结果码 ' + f.resultCode,
      detail,
      checks: ['查询设备厂商的错误码表和对应任务的原始报警记录。', checks[0]],
    }
  if (f.resultCode === 1)
    return {
      level: 'warning',
      title: '设备上报 NG',
      detail,
      checks: ['核对该工件的工艺记录、配方版本和设备判定依据。', checks[0]],
    }
  return {
    level: 'ok',
    title: '设备上报 OK',
    detail,
    checks: ['按工厂批准的工艺标准复核测量值和追溯记录。', checks[0]],
  }
}

/** For replay, time is the last sample on the cursor, never the browser clock. */
export function diagnose(samples: FieldSample[], now?: number): Analysis {
  const last = samples.at(-1)
  if (!last) return missing('等待有效数据，暂时无法判断设备状态。')
  const age = (now ?? last.ts) - last.ts
  if (age > maxAge) return missing('最后采样已超过 ' + maxAge + ' ms，仅可作为历史数据。')
  if (age < -maxSampleInterval) return missing('最后采样时间超前，请核对网关时钟。')
  if (last.quality !== 'good')
    return missing('当前快照质量为 ' + last.quality + '，不能据此判断设备状态。')
  const previous = samples.at(-2)
  const gap = previous && discontinuity(previous, last)
  if (gap) return missing(gap + '，不能推断缺失期间的动作。')
  const job = last.job && analyzeJob(last.job, samples)
  const alarm = last.io.Alarm === true
  let result: Analysis | undefined
  let incomplete: Analysis | undefined
  let monitored = 0
  for (const [command, feedback] of pairs) {
    if (last.io[command] === undefined) continue
    if (last.io[feedback] === undefined) {
      incomplete ??= missing(
        '未采集 ' + feedback + '，无法核实' + labels[command] + '的响应。',
        feedback,
      )
      continue
    }
    monitored++
    if (!last.io[command]) continue
    if (last.io[feedback]) {
      if (
        command === 'RobotReq' &&
        previous?.quality === 'good' &&
        previous.io.RobotReq === false &&
        previous.io.RobotDone
      ) {
        result ??= {
          level: 'warning',
          title: '请求前已有完成反馈',
          signal: feedback,
          detail: 'RobotDone 在 RobotReq 上升前已为真，无法归属本轮请求。',
          checks: ['核对机器人端任务号和请求复位时序。', '查看上一轮完成回执是否已清除。'],
        }
      }
      continue
    }

    // Only measure an unbroken run of observed requests without acknowledgement.
    let start = last
    let problem: string | undefined
    for (let i = samples.length - 2; i >= 0; i--) {
      const row = samples[i]
      problem = discontinuity(row, start)
      if (problem) break
      if (row.quality !== 'good' || row.io[command] === undefined || row.io[feedback] === undefined) {
        problem = '观察窗内存在低质量记录或未采集的信号'
        break
      }
      if (!row.io[command] || row.io[feedback]) break
      start = row
    }
    const elapsedMs = last.ts - start.ts
    if (problem && elapsedMs < waitLimit) {
      incomplete ??= missing(problem + '，无法确认 ' + command + ' 连续有效。', feedback)
      continue
    }
    const timeout = elapsedMs >= waitLimit
    const detail = command + ' 为真，连续采样至少 ' + elapsedMs + ' ms 未见 ' + feedback + ' 为真。'
    const checks = [
      '比对 PLC 与设备端任务号、事件时间和 ' + feedback + ' 映射。',
      feedback === 'ScanOK'
        ? '查询扫码器结果码。缺少通过信号也可能是待返回或判定不合格。'
        : '核实设备端是否接收请求，检查该窗口的通讯与报警日志。',
    ]
    const observed: Analysis = {
      level: timeout ? 'warning' : 'ok',
      title: (timeout ? '反馈超时 · ' : '等待') + labels[feedback],
      detail,
      checks,
      signal: feedback,
      elapsedMs,
    }
    if (!result || (result.level === 'ok' && timeout)) result = observed
  }
  if (alarm)
    return {
      level: 'alarm',
      title: 'PLC 报警已置位',
      signal: result?.signal ?? 'Alarm',
      elapsedMs: result?.elapsedMs,
      detail:
        '采样中 Alarm 为真。' +
        (job?.detail ?? result?.detail ?? incomplete?.detail ?? '仅凭此位无法定位原因。'),
      checks: job?.checks ??
        result?.checks ?? ['对照设备报警代码和 PLC 事件记录。', '补采报警前的请求与反馈时序。'],
    }
  if (job && (job.level !== 'ok' || result?.level !== 'warning')) return job
  if (incomplete && result?.level !== 'warning') return incomplete
  if (result) return result
  if (!monitored) return missing('没有成对的命令与反馈，不能判断设备握手状态。')
  return {
    level: 'ok',
    title: '已采集的握手未见超时',
    detail: '本帧可核对 ' + monitored + ' 组命令与反馈。仅反映采样覆盖的信号。',
    checks: ['如有间歇异常，请补充对应时间段的设备日志。'],
  }
}

// Synthetic 200 ms gateway trace. Never exposed as a live observation.
export const demoSamples: FieldSample[] = Array.from({ length: 31 }, (_, i) => ({
  ts: Date.UTC(2026, 4, 15, 1, 10, 0) + i * 200,
  seq: 400 + i,
  quality: 'good',
  io: {
    Conveyor: i < 7,
    PartPresent: i >= 7,
    Clamp: i >= 7,
    Clamped: i >= 11,
    RobotReq: i >= 11,
    RobotDone: false,
    ScanReq: false,
    ScanOK: false,
    Release: false,
    ExitClear: false,
    Alarm: i >= 26,
  },
}))
