import {
  checkReport,
  checkTiaQuery,
  checkTiaReply,
  MAX_REPLY,
  MAX_TIA_QUERY,
  MAX_TIA_REPLY,
  ROUTE,
  TIA_ROUTE,
  validToken,
  validateJob,
  type BuildReport,
  type Job,
  type TiaQuery,
  type TiaReply,
} from '../bridge/protocol.ts'

function settings(route = ROUTE) {
  const { PLC_BRIDGE_URL: base, PLC_BRIDGE_TOKEN: token, PLC_BRIDGE_TIMEOUT_MS } = process.env
  if (!base || !validToken(token)) throw Error('未配置 Windows 编译桥地址或有效令牌')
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
    throw Error('编译桥须配置 HTTPS 服务根地址，HTTP 仅允许本机回环地址')
  const timeout = Number(PLC_BRIDGE_TIMEOUT_MS ?? 300_000)
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 1_800_000)
    throw Error('编译桥超时配置无效')
  return { url: new URL(route, url), token, timeout }
}

// Configuration status only. The Windows host can still be offline or lack the requested SDK.
export function vendorReady(): boolean {
  try {
    settings()
    return true
  } catch {
    return false
  }
}

export async function compileVendor(
  args: Omit<Job, 'kind'> & { filename: string },
): Promise<BuildReport> {
  const { vendor, source, bytes, filename } = args
  const target = args.target === '' ? undefined : args.target
  const kind = filename.toLowerCase().endsWith('.zap20') ? 'zap20' : 'zip'
  const archive = vendor === 'twincat' ? /\.(?:zip|tszip|tnzip|tpzip)$/i : /\.zip$/i
  if (kind === 'zip' && !archive.test(filename))
    throw Error('仅支持 TIA V20 .zap20 或含完整 .ap20 / .sln 工程目录的 ZIP')
  validateJob({ vendor, kind, target, source, bytes })
  const code = Buffer.from(source ?? '', 'utf8')
  const result = await requestBridge(ROUTE, { vendor, kind, target, codeSize: code.length }, bytes, code)
  return checkReport(result, source !== undefined)
}

export async function requestTiaSources(
  { filename, bytes }: { filename: string; bytes: Buffer },
  query: TiaQuery,
): Promise<TiaReply> {
  if (typeof filename !== 'string' || !/\.(?:zap20|zip)$/i.test(filename))
    throw Error('只读提取仅支持 TIA V20 .zap20 或含完整 .ap20 工程目录的 ZIP')
  const kind = filename.toLowerCase().endsWith('.zap20') ? 'zap20' : 'zip'
  validateJob({ vendor: 'tia', kind, bytes })
  const checked = checkTiaQuery(query)
  const json = Buffer.from(JSON.stringify(checked), 'utf8')
  if (json.length > MAX_TIA_QUERY) throw Error('TIA 只读请求过大')
  const result = await requestBridge(
    TIA_ROUTE,
    { vendor: 'tia', kind, querySize: json.length },
    bytes,
    json,
  )
  return checkTiaReply(result, checked)
}

async function requestBridge(
  route: typeof ROUTE | typeof TIA_ROUTE,
  metadata: object,
  bytes: Buffer,
  tail: Buffer,
): Promise<unknown> {
  const { url, token, timeout } = settings(route)
  const limit = route === TIA_ROUTE ? MAX_TIA_REPLY : MAX_REPLY
  const meta = Buffer.from(JSON.stringify(metadata)).toString('base64')
  const signal = AbortSignal.timeout(timeout)
  let response: Response
  let text = ''
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/octet-stream',
        'x-plc-meta': meta,
      },
      body: Buffer.concat([bytes, tail]),
    })
    const reader = response.body?.getReader()
    if (!reader) throw Error('无响应体')
    const data: Uint8Array[] = []
    let length = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) {
        await reader.cancel()
        throw Error('响应过大')
      }
      data.push(value)
    }
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(data))
  } catch {
    throw Error(
      signal.aborted ? '编译桥请求超时，请核对 Windows 工程站状态' : 'Windows 编译桥连接失败或响应异常',
    )
  }
  let result: unknown
  try {
    result = JSON.parse(text)
  } catch {
    throw Error('编译桥未返回 JSON')
  }
  if (!response.ok) {
    const reason = (result as { error?: unknown })?.error
    throw Error(
      '编译桥 HTTP ' +
        response.status +
        (typeof reason === 'string' ? ' · ' + reason.slice(0, 1200) : ''),
    )
  }
  return result
}
