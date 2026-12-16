import { isJobSource, jobSuite } from './job-engine.ts'
import { createBlock } from './block.ts'
import { runSuite } from './engine.ts'
import type { Settings, ScenarioResult, Vendor } from './contract.ts'

export type Recipe = 'EdgeCount' | 'Debounce' | 'JobHandshake' | 'OnDelay' | 'OffDelay' | 'PulseTimer'
export const timerTypes = { OnDelay: 'TON', OffDelay: 'TOF', PulseTimer: 'TP' } as const
export function recipeName(text: string): Recipe | undefined {
  if (/断开延时|断电延时|关断延时|断延时|offdelay|\bTOF\b/i.test(text)) return 'OffDelay'
  if (/接通延时|通电延时|通延时|ondelay|\bTON\b/i.test(text)) return 'OnDelay'
  if (/脉冲定时|单稳|脉冲展宽|pulsetimer|\bTP\b/i.test(text)) return 'PulseTimer'
  if (/消抖|防抖|去抖|debounce/i.test(text)) return 'Debounce'
  if (/计数|count(er)?\b/i.test(text)) return 'EdgeCount'
  if (/握手|handshake/i.test(text) && !/托盘|工位/.test(text)) return 'JobHandshake'
}

function definition(name: Recipe, ms: number, vendor: Vendor) {
  switch (name) {
    case 'OnDelay':
    case 'OffDelay':
    case 'PulseTimer': {
      const kind = timerTypes[name]
      const tia = vendor === 'tia'
      return {
        inputs: ['SignalIn'],
        outputs: ['Active : BOOL', 'Elapsed : TIME'],
        vars: ['Duration : TIME := T#' + ms + 'ms', 'DelayUnit : ' + (tia ? 'IEC_TIMER' : kind)],
        body:
          '#DelayUnit' +
          (tia ? '.' + kind : '') +
          '(IN := #SignalIn, PT := #Duration, Q => #Active, ET => #Elapsed);',
      }
    }
    case 'EdgeCount':
      return {
        inputs: ['Pulse', 'ResetCount'],
        outputs: ['Count : DINT'],
        vars: ['Prev : BOOL'],
        body: `IF #ResetCount THEN
    #Count := 0;
ELSIF #Pulse AND NOT #Prev AND (#Count < 2147483647) THEN
    #Count := #Count + 1;
END_IF;
#Prev := #Pulse;`,
      }
    case 'Debounce':
      return {
        inputs: ['Raw'],
        outputs: ['Stable : BOOL'],
        vars: ['DurationMs : DINT := ' + ms, 'ElapsedMs : DINT'],
        body: `IF #Raw THEN
    IF #ElapsedMs < #DurationMs THEN
        #ElapsedMs := #ElapsedMs + 20;
    END_IF;
ELSE
    #ElapsedMs := 0;
END_IF;
#Stable := #ElapsedMs >= #DurationMs;`,
      }
    case 'JobHandshake':
      return {
        inputs: ['Request', 'Ack', 'ClearFault'],
        outputs: ['Busy : BOOL', 'Done : BOOL', 'Timeout : BOOL'],
        vars: ['LimitMs : DINT := ' + ms, 'ElapsedMs : DINT', 'Armed : BOOL', 'Prev : BOOL'],
        body: `#Done := FALSE;
IF NOT #Request THEN
    #Busy := FALSE;
    IF #ClearFault THEN
        #Timeout := FALSE;
    END_IF;
ELSIF NOT #Prev AND NOT #Timeout THEN
    #Busy := TRUE;
    #ElapsedMs := 0;
    #Armed := NOT #Ack;
ELSIF #Busy THEN
    #ElapsedMs := #ElapsedMs + 20;
    IF NOT #Ack THEN
        #Armed := TRUE;
    END_IF;
    IF #Ack AND #Armed THEN
        #Busy := FALSE;
        #Done := TRUE;
    ELSIF #ElapsedMs >= #LimitMs THEN
        #Busy := FALSE;
        #Timeout := TRUE;
    END_IF;
END_IF;
#Prev := #Request;`,
      }
  }
}
export function recipe(kind: Recipe, vendor: Vendor, ms: number) {
  const { inputs, outputs, vars, body } = definition(kind, ms, vendor)
  const block = 'FB_' + kind
  function section(name: string, lines: string[]) {
    return name + '\n' + lines.map((x) => '    ' + x + ';').join('\n') + '\nEND_VAR'
  }
  return [
    'FUNCTION_BLOCK ' + (vendor === 'tia' ? '"' + block + '"' : block),
    '// Offline example. Call once per 20 ms task.',
    section(
      'VAR_INPUT',
      inputs.map((v) => v + ' : BOOL'),
    ),
    section('VAR_OUTPUT', outputs),
    section('VAR', vars),
    vendor === 'tia' ? 'BEGIN\n' + body : body.replaceAll('#', ''),
    'END_FUNCTION_BLOCK',
  ].join('\n')
}
export function verify(source: string, settings: Settings): ScenarioResult[] {
  if (isJobSource(source))
    return jobSuite(source, /FUNCTION_BLOCK\s+"/i.test(source) ? 'tia' : 'twincat')
  const block = createBlock(source)
  if (settings.du && block.name.toUpperCase() === 'FB_DUSEAL') return runSuite(source, settings)
  const duration = (key: string) => {
    const v = block.variables.find((v) => v.name === key)
    if (!v) throw Error('缺少 ' + key)
    const n = Number(block.frame.values[v.index])
    if (n < 20 || n > 60000) throw Error('测试仅接受 20 至 60000 ms 的时限')
    return Math.ceil(n / 20)
  }
  type Row = { inputs: Record<string, boolean>; expect?: Record<string, boolean | number> }
  const run = (name: string, rows: Row[]) => {
    block.load(JSON.stringify(rows))
    while (!block.complete) {
      const f = block.advance()
      if (f.mismatch) return { name, tick: f.tick, detail: f.mismatch, ok: false }
    }
    return { name, tick: block.frame.tick, detail: block.checks + ' 项断言通过', ok: true }
  }
  if (['FB_OnDelay', 'FB_OffDelay', 'FB_PulseTimer'].includes(block.name)) {
    const n = duration('Duration')
    const ms = Number(block.frame.values[block.variables.find((v) => v.name === 'Duration')!.index])
    const step = (SignalIn: boolean, Active: boolean, Elapsed: number) => ({
      inputs: { SignalIn },
      expect: { Active, Elapsed },
    })
    const idle = step(false, false, 0),
      high = step(true, true, 0)
    if (block.name === 'FB_OnDelay') {
      const held = Array.from({ length: n + 1 }, (_, i) => step(true, i === n, Math.min(i * 20, ms)))
      return [
        run('接通信号从首个采样沿开始计时', [idle, ...held, idle]),
        run('输入断开后重新计时', [...held.slice(0, -1), idle, ...held]),
      ]
    }
    if (block.name === 'FB_OffDelay') {
      const off = Array.from({ length: n + 1 }, (_, i) => step(false, i < n, Math.min(i * 20, ms)))
      return [
        run('下降沿后保持到截止拍', [idle, high, ...off, high]),
        run('重新接通取消关断延时', [high, ...off.slice(0, -1), high, ...off]),
      ]
    }
    const held = Array.from({ length: n + 1 }, (_, i) => step(true, i < n, Math.min(i * 20, ms)))
    const pulse = Array.from({ length: n }, (_, i) => step(i === 0, true, i * 20))
    return [
      run('持续高电平不重复触发', [idle, ...held, step(true, false, ms), idle]),
      run('撤销输入后脉冲仍保持到期', [...pulse, idle, high]),
    ]
  }
  if (block.name === 'FB_EdgeCount') {
    return [
      run(
        '持续高电平只计一次',
        [true, true, false, true].map((Pulse, i) => ({
          inputs: { Pulse },
          expect: { Count: i === 3 ? 2 : 1 },
        })),
      ),
      run('复位优先级', [
        { inputs: { Pulse: true }, expect: { Count: 1 } },
        { inputs: { ResetCount: true }, expect: { Count: 0 } },
      ]),
    ]
  }
  if (block.name === 'FB_Debounce') {
    const n = duration('DurationMs')
    const hold = Array.from({ length: n }, (_, i) => ({
      inputs: { Raw: true },
      expect: { Stable: i === n - 1 },
    }))
    const low = { inputs: { Raw: false }, expect: { Stable: false } }
    return [
      run('持续有效达到阈值后置位', [...hold, low]),
      run('短脉冲不累加', [...hold.slice(1, n - 1), low, ...hold]),
    ]
  }
  if (block.name === 'FB_JobHandshake') {
    const n = duration('LimitMs')
    const start = { inputs: { Request: true }, expect: { Busy: true, Done: false } }
    const pending = { inputs: {}, expect: { Busy: true, Timeout: false, Done: false } }
    const hold = Array.from({ length: n - 1 }, () => pending)
    return [
      run('截止拍接受确认', [
        start,
        ...hold,
        { inputs: { Ack: true }, expect: { Done: true, Busy: false, Timeout: false } },
        { inputs: {}, expect: { Done: false } },
      ]),
      run('旧确认不能结束新请求', [
        { ...start, inputs: { Request: true, Ack: true } },
        ...hold,
        { inputs: {}, expect: { Timeout: true, Done: false, Busy: false } },
      ]),
      run('无确认超时锁存，撤销请求后复位', [
        start,
        ...hold,
        { inputs: {}, expect: { Timeout: true } },
        { inputs: { ClearFault: true }, expect: { Timeout: true } },
        { inputs: { Request: false }, expect: { Timeout: false } },
      ]),
    ]
  }
  return runSuite(source, settings)
}
