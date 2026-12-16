// Local verification only. No vendor process, custom upload or network connection.
import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { exchangeWithWorker } from '../bridge/sil-host.ts'
import { probe } from '../shared/probe.ts'
import { compareRun, silVersion, type SilJob } from '../shared/sil.ts'
import { defaultSource, defaultSettings } from '../shared/engine.ts'

const root = resolve(process.env.MATIEC_ROOT ?? '/tmp/openplc-iec')
const lib = join(root, 'matiec/lib')
const dotnet = process.env.DOTNET ?? 'dotnet'
const checks = resolve('bridge/sil-checks/bin/Release/net8.0/SilChecks.dll')
const bytes = (n: number, fn: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => fn(i)).join('\n')
const driver = `#include <stdio.h>
#include <string.h>
#include "iec_std_lib.h"
#include "accessor.h"
#include "POUS.h"
#include "POUS.c"
TIME __CURRENT_TIME;
int main(void) {
    FB_OPENPLCSIL_data__ cell={0};
    FB_OPENPLCSIL_init__(&cell,0);
    unsigned in[8];
    char line[40];
    do {
        /* Deliberately run 5 cyclic task passes per request. A duplicate
           must never tick the cell timer a second time. */
        for (int i=0;i<5;i++) FB_OPENPLCSIL_body__(&cell);
        ${bytes(16, (i) => 'printf("%02x", (unsigned)cell.RES' + i + '.value);')}
        puts("");
        fflush(stdout);
        if(!fgets(line,sizeof(line),stdin))break;
        if(strcspn(line,"\\r\\n")!=16)return 2;
        ${bytes(8, (i) => 'if(sscanf(line+' + 2 * i + ',"%02x",&in[' + i + '])!=1)return 2; cell.REQ' + i + '.value=in[' + i + '];')}
    } while (1);
    return ferror(stdin)||ferror(stdout);
}`
let total = 0,
  comparisons = 0
for (const vendor of ['tia', 'twincat'] as const) {
  for (const timeout of [3000, 2000]) {
    const source = defaultSource(vendor, timeout)
    const { digest, portable } = await probe(vendor, source)
    const cwd = mkdtempSync(join(tmpdir(), 'sil-check-'))
    const binary = join(cwd, 'cell')
    try {
      writeFileSync(join(cwd, 'cell.st'), portable)
      writeFileSync(join(cwd, 'driver.c'), driver)
      execFileSync(join(root, 'build/bin/iec2c'), ['-I', lib, '-T', cwd, 'cell.st'], { cwd })
      execFileSync(
        process.env.CC ?? 'clang',
        ['-std=c11', '-I', join(lib, 'C'), 'driver.c', '-o', binary, '-lm'],
        { cwd },
      )
      // A corrupted complement or trailing serial must never be accepted.
      const reset = '5331000000ff0000',
        arm = '5331ffff1fe0ffff'
      const inputs = [
        arm,
        reset,
        '5331000100fe0001',
        '5331000100ff0002',
        '5331000100ff0001',
        arm,
        reset,
        '5331000100ff0001',
      ]
      const rows = execFileSync(binary, { input: inputs.join('\n') + '\n', encoding: 'utf8' })
        .trim()
        .split('\n')
      assert.equal(rows[0], '5031' + digest.slice(0, 16) + '000000000000')
      assert.equal(rows[2], rows[3])
      assert.equal(rows[2], rows[4])
      assert.equal(rows[5], rows[0].slice(0, 20) + '000100010001')
      assert.equal(rows[5], rows[8])
      for (const mode of ['nominal', 'missing', 'replay'] as const) {
        const job: SilJob = {
          id: crypto.randomUUID(),
          version: silVersion,
          vendor,
          digest,
          plan:
            mode === 'replay'
              ? { kind: 'replay', stimulus: [0, ...Array(280).fill(4)] }
              : {
                  kind: 'plant',
                  settings: { ...defaultSettings, missing: mode === 'missing' ? ['RobotDone'] : [] },
                  scans: 701,
                },
        }
        const worker = spawn(dotnet, [checks, '--iec', binary, digest])
        const run = await exchangeWithWorker(job, worker, AbortSignal.timeout(45000))
        const diff = await compareRun(job, run, source)
        assert.equal(diff.differences, 0, JSON.stringify(diff.firstDifferences.slice(0, 3)))
        const alarm =
          mode === 'replay'
            ? timeout / 20
            : timeout === 2000
              ? 210
              : mode === 'missing'
                ? 260
                : undefined
        assert.equal(diff.firstAlarm, alarm)
        if (process.argv.includes('--write-examples') && timeout === 3000 && mode === 'missing') {
          writeFileSync('examples/sil-' + vendor + '-matiec.json', JSON.stringify({ job, run }) + '\n')
        }
        console.log(vendor, timeout, mode, diff.scans, 'scans, first alarm', diff.firstAlarm ?? 'none')
        total += diff.scans
        comparisons += diff.checks
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }
}
console.log(
  'Independent IEC + C# mailbox + Node driver verified',
  total,
  'frames,',
  comparisons,
  'output comparisons',
)
