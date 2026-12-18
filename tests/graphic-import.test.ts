import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { zipSync, strToU8 } from 'fflate'
import { inspect } from '../server/importer.ts'
import { draw } from '../shared/diagram.ts'
import { createBlock } from '../shared/block.ts'

const motor = readFileSync('examples/FB_Motor.LAD.xml', 'utf8')
const feed = readFileSync('examples/FB_Feed.SFC.xml', 'utf8')
const ld = `<TcPlcObject><POU Name="FB_Logic">
<Declaration><![CDATA[FUNCTION_BLOCK FB_Logic
VAR_INPUT A, B, Stop : BOOL; END_VAR
VAR_OUTPUT Motor : BOOL; END_VAR]]></Declaration>
<Implementation><LD>
<leftPowerRail localId="1"/>
<contact localId="2"><connectionPointIn><connection refLocalId="1"/></connectionPointIn><variable>A</variable></contact>
<contact localId="3"><connectionPointIn><connection refLocalId="1"/></connectionPointIn><variable>B</variable></contact>
<contact localId="4" negated="true"><connectionPointIn><connection refLocalId="2"/><connection refLocalId="3"/></connectionPointIn><variable>Stop</variable></contact>
<coil localId="5"><connectionPointIn><connection refLocalId="4"/></connectionPointIn><variable>Motor</variable></coil>
</LD></Implementation></POU></TcPlcObject>`

test('SimaticML 从局部变量和引脚接线得到常开与常闭逻辑，原始包与离线副本分开', () => {
  const project = inspect(
    'Cell.zip',
    Buffer.from(zipSync({ 'Cell.ap20': new Uint8Array([1]), 'Motor.xml': strToU8(motor) })),
  )
  assert.equal(project.vendor, 'tia')
  assert.equal(project.buildable, true)
  assert.equal(project.sources[0].format, '博途 LAD')
  const source = project.sources[0].text
  const i = draw(source).program.slot('Motor', 'VAR_OUTPUT', 'BOOL')
  const block = createBlock(source)
  assert.equal(block.advance({ Start: true }).values[i], true)
  assert.equal(block.advance({ Stop: true }).values[i], false)
  assert.ok(project.notes.some((n) => n.includes('离线逻辑副本')))
})

test('TwinCAT LD 连接表保留并联、串联与常闭条件', () => {
  const project = inspect('Control.TcPOU', Buffer.from(ld))
  const source = project.sources[0].text
  assert.equal(project.vendor, 'twincat')
  assert.equal(project.sources[0].format, 'PLCopen LD')
  assert.match(source, /Motor := \(A OR B\) AND NOT Stop;/)
  const i = draw(source).program.slot('Motor', 'VAR_OUTPUT', 'BOOL')
  const block = createBlock(source)
  assert.equal(block.advance().values[i], false)
  assert.equal(block.advance({ B: true }).values[i], true)
  assert.equal(block.advance({ Stop: true }).values[i], false)
})
test('PLCopen 单序列根据连接定位转移、初始步和跳步', () => {
  const project = inspect('seq.xml', Buffer.from(feed))
  const source = project.sources[0].text
  assert.equal(project.sources[0].format, 'PLCopen SFC')
  const d = draw(source)
  assert.equal(d.charts[0].steps.length, 2)
  const i = d.charts[0].state.index
  const block = createBlock(source)
  assert.equal(block.advance().values[i], 10)
  assert.equal(block.advance({ Start: true }).values[i], 20)
  assert.equal(block.advance({ Arrived: true }).values[i], 10)
})
test('不完整、循环或未支持的图形只报告问题，不产生部分逻辑', () => {
  for (const fixture of [
    motor.replace('Name="Contact"', 'Name="TON"'),
    motor.replace('UId="25" Name="out"', 'UId="9" Name="out"'),
    motor.replace('Scope="LocalVariable"', 'Scope="GlobalVariable"'),
    motor.replace('Name="Start" Datatype="Bool"', 'Name="Start" Datatype="Int"'),
    ld.replace('<coil ', '<coil storage="set" '),
    ld.replace('refLocalId="2"', 'refLocalId="4"'),
    ld.replace('localId="3"', 'localId="2"'),
    ld.replace('<variable>A', '<variable>A OR TRUE'),
    ld.replace('</LD>', '<block typeName="TON"/></LD>'),
    feed.replace('targetName="Idle"', 'targetName="Missing"'),
    feed.replace('>Arrived<', '>Arrived OR Start<'),
    feed.replace('</SFC>', '<actionBlock localId="7"/></SFC>'),
  ]) {
    const p = inspect('bad.xml', Buffer.from(fixture))
    assert.deepEqual(p.sources, [])
    assert.ok(p.notes.some((n) => n.includes('未转换图形块')))
  }
  assert.throws(
    () =>
      inspect(
        'Mixed.zip',
        Buffer.from(zipSync({ 'motor.xml': strToU8(motor), 'feed.xml': strToU8(feed) })),
      ),
    /分开/,
  )
})
