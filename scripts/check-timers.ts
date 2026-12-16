/**
 * Run after building MatIEC as described in docs/iec-crosscheck.md.
 * Only the checked-in ST fixture is compiled. No project upload is executed here.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createBlock } from '../shared/block.ts'

const root = resolve(process.env.MATIEC_ROOT || '/tmp/openplc-iec')
const iec2c = join(root, 'build/bin/iec2c')
const lib = join(root, 'matiec/lib')
const fixture = readFileSync(new URL('../examples/FB_SignalTiming.st', import.meta.url), 'utf8')
const keys = [
  'Stable',
  'StableET',
  'Occupied',
  'ClearET',
  'Arrived',
  'ClearEdge',
  'ArrivalPulse',
  'PulseET',
] as const
type Key = (typeof keys)[number]
type Observation = Record<Key, number>

// No TON/TOF/TP or edge implementation here. MatIEC's C library reads the
// virtual clock, which advances exactly once per input row, including across 1 s.
const driver = `#include <stdio.h>
#include "iec_std_lib.h"
#include "accessor.h"
#include "POUS.h"
#include "POUS.c"

TIME __CURRENT_TIME;

static int millis(TIME t) {
  return (int)(t.tv_sec * 1000 + t.tv_nsec / 1000000);
}

int main(void) {
  /* The fixture's first Occupied is low. Probe an initial high independently. */
  F_TRIG_data__ high = {0};
  F_TRIG_init__(&high, 0);
  high.CLK.value = 1;
  F_TRIG_body__(&high);
  if (high.Q.value) return 3;

  FB_SIGNALTIMING_data__ fb = {0};
  FB_SIGNALTIMING_init__(&fb, 0);
  int raw, ms = 0;
  while (scanf("%d", &raw) == 1) {
    ms += 20;
    __CURRENT_TIME.tv_sec = ms / 1000;
    __CURRENT_TIME.tv_nsec = (ms % 1000) * 1000000;
    fb.RAW.value = raw;
    FB_SIGNALTIMING_body__(&fb);
    printf("%d %d %d %d %d %d %d %d\\n",
      (int)fb.STABLE.value, millis(fb.STABLEET.value),
      (int)fb.OCCUPIED.value, millis(fb.CLEARET.value),
      (int)fb.ARRIVED.value, (int)fb.CLEAREDGE.value,
      (int)fb.ARRIVALPULSE.value, millis(fb.PULSEET.value));
  }
  return ferror(stdin) || ferror(stdout);
}
`

type Trial = {
  name: string
  raw: string
  arrivals: number[]
  checkpoints: Record<number, Partial<Observation>>
}

// Tick numbers begin at one. The first scan observing a timer's edge has ET=0.
const trials: Trial[] = [
  {
    name: '空站冷启动',
    raw: '000000',
    arrivals: [],
    checkpoints: { 1: { ClearEdge: 1, Occupied: 0 }, 2: { ClearEdge: 0 } },
  },
  {
    name: '上电有托盘，脉冲到期仍占位',
    raw: '1'.repeat(18) + '0'.repeat(8),
    arrivals: [4],
    checkpoints: {
      1: { StableET: 0, Stable: 0 },
      3: { StableET: 40, Stable: 0 },
      4: { StableET: 60, Stable: 1, Occupied: 1, ArrivalPulse: 1, PulseET: 0 },
      13: { ArrivalPulse: 1, PulseET: 180 },
      14: { ArrivalPulse: 0, PulseET: 200 },
      19: { Stable: 0, StableET: 0, Occupied: 1, ClearET: 0 },
      22: { Occupied: 1, ClearET: 60, PulseET: 200 },
      23: { Occupied: 0, ClearEdge: 1, ClearET: 80, PulseET: 0 },
      24: { ClearEdge: 0, ClearET: 80 },
    },
  },
  {
    name: '短脉冲与输入抖动',
    raw: '0101101110101011100000',
    arrivals: [],
    checkpoints: { 9: { StableET: 40, Stable: 0 }, 10: { StableET: 0, Occupied: 0 } },
  },
  {
    name: '短暂掉线，保持截止拍恢复',
    raw: '111111011111111111100000',
    arrivals: [4],
    checkpoints: {
      7: { Stable: 0, ClearET: 0, Occupied: 1 },
      10: { Stable: 0, ClearET: 60, Occupied: 1 },
      11: { Stable: 1, ClearET: 0, Occupied: 1, ClearEdge: 0 },
    },
  },
  {
    name: '托盘提前离开，脉冲到期输入已低',
    raw: '1111' + '0'.repeat(13),
    arrivals: [4],
    checkpoints: {
      9: { ClearEdge: 1, Occupied: 0, ArrivalPulse: 1, PulseET: 100 },
      13: { ArrivalPulse: 1, PulseET: 180 },
      14: { ArrivalPulse: 0, PulseET: 0 },
    },
  },
  {
    name: '脉冲中再次到位，不能重新计时',
    raw: '111100000111111111100000',
    arrivals: [4, 13],
    checkpoints: { 13: { ArrivalPulse: 1, PulseET: 180 }, 14: { ArrivalPulse: 0, PulseET: 200 } },
  },
  {
    name: '到期拍再次到位，原脉冲照常结束',
    raw: '1111' + '0'.repeat(6) + '1'.repeat(11),
    arrivals: [4, 14],
    checkpoints: {
      13: { Occupied: 0, ArrivalPulse: 1, PulseET: 180 },
      14: { Occupied: 1, Arrived: 1, ArrivalPulse: 0, PulseET: 200 },
      15: { ArrivalPulse: 0, PulseET: 200 },
    },
  },
  {
    name: '重复进出，跨越秒边界',
    raw: ('1'.repeat(5) + '0'.repeat(15)).repeat(4),
    arrivals: [4, 24, 44, 64],
    checkpoints: {
      49: { Occupied: 1, ClearET: 60, ArrivalPulse: 1, PulseET: 100 },
      50: { Occupied: 0, ClearET: 80, ArrivalPulse: 1, PulseET: 120 },
      53: { ArrivalPulse: 1, PulseET: 180 },
      54: { ArrivalPulse: 0, PulseET: 0 },
    },
  },
]

function nativeRuns() {
  if (!existsSync(iec2c) || !existsSync(join(lib, 'C/iec_std_lib.h'))) {
    throw Error('缺少 MatIEC 工具链，请参阅 docs/iec-crosscheck.md')
  }
  const cwd = mkdtempSync(join(root, 'timers-'))
  function run(binary: string, args: string[], input = '') {
    return execFileSync(binary, args, {
      cwd,
      input,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, TMPDIR: cwd },
    })
  }
  try {
    console.log(run(iec2c, ['-v']).trim())
    writeFileSync(join(cwd, 'timing.st'), fixture)
    writeFileSync(join(cwd, 'timing.c'), driver)
    run(iec2c, ['-I', lib, '-T', cwd, 'timing.st'])
    run(process.env.CC || 'clang', ['-std=c11', '-I', join(lib, 'C'), 'timing.c', '-o', 'scan', '-lm'])
    return trials.map((trial) => {
      const lines = run(join(cwd, 'scan'), [], trial.raw.split('').join('\n') + '\n')
        .trim()
        .split(/\r?\n/)
      assert.equal(lines.length, trial.raw.length, trial.name + ' 帧数')
      const actual = lines.map((line) => {
        const cols = line.split(' ').map(Number)
        assert.equal(cols.length, keys.length)
        assert.ok(cols.every(Number.isSafeInteger))
        return Object.fromEntries(keys.map((key, i) => [key, cols[i]])) as Observation
      })
      const arrivals = actual.flatMap((row, i) => (row.Arrived ? [i + 1] : []))
      assert.deepEqual(arrivals, trial.arrivals, trial.name + ' 到位边沿')
      for (const [tick, expected] of Object.entries(trial.checkpoints)) {
        for (const [key, value] of Object.entries(expected)) {
          assert.equal(actual[Number(tick) - 1][key as Key], value, `${trial.name} #${tick} ${key}`)
        }
      }
      return actual
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

const native = nativeRuns()
console.log('MatIEC 冷启动、到位边沿与定时器关键拍断言已通过')
const block = createBlock(fixture)
const ports = block.variables.filter((v) => v.scope === 'VAR_OUTPUT')
assert.deepEqual(
  ports.map((v) => v.name),
  keys,
)
let frames = 0
for (const [i, trial] of trials.entries()) {
  block.reset()
  for (const [j, row] of native[i].entries()) {
    const Raw = trial.raw[j] === '1'
    const frame = block.advance({ Raw })
    for (const [k, key] of keys.entries()) {
      const actual = frame.values[ports[k].index]
      const expected = key.endsWith('ET') ? row[key] : Boolean(row[key])
      assert.equal(
        actual,
        expected,
        `${trial.name} #${frame.tick} Raw=${Raw} · ${key} MatIEC=${expected} Web=${actual}`,
      )
    }
    frames++
  }
  console.log(`通过 · ${trial.name} · ${trial.raw.length} 帧`)
}
console.log(
  `MatIEC 与 Web 定时器及边沿一致 · ${trials.length} 个场景 · ${frames} 帧 · ${frames * keys.length} 个输出值`,
)
