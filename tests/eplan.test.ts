import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { freshStation } from '../src/lib.ts'
import { currentCatalog, compareEplan, physicalAddress, tagCatalog } from '../shared/eplan.ts'
import { readPointTable, readText } from '../shared/eplan-table.ts'
import { pagePoints } from '../shared/eplan-pdf.ts'

const example = (name: string) =>
  readPointTable(readFileSync(new URL('../examples/eplan-' + name + '.csv', import.meta.url), 'utf8'))
const sample = example('io')
const table = example('plc-tags')
const catalog = currentCatalog(freshStation())
const listed = tagCatalog(table, 'PLC 标签', catalog)

test('EPLAN 多语言表格保留工程页、位号、端子、原始行号与带引号文本', () => {
  const german =
    '\uFEFFsep=;\r\nSeitenname;BMK (vollständig);Anschlussbezeichnung;SPS-Adresse;Symbolische Adresse (automatisch);Datentyp;E/A\r\n12;"=A;\n+B-K1";X:1;E 0.1;Freigabe;BOOL;E\r\n13;-K2;X:2;A0.0;"Tür ""zu""";BOOL;A'
  const parsed = readPointTable(german)
  assert.deepEqual(parsed[0], {
    symbol: 'Freigabe',
    address: 'E 0.1',
    row: 3,
    device: '=A;\n+B-K1',
    terminal: 'X:1',
    type: 'BOOL',
    direction: 'E',
    page: '12',
  })
  assert.equal(parsed[1].row, 5)
  assert.equal(parsed[1].symbol, 'Tür "zu"')
  const utf16 = Buffer.from(
    '\uFEFFPage\tDT (full)\tPLC address\tSymbolic address\tData type\n8\t-B1\t%IX00.0\tpartpresent\tBoolean',
    'utf16le',
  )
  const points = readPointTable(readText(utf16))
  assert.equal(points[0].device, '-B1')
  assert.equal(compareEplan(points, listed)[0].status, '字段相符')
  assert.equal(sample[0].page, '=PK+01/12')
})

test('损坏的表格、歧义字段、错误编码必须拒绝', () => {
  for (const text of [
    'Symbol,Name,Address\nA,B,Q0.0',
    'Symbol;PLC Address\nS;Q0.0;extra',
    'Symbol,Address\n"S,Q0.0',
    '备注\n无表头',
    'Symbol\n',
    'Symbol\n\0',
    'Symbol\n' + 'x'.repeat(257),
  ])
    assert.throws(() => readPointTable(text))
  assert.throws(() => readText(new Uint8Array([0xff, 0x41])), /编码/)
})

test('PLC 侧仅可使用真实填入或导入的地址，不使用虚拟机架地址', () => {
  assert.equal(catalog.points.find((p) => p.symbol === 'PartPresent')?.address, '')
  const results = compareEplan(sample, catalog)
  assert.equal(results[0].status, '待核实')
  assert.ok(results[0].issues.includes('PLC 未提供地址'))
  assert.equal(results[0].plc?.declaration, 4)
  assert.ok(results[0].plc?.uses.some((u) => u.network))
  assert.ok(results[1].issues.includes('类型不同'))
  assert.ok(results[2].issues.includes('方向不同'))
  assert.ok(results[9].issues.includes('图纸地址重复'))
  assert.ok(results[10].issues.includes('图纸地址重复'))
  assert.equal(results[11].status, '仅图纸')
  assert.ok(results.some((r) => r.status === '仅 PLC' && r.plc?.symbol === 'Alarm'))
  assert.ok(!results.some((r) => r.status === '字段相符'))
  const station = freshStation()
  station.addresses.PartPresent = '%I0.0'
  const manual = compareEplan(sample, currentCatalog(station))
  assert.equal(manual[0].status, '待核实')
  assert.equal(manual[0].plc?.scope, '工位手填地址')
  assert.equal(compareEplan(sample, { points: [], note: '' })[0].status, '待核实')
})

