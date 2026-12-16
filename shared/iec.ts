import type { Value } from './st.ts'

export const standardBlocks = ['TON', 'TOF', 'TP', 'R_TRIG', 'F_TRIG'] as const
export type StandardBlock = (typeof standardBlocks)[number]
export type Instance = {
  name: string
  kind: StandardBlock | 'IEC_TIMER'
  q: number
  et?: number
  state: number
  qualified: boolean
}
export const periodMs = 20
export const timeMax = 2147483647
const units: Record<string, number> = { D: 86400000, H: 3600000, M: 60000, S: 1000, MS: 1 }
export function timeMs(text: string) {
  const body = text.toUpperCase().replace(/^(TIME|T)#/, '')
  const pattern = /(\d+)(MS|D|H|M|S)/y
  let offset = 0,
    total = 0,
    last = Infinity
  while (offset < body.length) {
    pattern.lastIndex = offset
    const match = pattern.exec(body)
    if (!match || units[match[2]] >= last) return NaN
    last = units[match[2]]
    offset = pattern.lastIndex
    if (body[offset] === '_' && offset + 1 < body.length) offset++
    total += Number(match[1]) * last
  }
  return body && Number.isSafeInteger(total) && total <= timeMax ? total : NaN
}
// All persistent state belongs to the FB's memory, including the clock. A
// program may be shared across stations or replayed with a fresh memory image.
export function allocate(instance: Instance, initial: Value[]) {
  instance.state = initial.length
  initial.push(instance.kind === 'F_TRIG')
  if (instance.et !== undefined) initial.push(-1, 0)
}
export function callStandard(
  instance: Instance,
  m: Value[],
  now: number,
  input: boolean,
  preset: number,
  line: number,
) {
  const { kind, state, q, et } = instance
  const previous = m[state] as boolean
  if (kind === 'R_TRIG' || kind === 'F_TRIG') {
    m[q] = kind === 'R_TRIG' ? input && !previous : !input && previous
    m[state] = input
    return
  }
  if (!Number.isInteger(preset) || preset <= 0 || preset > timeMax)
    throw Error('第 ' + line + ' 行 · ' + instance.name + ' 的 PT 必须是正 TIME')
  let start = m[state + 1] as number
  const reset = kind === 'TON' ? !input : kind === 'TOF' ? input : false
  const begin = kind === 'TOF' ? previous && !input : !previous && input
  if (reset) {
    start = -1
  } else if (start === -1 && begin) {
    start = now
    m[state + 2] = preset
  } else if (start !== -1 && preset !== m[state + 2]) {
    throw Error('第 ' + line + ' 行 · ' + instance.name + ' 计时期间更改了 PT，请先复位该定时器')
  }
  const elapsed = start === -1 ? 0 : Math.min(now - start, preset)
  if (kind === 'TP' && !input && elapsed >= preset) start = -1
  m[state] = input
  m[state + 1] = start
  m[et!] = start === -1 ? 0 : elapsed
  m[q] =
    kind === 'TON'
      ? input && elapsed >= preset
      : kind === 'TOF'
        ? input || (start !== -1 && elapsed < preset)
        : start !== -1 && elapsed < preset
}
