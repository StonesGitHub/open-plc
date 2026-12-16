// No network, no COM activation and no PLC writes. Run from the extracted kit.
import { createHash } from 'node:crypto'
import { readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { compareRun, validateJob, type SilEvidence } from '../shared/sil.ts'
import { defaultSource } from '../shared/engine.ts'
import { probe } from '../shared/probe.ts'
import { makeHandler } from './host.ts'
import { makeSilHandler } from './sil-host.ts'

export async function verifyKit(root: string) {
  const manifest = JSON.parse(readFileSync(join(root, 'SHA256.json'), 'utf8')) as Record<string, string>
  const required = [
    'bridge/worker/bin/Release/net48/PlcWorker.exe',
    'bridge/sil/bin/Release/net48/SilWorker.exe',
    'bridge/host.ts',
    'bridge/sil-host.ts',
    'bridge/preflight.ts',
    'package.json',
  ]
  for (const path of required) if (!Object.hasOwn(manifest, path)) throw Error('清单缺少 ' + path)
  for (const [path, digest] of Object.entries(manifest)) {
    if (
      !/^[A-Za-z0-9._/-]+$/.test(path) ||
      path.startsWith('/') ||
      path.split('/').some((s) => !s || s === '..' || s === '.')
    )
      throw Error('清单路径无效')
    const file = join(root, path)
    if (!lstatSync(file).isFile()) throw Error('需要常规文件 ' + path)
    const bytes = readFileSync(file)
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('文件校验失败 ' + path)
    if (path.endsWith('.exe')) {
      const pe = bytes.readUInt32LE(60)
      if (
        bytes.toString('ascii', 0, 2) !== 'MZ' ||
        bytes.readUInt32LE(pe) !== 0x4550 ||
        bytes.readUInt16LE(pe + 4) !== 0x8664
      )
        throw Error('缺少 x64 Windows PE 文件 ' + path)
    }
  }
  if (typeof makeHandler !== 'function' || typeof makeSilHandler !== 'function')
    throw Error('联调或编译模块未加载')
  for (const vendor of ['tia', 'twincat'] as const) {
    const read = (path: string) => readFileSync(join(root, 'examples', vendor, path), 'utf8')
    const source = defaultSource(vendor)
    if (read('source.txt') !== source) throw Error('参考源码不符 ' + vendor)
    const generated = await probe(vendor, source)
    if (JSON.parse(read('manifest.json')).digest !== generated.digest)
      throw Error('源码指纹不符 ' + vendor)
    const { job, run } = JSON.parse(read('independent-result.json')) as SilEvidence
    const comparison = await compareRun(job, run, source)
    if (job.vendor !== vendor || comparison.firstAlarm !== 260 || comparison.differences)
      throw Error('独立回执复验失败 ' + vendor)
    for (const mode of ['normal', 'missing']) {
      const plan = JSON.parse(read(mode + '.json'))
      validateJob(plan)
      if (
        plan.vendor !== vendor ||
        plan.digest !== generated.digest ||
        plan.plan.kind !== 'plant' ||
        plan.plan.scans !== 701 ||
        JSON.stringify(plan.plan.settings.missing) !==
          JSON.stringify(mode === 'normal' ? [] : ['RobotDone'])
      )
        throw Error('测试任务不符 ' + vendor)
    }
  }
  return Object.keys(manifest).length
}
if (import.meta.main) {
  const files = await verifyKit(join(import.meta.dirname, '..'))
  console.log('离线校验通过 · ' + files + ' 个文件，两个独立 IEC 回执均在第 260 拍报警')
  console.log('主机', process.platform, process.arch, process.version)
  console.log('未加载厂商 DLL，未启动进程或连接 PLC。软件授权、网络隔离与真实运行结果仍需独立验收。')
}
