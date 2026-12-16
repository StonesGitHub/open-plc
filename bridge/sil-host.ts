// Only deploy on an isolated simulation PC. This service cannot download a
// project, select an endpoint or change the runtime state.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer as httpServer, type RequestListener } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { validToken } from './protocol.ts'
import { runScans, validateJob, validateRun, type SilJob, type SilRun } from '../shared/sil.ts'

export async function exchangeWithWorker(
  job: SilJob,
  child: ChildProcessWithoutNullStreams,
  signal: AbortSignal,
) {
  let failure = ''
  const stop = () => {
    if (child.exitCode === null) child.kill()
  }
  const closed = new Promise<number | null>((resolve) => {
    child.on('error', () => {
      failure = '联调进程无法启动，请检查工程站配置'
    })
    child.once('close', resolve)
  })
  signal.addEventListener('abort', stop, { once: true })
  child.stderr.setEncoding('utf8').on('data', (s) => {
    failure = (failure + s).slice(0, 1000)
  })
  child.stdin.on('error', stop)
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()
  async function read() {
    signal.throwIfAborted()
    const { value, done } = await replies.next()
    if (done) throw Error('虚拟 PLC 意外断开')
    return value
  }
  try {
    validateJob(job)
    const first = await read()
    if (!/^READY .{1,256}$/.test(first) || !first.slice(6).trim()) throw Error('虚拟 PLC 未确认初始化')
    const run = await runScans(job, first.slice(6), async (mask, index) => {
      child.stdin.write(String(mask) + '\n')
      const line = await read()
      const prefix = 'ACK ' + index + ' ' + mask + ' '
      if (!line.startsWith(prefix) || !/^\d{1,2}$/.test(line.slice(prefix.length)))
        throw Error('虚拟 PLC 回执序号或输入不符')
      return Number(line.slice(prefix.length))
    })
    child.stdin.end('END\n')
    if (!(await replies.next()).done || (await closed) !== 0) throw Error('虚拟 PLC 未正常结束')
    signal.throwIfAborted()
    validateRun(job, run)
    return run
  } catch (e) {
    stop()
    await closed
    if (signal.aborted) throw Error('联调超时或已取消')
    throw failure.trim() ? Error(failure.trim()) : e
  } finally {
    lines.close()
    signal.removeEventListener('abort', stop)
  }
}
function execute(job: SilJob, signal: AbortSignal) {
  if (process.platform !== 'win32') throw Error('需要 Windows 仿真工程站')
  signal.throwIfAborted()
  const worker = join(import.meta.dirname, 'sil', 'bin', 'Release', 'net48', 'SilWorker.exe')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(SystemRoot|windir|SystemDrive|Path|Temp|Tmp|ProgramData|ProgramFiles(\(x86\))?|CommonProgramFiles(\(x86\))?|UserProfile|AppData|LocalAppData|PLC_SIL_UM_PID|PLC_PLCSIM_INSTANCE)$/i.test(
        key,
      ),
    ),
  )
  return exchangeWithWorker(
    job,
    spawn(worker, [job.vendor, job.digest], {
      cwd: import.meta.dirname,
      windowsHide: true,
      shell: false,
      env,
    }),
    signal,
  )
}
function approved(digests: string[]) {
  if (!digests.length || digests.some((s) => !/^[a-f0-9]{64}$/i.test(s)))
    throw Error('请配置已审核联调程序的 SHA-256')
  return new Set(digests.map((s) => s.toLowerCase()))
}

export function makeSilHandler(
  token: string,
  digests: string[],
  run: (job: SilJob, signal: AbortSignal) => Promise<SilRun> = execute,
): RequestListener {
  if (!validToken(token)) throw Error('请配置独立的联调令牌')
  const expected = Buffer.from('Bearer ' + token)
  const allow = approved(digests)
  let busy = false
  return async (req, res) => {
    const send = (code: number, body: unknown) => {
      if (res.destroyed) return
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'close',
      })
      res.end(JSON.stringify(body))
    }
    if (req.method !== 'POST' || req.url !== '/v1/sil') return send(404, { error: '无此接口' })
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return send(401, { error: '令牌无效' })
    const length = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(length) || length < 1 || length > 65536)
      return send(413, { error: '任务大小无效' })
    if (req.headers['content-type'] !== 'application/json') return send(415, { error: '仅接受 JSON' })
    if (busy) return send(409, { error: '联调中，请等待当前任务结束' })
    busy = true
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    try {
      const parts: Buffer[] = []
      for await (const part of req) parts.push(part)
      const job = JSON.parse(Buffer.concat(parts).toString('utf8'))
      validateJob(job)
      if (!allow.has(job.digest)) return send(403, { error: '工程站尚未审核此版本的联调程序' })
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240000)])
      const result = await run(job, signal)
      signal.throwIfAborted()
      validateRun(job, result)
      send(200, result)
    } catch (e) {
      send(422, { error: e instanceof Error ? e.message.slice(0, 1200) : '联调失败' })
    } finally {
      busy = false
    }
  }
}

if (import.meta.main) {
  if (process.platform !== 'win32') throw Error('请在 Windows 工程站启动虚拟 PLC 联调桥')
  const env = process.env
  const digests = (env.PLC_SIL_APPROVED_SHA256 ?? '').split(',').map((s) => s.trim())
  if (process.argv[2] === '--offline') {
    const payload = readFileSync(process.argv[3])
    if (payload.length > 65536) throw Error('任务过大')
    const job = JSON.parse(payload.toString('utf8'))
    validateJob(job)
    if (!approved(digests).has(job.digest)) throw Error('工程站尚未审核此版本的联调程序')
    const run = await execute(job, AbortSignal.timeout(240000))
    const { writeFileSync } = await import('node:fs')
    const dest = 'sil-' + job.id + '.json'
    writeFileSync(dest, JSON.stringify({ job, run }), { flag: 'wx' })
    console.log('已保存', dest)
  } else {
    const host = env.PLC_SIL_BIND ?? '127.0.0.1',
      port = Number(env.PLC_SIL_PORT ?? 9444)
    const cert = env.PLC_SIL_TLS_CERT,
      key = env.PLC_SIL_TLS_KEY
    if ((!cert || !key) && (cert || key || host !== '127.0.0.1'))
      throw Error('非回环监听需要 TLS 证书和私钥')
    const handler = makeSilHandler(env.PLC_SIL_TOKEN ?? '', digests)
    const server =
      cert && key
        ? httpsServer({ cert: readFileSync(cert), key: readFileSync(key) }, handler)
        : httpServer(handler)
    server.requestTimeout = 15000
    server.listen(port, host, () => console.log('虚拟 PLC 联调桥就绪', host, port))
  }
}
