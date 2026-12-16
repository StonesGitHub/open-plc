import { readFileSync } from 'node:fs'
import { connect } from 'mqtt'
import {
  diagnose,
  parseSamples,
  sampleLimit,
  type FieldSample,
  type FieldStatus,
} from '../shared/field.ts'

const disabled = '现场网关未配置'
let state: FieldStatus['state'] = 'disabled'
let message = disabled
let samples: FieldSample[] = []
let invalid = false
let shutdown: (() => void) | undefined

function setState(next: FieldStatus['state'], note: string) {
  state = next
  message = note
}

export function fieldStatus(): FieldStatus {
  let analysis = diagnose(samples, Date.now())
  if (state !== 'online' || invalid) {
    analysis = {
      level: 'unknown',
      title: '无有效实时数据',
      detail: message + '。保留的样本仅供回看。',
      checks: ['确认网关连接、只读订阅权限与采样格式。'],
    }
  }
  return { state, message, samples: samples.slice(), analysis }
}

export function startField(): () => void {
  shutdown?.()
  samples = []
  invalid = false
  const reset = () => setState('disabled', disabled)
  reset()
  const {
    PLC_MQTT_URL: url,
    PLC_MQTT_TOPIC: topic,
    PLC_MQTT_USERNAME: username,
    PLC_MQTT_PASSWORD: password,
    PLC_MQTT_CA: caPath,
  } = process.env
  if (!url && !topic) return reset
  if (
    !url ||
    !topic ||
    topic.length > 256 ||
    /[+#\u0000-\u001f]/.test(topic) ||
    topic.startsWith('$share/')
  ) {
    setState('error', '需配置网关地址与一个明确的 MQTT 主题')
    return reset
  }
  try {
    const endpoint = new URL(url)
    const tls = endpoint.protocol === 'mqtts:'
    const host = endpoint.hostname.replace(/^\[|\]$/g, '')
    const local = ['127.0.0.1', '::1'].includes(host)
    if (
      !host ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      (endpoint.pathname && endpoint.pathname !== '/') ||
      process.env.MQTTJS_SOCKS_PROXY ||
      (!tls && !(local && endpoint.protocol === 'mqtt:'))
    ) {
      setState('error', '外部网关须使用 mqtts，URL 不接受凭据、代理或路径')
      return reset
    }
    setState('connecting', '正在连接只读网关')
    const client = connect({
      protocol: tls ? 'mqtts' : 'mqtt',
      host,
      port: Number(endpoint.port || (tls ? 8883 : 1883)),
      username,
      password,
      ca: caPath ? readFileSync(caPath) : undefined,
      rejectUnauthorized: true,
      protocolVersion: 4,
      clean: true,
      connectTimeout: 8000,
      reconnectPeriod: 5000,
      resubscribe: false,
    })
    let active = true
    client.on('connect', () => {
      if (!active) return
      samples = []
      invalid = false
      setState('connecting', '等待网关确认订阅')
      client.subscribe(topic, { qos: 0 }, (err, granted) => {
        if (!active || !client.connected) return
        if (err || !granted?.length || granted[0].qos === 128) {
          setState('error', '网关未授权订阅，请检查只读权限')
          return
        }
        setState('online', '网关已订阅，等待新样本')
      })
    })
    client.on('message', (name, payload, packet) => {
      if (!active || state !== 'online' || name !== topic || packet.retain) return
      try {
        if (payload.length > 4096) throw Error()
        const [sample] = parseSamples([JSON.parse(payload.toString('utf8'))])
        if (invalid) samples = [] // Never bridge a malformed snapshot with earlier evidence.
        invalid = false
        samples.push(sample)
        if (samples.length > sampleLimit) samples.shift()
        message = '只读订阅已连接'
      } catch {
        invalid = true
        message = '收到无效采样，等待新的有效快照'
      }
    })
    client.on('error', () => {
      if (active) setState('error', '连接异常，请检查证书、凭据与网关地址')
    })
    client.on('close', () => {
      if (active) setState('offline', '网关已断开，等待重连')
    })
    client.on('reconnect', () => {
      if (active) setState('connecting', '正在重新连接网关')
    })
    shutdown = () => {
      if (!active) return
      active = false
      client.end(true)
      samples = []
      shutdown = undefined
      reset()
    }
    return shutdown
  } catch {
    setState('error', '无法初始化网关，请检查 MQTT 配置和证书文件')
    return reset
  }
}
