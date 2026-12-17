import { periodMs } from './iec.ts'

export type AxisConfig = {
  strokeMm: number
  speedMmS: number
  thresholdMm: number
  jammed: boolean
}

export function validateAxis(config: AxisConfig) {
  const { strokeMm, speedMmS, thresholdMm, jammed } = config
  if (![strokeMm, speedMmS, thresholdMm].every((n) => Number.isFinite(n) && n > 0))
    throw Error('夹具行程、速度和到位阈值必须是有限正数')
  if (thresholdMm > strokeMm) throw Error('到位阈值不能超过夹具行程')
  if (typeof jammed !== 'boolean') throw Error('卡死设置必须是布尔值')
}

/** Single-acting clamp with equal extension and return speeds. */
export function createAxis(config: AxisConfig) {
  validateAxis(config)
  const { strokeMm, speedMmS, thresholdMm, jammed } = config
  // Count scans from the last hard stop to avoid accumulating floating point drift.
  let origin = 0
  let ticks = 0
  let positionMm = 0
  return {
    get positionMm() {
      return positionMm
    },
    advance(clamp: boolean) {
      if (!jammed) ticks += clamp ? 1 : -1
      const delta = (ticks * periodMs * speedMmS) / 1000
      const next = origin + delta
      // Snap rounding noise at sensor and stop boundaries, including on retraction.
      const tolerance =
        Number.EPSILON * Math.min(strokeMm, Math.max(origin, Math.abs(delta))) * 4
      if (next <= tolerance) positionMm = 0
      else if (next >= strokeMm - tolerance) positionMm = strokeMm
      else if (Math.abs(next - thresholdMm) <= tolerance) positionMm = thresholdMm
      else positionMm = next
      if (positionMm === 0 || positionMm === strokeMm) {
        origin = positionMm
        ticks = 0
      }
      return positionMm >= thresholdMm
    },
  }
}
