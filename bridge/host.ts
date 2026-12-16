/** Run only on a dedicated Windows engineering station without a route to the plant. */
import { createHash, timingSafeEqual } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer as httpServer, type RequestListener } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  checkReport,
  checkTiaQuery,
  checkTiaReply,
  MAX_ARCHIVE,
  MAX_REPLY,
  MAX_SOURCE,
  MAX_TIA_QUERY,
  MAX_TIA_REPLY,
  ROUTE,
  TIA_ROUTE,
  validateJob,
  validToken,
  type Job,
  type TiaJob,
} from './protocol.ts'

const runFile = promisify(execFile)
type Mode = Job['vendor'] | 'tia-read'

async function executeWorker(mode: Mode, dir: string): Promise<void> {
  if (process.platform !== 'win32') throw Error('需要 Windows 工程站')
  const worker = join(import.meta.dirname, 'worker', 'bin', 'Release', 'net48', 'PlcWorker.exe')
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^PLC_BRIDGE_/i.test(key)) delete env[key]
  try {
    await runFile(worker, [mode, dir], {
      cwd: import.meta.dirname,
      env,
      timeout: 240_000,
      windowsHide: true,
      shell: false,
    })
  } catch {
    throw Error(
      mode === 'tia-read'
        ? '无法启动只读进程或执行超时，请检查工程站是否安装支持 tia-read 的新版 PlcWorker.exe'
        : 'Windows 编译进程超时或无法启动，请检查 PlcWorker.exe 与工程站日志',
    )
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true })
export async function runWorker(job: Job | TiaJob, execute = executeWorker): Promise<unknown> {
  validateJob(job)
  const dir = await mkdtemp(join(tmpdir(), 'plc-'))
  try {
    await writeFile(join(dir, 'input.' + job.kind), job.bytes)
    const reading = 'query' in job
    if (reading) {
      if (job.vendor !== 'tia' || 'target' in job || 'source' in job) throw Error('只读任务参数无效')
      await writeFile(join(dir, 'target.txt'), '')
      await writeFile(join(dir, 'query.json'), JSON.stringify(checkTiaQuery(job.query)), 'utf8')
      // Older workers reject this verb. Never retry the request with the compile verb.
      await execute('tia-read', dir)
    } else {
      if (job.source !== undefined) await writeFile(join(dir, 'candidate.txt'), job.source)
      await writeFile(join(dir, 'target.txt'), job.target ?? '')
      await execute(job.vendor, dir)
    }
    const reportFile = join(dir, 'report.json')
    if ((await stat(reportFile)).size > (reading ? MAX_TIA_REPLY : MAX_REPLY))
      throw Error('工程站报告过大')
    const result = JSON.parse(utf8.decode(await readFile(reportFile)))
    if (typeof result?.error === 'string') throw Error(result.error)
    return result
  } finally {
    await rm(dir, { force: true, recursive: true, maxRetries: 3 }).catch(() => {
      console.error('工作副本尚未释放，请在工程站手动清理', dir)
    })
  }
}

