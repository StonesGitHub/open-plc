import type { DuSettings, Frame, Input, Settings, Signal } from './contract.ts'
import { labels } from './workspace.ts'
import { duPins } from './du.ts'

export const duNames: Record<Input, string> = {
  PartPresent: '电驱托盘输送',
  Clamped: '定位夹具',
  RobotDone: '四轴拧紧机',
  ScanOK: '气密检测仪',
  ExitClear: '出料光电',
}
export const duSettings: Settings & { du: DuSettings } = {
  delays: { PartPresent: 1200, Clamped: 600, RobotDone: 2200, ScanOK: 2400, ExitClear: 1200 },
  missing: [],
  du: { ngEvery: 2, passPa: 18, rejectPa: 56, firstSerial: 2401 },
}
export const duLabels: Record<Signal, string> = {
  ...labels,
  RobotDone: '拧紧完成',
  RobotReq: '拧紧请求',
  ScanReq: '气密请求',
  ScanOK: '检测完成',
  Release: '总成放行',
}
export const duSteps: Record<number, string> = {
  10: '总成上料',
  20: '定位夹紧',
  30: '四轴拧紧',
  40: '气密检测',
  50: '总成放行',
}
export const duFaults: Record<number, string> = {
  12: '上料超时',
  21: '托盘信号丢失',
  22: '定位超时',
  23: '夹紧信号丢失',
  31: '拧紧扭矩超限',
  32: '拧紧超时',
  41: '气密检测 NG',
  42: '气密仪应答超时',
  52: '出料超时',
  91: '工步异常',
}
export const channelName = (k: Signal, du: boolean) => (du ? duPins[k] : k)
export const duStatus = (f: Frame) => {
  const data = f.du!
  if (f.io.Alarm) return duFaults[data.fault] ?? '报警锁存'
  if (f.io.ExitClear && f.cycles) return '已放行'
  return duSteps[f.step] ?? '等待中'
}
