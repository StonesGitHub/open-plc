import { parseSamples, type FieldSample } from './field.ts'
import { jobDefaults, type JobFeedback, type JobConfig, validateConfig } from './job-contract.ts'

// Reconstruct a test stimulus only where the gateway shows a complete handshake.
// It is an inference between samples and cannot certify the original scan trace.
export function sampledInputs(raw: unknown) {
  const samples = parseSamples(raw)
  const last = samples.at(-1)!
  if (!last.job?.feedback.done) throw Error('请将游标定位到已采集的 DONE 完成回执')
  const { operation, command } = last.job
  let start = samples.length - 1
  while (start > 0 && samples[start - 1].job?.command.request) start--
  if (start < 1 || start === samples.length - 1) throw Error('需要从请求前的低电平开始录制完整任务')
  const window = samples.slice(start - 1)
  const begin = window[1].ts
  let ack: number | undefined
  const feedback: JobFeedback[] = []
  const samplesAt: number[] = []
  for (const [i, row] of window.entries()) {
    const prior = window[i - 1]
    if (
      !row.job ||
      row.job.operation !== operation ||
      row.quality !== 'good' ||
      (prior && (row.seq !== prior.seq + 1 || row.ts <= prior.ts || row.ts - prior.ts > 500))
    )
      throw Error('记录存在跳号、时间断点、设备变化或低质量采样，不能构造可靠的回放')
    const f = row.job.feedback
    if (i === 0) {
      if (row.job.command.request || f.ack || f.done) throw Error('缺少握手信号清零的前置采样')
      continue
    }
    if ((['jobId', 'partId', 'recipeId'] as const).some((k) => row.job!.command[k] !== command[k]))
      throw Error('同一请求的指令标识发生变化')
    const ms = row.ts - begin
    if (ms % 20 || ms > 10000) throw Error('仅可复测与 20 ms 对齐且不超过 10 秒的任务采样')
    if (i === 1 && (f.ack || f.done)) throw Error('首条请求已带回执，无法确定握手顺序')
    if (f.done && row !== last) throw Error('窗口中存在多个完成回执，请选择第一次 DONE')
    if (f.ack && !f.done) ack ??= ms
    while (feedback.length < ms / 20) feedback.push({ ...feedback.at(-1)! })
    feedback.push({ ...f })
    samplesAt.push(ms / 20)
  }
  if (!ack) throw Error('没有在完成前观察到 ACK，无法推断设备是否接收')
  const config: JobConfig = {
    ...jobDefaults(operation),
    jobId: command.jobId,
    partId: command.partId,
    recipeId: command.recipeId,
    ackMs: ack,
    durationMs: last.ts - begin - ack,
  }
  validateConfig(config)
  return { config, feedback, samplesAt, samples: window as FieldSample[] }
}
