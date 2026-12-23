import type { PlantDevice } from './plant.ts'
import { periodMs } from './iec.ts'

export type Reading = {
  ts: number
  seq: number
  quality: 'good' | 'bad' | 'uncertain'
  io: Record<string, boolean>
}
export type Estimate = {
  id: string
  name: string
  command: string
  feedback: string
  configuredMs: number
  effectiveMs: number
  missingSignals: string[]
  observedMs: number[]
  skipped: number
  gaps: number
  maxIntervalMs: number
  proposedMs?: number
  holdoutMs?: number
}

export function parseReadings(input: unknown): Reading[] {
  let rows: unknown = input
  if (typeof input === 'string') {
    if (input.length > 4000000) throw Error('记录过大，请分段校准')
    const text = input.replace(/^\uFEFF/, '').trim()
    if (text.startsWith('[')) rows = JSON.parse(text)
    else {
      const [header, ...lines] = text.split(/\r?\n/)
      const sep = header.includes('\t') ? '\t' : ','
      const keys = header.split(sep).map((k) => k.trim())
      if (
        keys.slice(0, 3).join(',') !== 'ts,seq,quality' ||
        keys.length < 5 ||
        new Set(keys.map((k) => k.toUpperCase())).size !== keys.length ||
        keys.slice(3).some((k) => !/^\w{1,128}$/.test(k))
      )
        throw Error('CSV 需以 ts,seq,quality 开头，随后是命令和反馈的信号名')
      if (lines.length > 20000) throw Error('最多导入 20000 条记录')
      rows = lines.map((line, i) => {
        const fields = line.split(sep).map((v) => v.trim())
        if (fields.length !== keys.length || !/^\d+$/.test(fields[0]) || !/^\d+$/.test(fields[1]))
          throw Error('CSV 第 ' + (i + 2) + ' 行格式错误')
        const io: Record<string, boolean> = Object.create(null)
        for (let j = 3; j < keys.length; j++) {
          const v = fields[j]
          if (v === '') continue
          if (!/^(0|1|true|false)$/i.test(v)) throw Error('CSV 第 ' + (i + 2) + ' 行存在非布尔值')
          io[keys[j]] = /^(1|true)$/i.test(v)
        }
        return { ts: Number(fields[0]), seq: Number(fields[1]), quality: fields[2], io }
      })
    }
  }
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 20000)
    throw Error('请提供 2 至 20000 个连续采样点')
  let last = -1,
    seq = -1
  return rows.map((row, i) => {
    if (
      !row ||
      !Number.isSafeInteger(row.seq) ||
      row.seq <= seq ||
      !Number.isSafeInteger(row.ts) ||
      row.ts <= last ||
      !['good', 'uncertain', 'bad'].includes(row.quality) ||
      !row.io ||
      Array.isArray(row.io) ||
      typeof row.io !== 'object' ||
      Object.values(row.io).some((v) => typeof v !== 'boolean')
    )
      throw Error('第 ' + (i + 1) + ' 个样本的序号、时间、质量或信号无效，时间与序号需递增')
    seq = row.seq
    last = row.ts
    return { ts: last, seq, quality: row.quality, io: row.io }
  })
}

function median(values: number[]) {
  const ordered = values.slice().sort((a, b) => a - b)
  return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2
}

// Fit on completed, bracketed rising edges. Do not connect samples across an
// unknown interval. Keep the last observed cycle outside of the fit.
export function calibrate(devices: PlantDevice[], samples: Reading[]): Estimate[] {
  return devices.map(({ id, name, command, feedback, delayMs, requires = [], resetBy }) => {
    const dependencies = [command, feedback, ...requires, ...(resetBy ? [resetBy] : [])]
    const missingSignals = dependencies.filter(
      (key) => !samples.some((row) => typeof row.io[key] === 'boolean'),
    )
    const observedMs: number[] = []
    let prev: Reading | undefined,
      start: number | undefined,
      skipped = 0,
      gaps = 0,
      maxIntervalMs = 0
    for (const row of samples) {
      const ok = row.quality === 'good' && dependencies.every((key) => typeof row.io[key] === 'boolean')
      if (!ok || (prev && (row.seq !== prev.seq + 1 || row.ts - prev.ts > 500))) {
        if (start !== undefined) skipped++
        start = undefined
        prev = undefined
        gaps++
      }
      if (!ok) continue
      if (prev) {
        maxIntervalMs = Math.max(maxIntervalMs, row.ts - prev.ts)
        const cmd = row.io[command],
          done = row.io[feedback]
        // Do not fit an actuator when its command waited on another
        // device, a reset, or an unobserved interlock.
        const ready = requires.every((key) => row.io[key]) && (!resetBy || !row.io[resetBy])
        if (!prev.io[command] && cmd) {
          if (ready && !prev.io[feedback] && !done) start = row.ts
          else skipped++
        }
        if (start !== undefined) {
          if (!ready) {
            start = undefined
            skipped++
          } else if (done && !prev.io[feedback]) {
            if (row.ts - start <= 120000) observedMs.push(row.ts - start)
            else skipped++
            start = undefined
          } else if (!cmd) {
            start = undefined
            skipped++
          }
        }
      }
      prev = row
    }
    if (start !== undefined) skipped++
    const holdoutMs = observedMs.at(-1)
    const proposedMs =
      observedMs.length >= 3
        ? Math.max(periodMs, Math.round(median(observedMs.slice(0, -1)) / periodMs) * periodMs)
        : undefined
    return {
      id,
      name,
      command,
      feedback,
      configuredMs: delayMs,
      effectiveMs: Math.max(1, Math.ceil(delayMs / periodMs)) * periodMs,
      missingSignals,
      observedMs,
      skipped,
      gaps,
      maxIntervalMs,
      proposedMs,
      holdoutMs,
    }
  })
}

export function sampleReadings() {
  const rows: Reading[] = []
  for (const delay of [2080, 2120, 2100, 2140]) {
    for (let step = -40; step <= delay + 40; step += 20) {
      const seq = rows.length
      rows.push({
        seq,
        ts: 1700000000000 + seq * 20,
        quality: 'good',
        io: {
          PartPresent: true,
          Clamped: true,
          RobotReq: step >= 0 && step < delay,
          RobotDone: step === delay,
        },
      })
    }
  }
  return rows
}
