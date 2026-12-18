import test from 'node:test'
import assert from 'node:assert/strict'
import { draw, DiagramEdit, emptyBlock, slice, stepTitle, terminal } from '../shared/diagram.ts'
import { createBlock } from '../shared/block.ts'
import { defaultSource, toTcPou } from '../shared/engine.ts'
import { duSource } from '../shared/du.ts'
import { inspect } from '../server/importer.ts'

const bit = (name: string, closed = false) => ({ name, closed })

for (const vendor of ['tia', 'twincat'] as const) {
  test(vendor + ' 空白块可添加带自保持和常闭联锁的网络', () => {
    const d = draw(emptyBlock(vendor, 'FB_Motor'))
    assert.deepEqual(d.networks, [])
    const edit = new DiagramEdit(d)
    edit.addNetwork(
      [
        [bit('Start'), bit('Stop', true)],
        [bit('Run'), bit('Stop', true)],
      ],
      'Run',
    )
    const source = edit.finish()
    const { program, networks } = draw(source)
    assert.equal(program.variables.length, 3)
    assert.equal(networks.length, 1)
    assert.equal(program.quotedName, vendor === 'tia')
    const runner = createBlock(source),
      index = program.slot('Run', 'VAR_OUTPUT', 'BOOL')
    assert.equal(runner.advance({ Start: true }).values[index], true)
    assert.equal(runner.advance({ Start: false }).values[index], true)
    assert.equal(runner.advance({ Stop: true }).values[index], false)
    if (vendor === 'twincat')
      assert.equal(inspect('Motor.TcPOU', Buffer.from(toTcPou(source))).sources[0].text, source)
  })
  test(vendor + ' 插入顺序步，修改步名称，闭环返回，每拍仅一次转移', () => {
    let d = draw(emptyBlock(vendor, 'FB_Feed', true))
    const first = new DiagramEdit(d)
    first.addStep(d.charts[0], d.charts[0].steps[0], undefined, '上料', bit('Start'), 'Motor')
    d = draw(first.finish())
    const chart = d.charts[0]
    assert.ok(terminal(chart.steps[1]))
    const second = new DiagramEdit(d)
    second.connect(chart, chart.steps[1], 10, second.contact(bit('Done')))
    second.rename(chart.steps[1].choice, '托盘上料')
    d = draw(second.finish())
    const initial = d.charts[0].steps[0]
    const third = new DiagramEdit(d)
    third.addStep(d.charts[0], initial, initial.transitions[0].row, '检测', bit('Checked'), 'Inspect')
    d = draw(third.finish())
    assert.deepEqual(
      d.charts[0].steps.map((s) => stepTitle(d.source, s.choice).name),
      ['初始步', '检测', '托盘上料'],
    )
    const i = d.program.slot('StepNo', 'VAR_OUTPUT', 'DINT')
    const m = d.program.slot('Motor', 'VAR_OUTPUT', 'BOOL')
    const runner = createBlock(d.source)
    assert.equal(runner.advance({ Start: true, Checked: true, Done: true }).values[i], 30)
    assert.equal(runner.advance().values[m], true)
    assert.equal(runner.advance().values[i], 10)
  })
}

test('导入示例保留外层使能、ELSIF 否定、分支动作及回跳', () => {
  for (const source of [defaultSource('tia'), defaultSource('twincat'), duSource()]) {
    const d = draw(source)
    const chart = d.charts[0]
    const last = chart.steps.at(-1)!
    assert.equal(chart.steps.length, 5)
    assert.ok(chart.guards.length >= 1)
    assert.ok(last.actions.some((a) => a.row.kind === 'write' && a.row.dest.name === 'CycleCount'))
    assert.equal(slice(source, last.transitions[0].row.value), '10')
    const [first, second] = last.transitions[0].guards
    assert.ok(first.inverted)
    assert.equal(first.test.op, 'NOT')
    assert.equal(first.test.right?.name, 'ExitClear')
    assert.equal(second.test.name, 'Armed')
    assert.equal(second.inverted, undefined)
  }
})

