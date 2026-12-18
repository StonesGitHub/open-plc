// Explicit allowlist. No .env, user project, ticket, certificate or vendor SDK.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { zipSync, unzipSync, strToU8 } from 'fflate'
import { defaultSettings, defaultSource } from '../shared/engine.ts'
import { probe } from '../shared/probe.ts'
import { silVersion } from '../shared/sil.ts'

const files: Record<string, Uint8Array> = {}
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const add = (path: string, text: string) => {
  files[path] = strToU8(text)
}
const copy = (path: string) => {
  files[path] = readFileSync(path)
}
for (const [part, exe, classes] of [
  ['worker', 'PlcWorker', ['Program', 'Workspace', 'Tia', 'TiaSources', 'TwinCat']],
  ['sil', 'SilWorker', ['Program', 'Mailbox', 'Siemens', 'TwinCat']],
] as const) {
  const project = 'bridge/' + part + '/' + exe + '.csproj'
  execFileSync(
    process.env.DOTNET ?? 'dotnet',
    ['build', project, '-c', 'Release', '-p:NuGetAudit=false'],
    { stdio: 'inherit' },
  )
  copy(project)
  for (const name of classes) copy('bridge/' + part + '/' + name + '.cs')
  for (const ext of ['.exe', '.exe.config']) copy('bridge/' + part + '/bin/Release/net48/' + exe + ext)
}
for (const path of [
  'docs/bridge.md',
  'docs/tia-sources.md',
  'docs/tia-view.md',
  'examples/tia-export.scl',
  'docs/sil.md',
  'docs/sil-siemens.md',
  'docs/sil-twincat.md',
  'docs/simulation.md',
  'docs/verification.md',
  'docs/iec-crosscheck.md',
  'bridge/host.ts',
  'bridge/sil-host.ts',
  'bridge/protocol.ts',
  'bridge/preflight.ts',
  'shared/sil.ts',
  'shared/probe.ts',
  'shared/st.ts',
  'shared/tia-view.ts',
  'shared/iec.ts',
  'shared/axis.ts',
  'shared/engine.ts',
  'shared/du.ts',
  'shared/workspace.ts',
  'shared/job-contract.ts',
  'shared/contract.ts',
])
  copy(path)
add(
  'package.json',
  JSON.stringify({
    name: 'open-plc-station',
    private: true,
    type: 'module',
    engines: { node: '>=24.15.0' },
  }),
)
add(
  'README.md',
  readFileSync('docs/station-kit.md', 'utf8').replace(/\]\((sil|bridge)\.md\)/g, '](docs/$1.md)'),
)
for (const vendor of ['tia', 'twincat'] as const) {
  const dir = 'examples/' + vendor + '/'
  const source = defaultSource(vendor)
  const { files: generated, digest } = await probe(vendor, source)
  for (const [path, content] of Object.entries(generated)) add(dir + path, content)
  add(dir + 'source.txt', source)
  for (const mode of ['normal', 'missing']) {
    const settings = { ...defaultSettings, missing: mode === 'normal' ? [] : ['RobotDone'] }
    const job = {
      version: silVersion,
      id: randomUUID(),
      vendor,
      digest,
      plan: { kind: 'plant', settings, scans: 701 },
    }
    add(dir + mode + '.json', JSON.stringify(job, null, 2))
  }
  files[dir + 'independent-result.json'] = readFileSync('examples/sil-' + vendor + '-matiec.json')
}
add(
  'SHA256.json',
  JSON.stringify(
    Object.fromEntries(Object.entries(files).map(([path, data]) => [path, sha(data)])),
    null,
    2,
  ),
)
const archive = zipSync(files)
const dir = mkdtempSync(join(tmpdir(), 'openplc-kit-'))
try {
  for (const [path, bytes] of Object.entries(unzipSync(archive))) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), bytes)
  }
  const check = () =>
    execFileSync(process.execPath, ['bridge/preflight.ts'], {
      cwd: dir,
      stdio: 'pipe',
      encoding: 'utf8',
      timeout: 15000,
    })
  console.log(check())
  writeFileSync(join(dir, 'examples/tia/source.txt'), 'corrupt local test')
  let rejected = false
  try {
    check()
  } catch (e) {
    rejected = String(e).includes('文件校验失败')
  }
  if (!rejected) throw Error('未拒绝已损坏的文件')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const name = 'OpenPLC-Windows-x64.zip'
const dest = resolve('artifacts', name)
mkdirSync(dirname(dest), { recursive: true })
writeFileSync(dest, archive)
writeFileSync(dest + '.sha256', sha(archive) + '  ' + name + '\n')
console.log(sha(archive), dest)
