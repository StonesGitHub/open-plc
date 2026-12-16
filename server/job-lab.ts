// No connection, topic, credentials or sample state is shared with the read-only field gateway.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect, type IClientOptions } from 'mqtt'
import {
  jobTopic,
  validCommand,
  validFeedback,
  validateConfig,
  type JobConfig,
  type JobExchange,
  type JobFeedback,
} from '../shared/job-contract.ts'

export const labVersion = 'openplc-lab/1'
export const lastLabTick = 505
export const labMaxPayload = 2048
let busy = false

function endpoint(raw: string) {
  let uri: URL, host: string
  try {
    uri = new URL(raw)
    // A special URL scheme normalizes IP and DNS host spellings, unlike mqtt: itself.
    host = new URL('http://' + uri.hostname).hostname
      .toLowerCase()
      .replace(/\.$/, '')
      .replace(/^\[|\]$/g, '')
  } catch {
    throw Error('MQTT 地址无效')
  }
  const tls = uri.protocol === 'mqtts:'
  const port = Number(uri.port || (tls ? 8883 : 1883))
  if (
    !host ||
    !port ||
    !['mqtt:', 'mqtts:'].includes(uri.protocol) ||
    uri.username ||
    uri.password ||
    /[\x00-\x20@%?#\\]/.test(raw) ||
    !['', '/'].includes(uri.pathname)
  )
    throw Error('MQTT 地址仅接受协议、主机和端口')
  const local = ['127.0.0.1', '::1', 'localhost', '::ffff:7f00:1'].includes(host)
  return { host, port, tls, key: (local ? 'loopback' : host) + ':' + port }
}

function settings(): IClientOptions {
  const {
    PLC_LAB_ENABLED,
    PLC_LAB_MQTT_URL: url,
    PLC_LAB_MQTT_USER: username,
    PLC_LAB_MQTT_PASSWORD: password,
    PLC_LAB_MQTT_CA: caFile,
  } = process.env
  if (PLC_LAB_ENABLED !== '1' || !url) throw Error('独立 MQTT 实验室未启用或未配置')
  const lab = endpoint(url)
  if ((!lab.tls && !['127.0.0.1', '::1'].includes(lab.host)) || process.env.MQTTJS_SOCKS_PROXY)
    throw Error('实验室仅允许本机回环 MQTT 或独立 MQTTS，禁止使用代理')
  // This is the only field configuration we inspect. It is a deny check, never a fallback.
  const field = process.env.PLC_MQTT_URL
  if (field && endpoint(field).key === lab.key) throw Error('实验室与现场网关不能使用同一主机端口')
  if (password && !username) throw Error('实验室 MQTT 密码需要配套用户名')
  let ca: Buffer | undefined
  if (caFile) {
    if (!lab.tls) throw Error('实验室 CA 证书需要 MQTTS')
    try {
      ca = readFileSync(caFile)
    } catch {
      throw Error('无法读取实验室 MQTT CA 证书')
    }
  }
  return {
    protocol: lab.tls ? 'mqtts' : 'mqtt',
    host: lab.host,
    port: lab.port,
    username: username || undefined,
    password: password || undefined,
    ca,
    rejectUnauthorized: true,
    protocolVersion: 4,
    clean: true,
    queueQoSZero: false,
    resubscribe: false,
    reconnectPeriod: 0,
    connectTimeout: 5000,
    manualConnect: true,
  }
}

// Configuration check only. No connection is opened during status polling.
export function labReady(): boolean {
  try {
    settings()
    return true
  } catch {
    return false
  }
}
export function labClient() {
  return connect(settings())
}

// Project every command/config down to primitive protocol fields, even if the caller
// passes a JobOutput or a larger workspace object.
export function labConfig(value: JobConfig): JobConfig {
  validateConfig(value)
  const { operation, partId, jobId, recipeId, ackMs, durationMs, timeoutMs, fault } = value
  return { operation, partId, jobId, recipeId, ackMs, durationMs, timeoutMs, fault }
}

export async function withLab<T>(
  value: JobConfig,
  signal: AbortSignal,
  run: (exchange: JobExchange) => Promise<T>,
): Promise<T> {
  const config = labConfig(value)
  if (signal.aborted) throw Error('实验室联调已取消')
  if (busy) throw Error('实验室已有联调任务，请等待其结束')
  const client = labClient()
  busy = true
  const operation = config.operation
  const stepTopic = jobTopic + '/' + operation + '/step',
    feedbackTopic = jobTopic + '/' + operation + '/feedback'
  const session = randomUUID()
  let expected = 1
  let pending: ((feedback: JobFeedback) => void) | undefined
  const stop = new AbortController()
  const fail = (message: string) => stop.abort(Error(message))
  const cancel = () => fail('实验室联调已取消')
  const interrupted = new Promise<never>((_, reject) => {
    stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true })
  })
  const wait = <R>(p: Promise<R>) => Promise.race([p, interrupted])
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => fail('实验室任务超过 60 秒'), 60000)
  const startup = setTimeout(() => fail('实验室 MQTT 连接或订阅超时'), 6000)
  client.on('error', () => fail('实验室 MQTT 连接失败，请检查证书、权限与地址'))
  client.on('close', () => fail('实验室 MQTT 已断开，停止本次联调'))
  client.on('message', (topic, payload, packet) => {
    if (
      !pending ||
      topic !== feedbackTopic ||
      packet.retain ||
      packet.dup ||
      payload.length > labMaxPayload
    )
      return
    let msg
    try {
      msg = JSON.parse(payload.toString('utf8'))
    } catch {
      return
    }
    if (msg?.session !== session || msg.tick !== expected) return
    if (
      msg.version !== labVersion ||
      msg.operation !== operation ||
      !validFeedback(msg.feedback) ||
      Object.keys(msg).length !== 5 ||
      Object.keys(msg.feedback).length !== 7
    ) {
      fail('实验室步骤回执格式无效')
      return
    }
    // A mismatched job ID is diagnostic evidence. Only the envelope identifies this exchange.
    pending(msg.feedback)
  })

  const exchange: JobExchange = async (command, tick, stepSignal) => {
    stop.signal.throwIfAborted()
    if (stepSignal.aborted) {
      cancel()
      throw stop.signal.reason
    }
    if (
      pending ||
      tick !== expected ||
      tick > lastLabTick ||
      !validCommand(command) ||
      command.jobId !== config.jobId ||
      command.recipeId !== config.recipeId ||
      command.partId !== config.partId
    ) {
      fail('实验室指令或扫描序号无效')
      throw stop.signal.reason
    }
    const { request, jobId, partId, recipeId } = command
    const body = JSON.stringify({
      version: labVersion,
      operation,
      session,
      tick,
      config,
      command: { request, jobId, partId, recipeId },
    })
    const timeout = setTimeout(() => fail('实验室设备第 ' + tick + ' 拍未应答'), 2500)
    if (stepSignal !== signal) stepSignal.addEventListener('abort', cancel, { once: true })
    try {
      const response = new Promise<JobFeedback>((resolve) => {
        pending = resolve
      })
      client.publish(stepTopic, body, { qos: 0, retain: false }, (error) => {
        if (error) fail('实验室 MQTT 发送失败')
      })
      const feedback = await wait(response)
      expected++
      return feedback
    } finally {
      pending = undefined
      clearTimeout(timeout)
      if (stepSignal !== signal) stepSignal.removeEventListener('abort', cancel)
    }
  }

  try {
    await wait(
      new Promise<void>((resolve) => {
        client.once('connect', () => {
          client.subscribe(feedbackTopic, { qos: 0 }, (err, grants) => {
            if (err || grants?.length !== 1 || grants[0].qos !== 0) fail('实验室 MQTT 回执订阅未获授权')
            else resolve()
          })
        })
        client.connect()
      }),
    )
    clearTimeout(startup)
    stop.signal.throwIfAborted()
    const result = await wait(run(exchange))
    stop.signal.throwIfAborted()
    return result
  } finally {
    clearTimeout(startup)
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    fail('实验室会话已关闭')
    busy = false
    client.end(true)
  }
}
