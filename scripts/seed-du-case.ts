import { readFileSync, writeFileSync } from 'node:fs'
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate'
import { caseManifest, caseTrace, duPhoto, scenarios, type CaseName } from '../shared/du-case.ts'
import { periodMs } from '../shared/iec.ts'
import { evMedia } from '../shared/ev-media.ts'
import { duPins } from '../shared/du.ts'
import { signals } from '../shared/contract.ts'
import type { Station } from '../shared/workspace.ts'
const dir = 'public/demo/'
const files = unzipSync(readFileSync(dir + 'DU-01.zip'))
const station = JSON.parse(strFromU8(files['OP40.json'])) as Station
const rows = [
  [
    'scenario',
    'tick',
    'ms',
    'serial',
    'step',
    'positionMm',
    ...signals.map((k) => duPins[k]),
    'Torque1',
    'Torque2',
    'Torque3',
    'Torque4',
    'DecayPa',
    'LimitPa',
    'FaultCode',
    'CycleCount',
  ].join(','),
]
for (const key of Object.keys(scenarios) as CaseName[]) {
  const frames = caseTrace(station.source, station.settings, key)
  for (const f of frames) {
    const d = f.du!
    rows.push(
      [
        key,
        f.tick,
        periodMs * f.tick,
        d.serial,
        f.step,
        f.positionMm,
        ...signals.map((k) => +f.io[k]),
        ...d.torques,
        d.decayPa,
        d.limitPa,
        d.fault,
        f.cycles,
      ].join(','),
    )
  }
  const last = frames.at(-1)!
  console.log(key, last.tick, last.positionMm, last.du!.fault, last.cycles)
}
for (const name of [duPhoto.image, duPhoto.context])
  files['photos/' + name] = readFileSync(dir + 'du-sh/' + name)
for (const { file } of evMedia) files['ev/' + file] = readFileSync(dir + 'ev/' + file)
files['case.json'] = strToU8(JSON.stringify(caseManifest, null, 2))
files['ev-media.md'] = readFileSync('docs/ev-media.md')
files['case-scans.csv'] = strToU8(rows.join('\r\n'))
files['DU-01.txt'] = files['README.txt']
files['README.txt'] = readFileSync('docs/tesla-du.md')
writeFileSync(dir + 'DU-SH.zip', zipSync(files, { mtime: new Date(2026, 0, 8) }))
