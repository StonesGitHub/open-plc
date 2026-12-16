// A normalized message for the training cell. Gateways translate vendor-specific
// data to this schema. All numeric PLC fields are DINT, never floating point.
export const operations = ['robot', 'tightener', 'vision'] as const
export type Operation = (typeof operations)[number]
export const profiles = {
  robot: {
    name: '机器人搬运',
    unit: '号位',
    label: '到达位置',
    recipe: 11,
    nominal: 3,
    min: 3,
    max: 3,
    duration: 1360,
  },
  tightener: {
    name: '电池包拧紧轴',
    unit: 'N·m',
    label: '终拧扭矩',
    recipe: 22,
    nominal: 120,
    min: 110,
    max: 130,
    duration: 860,
  },
  vision: {
    name: '视觉读码器',
    unit: '分',
    label: '识读评分',
    recipe: 33,
    nominal: 95,
    min: 80,
    max: 100,
    duration: 420,
  },
} as const
export const faults = [
  'none',
  'noAck',
  'noResult',
  'stale',
  'part',
  'recipe',
  'reject',
  'range',
  'error',
  'duplicate',
] as const
export type Fault = (typeof faults)[number]
export type JobConfig = {
  operation: Operation
  partId: number
  jobId: number
  recipeId: number
  ackMs: number
  durationMs: number
  timeoutMs: number
  fault: Fault
}
export type JobCommand = { request: boolean; jobId: number; partId: number; recipeId: number }
export type JobFeedback = {
  ack: boolean
  done: boolean
  jobId: number
  partId: number
  recipeId: number
  resultCode: number
  value: number
}
export type JobOutput = JobCommand & {
  passed: boolean
  alarm: boolean
  reason: number
  elapsedMs: number
}
export type JobFrame = { tick: number; feedback: JobFeedback; output: JobOutput }
export type JobRecord = {
  version: 'openplc-job/1'
  config: JobConfig
  vendor: 'tia' | 'twincat'
  source: string
  frames: JobFrame[]
  origin: 'local' | 'lab' | 'sample'
  samples?: unknown[]
  site?: { factory: string; line: string; name: string }
}
export type JobSample = { operation: Operation; command: JobCommand; feedback: JobFeedback }
export type JobExchange = (
  command: JobCommand,
  tick: number,
  signal: AbortSignal,
) => Promise<JobFeedback>
export const emptyFeedback = (): JobFeedback => ({
  ack: false,
  done: false,
  jobId: 0,
  partId: 0,
  recipeId: 0,
  resultCode: 0,
  value: 0,
})
export const jobTopic = 'openplc-lab/v1'
export const dint = (n: unknown): n is number =>
  Number.isInteger(n) && Number(n) >= -2147483648 && Number(n) <= 2147483647
export function validCommand(v: JobCommand) {
  return (
    !!v &&
    typeof v.request === 'boolean' &&
    [v.jobId, v.partId, v.recipeId].every((k) => dint(k) && k >= 0)
  )
}
export function validFeedback(v: JobFeedback) {
  return (
    !!v &&
    typeof v.ack === 'boolean' &&
    typeof v.done === 'boolean' &&
    [v.jobId, v.partId, v.recipeId, v.resultCode].every((k) => dint(k) && k >= 0) &&
    dint(v.value)
  )
}
export function validateConfig(c: JobConfig) {
  if (
    !c ||
    !operations.includes(c.operation) ||
    !faults.includes(c.fault) ||
    ![c.jobId, c.recipeId, c.partId].every((v) => dint(v) && v > 0) ||
    ![c.ackMs, c.durationMs, c.timeoutMs].every((n) => dint(n) && n >= 20 && n <= 10000 && n % 20 === 0)
  )
    throw Error('请检查任务、工件、配方和时间参数。时间支持 20 至 10000 ms 的整扫描周期')
}
export function jobDefaults(operation: Operation): JobConfig {
  return {
    operation,
    jobId: 1024,
    partId: 88031,
    recipeId: profiles[operation].recipe,
    ackMs: 80,
    durationMs: profiles[operation].duration,
    timeoutMs: 3000,
    fault: 'none',
  }
}
