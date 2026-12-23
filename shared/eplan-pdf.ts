import { heading, type DrawingPoint } from './eplan-table.ts'
import { physicalAddress } from './eplan.ts'

// PDF text coordinates are in a scale=1 page viewport with y increasing down the page.
export type Fragment = { text: string; x: number; y: number }
export function pagePoints(page: number, fragments: Fragment[]) {
  const lines: Fragment[][] = []
  for (const part of fragments.sort((a, b) => a.y - b.y)) {
    const last = lines.at(-1)
    if (last && part.y - last[0].y <= 1.8) last.push(part)
    else lines.push([part])
  }
  type Column = { x: number; key: NonNullable<ReturnType<typeof heading>> }
  let columns: Column[] = []
  const points: DrawingPoint[] = []
  for (const [i, parts] of lines.entries()) {
    parts.sort((a, b) => a.x - b.x)
    const text = parts.map((p) => p.text).join(' ')
    if (text.length > 8192) throw Error('第 ' + page + ' 页单行文本过长，请改用连接点表')
    const header = parts.flatMap(({ text, x }) => {
      const key = heading(text)
      return key ? [{ key, x }] : []
    })
    if (
      header.some((h) => h.key === 'address') &&
      header.some((h) => h.key === 'symbol') &&
      header.length <= 32
    ) {
      columns = header
      continue
    }
    // Do not parse arbitrary operands or terminal numbers as absolute PLC addresses.
    const matches = [
      ...text.matchAll(/(?<![\w%.])%?[IEQA](?:X?\d{1,8}\.[0-7]|[BWDL]\d{1,8})(?![\w.])/gi),
    ]
    for (const m of matches) {
      const p: DrawingPoint = {
        row: i + 1,
        page: '',
        device: '',
        terminal: '',
        symbol: '',
        address: m[0],
        direction: '',
        type: '',
        pdf: { page, text: text.slice(0, 512) },
      }
      // Group by a header only for a single address. Ambiguous lines carry no inferred binding.
      if (matches.length === 1 && columns.length) {
        for (const part of parts) {
          const nearest = columns.reduce((best, c) =>
            Math.abs(c.x - part.x) < Math.abs(best.x - part.x) ? c : best,
          )
          if (nearest.key === 'address' || part.text === p.address) continue
          p[nearest.key] = (p[nearest.key] + ' ' + part.text).trim().slice(0, 256)
        }
      } else if (matches.length === 1) {
        const tokens = text.split(/\s+/)
        const v = tokens[tokens.indexOf(p.address) + 1]
        p.type = tokens.find((s) => /^(BOOL|BYTE|D?WORD|D?INT|REAL)$/i.test(s)) ?? ''
        p.device = tokens.find((s) => /^(?:[=+]\S+)?-[A-Z]\S*\d/i.test(s)) ?? ''
        if (v && /^[a-z_]\w{0,62}$/i.test(v) && v !== p.type && !physicalAddress(v)) p.symbol = v
      }
      points.push(p)
      if (points.length > 10000) throw Error('单页地址数量超过 10,000 个')
    }
  }
  return points
}