test('比较实物点表时同名优先，缺项、冲突、重复、类型和地址位宽独立检查', () => {
  const results = compareEplan(sample, listed)
  assert.equal(results.filter((r) => r.status === '字段相符').length, 7)
  assert.equal(results[0].plc?.declaration, 4)
  assert.ok(results[1].issues.includes('图纸位宽与类型矛盾'))
  assert.ok(results[2].issues.includes('地址不同'))
  assert.ok(results[10].issues.includes('同址异名'))
  const physical = physicalAddress('%QX03.1')
  assert.deepEqual(physical, physicalAddress('A3.1'))
  assert.deepEqual(physicalAddress('EW24'), physicalAddress('%IW24'))
  for (const address of ['%Q0.8', '%QX*', 'M1.2', '%IW3.1', '%Q0', 'GVL.Flag'])
    assert.equal(physicalAddress(address), undefined)
  const collision = compareEplan(
    sample,
    tagCatalog([...table, { ...table[0], address: '%I3.4' }], 'PLC', catalog),
  )
  assert.equal(collision[0].status, '冲突')
  assert.equal(collision[0].plc, undefined)
  const swapped = compareEplan([{ ...sample[0], address: '%I0.1' }], listed)[0]
  assert.equal(swapped.plc?.symbol, 'PartPresent')
  assert.ok(swapped.issues.includes('该地址另有 PLC 符号'))
  const malformed = compareEplan([{ ...sample[0], direction: 'Q' }], listed)[0]
  assert.ok(malformed.issues.includes('图纸方向与地址矛盾'))
  for (const partial of [
    { type: '' },
    { direction: '?' },
    { address: '' },
    { symbol: '' },
    { address: '%IX0.9' },
  ])
    assert.equal(compareEplan([{ ...sample[0], ...partial }], listed)[0].status, '待核实')
  const word = { ...sample[0], type: 'DWORD', address: '%IW4' }
  assert.equal(compareEplan([word], tagCatalog([word], 'PLC', catalog))[0].status, '冲突')
})

test('只从活动语句提取当前块网络引用，静态 AT 声明不声称已复核', () => {
  const station = freshStation('twincat')
  station.source = [
    'FUNCTION_BLOCK FB_Motor',
    'VAR_INPUT',
    ' Start, Spare : BOOL;',
    'END_VAR',
    'VAR_OUTPUT',
    ' Motor : BOOL;',
    'END_VAR',
    'IF Start THEN',
    ' Motor := (* Spare *) Start; // Spare',
    'END_IF;',
    'END_FUNCTION_BLOCK',
  ].join('\r\n')
  const result = currentCatalog(station)
  assert.deepEqual(result.points[0].uses, [{ line: 9, network: 1 }])
  assert.deepEqual(result.points[1].uses, [])
  assert.deepEqual(result.points[2].uses, [{ line: 9, network: 1 }])
  station.source =
    'VAR_GLOBAL\n(*\n  Ghost AT %I3.0 : BOOL;\n*)\n  PartPresent AT %IX0.0 : BOOL;\nEND_VAR'
  const fallback = currentCatalog(station)
  assert.equal(fallback.points.length, 1)
  assert.equal(fallback.points[0].declaration, 5)
  assert.equal(compareEplan(sample, fallback)[0].status, '待核实')
})

test('PDF 识别文字位置、页码和符号，同一行多个地址不猜测符号，推测结果不作相符', () => {
  const lines = pagePoints(4, [
    { x: 95, y: 100, text: 'PLC Address' },
    { x: 215, y: 100, text: 'Symbol' },
    { x: 10, y: 100, text: 'DT' },
    { x: 340, y: 100, text: 'Type' },
    { x: 219, y: 112, text: 'PartPresent' },
    { x: 12, y: 112.6, text: '-B1' },
    { x: 340, y: 112, text: 'BOOL' },
    { x: 95, y: 112, text: '%I0.0' },
    { x: 200, y: 130, text: '%Q0.2  %Q0.3' },
    { x: 200, y: 145, text: 'I0.8_ABC  M2.2' },
  ])
  assert.equal(lines.length, 3)
  assert.equal(lines[0].device, '-B1')
  assert.equal(lines[0].symbol, 'PartPresent')
  assert.equal(lines[0].pdf?.page, 4)
  assert.equal(lines[1].symbol, '')
  assert.equal(lines[2].address, '%Q0.3')
  assert.equal(compareEplan(lines, listed)[0].status, '待核实')
  const loose = pagePoints(2, [{ x: 10, y: 1, text: '-B2   %IX4.1    Enabled    BOOL' }])
  assert.equal(loose[0].symbol, 'Enabled')
  assert.equal(loose[0].device, '-B2')
})

test('字节寻址的跨位宽重叠降为待核实，分离输入输出且不吞掉完全重复的冲突', () => {
  const list = [
    { ...sample[0], symbol: 'Analog', address: '%IW2', type: 'INT' },
    { ...sample[0], symbol: 'Bit', address: '%IX3.7' },
    { ...sample[0], symbol: 'Safe', address: '%I4.0' },
    { ...sample[0], symbol: 'Enable', address: '%Q3.7', direction: 'Q' },
  ]
  const results = compareEplan(list, tagCatalog(list, 'fixture', catalog))
  assert.deepEqual(
    results.map((r) => r.status),
    ['待核实', '待核实', '字段相符', '字段相符'],
  )
  assert.match(results[1].issues.join(' '), /IW2 范围重叠/)
})
