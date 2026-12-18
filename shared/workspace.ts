import { dint, validateConfig, type JobConfig, type JobRecord } from './job-contract.ts'
import type { SilEvidence } from './sil.ts'
import type { Frame, Input, Signal, Vendor, Settings, Overrides, ScenarioResult } from './contract.ts'
import { inputs, outputs, signals } from './contract.ts'
export const labels: Record<Signal, string> = {
  PartPresent: '托盘到位',
  Clamped: '夹紧到位',
  RobotDone: '机器人完成',
  ScanOK: '扫码通过',
  ExitClear: '出口清空',
  Conveyor: '输送启动',
  Clamp: '夹紧指令',
  RobotReq: '机器人请求',
  ScanReq: '扫码触发',
  Release: '托盘放行',
  Alarm: '故障报警',
}
export const devices: Record<Input, string> = {
  PartPresent: '辊筒输送线',
  Clamped: '定位夹具',
  RobotDone: '六轴机器人',
  ScanOK: '视觉扫码器',
  ExitClear: '出料检测',
}
export const platforms = { tia: 'TIA Portal', twincat: 'TwinCAT 3' }
export const controllers = { tia: 'SIMATIC S7-1500', twincat: 'TwinCAT CX 系列' }
export function address(vendor: Vendor, signal: Signal) {
  const i = [...inputs, ...outputs].indexOf(signal),
    input = i < 5
  return vendor === 'tia' ? '%' + (input ? 'I' : 'Q') + '0.' + (input ? i : i - 5) : 'GVL.' + signal
}
export type TiaSequence = {
  name: string
  nodes: {
    id: string
    label: string
    initial: boolean
    links: { target: string; kind: string; port: string }[]
  }[]
}
export type TiaPart = {
  uid: number
  name: string
  instance: string
  options: string[]
  pins: { name: string; out: boolean; links: string[] }[]
}
export type TiaNetwork = {
  number: number
  title: string
  lines: string[]
  parts: TiaPart[]
  path?: string
}
export type TiaProgram = {
  name: string
  cpu: string
  tags: { name: string; address: string; type: string }[]
  dbs: string[]
  blocks: {
    name: string
    kind: string
    language: string
    reason?: string
    networks: TiaNetwork[]
    path?: string
  }[]
}
export type Project = {
  id: string
  vendor: Vendor
  filename: string
  digest: string
  names: string[]
  sources: { path: string; text: string; format?: string; fromDatabase?: boolean }[]
  diagramFormat?: string
  tiaPrograms?: TiaProgram[]
  tiaSequences?: TiaSequence[]
  notes: string[]
  buildable: boolean
  tiaBlock?: { plc: string; groups: string[]; block: string }
}
export type Station = {
  id: string
  name: string
  line: string
  factory: string
  vendor: Vendor
  settings: Settings
  names: Record<Input, string>
  addresses: Partial<Record<Signal, string>>
  source: string
  project?: Project
  path?: string
  jobConfig?: JobConfig
}
export type Proposal = {
  jobConfig?: JobConfig
  message: string
  code?: string
  vendor?: Vendor
  mode?: string
}
export type Snapshot = {
  station: Station
  frame: Frame
  trace: Frame[]
  overrides: Overrides
  suite?: ScenarioResult[]
  field?: unknown
  sil?: SilEvidence
  job?: JobRecord
}
export type Ticket = {
  id: string
  note: string
  author: string
  owner: string
  created: string
  snapshot: Snapshot
  actions: { state: string; actor: string; date: string; comment: string }[]
}

export function validateStation(s: Station) {
  if (s.jobConfig !== undefined) validateConfig(s.jobConfig)
  // Keep the instrument inputs independent of the limit in the running FB.
  // A test may intentionally place either input on either side of that limit.
  const du = s.settings?.du
  if (du !== undefined) {
    if (!du || typeof du !== 'object' || Array.isArray(du)) throw Error('DU 测量设置无效')
    if (!dint(du.ngEvery) || du.ngEvery < 0 || du.ngEvery > 10000)
      throw Error('DU 异常样本间隔应为 0 至 10000 的整数')
    if (!dint(du.firstSerial) || du.firstSerial < 1)
      throw Error('DU 起始序列号应为 1 至 2147483647 的整数')
    if (![du.passPa, du.rejectPa].every((n) => dint(n) && n >= 0))
      throw Error('DU 常规压降和异常压降应为 0 至 2147483647 的整数')
  }
  const origin = s.project?.tiaBlock
  if (
    origin !== undefined &&
    (!origin ||
      s.vendor !== 'tia' ||
      !Array.isArray(origin.groups) ||
      origin.groups.length > 32 ||
      ![origin.plc, ...origin.groups, origin.block].every(
        (v) => typeof v === 'string' && v.trim() && v.length <= 256 && !/[\x00-\x1f/\\]/.test(v),
      ))
  )
    throw Error('TIA 块来源无效')
  if (
    !['tia', 'twincat'].includes(s.vendor) ||
    ![s.factory, s.name, s.line].every((n) => typeof n === 'string' && n.trim() && n.length <= 80) ||
    typeof s.source !== 'string' ||
    s.source.length > 1048576 ||
    !s.addresses ||
    typeof s.addresses !== 'object' ||
    Array.isArray(s.addresses) ||
    signals.some((k) => s.addresses[k] !== undefined && typeof s.addresses[k] !== 'string') ||
    !inputs.every(
      (k) =>
        typeof s.names?.[k] === 'string' &&
        s.names[k].trim() &&
        s.names[k].length <= 30 &&
        Number.isInteger(s.settings?.delays?.[k]) &&
        s.settings.delays[k] >= 0 &&
        s.settings.delays[k] <= 120000,
    ) ||
    !inputs.every((k) => {
      const n = s.settings?.dropEvery?.[k] ?? 0
      return Number.isInteger(n) && n >= 0 && n <= 10000
    }) ||
    !Array.isArray(s.settings?.missing) ||
    !s.settings.missing.every((i) => inputs.includes(i))
  )
    throw Error('请检查工位名称、程序和设备参数')
}
