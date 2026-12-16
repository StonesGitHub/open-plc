import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { inspect } from '../server/importer.ts'
import { createBlock } from '../shared/block.ts'
import { createSimulation, defaultSettings, defaultSource, toTcPou } from '../shared/engine.ts'
import { probe } from '../shared/probe.ts'
import { silDigest } from '../shared/sil.ts'
import { parseST } from '../shared/st.ts'

const sample = readFileSync(new URL('../examples/tia-export.scl', import.meta.url), 'utf8')
const attr = "{ S7_Optimized_Access := 'TRUE' }"
const scanned = (body: string) =>
  [
    'FUNCTION_BLOCK "FB_Region"',
    attr,
    'VERSION : 0.1',
    'VAR_OUTPUT Total : DINT; END_VAR',
    'BEGIN',
    body,
    'END_FUNCTION_BLOCK',
  ].join('\n')
const assignment = '#Total := #Total + 1;'

test('合成 TIA SCL 单块按到位沿计数，清零优先，重复电平不重复计件', () => {
  const runner = createBlock(sample)
  assert.equal(runner.name, 'FB_TrayCount')
  assert.deepEqual(
    runner.inputs.map((input) => input.name),
    ['Present', 'Clear'],
  )
  for (const [Present, Clear] of [
    [true, false],
    [true, false],
    [false, false],
    [true, false],
    [false, false],
    [true, true],
    [true, false],
  ]) {
    runner.advance({ Present, Clear })
  }
  assert.deepEqual(
    runner.exportTrace().scans.map(({ actual }) => [actual.Arrived, actual.Total, actual.BatchFull]),
    [
      [true, 1, false],
      [false, 1, false],
      [false, 1, false],
      [true, 2, true],
      [false, 2, true],
      [true, 0, false],
      [false, 0, false],
    ],
  )
  const replay = createBlock(sample.replaceAll('\n', '\r\n'))
  replay.load(JSON.stringify(runner.exportTrace()))
  while (!replay.complete) replay.advance()
  assert.equal(replay.failures, 0)
})

test('保留原始标题、注释、语句位置和 CRLF，独立副本只遮盖区域行的有效标记', () => {
  const header = 'TITLE = "Tray // { example }" // VERSION : 4.2'
  const comment = '(* REGION 伪标记\n{ bad := TRUE }\nEND_REGION *)'
  const body = [
    '  rEgIoN "A//B 🧰" // note',
    comment,
    '  REGION (* group *)',
    assignment,
    '  end_region; // END_REGION',
    '  END_REGION 计数',
  ].join('\n')
  const source =
    '\uFEFF' + scanned(body).replace(attr, [header, attr].join('\n')).replaceAll('\n', '\r\n')
  const p = parseST(source)
  assert.ok(p.declaration.includes(header))
  assert.ok(p.declaration.includes(attr))
  assert.equal(p.implementation, body.replaceAll('\n', '\r\n').trim())
  assert.equal(p.executable.length, p.implementation.length)
  for (const fragment of [
    assignment,
    '// note',
    '// END_REGION',
    '(* group *)',
    comment.replaceAll('\n', '\r\n'),
  ]) {
    assert.ok(p.implementation.includes(fragment))
    assert.equal(p.executable.indexOf(fragment), p.implementation.indexOf(fragment))
  }
  assert.doesNotMatch(p.executable, /A\/\/B|计数|end_region;/)
  assert.deepEqual(createBlock(source).advance().values, [1])
})

test('解析错误与执行错误指向 SCL 原文件的行号', () => {
  const source = scanned(
    ['REGION A', '(* one', 'two *)', 'REGION B', assignment, 'END_REGION', 'END_REGION'].join('\n'),
  ).replaceAll('\n', '\r\n')
  assert.throws(
    () => parseST(source.replace(assignment, '#Total := #Missing;')),
    /第 10 行 .*未声明的变量 Missing/,
  )
  const runner = createBlock(source.replace(assignment, '#Total := 9 / 0;'))
  assert.throws(() => runner.advance(), /第 1 拍 .*第 10 行 .*除数不能为 0/)
  assert.equal(runner.frame.tick, 0)
})

test('仅接受已知位置和取值的属性，不丢弃可能影响执行的语法', () => {
  for (const invalid of [
    "{ S7_Optimized_Access := 'FALSE' }",
    '{ S7_Optimized_Access := TRUE }',
    "{ S7_Optimized_Access := 'TRUE'; Unknown := 'TRUE' }",
    "{ S7_Optimized_Access := 'TRUE' ",
    "{ S7_SetPoint := 'True' }",
    "{ S7_SetENOAutomatically := 'True' }",
    "{ PRAGMA_BEGIN 'test' }",
    'VERSION : 0.2',
    'VERSION : 0.1; Total := 8;',
    'TITLE = Demo {hidden}',
    'UNKNOWN = 5',
    attr + '\n' + attr,
    'RETAIN',
  ])
    assert.throws(() => parseST(scanned(assignment).replace(attr, invalid)), invalid)
  for (const invalid of [
    "{ S7_Optimized_Access := 'True' }",
    "{ S7_SetPoint := 'False'; s7_setpoint := 'True' }",
    "{ InstructionName := 'TON'; LibVersion := '1.0' }",
    "{ ExternalWritable := 'maybe' }",
    "{ Retain := 'True' }",
    "{ ExternalVisible := 'True'; Unknown := 'False' }",
  ])
    assert.throws(() => parseST(sample.replace("{ S7_SetPoint := 'True' }", invalid)), invalid)
  for (const invalid of [
    attr + '\n' + assignment,
    "#Total := 'TRUE';",
    '#Total := "REGION";',
    'WHILE TRUE DO ' + assignment + ' END_WHILE;',
    '#Total := %ID0;',
    '(* outer (* inner *) #Total := 99; // *)',
  ]) {
    assert.throws(() => parseST(scanned(invalid)), invalid)
  }
  assert.throws(() => parseST(scanned(assignment).replace('\nBEGIN\n', '\n')), /BEGIN/)
  assert.throws(() => parseST(sample + '\n' + sample))
  assert.throws(() => parseST(sample.replace('VAR_INPUT', 'VAR_TEMP')))
})

