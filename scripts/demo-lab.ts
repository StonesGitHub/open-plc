// A self-contained demo. No .env file or configured external connector is used.
import { Aedes } from 'aedes'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'

const host = '127.0.0.1'
const webPort = Number(process.env.OPENPLC_DEMO_PORT ?? 4183)
if (!Number.isInteger(webPort) || webPort < 1024 || webPort > 65535) throw Error('演示端口无效')
const user = 'local-lab',
  password = randomBytes(28).toString('hex')
const instance = await Aedes.createBroker({
  authenticate: (_client, name, key, done) => done(null, name === user && key?.toString() === password),
})
const tcp = createServer((socket) => {
  socket.setNoDelay(true)
  instance.handle(socket)
})
tcp.listen(0, host)
await once(tcp, 'listening')
const a = tcp.address()
if (!a || typeof a === 'string') throw Error('临时代理未启动')
const env: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|HOME|TEMP|TMP|TMPDIR|SYSTEMROOT|WINDIR|LANG|LOCALAPPDATA|USERPROFILE)$/i.test(k),
    ),
  ),
  PORT: String(webPort),
  PLC_DATA_DIR: '.data/lab-' + webPort,
  PLC_LAB_ENABLED: '1',
  PLC_LAB_MQTT_USER: user,
  PLC_LAB_MQTT_PASSWORD: password,
  PLC_LAB_MQTT_URL: 'mqtt://' + host + ':' + a.port,
}
let stopping = false
const children: ChildProcess[] = []
function stop(code = 0) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill()
  tcp.close()
  instance.close(() => {})
}
function start(args: string[]) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'inherit'] })
  children.push(child)
  child.once('error', () => stop(1))
  child.once('exit', () => {
    if (!stopping) stop(1)
  })
  return child
}
process.once('SIGINT', () => stop())
process.once('SIGTERM', () => stop())
try {
  const device = start(['scripts/lab-device.ts'])
  const [line] = await once(device.stdout, 'data', { signal: AbortSignal.timeout(10000) })
  if (!String(line).includes('READY')) throw Error('实验设备没有就绪')
  console.log('实验室专用 · 本机 MQTT 与三个虚拟设备已启动，无现场连接')
  start(['server/main.ts', '--production']).stdout.pipe(process.stdout)
} catch (e) {
  stop(1)
  throw e
}
