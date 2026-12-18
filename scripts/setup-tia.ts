// Separate GPL command-line tool. Build only on an explicit administrator
// request, never on server startup or when an engineer imports a file.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

const repository = 'https://github.com/jkobierczynski/TIAconv.git'
const revision = '226b8bcea4d3c8992ef5eeb316518bdd653963d0'
const artifacts = resolve('artifacts')
const source = join(artifacts, 'tiaconv-source')
const executable = process.platform === 'win32' ? 'tiaconv.exe' : 'tiaconv'
mkdirSync(artifacts, { recursive: true })
const temp = mkdtempSync(join(artifacts, '.tia-build-'))
try {
  if (!existsSync(source)) {
    const checkout = join(temp, 'checkout')
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', checkout, ...args], { stdio: 'inherit' })
    mkdirSync(checkout)
    git('init', '-q')
    git('fetch', '--depth=1', '--no-tags', repository, revision)
    git('checkout', '--detach', revision)
    renameSync(checkout, source)
  }
  if (existsSync(join(source, '.git'))) {
    const head = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    if (head !== revision)
      throw Error('现有 TIAconv 版本不符，请将 artifacts/tiaconv-source 移至备份位置后再安装')
  }
  const build = (command: string, args: string[]) =>
    execFileSync(command, args, { cwd: source, stdio: 'inherit' })
  if (spawnSync('cmake', ['--version']).status === 0) {
    build('cmake', ['-S', '.', '-B', temp, '-DBUILD_TESTING=OFF', '-DCMAKE_BUILD_TYPE=Release'])
    build('cmake', ['--build', temp, '--target', 'tiaconv', '--config', 'Release', '--parallel', '3'])
  } else if (process.platform !== 'win32') {
    const miniz = join(temp, 'miniz.o')
    const flags = [
      '-DMINIZ_NO_ARCHIVE_WRITING_APIS',
      '-O2',
      '-fstack-protector-strong',
      '-D_FORTIFY_SOURCE=2',
    ]
    build('cc', [...flags, '-c', 'third_party/miniz/miniz.c', '-o', miniz])
    build('c++', [
      '-std=c++17',
      ...flags,
      '-DTIACONV_VERSION="0.18.0"',
      '-Ithird_party/miniz',
      '-Isrc',
      ...readdirSync(join(source, 'src'))
        .filter((f) => f.endsWith('.cpp'))
        .map((f) => join('src', f)),
      miniz,
      '-o',
      join(temp, executable),
    ])
  } else throw Error('Windows 构建需要 CMake 和支持 C++17 的 Visual Studio 生成工具')
  const bin = [join(temp, executable), join(temp, 'Release', executable)].find((path) =>
    existsSync(path),
  )
  if (!bin || execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim() !== 'tiaconv 0.18.0')
    throw Error('未生成预期版本的 TIAconv')
  copyFileSync(bin, join(artifacts, executable))
  console.log('已安装 TIAconv 0.18.0 · ' + join(artifacts, executable))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