test('区域只能位于同一分支的语句边界，不隐去同行代码', () => {
  for (const body of [
    'REGION Open\n' + assignment,
    'END_REGION\n' + assignment,
    'REGION X\nIF TRUE THEN\nEND_REGION\nEND_IF;',
    'IF TRUE THEN\nREGION X\nELSE\nEND_REGION\nEND_IF;',
    'CASE #Total OF\n0:\nREGION X\n1:\nEND_REGION\nEND_CASE;',
    '#Total :=\nREGION X\n1;\nEND_REGION',
    'REGION X ' + assignment + '\nEND_REGION',
    'REGION X\nEND_REGION; ' + assignment,
    'REGION X\nEND_REGION (* comment *) ' + assignment,
    'REGION X\nEND_REGION { Unknown := TRUE }',
    'REGION X\nEND_REGION "unterminated',
    'REGION (* broken\nEND_REGION',
    'REGION X\n' + assignment + ' END_REGION',
    'REGION X\n' + assignment.replace(';', '') + '\nEND_REGION\n;',
  ])
    assert.throws(() => parseST(scanned(body)), body)
  const interrupted = scanned('#Total :=\nREGION hidden\n+ 1;').replace(
    'Total : DINT',
    'Total, Region : DINT',
  )
  assert.throws(() => parseST(interrupted), /完整语句/)
})

test('不带引号的 ST 不会识别 TIA 属性，合法的同名变量继续执行', () => {
  const plain = [
    'FUNCTION_BLOCK Demo',
    'VAR_OUTPUT Region, Version, Title : DINT; END_VAR',
    'Region := 6;',
    'Version := Region + 1;',
    'Title := Version + 1;',
    'END_FUNCTION_BLOCK',
  ].join('\n')
  assert.deepEqual(createBlock(plain).advance().values, [6, 7, 8])
  const p = parseST(plain)
  assert.equal(p.executable, p.implementation)
  assert.match(toTcPou(plain), /Version := Region/)
  for (const source of [
    scanned(assignment).replace('"FB_Region"', 'FB_Region'),
    plain.replace('Region := 6;', 'REGION A\nRegion := 6;\nEND_REGION'),
    plain.replace('Region := 6;', "{attribute 'qualified_only'}\nRegion := 6;"),
    plain.replace('Region := 6;', "Region := 'TRUE';"),
    plain.replace('Title : DINT;', "Title { ExternalVisible := 'True' } : DINT;"),
  ])
    assert.throws(() => parseST(source))
  assert.throws(() => toTcPou(sample), /TwinCAT/)
})

test('TcPOU 导出依据真实块名类型，注释不能绕过检查或让合法 ST 被拒绝', () => {
  for (const separator of [' (* comment *) ', ' // note\n  ']) {
    const tia = sample.replace('FUNCTION_BLOCK ', 'FUNCTION_BLOCK' + separator)
    assert.equal(parseST(tia).quotedName, true)
    assert.throws(() => toTcPou(tia), /TwinCAT/)
  }
  const example = readFileSync(new URL('../examples/FB_PackCell.TcPOU', import.meta.url))
  const name = 'FB_PackCell.TcPOU'
  const st = inspect(name, example).sources[0].text
  for (const prefix of ['', '// FUNCTION_BLOCK "Other"\n', '(* FUNCTION_BLOCK "Other" *)\n']) {
    const source = prefix + st
    assert.equal(parseST(source).quotedName, false)
    const imported = inspect(name, Buffer.from(toTcPou(source)))
    assert.equal(imported.vendor, 'twincat')
    assert.equal(imported.sources[0].text, source)
  }
})

test('工位仿真保留原始扫描轨迹，虚拟 PLC 测试副本去掉区域语法且指纹绑定原文', async () => {
  const original = defaultSource('tia')
  const source = original
    .replace('VAR_INPUT', [attr, 'VERSION : 0.1', 'VAR_INPUT'].join('\n'))
    .replace('BEGIN\n', 'BEGIN\nREGION 托盘联调\n')
    .replace('END_FUNCTION_BLOCK', 'END_REGION\nEND_FUNCTION_BLOCK')
  const basic = createSimulation(original, defaultSettings)
  const withRegions = createSimulation(source, defaultSettings)
  for (let tick = 0; tick < 345; tick++) assert.deepEqual(withRegions.advance(), basic.advance())
  assert.equal(withRegions.frame.cycles, 1)
  const result = await probe('tia', source)
  assert.equal(result.digest, await silDigest('tia', source))
  assert.notEqual(result.digest, await silDigest('tia', original))
  for (const code of [result.portable, result.files['FB_OpenPlcSil.scl']]) {
    assert.doesNotMatch(code, /REGION|托盘联调|S7_Optimized_Access|VERSION : 0.1/)
    assert.match(code, /CycleCount := #?CycleCount \+ 1;/)
  }
  const plain = parseST(original)
  assert.equal(plain.executable, plain.implementation)
})
