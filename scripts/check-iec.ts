/**
 * Independent check of the repository's FB_PackCell fixture. Run manually with a
 * local MatIEC toolchain. Never expose this native compiler/runner to uploads.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { inspect } from '../server/importer.ts'
import { createBlock } from '../shared/block.ts'
import { inputs, outputs, type Overrides, type Settings } from '../shared/contract.ts'
import { createSimulation, defaultSettings } from '../shared/engine.ts'

const root = resolve(process.env.MATIEC_ROOT || '/tmp/openplc-iec')
const iec2c = join(root, 'build/bin/iec2c')
const lib = join(root, 'matiec/lib')
const cc = process.env.CC || 'clang'
const observed = [...outputs, 'StepNo', 'CycleCount', 'ElapsedMs'] as const

// Only the I/O adapter is handwritten. The controller and its initial state
// come from the compiled ST, including all branching and timer calculations.
const driver = `#include <stdio.h>
#include "iec_std_lib.h"
#include "accessor.h"
#include "POUS.h"
#include "POUS.c"

TIME __CURRENT_TIME;

int main(void) {
  FB_PACKCELL_data__ instance = {0};
  FB_PACKCELL_init__(&instance, 0);
  int input[${inputs.length}], count;
  while ((count = scanf("${inputs.map(() => '%d').join(' ')}", ${inputs.map((_, i) => '&input[' + i + ']').join(', ')})) != EOF) {
    if (count != ${inputs.length}) return 2;
    ${inputs.map((key, i) => `instance.${key.toUpperCase()}.value = input[${i}];`).join('\n    ')}
    FB_PACKCELL_body__(&instance);
    printf("${observed.map(() => '%d').join(' ')}\\n",
      ${observed.map((key) => `(int)instance.${key.toUpperCase()}.value`).join(',\n      ')});
  }
  return ferror(stdin) || ferror(stdout);
}
`

type Scenario = {
  name: string
  end: number
  scanStarts: number[]
  finishes: number[]
  alarm?: number
  settings?: Settings
  force?: (tick: number) => Overrides
}
const delay = (RobotDone: number) => ({
  ...defaultSettings,
  delays: { ...defaultSettings.delays, RobotDone },
})

const scenarios: Scenario[] = [
  { name: '正常两轮', end: 690, scanStarts: [225, 570], finishes: [345, 690] },
  {
    name: '机器人反馈丢失后恢复',
    end: 280,
    scanStarts: [],
    finishes: [],
    alarm: 260,
    settings: { ...defaultSettings, missing: ['RobotDone'] },
    force: (tick) => (tick >= 265 ? { RobotDone: true } : {}),
  },
  { name: '机器人 2980 ms', settings: delay(2980), end: 379, scanStarts: [259], finishes: [379] },
  { name: '机器人 3000 ms', settings: delay(3000), end: 380, scanStarts: [260], finishes: [380] },
  { name: '机器人 3020 ms', settings: delay(3020), end: 280, scanStarts: [], finishes: [], alarm: 260 },
  {
    name: '上一轮完成位残留',
    end: 280,
    scanStarts: [],
    finishes: [],
    alarm: 260,
    force: () => ({ RobotDone: true }),
  },
  {
    name: '作业时夹紧反馈中断',
    end: 130,
    scanStarts: [],
    finishes: [],
    alarm: 111,
    force: (tick) => (tick === 111 ? { Clamped: false } : {}),
  },
  {
    name: '第二轮丢失完成反馈',
    end: 625,
    scanStarts: [225],
    finishes: [345],
    alarm: 605,
    settings: { ...defaultSettings, dropEvery: { RobotDone: 2 } },
  },
]

function check(source: string, run: (input: string) => string, scenario: Scenario) {
  const sim = createSimulation(source, scenario.settings ?? defaultSettings)
  // The station clock keeps advancing while an alarm is latched. Read the FB's
  // own ElapsedMs from the browser's block runner, where the timer freezes.
  const block = createBlock(source)
  const timer = block.variables.find((v) => v.name === 'ElapsedMs' && v.scope === 'VAR_OUTPUT')!
  const image: string[] = []
  const expected: number[][] = []
  const scanStarts: number[] = [],
    finishes: number[] = []
  let previousStep = 0,
    previousCycles = 0
  for (let tick = 0; tick <= scenario.end; tick++) {
    const frame = tick === 0 ? sim.frame : sim.advance(scenario.force?.(tick))
    const input = Object.fromEntries(inputs.map((k) => [k, frame.io[k]]))
    const elapsed = block.advance(input).values[timer.index]
    image.push(inputs.map((k) => Number(input[k])).join(' '))
    expected.push([
      ...outputs.map((k) => Number(frame.io[k])),
      frame.step,
      frame.cycles,
      Number(elapsed),
    ])
    if (frame.step === 40 && previousStep !== 40) scanStarts.push(tick)
    if (frame.cycles !== previousCycles) finishes.push(tick)
    previousStep = frame.step
    previousCycles = frame.cycles
  }

  // Each invocation begins with a fresh native FB. Only inputs enter the process.
  const rows = run(image.join('\n') + '\n')
    .trimEnd()
    .split(/\r?\n/)
  assert.equal(rows.length, expected.length, scenario.name + ' 扫描帧数不符')
  for (const [tick, row] of rows.entries()) {
    const values = row.split(' ')
    assert.equal(values.length, observed.length, scenario.name + ' 输出列数不符')
    observed.forEach((key, i) => {
      assert.equal(
        values[i],
        String(expected[tick][i]),
        `${scenario.name} #${tick} ${key} · MatIEC=${values[i]} Web=${expected[tick][i]} · 输入 ${image[tick]}`,
      )
    })
    // Independently assert known behavior, so two agreeing implementations
    // cannot both silently change the fixture's expected event sequence.
    assert.equal(
      expected[tick][outputs.indexOf('Alarm')],
      Number(tick >= (scenario.alarm ?? Infinity)),
      `${scenario.name} #${tick} 报警时序`,
    )
  }
  assert.deepEqual(scanStarts, scenario.scanStarts, scenario.name + ' 扫码开始时刻')
  assert.deepEqual(finishes, scenario.finishes, scenario.name + ' 循环完成时刻')
  assert.equal(previousCycles, scenario.finishes.length, scenario.name + ' 最终循环数')
  console.log(
    `通过 · ${scenario.name} · ${rows.length} 帧 · 报警 ${scenario.alarm === undefined ? '无' : '#' + scenario.alarm}`,
  )
  return rows.length
}

function main() {
  if (!existsSync(iec2c) || !existsSync(join(lib, 'C/iec_std_lib.h'))) {
    throw Error(`未找到 ${iec2c} 或 MatIEC 运行库，请参阅 docs/iec-crosscheck.md`)
  }
  const bytes = readFileSync(new URL('../examples/FB_PackCell.TcPOU', import.meta.url))
  const project = inspect('FB_PackCell.TcPOU', bytes)
  assert.equal(project.sources.length, 1)
  const source = project.sources[0].text
  assert.equal(createBlock(source).name, 'FB_PackCell')
  // MatIEC accepts IEC block comments, but not TwinCAT's // line comments.
  const portable = source.replace(/^[ \t]*\/\/[^\r\n]*/gm, '') + '\n'
  const cwd = mkdtempSync(join(root, 'check-'))
  function execute(binary: string, args: string[], input = '') {
    return execFileSync(binary, args, {
      cwd,
      input,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, TMPDIR: cwd },
    })
  }
  try {
    console.log('TcPOU SHA-256', project.digest)
    console.log('ST SHA-256', createHash('sha256').update(portable).digest('hex'))
    console.log(execute(iec2c, ['-v']).trim(), execute(cc, ['--version']).split('\n')[0])
    writeFileSync(join(cwd, 'cell.st'), portable)
    writeFileSync(join(cwd, 'driver.c'), driver)
    execute(iec2c, ['-I', lib, '-T', cwd, 'cell.st'])
    execute(cc, ['-std=c11', '-I', join(lib, 'C'), 'driver.c', '-o', 'scan', '-lm'])
    const run = (input: string) => execute(join(cwd, 'scan'), [], input)
    const frames = scenarios.reduce((sum, scenario) => sum + check(source, run, scenario), 0)
    console.log(
      `MatIEC 与 Web 一致 · ${scenarios.length} 个场景 · ${frames} 帧 · ${frames * observed.length} 个输出值`,
    )
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

main()
