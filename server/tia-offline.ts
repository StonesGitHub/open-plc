import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { inspect } from './importer.ts'
import { readPrograms } from './tia-program.ts'

const run = promisify(execFile)
const MiB = 1024 * 1024
let running = 0

// Run a separately installed CLI. No original filenames, argv, environment
// credentials or user-controlled executable paths cross the process boundary.
async function convert(executable: string, data: Uint8Array) {
  const dir = await mkdtemp(join(tmpdir(), 'open-plc-tia-'))
  try {
    await writeFile(join(dir, 'PEData.plf'), data, { mode: 0o600 })
    const output = join(dir, 'programs')
    await mkdir(output, { mode: 0o700 })
    const args = ['-q', '--program-json', 'programs', 'PEData.plf']
    const limit = process.platform === 'linux' && existsSync('/usr/bin/prlimit')
    const env: NodeJS.ProcessEnv = {}
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
    await run(
      limit ? '/usr/bin/prlimit' : executable,
      limit
        ? ['--cpu=25', '--as=1610612736', '--fsize=33554432', '--core=0', '--', executable, ...args]
        : args,
      {
        cwd: dir,
        env,
        timeout: 30_000,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024,
        windowsHide: true,
      },
    )
    const files = await readdir(output, { withFileTypes: true })
    if (files.length > 64) throw Error('PLC 数量超限')
    const reports: unknown[] = []
    let total = 0
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!file.isFile() || !file.name.endsWith('.json')) throw Error('无效的 PLC 文件')
      const path = join(output, file.name)
      if ((total += (await stat(path)).size) > 32 * MiB) throw Error('报告超过上限')
      reports.push(JSON.parse(await readFile(path, 'utf8')))
    }
    return readPrograms(reports)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}

export async function inspectProject(filename: string, bytes: Buffer) {
  let database: Uint8Array | undefined
  const project = inspect(filename, bytes, (plf) => {
    database = plf
  })
  if (!database) return project
  const executable = resolve(
    process.env.PLC_TIACONV_PATH ||
      join('artifacts', process.platform === 'win32' ? 'tiaconv.exe' : 'tiaconv'),
  )
  if (!existsSync(executable)) {
    project.notes.unshift(
      '已找到博途数据库。请在服务端运行 npm run setup:tia 或配置 PLC_TIACONV_PATH 后重新打开工程。',
    )
    return project
  }
  if (running >= 2) {
    project.notes.unshift('博途离线读取繁忙，请稍后从「工程块」重试。')
    return project
  }
  running++
  try {
    const { programs, sources, limited } = await convert(executable, database)
    if (limited) project.notes.unshift('已达到 500 个副本或 4 MiB 上限，其余程序只提供预览。')
    if (!programs.length) project.notes.unshift('数据库中未识别到 PLC 程序。')
    else {
      project.tiaPrograms = programs
      project.sources.push(...sources)
    }
  } catch {
    project.notes.unshift(
      '博途数据库未能完整读取。请检查工程版本、数据库完整性、体积及 TIAconv 版本。原件已保留。',
    )
  } finally {
    running--
  }
  return project
}
