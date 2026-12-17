export type Vendor = 'tia' | 'twincat'
export const inputs = ['PartPresent', 'Clamped', 'RobotDone', 'ScanOK', 'ExitClear'] as const
export const outputs = ['Conveyor', 'Clamp', 'RobotReq', 'ScanReq', 'Release', 'Alarm'] as const
export const signals = [...inputs, ...outputs] as const
export type Input = (typeof inputs)[number]
export type Signal = (typeof signals)[number]
export type Overrides = Partial<Record<Input, boolean>>
export type DuSettings = { ngEvery: number; passPa: number; rejectPa: number; firstSerial: number }
export type DuFrame = {
  serial: number
  decayPa: number
  limitPa: number
  fault: number
  torques: number[] // 0.1 N·m per count, zero until the corresponding axis replies
}
export type Settings = {
  // Every automatic input has its own actuator/feedback latency in milliseconds.
  delays: Record<Input, number>
  // A missing device never returns true, unless overridden manually.
  missing: Input[]
  // Deterministic intermittent fault on every Nth tray, 0 disables it.
  dropEvery?: Partial<Record<Input, number>>
  du?: DuSettings
}
export type Frame = {
  positionMm?: number // Physical clamp position in the optional single-axis experiment.
  tick: number // 20ms per tick, begins at 0
  io: Record<Signal, boolean>
  forced?: Overrides
  du?: DuFrame
  step: number
  cycles: number
  elapsed: number // ms spent in current step
}
export interface Simulation {
  frame: Frame
  advance(overrides?: Overrides, measured?: DuFrame): Frame // returns fresh immutable snapshot
}
export type ScenarioResult = { name: string; ok: boolean; detail: string; tick: number }