export function makeHandler(
  token: string,
  digests: string[],
  build: (job: Job) => Promise<unknown> = runWorker,
  readTia: (job: TiaJob) => Promise<unknown> = runWorker,
): RequestListener {
  if (!validToken(token) || !digests.length || digests.some((s) => !/^[a-f0-9]{64}$/i.test(s)))
    throw Error('请先配置强令牌和已审查工程的 SHA-256 白名单')
  const approved = new Set(digests.map((s) => s.toLowerCase()))
  const expected = Buffer.from('Bearer ' + token)
  let busy = false

  return async (req, res) => {
    const send = (status: number, obj: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'close',
      })
      res.end(JSON.stringify(obj))
    }
    const reading = req.url === TIA_ROUTE
    if (req.method !== 'POST' || (!reading && req.url !== ROUTE)) return send(404, { error: '无此接口' })
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return send(401, { error: '令牌无效' })
    if (busy) return send(409, { error: '工程站正在处理其他任务，请稍后重试' })
    const len = Number(req.headers['content-length'])
    const maxTail = reading ? MAX_TIA_QUERY : MAX_SOURCE
    if (!Number.isSafeInteger(len) || len < 1 || len > MAX_ARCHIVE + maxTail)
      return send(413, { error: '工程包大小无效' })
    if (req.headers['content-type'] !== 'application/octet-stream')
      return send(415, { error: '请求类型错误' })

    busy = true
    try {
      const header = req.headers['x-plc-meta']
      if (typeof header !== 'string' || header.length > 4096) return send(400, { error: '缺少工程参数' })
      const meta = JSON.parse(utf8.decode(Buffer.from(header, 'base64')))
      const allowed = reading
        ? ['vendor', 'kind', 'querySize']
        : ['vendor', 'kind', 'target', 'codeSize']
      if (
        !meta ||
        typeof meta !== 'object' ||
        Array.isArray(meta) ||
        Object.keys(meta).some((k) => !allowed.includes(k)) ||
        (reading && meta.vendor !== 'tia')
      )
        return send(400, { error: '任务参数与接口不匹配' })
      const tailSize = reading ? meta.querySize : meta.codeSize
      if (
        !Number.isSafeInteger(tailSize) ||
        tailSize < (reading ? 1 : 0) ||
        tailSize > maxTail ||
        tailSize >= len ||
        len - tailSize > MAX_ARCHIVE
      )
        return send(400, { error: '工程或附加数据长度无效' })
      const body = Buffer.alloc(len)
      let offset = 0
      for await (const chunk of req) offset += chunk.copy(body, offset)
      if (offset !== len) return send(400, { error: '请求不完整' })
      const bytes = body.subarray(0, len - tailSize)
      const tail = utf8.decode(body.subarray(len - tailSize))
      const { vendor, kind, target } = meta
      const job: Job | TiaJob = reading
        ? { vendor: 'tia', kind, bytes, query: checkTiaQuery(JSON.parse(tail)) }
        : { vendor, kind, target, source: tailSize ? tail : undefined, bytes }
      validateJob(job)
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (!approved.has(digest))
        return send(403, { error: '请先由工程站管理员审核原工程并登记 SHA-256 · ' + digest })
      try {
        if ('query' in job) {
          const result = checkTiaReply(await readTia(job), job.query)
          if (Buffer.byteLength(JSON.stringify(result)) > MAX_TIA_REPLY)
            throw Error('TIA 只读报告超过 4 MiB')
          send(200, result)
        } else {
          send(200, checkReport(await build(job), job.source !== undefined))
        }
      } catch (error) {
        send(422, { error: error instanceof Error ? error.message.slice(0, 1500) : '工程站任务失败' })
      }
    } catch (error) {
      if (!res.destroyed)
        send(400, { error: error instanceof Error ? error.message.slice(0, 300) : '输入无效' })
    } finally {
      busy = false
    }
  }
}

if (import.meta.main) {
  if (process.platform !== 'win32') throw Error('请在 Windows 工程站启动编译桥')
  const env = process.env
  const host = env.PLC_BRIDGE_BIND ?? '127.0.0.1'
  const port = Number(env.PLC_BRIDGE_PORT ?? 9443)
  const cert = env.PLC_BRIDGE_TLS_CERT
  const key = env.PLC_BRIDGE_TLS_KEY
  if ((!cert || !key) && (cert || key || host !== '127.0.0.1'))
    throw Error('非回环监听需同时提供 TLS 证书和私钥')
  const handler = makeHandler(
    env.PLC_BRIDGE_TOKEN ?? '',
    (env.PLC_BRIDGE_TRUSTED_SHA256 ?? '').split(',').map((s) => s.trim()),
  )
  const server =
    cert && key
      ? httpsServer({ cert: readFileSync(cert), key: readFileSync(key) }, handler)
      : httpServer(handler)
  server.requestTimeout = 60_000
  server.listen(port, host, () => console.log('Windows 编译桥就绪', host, port))
}
