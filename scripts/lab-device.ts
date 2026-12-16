// Isolated example only. Each valid step advances the local device model.
// No PLC/robot driver, IP address, shell command or arbitrary topic is accepted.
import { labClient, labConfig, labMaxPayload, labVersion, lastLabTick } from '../server/job-lab.ts'
import { jobTopic, operations, validCommand } from '../shared/job-contract.ts'
import { createDevice } from '../shared/job-engine.ts'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const topics = operations.map((op) => jobTopic + '/' + op + '/step')

function start() {
  const client = labClient()
  const recent = new Set<string>()
  let active:
    | { session: string; next: number; config: string; device: ReturnType<typeof createDevice> }
    | undefined
  let closed = false
  const timer = setTimeout(() => stop('实验室订阅超时'), 6000)
  function stop(reason?: string) {
    if (closed) return
    closed = true
    clearTimeout(timer)
    if (reason) {
      console.error(reason)
      process.exitCode = 1
    }
    client.end(true)
  }
  process.once('SIGINT', () => stop())
  process.once('SIGTERM', () => stop())
  client.on('error', () => stop('实验室 MQTT 连接失败，请检查代理地址、权限与证书'))
  client.on('close', () => stop('实验室 MQTT 已断开'))
  client.once('connect', () => {
    client.subscribe(topics, { qos: 0 }, (error, grants) => {
      if (error || grants?.length !== topics.length || grants.some((g) => g.qos !== 0)) {
        stop('订阅实验室虚拟设备主题失败')
        return
      }
      clearTimeout(timer)
      console.log('READY 实验室模拟设备已就绪 · ' + operations.join(', '))
    })
  })
  client.on('message', (topic, payload, packet) => {
    if (
      closed ||
      packet.retain ||
      packet.dup ||
      payload.length > labMaxPayload ||
      !topics.includes(topic)
    )
      return
    try {
      const msg = JSON.parse(payload.toString('utf8'))
      const { version, operation, session, tick, command } = msg
      if (
        version !== labVersion ||
        typeof session !== 'string' ||
        !uuid.test(session) ||
        !Number.isInteger(tick) ||
        tick < 1 ||
        tick > lastLabTick ||
        !validCommand(command) ||
        Object.keys(msg).length !== 6 ||
        Object.keys(command).length !== 4 ||
        Object.keys(msg.config).length !== 8
      )
        return
      const config = labConfig(msg.config)
      if (
        operation !== config.operation ||
        topic !== jobTopic + '/' + config.operation + '/step' ||
        command.jobId !== config.jobId ||
        command.partId !== config.partId ||
        command.recipeId !== config.recipeId
      )
        return
      const key = JSON.stringify(config)
      if (active?.session !== session) {
        if (tick !== 1 || recent.has(session)) return
        if (recent.size >= 512) recent.delete(recent.values().next().value!)
        recent.add(session)
        active = { session, next: 1, config: key, device: createDevice(config) }
      }
      if (active.next !== tick || active.config !== key) return
      const feedback = active.device(command, tick)
      active.next++
      client.publish(
        jobTopic + '/' + config.operation + '/feedback',
        JSON.stringify({ version, operation, session, tick, feedback }),
        { qos: 0, retain: false },
        (err) => {
          if (err) stop('模拟设备发送回执失败')
        },
      )
    } catch {
      // Never advance on malformed input and never echo the untrusted payload.
    }
  })
  client.connect()
}

try {
  start()
} catch (e) {
  console.error(e instanceof Error ? e.message : '模拟设备配置无效')
  process.exitCode = 1
}
