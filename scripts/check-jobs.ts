/** Cross-check the built-in traceable order example, never uploaded code.
 * Build MatIEC first as described in docs/iec-crosscheck.md. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createBlock } from '../shared/block.ts'
import { jobSource } from '../shared/job-code.ts'
import { jobDefaults, operations, profiles } from '../shared/job-contract.ts'

const root = resolve(process.env.MATIEC_ROOT || '/tmp/openplc-iec')
const iec2c = join(root, 'build/bin/iec2c')
const lib = join(root, 'matiec/lib')
const inputs = [
  'Start',
  'OrderId',
  'PartId',
  'RecipeId',
  'MinValue',
  'MaxValue',
  'TimeoutMs',
  'DeviceAck',
  'DeviceDone',
  'ReplyJob',
  'ReplyPart',
  'ReplyRecipe',
  'ResultCode',
  'Measured',
] as const
const outputs = [
  'Request',
  'Passed',
  'Alarm',
  'CmdJob',
  'CmdPart',
  'CmdRecipe',
  'Reason',
  'ElapsedMs',
] as const

// Only input rows are sent to C. The entire FB runs there, including its
// command, acknowledgement, quality, timeout and terminal state logic.
const driver = `#include <stdio.h>
#include "iec_std_lib.h"
#include "accessor.h"
#include "POUS.h"
#include "POUS.c"

TIME __CURRENT_TIME;

int main(void) {
  _Static_assert(sizeof(int) == 4, "DINT input requires 32-bit int");
  FB_TRACEJOB_data__ fb = {0};
  FB_TRACEJOB_init__(&fb, 0);
  int x[${inputs.length}], n;
  while ((n = scanf("${inputs.map(() => '%d').join(' ')}", ${inputs.map((_, i) => '&x[' + i + ']').join(', ')})) != EOF) {
    if (n != ${inputs.length}) return 2;
    ${inputs.map((name, i) => `fb.${name.toUpperCase()}.value = x[${i}];`).join('\n    ')}
    FB_TRACEJOB_body__(&fb);
    printf("${outputs.map(() => '%d').join(' ')}\\n",
      ${outputs.map((name) => `(int)fb.${name.toUpperCase()}.value`).join(',\n      ')});
  }
  return ferror(stdin) || ferror(stdout);
}
`

const config = jobDefaults('tightener')
const profile = profiles.tightener
const order = {
  OrderId: config.jobId,
  PartId: config.partId,
  RecipeId: config.recipeId,
  MinValue: profile.min,
  MaxValue: profile.max,
  TimeoutMs: 120,
}
const idle = {
  DeviceAck: false,
  DeviceDone: false,
  ReplyJob: 0,
  ReplyPart: 0,
  ReplyRecipe: 0,
  ResultCode: 0,
  Measured: 0,
}
const identity = { ReplyJob: order.OrderId, ReplyPart: order.PartId, ReplyRecipe: order.RecipeId }
const ack = { ...identity, DeviceAck: true }
const done = { ...identity, DeviceDone: true, Measured: profile.nominal }
type Order = Record<keyof typeof order, number>
type Sample = Order & typeof idle & { Start: boolean }
type Trial = {
  name: string
  order?: Partial<Order>
  events: Record<number, Partial<Sample>>
  stop: number
  reason: number
}
// Hold ACK from acceptance through completion, as the simulated devices do.
const normal: Trial[] = operations.map((operation) => {
  const c = jobDefaults(operation)
  const p = profiles[operation]
  const stop = (c.ackMs + c.durationMs) / 20
  const events: Trial['events'] = {}
  for (let tick = c.ackMs / 20; tick <= stop; tick++) {
    events[tick] = {
      DeviceAck: true,
      DeviceDone: tick === stop,
      ReplyJob: c.jobId,
      ReplyPart: c.partId,
      ReplyRecipe: c.recipeId,
      Measured: tick === stop ? p.nominal : 0,
    }
  }
  return {
    name: p.name + '正常完成',
    order: {
      OrderId: c.jobId,
      PartId: c.partId,
      RecipeId: c.recipeId,
      MinValue: p.min,
      MaxValue: p.max,
      TimeoutMs: c.timeoutMs,
    },
    events,
    stop,
    reason: 0,
  }
})
const trials: Trial[] = [
  ...normal,
  { name: '完成时确认仍为高', events: { 1: ack, 2: { ...ack, ...done } }, stop: 2, reason: 0 },
  {
    name: '结果下限且恰在截止拍',
    events: { 1: ack, 6: { ...done, Measured: order.MinValue } },
    stop: 6,
    reason: 0,
  },
  { name: '结果上限', events: { 2: ack, 3: { ...done, Measured: order.MaxValue } }, stop: 3, reason: 0 },
  {
    name: '重复完成及后续冲突请求',
    events: { 1: ack, 2: done, 3: done, 4: { ...done, ResultCode: 2 }, 5: { Start: true, OrderId: 5 } },
    stop: 2,
    reason: 0,
  },
  {
    name: '请求参数在运行中变化',
    events: {
      1: { ...ack, Start: true, OrderId: 9, PartId: 8, RecipeId: 7, TimeoutMs: 20 },
      2: { ...done, MinValue: 0, MaxValue: 1 },
    },
    stop: 2,
    reason: 0,
  },
  {
    name: '无事件时忽略旧数字字段',
    events: { 1: { ReplyJob: 91, ResultCode: 2 }, 2: ack, 3: done },
    stop: 3,
    reason: 0,
  },
  { name: '未确认超时', events: { 7: ack, 8: done }, stop: 6, reason: 1 },
  { name: '已确认但完成迟一拍', events: { 1: ack, 7: done }, stop: 6, reason: 2 },
  { name: '截止拍才收到确认', events: { 6: ack }, stop: 6, reason: 2 },
  { name: '旧任务确认', events: { 1: { ...ack, ReplyJob: order.OrderId - 1 } }, stop: 1, reason: 3 },
  { name: '完成回执任务号错误', events: { 1: ack, 2: { ...done, ReplyJob: 0 } }, stop: 2, reason: 3 },
  {
    name: '完成回执工件号错误',
    events: { 1: ack, 2: { ...done, ReplyPart: order.PartId + 1 }, 3: done },
    stop: 2,
    reason: 4,
  },
  { name: '确认回执配方错误', events: { 1: { ...ack, ReplyRecipe: 1 } }, stop: 1, reason: 5 },
  { name: '未确认先完成', events: { 1: done }, stop: 1, reason: 6 },
  { name: '首次确认与完成同拍', events: { 1: { ...ack, ...done } }, stop: 1, reason: 6 },
  { name: '设备判定 NG', events: { 1: ack, 2: { ...done, ResultCode: 1 } }, stop: 2, reason: 7 },
  {
    name: '测量低于下限',
    events: { 1: ack, 2: { ...done, Measured: order.MinValue - 1 } },
    stop: 2,
    reason: 8,
  },
  {
    name: '测量高于上限',
    events: { 1: ack, 2: { ...done, Measured: order.MaxValue + 1 } },
    stop: 2,
    reason: 8,
  },
  {
    name: '设备异常优先于测量超限',
    events: { 1: ack, 2: { ...done, ResultCode: 2, Measured: 0 } },
    stop: 2,
    reason: 9,
  },
  { name: '无效任务号', order: { OrderId: 0 }, events: {}, stop: 0, reason: 10 },
  { name: '无效工件号', order: { PartId: -1 }, events: {}, stop: 0, reason: 10 },
  { name: '无效配方号', order: { RecipeId: 0 }, events: {}, stop: 0, reason: 10 },
  { name: '上下限倒置', order: { MinValue: 131, MaxValue: 130 }, events: {}, stop: 0, reason: 10 },
  { name: '非整扫描时间', order: { TimeoutMs: 99 }, events: {}, stop: 0, reason: 10 },
  { name: '超出工位允许时间', order: { TimeoutMs: 10020 }, events: {}, stop: 0, reason: 10 },
  { name: '最短超时', order: { TimeoutMs: 20 }, events: {}, stop: 1, reason: 1 },
  {
    name: '最长超时且收到合格完成',
    order: { TimeoutMs: 10000 },
    events: { 1: ack, 500: done },
    stop: 500,
    reason: 0,
  },
]

function check(trial: Trial, run: (data: string) => string) {
  const request = { ...order, ...trial.order }
  // Every trial includes the tick-0 start and five scans after termination.
  const samples: Sample[] = Array.from({ length: trial.stop + 6 }, (_, tick) => ({
    ...request,
    ...idle,
    Start: tick === 0,
    ...trial.events[tick],
  }))
  const input = samples.map((row) => inputs.map((k) => Number(row[k])).join(' ')).join('\n') + '\n'
  const rows = run(input).trimEnd().split(/\r?\n/)
  assert.equal(rows.length, samples.length, trial.name + ' 帧数')
  const blocks = (['twincat', 'tia'] as const).map((vendor) => {
    const block = createBlock(jobSource(vendor))
    const ports = block.variables.filter((v) => v.scope === 'VAR_OUTPUT')
    assert.deepEqual(
      block.inputs.map((v) => v.name),
      inputs,
    )
    assert.deepEqual(
      ports.map((v) => v.name),
      outputs,
    )
    return { vendor, block, ports }
  })

  for (const [tick, sample] of samples.entries()) {
    // The independent contract fixes both the terminal tick and the terminal
    // reason. All eight outputs must stay frozen beyond that tick.
    const finished = tick >= trial.stop
    const invalid = trial.reason === 10
    const contract = [
      !finished,
      finished && trial.reason === 0,
      finished && trial.reason !== 0,
      invalid ? 0 : request.OrderId,
      invalid ? 0 : request.PartId,
      invalid ? 0 : request.RecipeId,
      finished ? trial.reason : 0,
      20 * Math.min(tick, trial.stop),
    ]
    const native = rows[tick].split(' ')
    assert.equal(native.length, outputs.length)
    const ctx = trial.name + ' #' + tick
    for (const [i, k] of outputs.entries()) {
      assert.equal(native[i], String(Number(contract[i])), ctx + ' MatIEC ' + k)
    }
    for (const { vendor, block, ports } of blocks) {
      const frame = block.advance(sample)
      for (const [i, k] of outputs.entries()) {
        const value = frame.values[ports[i].index]
        assert.equal(value, contract[i], ctx + ' ' + vendor + ' ' + k)
        assert.equal(String(Number(value)), native[i], ctx + ' ' + vendor + ' / MatIEC ' + k)
      }
    }
  }
  console.log(`通过 · ${trial.name} · 第 ${trial.stop} 拍终止 · Reason ${trial.reason}`)
  return samples.length
}

if (!existsSync(iec2c) || !existsSync(join(lib, 'C/iec_std_lib.h'))) {
  throw Error('缺少 MatIEC 工具链，请参阅 docs/iec-crosscheck.md')
}
const cwd = mkdtempSync(join(root, 'jobs-'))
function execute(binary: string, args: string[], input = '') {
  return execFileSync(binary, args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, TMPDIR: cwd },
  })
}
try {
  console.log(execute(iec2c, ['-v']).trim())
  writeFileSync(join(cwd, 'job.st'), jobSource('twincat'))
  writeFileSync(join(cwd, 'driver.c'), driver)
  execute(iec2c, ['-I', lib, '-T', cwd, 'job.st'])
  execute(process.env.CC || 'clang', ['-std=c11', '-I', join(lib, 'C'), 'driver.c', '-o', 'scan', '-lm'])
  const run = (data: string) => execute(join(cwd, 'scan'), [], data)
  const total = trials.reduce((n, trial) => n + check(trial, run), 0)
  console.log(
    `MatIEC 与 Web 的 ST / SCL 一致 · ${trials.length} 个场景 · ${total} 帧 · 每种源码 ${total * outputs.length} 个输出值`,
  )
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
