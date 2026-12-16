import type { Frame, Vendor } from './contract.ts'
import { createSimulation, defaultSettings, defaultSource } from './engine.ts'
import { devices, type Station } from './workspace.ts'

export const scanMs = 20
export const maxStations = 8
export const maxLineMs = 180_000
export type LineState = 'running' | 'starved' | 'blocked' | 'alarm'

// Timestamps are whole-line image indices. A transfer committed on a scan is
// visible in its next image. IDs describe this model run, never field data.
export type TrayVisit = {
  station: number
  enter: number
  exit?: number
  firstBlocked?: number
  blockedMs: number
  alarm?: number
}
export type Tray = { id: number; visits: TrayVisit[]; finished?: number }

export type LineRow = {
  id: string
  name: string
  vendor: Vendor
  frames: Frame[]
  states: LineState[]
  trayIds: number[]
  durationMs: Record<LineState, number>
}

export type LineResult = {
  ticks: number
  rows: LineRow[]
  /** buffers[i][t] is the occupancy between i and i+1 at time t * scanMs. */
  buffers: boolean[][]
  bufferIds: number[][]
  trays: Tray[]
  firstAlarm?: { index: number; tick: number; step: number; blocked: boolean }
  finished: number
  perHour: number
}

export function exampleLine(): Station[] {
  const make = (id: string, name: string, vendor: Vendor): Station => ({
    id,
    name,
    vendor,
    factory: '示例电池工厂',
    line: '模组托盘线',
    names: { ...devices },
    addresses: {},
    settings: structuredClone(defaultSettings),
    source: defaultSource(vendor),
  })
  const a = make('demo-tia', 'ST-10 模组转运', 'tia')
  const b = make('demo-tc', 'ST-20 装配复检', 'twincat')
  a.settings.delays.RobotDone = 1400
  a.settings.delays.ExitClear = 900
  return [a, b]
}

function atStation<T>(station: Station, callback: () => T): T {
  try {
    return callback()
  } catch (e) {
    throw Error(`${station.name} · ${e instanceof Error ? e.message : e}`)
  }
}

/** All stations sample the same buffer image. Outputs commit at the next tick.
 * A station reserves one tray for an entire cycle, including any alarm hold. */
export function runLine(stations: readonly Station[], durationMs = 60_000): LineResult {
  const count = stations.length
  if (count < 2 || count > maxStations) throw Error(`串联工位数应为 2 至 ${maxStations}`)
  if (stations.some((s) => s.factory !== stations[0].factory || s.line !== stations[0].line))
    throw Error('请选择同一工厂、同一产线的工位')
  if (new Set(stations.map((s) => s.id)).size !== count) throw Error('同一工位不能重复串联')
  if (
    !Number.isInteger(durationMs) ||
    durationMs < scanMs ||
    durationMs > maxLineMs ||
    durationMs % scanMs
  )
    throw Error(`仿真时长须为 ${scanMs} ms 的正整数倍，最长 ${maxLineMs / 1000} 秒`)

  const ticks = durationMs / scanMs
  const sims = stations.map((s) =>
    atStation(s, () => {
      const sim = createSimulation(s.source, s.settings)
      if (sim.frame.cycles !== 0 || sim.frame.step !== 10) throw Error('初始工步应为 10 且循环数为 0')
      return sim
    }),
  )
  const rows: LineRow[] = stations.map(({ id, name, vendor }) => ({
    id,
    name,
    vendor,
    frames: [],
    states: [],
    trayIds: [],
    durationMs: { running: 0, starved: 0, blocked: 0, alarm: 0 },
  }))
  const buffers: boolean[][] = Array.from({ length: count - 1 }, () => [false])
  const bufferIds = buffers.map((): number[] => [0])
  const trays: Tray[] = []
  const active: (Tray | undefined)[] = stations.map(() => undefined)
  const enter = (tray: Tray, i: number, tick: number) => {
    if (tray.visits.length !== i || active[i]) throw Error('托盘流转顺序不一致')
    tray.visits.push({ station: i, enter: tick, blockedMs: 0 })
    active[i] = tray
  }
  let firstAlarm: LineResult['firstAlarm']

  for (let tick = 0; tick <= ticks; tick++) {
    // Only the next image can be modified. A free slot is visible one tick later.
    if (tick < ticks) {
      if (!active[0]) {
        const tray = { id: trays.length + 1, visits: [] }
        trays.push(tray)
        enter(tray, 0, tick)
      }
      for (let i = 0; i < buffers.length; i++) {
        buffers[i].push(buffers[i][tick])
        bufferIds[i].push(bufferIds[i][tick])
      }
    }
    for (let i = 0; i < count; i++) {
      const sim = sims[i]
      const frame = sim.frame
      const row = rows[i]
      const upstream = buffers[i - 1]
      const downstream = buffers[i]
      const full = downstream?.[tick] ?? false
      const waiting = i > 0 && !active[i] && !upstream[tick]
      const state = frame.io.Alarm
        ? 'alarm'
        : waiting
          ? 'starved'
          : full && frame.io.Release
            ? 'blocked'
            : 'running'
      row.frames.push(frame)
      row.states.push(state)
      row.trayIds.push(active[i]?.id ?? 0)
      const visit = active[i]?.visits[i]
      if (visit && state === 'alarm') visit.alarm ??= tick
      if (visit && state === 'blocked') {
        visit.firstBlocked ??= tick
        if (tick < ticks) visit.blockedMs += scanMs
      }
      if (frame.io.Alarm && !firstAlarm)
        firstAlarm = { index: i, tick, step: frame.step, blocked: row.states[tick - 1] === 'blocked' }
      if (tick === ticks) continue
      row.durationMs[state] += scanMs
      if (waiting) continue
      if (!active[i]) {
        const incoming = trays[bufferIds[i - 1][tick] - 1]
        if (!incoming) throw Error('缓冲区缺少托盘标识')
        upstream[tick + 1] = false
        bufferIds[i - 1][tick + 1] = 0
        enter(incoming, i, tick + 1)
      }
      // Never force high. The station's own delays, missing signals and timers apply.
      const next = atStation(stations[i], () => sim.advance(full ? { ExitClear: false } : {}))
      const completed = frame.step === 50 && next.step === 10
      if (
        next.cycles !== frame.cycles + Number(completed) ||
        (completed && (full || !frame.io.Release || !next.io.ExitClear || next.io.Alarm))
      ) {
        throw Error(`${row.name} · ${(tick + 1) * scanMs} ms 放行握手与循环计数不一致`)
      }
      if (completed) {
        const tray = active[i]!
        if (next.cycles !== tray.id) throw Error('托盘编号与放行顺序不一致')
        tray.visits[i].exit = tick + 1
        if (downstream) {
          downstream[tick + 1] = true
          bufferIds[i][tick + 1] = tray.id
        } else tray.finished = tick + 1
        active[i] = undefined
      }
    }
  }
  const finished = rows[count - 1].frames[ticks].cycles
  return {
    ticks,
    rows,
    buffers,
    bufferIds,
    trays,
    firstAlarm,
    finished,
    perHour: (finished * 3_600_000) / durationMs,
  }
}
