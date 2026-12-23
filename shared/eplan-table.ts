// Read the exported fields as evidence. Preserve original spelling, row and device references.
export type DrawingPoint = {
  symbol: string
  address: string
  type: string
  direction: string
  device: string
  terminal: string
  page: string
  row: number
  // For PDF text extraction: physical PDF page and the text surrounding the address.
  pdf?: { page: number; text: string }
}
type Field = Exclude<keyof DrawingPoint, 'row' | 'pdf'>

const headings: Record<Field, string[]> = {
  symbol: [
    '符号地址',
    '符号地址自动',
    '符号名称',
    '符号名',
    '变量名',
    '变量名称',
    'PLC变量',
    'PLC变量名',
    '信号名称',
    '符号',
    'Symbol',
    'Symbolic address',
    'Symbolic address automatic',
    'Symbolic name',
    'Signal name',
    'Variable',
    'Tag',
    'Tag name',
    'Name',
    'Symbolische Adresse',
    'Symbolische Adresse automatisch',
    'Variablenname',
  ],
  address: [
    '地址',
    'PLC地址',
    'I/O地址',
    '逻辑地址',
    '绝对地址',
    'PLC Address',
    'Logical address',
    'Absolute address',
    'Address',
    'SPS-Adresse',
    'Adresse',
    'Logische Adresse',
  ],
  type: ['数据类型', 'PLC数据类型', '类型', 'Type', 'Data type', 'PLC data type', 'Datentyp'],
  direction: [
    '方向',
    '输入输出',
    'I/O',
    'I/O方向',
    'IO类型',
    'Direction',
    'I/O type',
    'Signal direction',
    'Richtung',
    'E/A',
    'E/A-Typ',
  ],
  device: [
    '设备标识符',
    '设备标识符完整',
    '设备标识符可见',
    '设备位号',
    '位号',
    '设备编号',
    'Device tag',
    'Device',
    'DT',
    'DT full',
    'DT visible',
    'BMK',
    'BMK vollständig',
    'BMK sichtbar',
    'Betriebsmittelkennzeichen',
  ],
  terminal: [
    '连接点代号',
    '连接点名称',
    '引脚',
    '端子号',
    '端子',
    '通道',
    'Pin',
    'Terminal',
    'Channel',
    'Connection point designation',
    'Anschlussbezeichnung',
    'Kanal',
  ],
  page: [
    '页',
    '页码',
    '图纸页码',
    '页名称',
    '页名',
    '所在页',
    'Page',
    'Page name',
    'Page number',
    'Sheet',
    'Seite',
    'Seitenname',
    'Seitennummer',
  ],
}
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s()\[\]_:./-]/gu, '')
const aliases = new Map(
  Object.entries(headings).flatMap(([key, labels]) =>
    labels.map((s) => [normalize(s), key as Field] as const),
  ),
)
export function heading(label: string) {
  return aliases.get(normalize(label))
}

// Quoting and line counting follow spreadsheet exports (including embedded line breaks).
function rows(text: string, delimiter: string) {
  const out: { row: number; cells: string[] }[] = []
  let quoted = false,
    closed = false,
    value = '',
    cells: string[] = [],
    line = 1,
    row = 1
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n'
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"'
        i++
      } else if (quoted) {
        closed = true
        quoted = false
      } else if (!value && !closed) quoted = true
      else throw Error('第 ' + line + ' 行引号位置无效')
    } else if (!quoted && (c === delimiter || c === '\n')) {
      cells.push(value.trim())
      if (cells.length > 128) throw Error('每行最多支持 128 列')
      value = ''
      closed = false
      if (c === '\n') {
        if (cells.some(Boolean)) out.push({ row, cells })
        if (out.length > 10025) throw Error('表格超过 10,000 个点，请按 PLC 分开导出')
        cells = []
        row = line + 1
      }
    } else if (!closed) {
      value += c
      if (value.length > 4096) throw Error('第 ' + line + ' 行字段过长')
    } else if (!/\s/.test(c)) throw Error('第 ' + line + ' 行引号后应为分隔符')
    if (c === '\n') line++
  }
  if (quoted) throw Error('第 ' + row + ' 行缺少结束引号')
  return out
}

export function readPointTable(source: string): DrawingPoint[] {
  if (source.length > 4 * 1024 * 1024 || source.includes('\0')) throw Error('表格无效或超过 4 MiB')
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const separator = text.match(/^sep=([;,\t])\n/i)?.[1]
  const firstLines = text.split('\n', 25)
  // Prefer a recognizable header over punctuation in a title or equipment tag.
  const choices = (separator ? [separator] : ['\t', ';', ','])
    .map((d) => ({
      d,
      weight: Math.max(
        ...firstLines.map(
          (line) =>
            line
              .slice(0, 8192)
              .split(d, 129)
              .filter((label) => heading(label.trim().replace(/^"|"$/g, ''))).length,
        ),
      ),
    }))
    .sort((a, b) => b.weight - a.weight)
  const records = rows(separator ? text.slice(5) : text, choices[0].d)
  const start = records
    .slice(0, 24)
    .findIndex(({ cells }) => cells.some((c) => ['address', 'symbol'].includes(heading(c) ?? '')))
  if (start < 0) throw Error('未找到“PLC 地址”或“符号地址”表头，请参考模板导出。')
  const fields = records[start].cells.map(heading)
  fields.forEach((field, i) => {
    if (field && fields.indexOf(field) !== i)
      throw Error('存在多个“' + headings[field][0] + '”列，请保留要核对的一列')
  })
  const body = records.slice(start + 1)
  if (!body.length || body.length > 10000) throw Error('需要 1 至 10,000 个数据行')
  return body.map(({ cells, row }) => {
    if (cells.length !== fields.length)
      throw Error('第 ' + row + ' 行列数与表头不符，请核对分隔符与引号')
    const point: DrawingPoint = {
      row,
      symbol: '',
      address: '',
      type: '',
      direction: '',
      page: '',
      device: '',
      terminal: '',
    }
    fields.forEach((field, i) => {
      if (!field) return
      if (cells[i].length > 256) throw Error('第 ' + row + ' 行点位字段超过 256 个字符')
      point[field] = cells[i]
    })
    return point
  })
}

export function readText(bytes: Uint8Array, encoding = 'utf-8') {
  if (bytes[0] === 255 && bytes[1] === 254) encoding = 'utf-16le'
  if (bytes[0] === 254 && bytes[1] === 255) encoding = 'utf-16be'
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    throw Error('表格编码无效，请选择正确编码重新导入，或另存为 UTF-8。')
  }
}
