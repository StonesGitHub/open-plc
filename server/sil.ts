import { validToken } from '../bridge/protocol.ts'
import { validateJob, validateRun, silDigest, type SilJob, type SilRun } from '../shared/sil.ts'

function settings() {
  const { PLC_SIL_URL: base, PLC_SIL_TOKEN: token } = process.env
  if (!base || !validToken(token)) throw Error('未配置虚拟 PLC 联调桥')
  const url = new URL(base)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw Error('联调桥须使用 HTTPS 根地址，HTTP 仅允许本机回环地址')
  return { url: new URL('/v1/sil', url), token }
}
export function silReady() {
  try {
    settings()
    return true
  } catch {
    return false
  }
}
export async function requestSil(job: SilJob, source: string, cancel: AbortSignal) {
  const { url, token } = settings()
  validateJob(job)
  if (
    typeof source !== 'string' ||
    source.length > 1048576 ||
    !source.trim() ||
    (await silDigest(job.vendor, source)) !== job.digest
  )
    throw Error('当前源码与联调版本不一致')
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(250000)])
  const body = JSON.stringify(job)
  if (Buffer.byteLength(body) > 65536) throw Error('联调任务过大')
  let res: Response
  const parts: Uint8Array[] = []
  try {
    res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body,
      signal,
    })
    const reader = res.body?.getReader()
    if (!reader) throw Error()
    let length = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.length
      if (length > 65536) {
        await reader.cancel()
        throw Error()
      }
      parts.push(value)
    }
  } catch {
    throw Error(signal.aborted ? '联调已取消或超时' : '联调桥不可达或响应异常')
  }
  let result
  try {
    result = JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw Error('联调桥未返回 JSON')
  }
  if (!res.ok)
    throw Error('联调桥 HTTP ' + res.status + ' · ' + String(result?.error ?? '请求失败').slice(0, 1200))
  validateRun(job, result)
  return result as SilRun
}
