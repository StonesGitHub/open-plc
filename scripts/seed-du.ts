import { mkdirSync, writeFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
import { createSimulation } from '../shared/engine.ts'
import { address, type Station, validateStation } from '../shared/workspace.ts'
import { inputs, signals, type Frame } from '../shared/contract.ts'
import { duPins, duSource } from '../shared/du.ts'
import { duLabels, duNames, duSettings } from '../shared/du-profile.ts'

const station: Station = {
  id: 'du-01-op40',
  factory: '电驱总成示范工厂',
  line: 'DU-01 · 电驱总成装配线',
  name: 'OP40 逆变器上盖拧紧与气密检测',
  vendor: 'tia',
  names: duNames,
  settings: duSettings,
  addresses: Object.fromEntries(signals.map((k) => [k, address('tia', k)])),
  source: duSource(),
}
validateStation(station)
const points = [
  '方向,引脚,地址或单位,名称,设备,响应时间_ms',
  ...signals.map((k) => {
    const i = inputs.find((i) => k === i)
    return [
      i ? 'DI' : 'DO',
      duPins[k],
      station.addresses[k],
      duLabels[k],
      i ? station.names[i] : '',
      i ? station.settings.delays[i] : '',
    ].join(',')
  }),
  ...[1, 2, 3, 4].map((i) => 'DINT_IN,Torque' + i + ',0.1 N·m,轴' + i + '终拧扭矩,四轴拧紧机,'),
  'DINT_IN,DecayPa,Pa,测得压降,气密检测仪,',
  'DINT_OUT,FaultCode,code,诊断码,PLC,',
  'DINT_OUT,StepNo,step,当前工步,PLC,',
  'DINT_OUT,CycleCount,count,放行计数,PLC,',
  'DINT_OUT,ElapsedMs,ms,步内计时,PLC,',
]
const events = ['运行,时间_ms,工件号,工步,变化信号,值']
const scans = [
  '运行,时间_ms,工件号,工步,' +
    signals.map((k) => duPins[k]).join(',') +
    ',Torque1,Torque2,Torque3,Torque4,DecayPa,LimitPa,FaultCode',
]
for (const retry of [false, true]) {
  const label = retry ? '复测' : '首测'
  const sim = createSimulation(
    station.source,
    retry ? { ...duSettings, du: { ...duSettings.du, ngEvery: 0, firstSerial: 2402 } } : duSettings,
  )
  let prev: Frame | undefined
  for (let i = 0; i <= 750; i++) {
    const f = sim.frame,
      d = f.du!
    const prefix = [label, f.tick * 20, 'DU-' + d.serial, f.step]
    scans.push(
      [
        ...prefix,
        ...signals.map((k) => Number(f.io[k])),
        ...d.torques,
        d.decayPa,
        d.limitPa,
        d.fault,
      ].join(','),
    )
    for (const k of signals)
      if (f.io[k] !== !!prev?.io[k]) events.push([...prefix, duPins[k], Number(f.io[k])].join(','))
    if (f.io.ScanOK) events.push([...prefix, 'DecayPa', d.decayPa].join(','))
    if (f.io.Alarm || (retry && f.cycles === 1)) break
    prev = f
    sim.advance()
  }
  const f = sim.frame
  if (
    f.cycles !== 1 ||
    f.du?.serial !== 2402 ||
    (retry
      ? f.tick !== 380 || f.io.Alarm || f.du?.decayPa !== 18
      : f.tick !== 700 || f.du?.fault !== 41 || f.du?.decayPa !== 56 || !f.io.ScanOK || f.io.Release)
  )
    throw Error(JSON.stringify(f))
  console.log(label, f.tick, f.du)
}
const files = {
  'PLC/FB_DUSeal.scl': station.source,
  'OP40.json': JSON.stringify(station, null, 2),
  'IO.csv': '\uFEFF' + points.join('\r\n'),
  'events.csv': '\uFEFF' + events.join('\r\n'),
  'scans.csv': '\uFEFF' + scans.join('\r\n'),
  'README.txt': `DU-01 · OP40 逆变器上盖拧紧与气密检测
在 OpenPLC Studio 打开 /?demo=du 自动演示，或在「数字孪生」导入 OP40.json 并运行。
本包含示例 TIA SCL 单块，不含博途原生工程、厂商库或授权。工作台执行本地模拟编译，20 ms 扫描。
四轴结果用 0.1 N·m 表示；四个值都在 90–110 才进入检测。TestDone 表示测试完成，压降由 FB 独立判定。
DU-2401 在 6.40 s 收到 18 Pa，7.60 s 放行。DU-2402 在 11.60 s 发出 TestReq，14.00 s 收到 56 Pa，上限 30 Pa，锁存 41 并禁止放行。
点「定位检测」查看请求，回到最新，点「模拟修复并复测」。从冷启动重跑 DU-2402，改用 18 Pa 的合成反馈，限值保持不变。
事件 CSV 用于核对握手，scans.csv 保存两轮逐拍记录。模型和数值均为合成演示数据，不可作为量产工艺或控制参数。`,
}
mkdirSync('public/demo', { recursive: true })
writeFileSync(
  'public/demo/DU-01.zip',
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), {
    mtime: new Date(2026, 0, 1),
  }),
)
