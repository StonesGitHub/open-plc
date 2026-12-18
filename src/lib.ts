import type { Frame, Vendor, Signal, Input } from '../shared/contract.ts'
import { inputs, signals } from '../shared/contract.ts'
import type { Station } from '../shared/workspace.ts'
import { devices, validateStation } from '../shared/workspace.ts'
import { defaultSettings, defaultSource } from '../shared/engine.ts'
// The optional personal access token is kept in this tab's JS heap only.
let token = ''
export const authenticate = (value: string) => {
  token = value
}
export const authHeaders = (): Record<string, string> =>
  token ? { Authorization: 'Bearer ' + token } : {}
export async function api<T>(route: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const form = body instanceof FormData
  const res = await fetch(
    '/api/' + route,
    body === undefined
      ? { headers: authHeaders() }
      : {
          method: 'POST',
          signal,
          headers: {
            ...authHeaders(),
            'x-workspace': 'studio',
            ...(!form && { 'Content-Type': 'application/json' }),
          },
          body: form ? body : JSON.stringify(body),
        },
  )
  const json = await res.json()
  if (!res.ok) throw Error(json.error ?? '请求失败')
  return json as T
}
export const err = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function saveFile(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob(
      [
        data instanceof Uint8Array
          ? Uint8Array.from(data)
          : typeof data === 'string'
            ? data
            : JSON.stringify(data, null, 2),
      ],
      {
        type: 'application/octet-stream',
      },
    ),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
export const freshStation = (vendor: Vendor = 'tia'): Station => ({
  id: crypto.randomUUID(),
  factory: '电池工厂',
  line: '电池模组装配线',
  name: 'ST-20 托盘转运站',
  vendor,
  settings: structuredClone(defaultSettings),
  names: { ...devices },
  addresses: {},
  source: defaultSource(vendor),
})
export const cleanStation = (s: Station): Station => ({
  ...s,
  project: s.project && {
    ...s.project,
    sources: [],
    names: [],
    tiaPrograms: undefined,
    tiaSequences: undefined,
  },
})
export function parseStation(s: Station): Station {
  validateStation(s)
  return { ...s, id: crypto.randomUUID(), project: undefined, path: undefined }
}
export function blankFrame(): Frame {
  return {
    tick: 0,
    io: Object.fromEntries(signals.map((k) => [k, false])) as Record<Signal, boolean>,
    step: 0,
    cycles: 0,
    elapsed: 0,
  }
}
export const signalFor = (s: Signal): Input | undefined =>
  s === 'Alarm' ? undefined : inputs[signals.indexOf(s) % 5]
export const seconds = (tick: number) => (tick * 0.02).toFixed(2) + ' s'
export function clock(tick: number) {
  return (
    String(Math.floor(tick / 3000)).padStart(2, '0') +
    ':' +
    String(Math.floor(tick / 50) % 60).padStart(2, '0') +
    '.' +
    String((tick * 20) % 1000).padStart(3, '0')
  )
}