test('在带 TIA 元数据和中文注释的块中准确修改一个触点，仅更改目标范围', () => {
  const source = defaultSource('tia')
    .replace('VAR_INPUT', 'VERSION : 0.1\nVAR_INPUT')
    .replace('BEGIN', 'BEGIN\n// 说明 · #Conveyor := NOT #Alarm;\nREGION output')
    .replace('END_FUNCTION_BLOCK', 'END_REGION\nEND_FUNCTION_BLOCK')
    .replaceAll('\n', '\r\n')
  const d = draw(source)
  const n = d.networks.find((n) => n.row.kind === 'write' && n.row.dest.name === 'Conveyor')!
  assert.ok(n.row.kind === 'write')
  const t = n.row.value.right!
  assert.equal(slice(source, t), 'NOT #Alarm')
  const edit = new DiagramEdit(d)
  edit.replace(t, edit.contact(bit('Alarm')))
  assert.equal(
    edit.finish(),
    source.replace('(#StepNo = 10) AND NOT #Alarm', '(#StepNo = 10) AND #Alarm'),
  )
})

test('无效名称、重复驱动、输入写入和错误的补丁拒绝应用', () => {
  const d = draw(defaultSource('tia'))
  assert.throws(() => emptyBlock('tia', 'FB_One"\nBEGIN'))
  assert.throws(() => new DiagramEdit(d).addNetwork([[bit('A')]], 'PartPresent'), /线圈/)
  assert.throws(() => new DiagramEdit(d).addNetwork([[bit('A')]], 'conveyor'), /已有赋值/)
  assert.throws(() => new DiagramEdit(d).rename(d.charts[0].steps[0].choice, '*)\nEND_CASE;'))
  assert.throws(() => new DiagramEdit(d).contact(bit('Start; Stop')))
  const edit = new DiagramEdit(d)
  edit.replace(d.charts[0].steps[0].transitions[0].row.value, 'TRUE')
  assert.throws(() => edit.finish(), /类型不匹配/)
  assert.equal(d.source, defaultSource('tia'))
})

test('不从注释或普通 CASE 分派中虚构步序，定时块保留 IN、PT 和绑定', () => {
  const d = draw(`FUNCTION_BLOCK FB_Time
VAR_INPUT
  In1 : BOOL;
  Mode : DINT;
END_VAR
VAR_OUTPUT
  Q1 : BOOL;
END_VAR
VAR Timer : TON; END_VAR
// CASE StepNo OF 1: StepNo := 2; END_CASE;
CASE Mode OF
1: Timer(IN := In1, PT := T#50ms, Q => Q1);
END_CASE;
END_FUNCTION_BLOCK`)
  assert.deepEqual(d.charts, [])
  const first = d.networks[0]
  assert.equal(first.guards[0].choice, 1)
  assert.ok(first.row.kind === 'call')
  assert.equal(first.row.input.name, 'In1')
  assert.equal(slice(d.source, first.row.pt!), 'T#50ms')
  assert.deepEqual(first.row.outputs, ['Q → Q1'])
})

test('变量表修改中文说明和初值不改符号名或相邻声明', () => {
  const source = defaultSource('tia')
  const d = draw(source)
  const edit = new DiagramEdit(d)
  const timer = d.program.variables.find((v) => v.name === 'TimeoutMs')!
  edit.updateField(timer, '最长等待时间', '1200')
  const result = draw(edit.finish())
  assert.equal(result.captions.get('TimeoutMs')?.title, '最长等待时间')
  assert.equal(result.program.initial[timer.index], 1200)
  assert.match(result.source, /#ElapsedMs >= #TimeoutMs/)
  const e = new DiagramEdit(result)
  e.updateField(timer, '', '3000')
  assert.equal(e.finish(), source)
  assert.throws(() => new DiagramEdit(d).updateField(timer, '*)', '12'))
})
