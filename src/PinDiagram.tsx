import type { TiaPart } from '../shared/workspace.ts'

// Use the original UID/pin references, including fan-out. Layout is derived,
// never interpreted as the order of PLC execution.
type Pin = TiaPart['pins'][number]
const width = 170
const gap = 44
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const key = (part: TiaPart, pin: Pin) => part.uid + '.' + pin.name
const power = 'power rail'
const title = (part: TiaPart) =>
  [
    part.uid,
    part.name,
    part.instance,
    ...part.options,
    ...part.pins.map((p) => p.name + ' = ' + p.links.join(', ')),
  ]
    .filter(Boolean)
    .join('\n')
function arrange(parts: TiaPart[]) {
  if (parts.length > 128) return
  const outputs = new Map<string, TiaPart>()
  for (const part of parts) for (const p of part.pins) if (p.out) outputs.set(key(part, p), part)
  const pending = new Set(parts)
  const ranks = new Map<TiaPart, number>()
  const heights: number[] = []
  const nodes = []
  while (pending.size) {
    const count = pending.size
    for (const part of pending) {
      const incoming = part.pins.filter((p) => !p.out)
      const outgoing = part.pins.filter((p) => p.out)
      const from = incoming
        .flatMap((p) => p.links)
        .map((link) => outputs.get(link))
        .filter((v): v is TiaPart => !!v)
      if (from.some((p) => pending.has(p))) continue
      const rank = from.reduce((r, p) => Math.max(r, ranks.get(p)! + 1), 0)
      pending.delete(part)
      ranks.set(part, rank)
      const contact = /^(P|N)?Contact$/.test(part.name)
      const coil = /^(S|R)?Coil$/.test(part.name)
      const symbol = contact || coil
      const height = symbol ? 84 : 48 + 24 * (incoming.length + outgoing.length)
      const x = 30 + rank * (width + gap),
        y = (heights[rank] ?? 4) + 12
      heights[rank] = y + height + 12
      const position = (pin: Pin) =>
        y +
        (symbol
          ? height / 2
          : 44 + 24 * (pin.out ? incoming.length + outgoing.indexOf(pin) : incoming.indexOf(pin)))
      nodes.push({ part, incoming, outgoing, position, contact, coil, symbol, height, x, y })
    }
    if (pending.size === count) return
  }
  const h = Math.max(...heights) + 4,
    w = heights.length * (width + gap) + 15
  if (h > 12000 || w > 12000) return
  const ports = new Map<string, { x: number; y: number }>()
  for (const node of nodes)
    for (const p of node.outgoing)
      ports.set(key(node.part, p), { x: node.x + width, y: node.position(p) })
  const edges: string[] = []
  let rail = false
  for (const node of nodes)
    for (const pin of node.incoming)
      for (const link of pin.links) {
        const dest = node.position(pin)
        if (link === power) {
          rail = true
          edges.push('M 8 ' + dest + ' H ' + node.x)
          continue
        }
        const src = ports.get(link)
        if (src) edges.push(['M', src.x, src.y, 'H', node.x - gap / 2, 'V', dest, 'H', node.x].join(' '))
      }
  return { nodes, w, h, rail, edges, ports }
}

export function PinDiagram({ parts }: { parts: TiaPart[] }) {
  const layout = arrange(parts)
  if (!layout) return <small>此网络过大或包含反馈，请展开下方指令与接线。</small>
  const { nodes, w, h, rail, edges, ports } = layout
  return (
    <div className="pin-diagram">
      <svg role="img" aria-label="原始网络接线图" width={w} height={h} viewBox={'0 0 ' + w + ' ' + h}>
        {rail && <path d={'M8 6 V' + (h - 6)} stroke="#234974" strokeWidth={3} />}
        {edges.map((d, i) => (
          <path key={i} d={d} stroke="#627f9f" strokeWidth={1.7} fill="none" />
        ))}
        {nodes.map(({ part, incoming, outgoing, x, y, position, height, symbol, coil }) => {
          const operand = (pin: string) => part.pins.find((p) => p.name === pin)?.links.join(', ') ?? ''
          const kind = part.name.length > (coil ? 4 : 7) ? part.name[0] : ''
          return (
            <g key={part.uid} transform={'translate(' + x + ' ' + y + ')'} fill="#244469">
              <title>{title(part)}</title>
              {symbol ? (
                <>
                  <text x={85} y={15} textAnchor="middle">
                    {clip(operand('operand'), 21)}
                  </text>
                  <path
                    d={
                      coil
                        ? 'M0 42 H68 M77 29 Q60 42 77 55 M93 29 Q110 42 93 55 M102 42 H170'
                        : 'M0 42 H74 M74 28 V56 M96 28 V56 M96 42 H170'
                    }
                    stroke="#274e78"
                    strokeWidth={2}
                    fill="none"
                  />
                  {part.options.includes('negated = operand') && (
                    <path d="M69 55 L101 29" stroke="#274e78" strokeWidth={2} />
                  )}
                  <text x={85} y={46} textAnchor="middle" fontWeight={700}>
                    {kind}
                  </text>
                  <text x={85} y={76} textAnchor="middle" fill="#5c7696">
                    {clip(operand('bit'), 20)}
                  </text>
                </>
              ) : (
                <>
                  <rect width={width} height={height} rx={4} fill="#f4f8ff" stroke="#9eb5d3" />
                  <text x={9} y={20} fontWeight={700}>
                    {clip(part.name + ' ' + part.instance, 20)}
                  </text>
                  {[...incoming, ...outgoing].map((p, i) => {
                    const label = p.links
                      .filter((s) => s !== power && !ports.has(s) && !/^\d+\./.test(s))
                      .join(', ')
                    const line = position(p) - y
                    return (
                      <g key={i}>
                        <circle cx={p.out ? width : 0} cy={line} r={3} fill="#4c709a" />
                        <text
                          x={p.out ? width - 10 : 10}
                          y={line + 4}
                          textAnchor={p.out ? 'end' : 'start'}
                        >
                          {part.options.includes('negated = ' + p.name) ? '¬ ' : ''}
                          {clip(p.name + (label ? '  ' + label : ''), 20)}
                        </text>
                      </g>
                    )
                  })}
                </>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
