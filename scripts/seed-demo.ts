// Regenerate the exact same source bundle in any time zone. No plant configuration.
import { mkdirSync, writeFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
import { defaultSettings, defaultSource, createSimulation } from '../shared/engine.ts'
import { address, labels, devices, type Station, validateStation } from '../shared/workspace.ts'
import { inputs, signals } from '../shared/contract.ts'

const station: Station = {
  id: 'ev-pack-01-st20',
  factory: '新能源电池示范工厂',
  line: 'EV-PACK-01 · 电池包装配线',
  name: 'ST-20 模组装配与扫码',
  vendor: 'tia',
  names: { ...devices, RobotDone: '六轴装配机器人', ScanOK: '视觉读码器' },
  settings: { ...defaultSettings, dropEvery: { RobotDone: 2 } },
  addresses: Object.fromEntries(signals.map((k) => [k, address('tia', k)])),
  source: defaultSource('tia'),
}
validateStation(station)
const pointTable = [
  '方向,信号,地址,名称,设备,响应时间_ms',
  ...signals.map((k) => {
    const i = inputs.find((i) => k === i)
    return [
      i ? 'DI' : 'DO',
      k,
      station.addresses[k],
      labels[k],
      i ? station.names[i] : '',
      i ? station.settings.delays[i] : '',
    ].join(',')
  }),
].join('\r\n')
const sim = createSimulation(station.source, station.settings)
const events = ['时间_ms,工件号,工步,变化信号,值']
for (let n = 0; n < 1000 && !sim.frame.io.Alarm; n++) {
  const prev = sim.frame,
    next = sim.advance()
  for (const k of signals)
    if (prev.io[k] !== next.io[k])
      events.push([next.tick * 20, prev.cycles + 1, next.step, k, Number(next.io[k])].join(','))
}
if (sim.frame.tick !== 605 || !sim.frame.io.Alarm || sim.frame.cycles !== 1)
  throw Error('示范工位时序与预期不符')
const files = {
  'PLC/FB_PackCell.scl': station.source,
  'ST-20.json': JSON.stringify(station, null, 2),
  'IO.csv': '\uFEFF' + pointTable,
  'events.csv': '\uFEFF' + events.join('\r\n'),
  'README.txt':
    'EV-PACK-01 · 模组装配与扫码\r\nOpenPLC Studio 合成示例，仅模拟编译，不含厂商工程、授权或现场连接。\r\n在工作台打开 /?demo=pack 可自动演示。也可在数字孪生中单独导入 ST-20.json。\r\n20 ms 扫描。第 1 件 6.90 秒放行，第 2 件 9.10 秒请求机器人，12.10 秒锁存报警。恢复 RobotDone 反馈后复位并复测。\r\nIO.csv 为模拟点表，events.csv 为仿真事件基线。',
}
mkdirSync('public/demo', { recursive: true })
writeFileSync(
  'public/demo/EV-PACK-01.zip',
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), {
    mtime: new Date(2026, 0, 1),
  }),
)
