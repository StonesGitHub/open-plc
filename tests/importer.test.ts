import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { inspect } from '../server/importer.ts'
import { defaultSource, toTcPou } from '../shared/engine.ts'

// Synthetic fixtures only. A build candidate still requires vendor verification.
function zip(files: Record<string, string | Uint8Array>) {
  const payload = Object.fromEntries(
    Object.entries(files).map(([name, x]) => [name, typeof x === 'string' ? strToU8(x) : x]),
  )
  return Buffer.from(zipSync(payload))
}

test('TIA 工程入口、原生归档、SCL 和完整工程 ZIP 分开标明', () => {
  const binary = Buffer.from([0x81, 0, 0xff])
  const entry = inspect('Line.ap20', binary)
  assert.equal(entry.vendor, 'tia')
  assert.equal(entry.buildable, false)
  assert.deepEqual(entry.sources, [])
  const archive = inspect('Line.zap20', binary)
  assert.ok(archive.buildable)
  assert.deepEqual(archive.sources, [])
  assert.ok(archive.notes.length)
  const text = defaultSource('tia')
  const project = inspect(
    'Line.zip',
    zip({
      'Line/Line.ap20': binary,
      'Line/Blocks/FB_PackCell.scl': text,
      'Line/Other.bin': binary,
    }),
  )
  assert.equal(project.vendor, 'tia')
  assert.ok(project.buildable)
  assert.deepEqual(project.sources, [{ path: 'Line/Blocks/FB_PackCell.scl', text }])
  assert.deepEqual(project.names, ['Line/Line.ap20', 'Line/Blocks/FB_PackCell.scl'])
  assert.ok(!inspect('block.scl', Buffer.from(text)).buildable)
})

test('其他 TIA 版本允许留存，不能声称可由 V20 编译桥直接编译', () => {
  assert.ok(!inspect('old.zap15_1', Buffer.from([1])).buildable)
  assert.ok(!inspect('older.zip', zip({ 'older.ap19': 'reference' })).buildable)
  assert.ok(!inspect('newer.zap21', Buffer.from([1])).buildable)
})

test('TwinCAT 归档按工程层级和内部文件判断编译候选', () => {
  const xml = toTcPou(defaultSource('twincat'))
  const plc = { 'PLC/Cell.plcproj': 'reference', 'PLC/FB_PackCell.TcPOU': xml }
  const solution = zip({ ...plc, 'Cell.sln': 'reference', 'Cell.tsproj': 'reference' })
  for (const filename of ['Cell.tnzip', 'Cell.zip']) {
    const p = inspect(filename, solution)
    assert.equal(p.vendor, 'twincat')
    assert.ok(p.buildable)
    assert.equal(p.sources.length, 1)
    assert.match(p.sources[0].text, /FUNCTION_BLOCK FB_PackCell/)
    assert.match(p.sources[0].text, /END_FUNCTION_BLOCK$/)
    assert.ok(p.notes.some((note) => note.includes('POU')))
  }
  assert.ok(!inspect('partial.tszip', zip({ ...plc, 'Cell.tsproj': 'reference' })).buildable)
  assert.ok(!inspect('partial.tpzip', zip(plc)).buildable)
})

test('只提取 ST 主体及声明，保留缺少 ST、损坏文件和方法的提示', () => {
  const decl = 'PROGRAM MAIN\nVAR\n    x : BOOL;\nEND_VAR'
  const xml =
    '<TcPlcObject><POU><Declaration>' +
    decl +
    '</Declaration><Implementation><ST><![CDATA[x := FALSE;]]></ST></Implementation><Method><Implementation><ST>x := TRUE;</ST></Implementation></Method></POU></TcPlcObject>'
  const p = inspect(
    'sources.zip',
    zip({
      'MAIN.TcPOU': xml,
      'graph.TcPOU': xml.replace('<ST><![CDATA[x := FALSE;]]></ST>', '<LD/>'),
      'tags.TcGVL':
        '<TcPlcObject><GVL><Declaration>VAR_GLOBAL END_VAR</Declaration></GVL></TcPlcObject>',
      'format.TcDUT':
        '<TcPlcObject><DUT><Declaration>TYPE T : DINT; END_TYPE</Declaration></DUT></TcPlcObject>',
      'broken.TcPOU': '<unclosed>',
    }),
  )
  assert.deepEqual(
    p.sources.map((x) => x.text),
    [decl + '\nx := FALSE;\nEND_PROGRAM', 'VAR_GLOBAL END_VAR', 'TYPE T : DINT; END_TYPE'],
  )
  assert.ok(p.notes.some((n) => n.includes('graph.TcPOU')))
  assert.ok(p.notes.some((n) => n.includes('broken.TcPOU')))
})

test('按原始字节计算摘要，正确处理带 BOM 的 UTF-16 SCL', () => {
  const text = '// 托盘转运\r\n' + defaultSource('tia')
  const bytes = Buffer.from('\ufeff' + text, 'utf16le')
  const p = inspect('cell.scl', bytes)
  assert.equal(p.sources[0].text, text)
  assert.equal(p.digest, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(p.id, inspect('cell.scl', bytes).id)
  assert.notEqual(p.id, inspect('cell.scl', Buffer.from(text)).id)
  assert.equal(inspect('cell.scl', Buffer.from(bytes).swap16()).sources[0].text, text)
})

test('无效输入、跨平台混合、歧义路径以及带文档声明的 XML 被明确拒绝', () => {
  assert.throws(() => inspect('empty.st', Buffer.alloc(0)))
  assert.throws(() => inspect('dir/name.st', Buffer.from('a')))
  assert.throws(() => inspect('binary.scl', Buffer.from([0])))
  assert.throws(() => inspect('unknown.txt', Buffer.from('hello')))
  assert.throws(() => inspect('mixed.zip', zip({ 'project.ap20': 'a', 'Cell.sln': 'b' })), /分开/)
  assert.throws(() => inspect('broken.zip', Buffer.from('bad')))
  assert.throws(() => inspect('ambiguous.zip', zip({ 'FB.st': 'a', 'fb.ST': 'b' })), /重名/)
  assert.throws(() => inspect('badpath.zip', zip({ '../FB.st': 'a' })), /路径/)
  assert.throws(() => inspect('doc.TcPOU', Buffer.from('<!DOCTYPE TcPlcObject><TcPlcObject/>')), /XML/)
})

test('大文件在归档内跳过预览，其他源码仍可打开', () => {
  const big = 'x'.repeat(1024 * 1024 + 1)
  assert.throws(() => inspect('big.st', Buffer.from(big)), /1 MiB/)
  const p = inspect('preview.zip', zip({ 'big.st': big, 'small.st': 'PROGRAM MAIN END_PROGRAM' }))
  assert.ok(p.names.includes('big.st'))
  assert.deepEqual(
    p.sources.map((x) => x.path),
    ['small.st'],
  )
  assert.ok(p.notes.some((x) => x.includes('预览限制')))
})
