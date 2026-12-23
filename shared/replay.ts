import { createBlock, fileLimit, type BlockRunner } from './block.ts'
import type { Drawing, Guard } from './diagram.ts'
import type { ScanReads } from './st.ts'
import type { TiaSequence } from './workspace.ts'

export type DiagramReplay = { text: string; tick?: number }

// Stage imported inputs on a separate instance. A bad last scan must never
// replace a valid live trace. Keep all samples, including those after failures.
export function loadReplay(source: string, replay: DiagramReplay) {
  const runner = createBlock(source)
  runner.load(replay.text)
  while (!runner.complete) runner.advance()
  const first = runner.trace.find((row) => row.mismatch)?.tick
  const tick = replay.tick ?? first ?? 1
  if (!Number.isInteger(tick) || tick < 0 || tick > runner.frame.tick)
    throw Error('指定拍次超出回放范围')
  return { runner, tick, first }
}

// Only the visible scan needs expression values. Re-run it on a private copy
// of the preceding state (including IEC instance memory), with its own inputs.
export function replayReads(drawing: Drawing, runner: BlockRunner, tick: number) {
  const reads: ScanReads = new Map()
  if (tick === 0) return reads
  const frame = runner.trace[tick]
  if (!frame) throw Error('指定拍次超出回放范围')
  const memory = runner.trace[tick - 1].values.slice()
  for (const { index } of runner.inputs) memory[index] = frame.values[index]
  drawing.program.execute(memory, reads)
  if (memory.length !== frame.values.length || memory.some((v, i) => v !== frame.values[i]))
    throw Error('图形重算结果与记录不符，已停止显示执行状态')
  return reads
}

export function guardResult({ test, choice, excluded, inverted }: Guard, reads?: ScanReads) {
  const value = reads?.get(test)
  if (value === undefined) return undefined
  if (choice === 'else') return !excluded!.includes(Number(value))
  if (choice !== undefined) return choice === value
  return inverted ? !value : !!value
}

// Bind external observations to the complete *displayed* topology. This is
// not proof of the deployed binary, timestamp or origin of a measurement.
export function graphTemplate(graph: TiaSequence) {
  return {
    format: 'openplc.graph-observation.v1',
    block: graph.name,
    topology: graph.nodes.map((n) => [
      n.id,
      n.label,
      n.initial,
      n.links.map((edge) => [edge.target, edge.kind, edge.port]),
    ]),
    kind: 'measurement',
    origin: '',
    periodMs: null,
    scans: [],
  }
}

function record(value: unknown, names: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => names.includes(key))
  )
}

export function loadGraphReplay(graph: TiaSequence, text: string) {
  if (text.length > fileLimit) throw Error('轨迹文件不得超过 8 MiB')
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw Error('需要 GRAPH 轨迹 JSON')
  }
  const template = graphTemplate(graph)
  if (
    !record(data, Object.keys(template)) ||
    data.format !== template.format ||
    data.block !== template.block ||
    JSON.stringify(data.topology) !== JSON.stringify(template.topology)
  )
    throw Error('GRAPH 记录版本、块名或拓扑不匹配，请使用本图的轨迹模板')
  const { kind, origin, periodMs, scans } = data
  if (
    (kind !== 'measurement' && kind !== 'synthetic') ||
    typeof origin !== 'string' ||
    !origin.trim() ||
    origin.length > 160 ||
    /[\x00-\x1f]/.test(origin)
  )
    throw Error('需要记录类别与来源说明')
  if (typeof periodMs !== 'number' || !Number.isFinite(periodMs) || periodMs <= 0 || periodMs > 60000)
    throw Error('扫描周期必须大于 0 且不超过 60,000 ms')
  if (!Array.isArray(scans) || scans.length < 1 || scans.length > 6000)
    throw Error('需要 1 至 6,000 拍外部记录')
  const known = new Set(graph.nodes.map((n) => n.id))
  function checked(ids: unknown, prefix: string, tick: number): string[] {
    if (
      !Array.isArray(ids) ||
      ids.length > known.size ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !id.startsWith(prefix) || !known.has(id))
    )
      throw Error('第 ' + tick + ' 拍的' + (prefix === 'S' ? '步' : '转移') + '号无效或重复')
    return ids
  }
  const frames = scans.map((scan, i) => {
    const tick = i + 1
    if (!record(scan, ['tick', 'steps', 'transitions']) || scan.tick !== tick)
      throw Error('轨迹必须从第 1 拍连续记录，请检查第 ' + tick + ' 拍')
    return {
      tick,
      steps: checked(scan.steps, 'S', tick),
      transitions: scan.transitions === undefined ? undefined : checked(scan.transitions, 'T', tick),
    }
  })
  return { kind, origin, periodMs, frames }
}
