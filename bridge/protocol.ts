// No filesystem paths, program names, command lines or endpoints are accepted over the wire.
export const MAX_ARCHIVE = 128 * 1024 * 1024
export const MAX_SOURCE = 1024 * 1024
export const MAX_REPLY = 512 * 1024
export const ROUTE = '/v1/compile'
export const TIA_ROUTE = '/v1/tia-sources'
export const MAX_TIA_QUERY = 64 * 1024
export const MAX_TIA_REPLY = 4 * 1024 * 1024

export type Job = {
  vendor: 'tia' | 'twincat'
  kind: 'zip' | 'zap20'
  target?: string
  source?: string
  bytes: Buffer
}
export type BuildReport = { ok: boolean; log: string; applied: boolean }

type TiaTarget = { plc: string; groups: string[]; block: string }
export type TiaQuery = { action: 'catalog' } | ({ action: 'read' } & TiaTarget)
export type TiaItem = TiaTarget & { language: string; readable: boolean; note: string }
export type TiaReply =
  { action: 'catalog'; items: TiaItem[] } | { action: 'read'; item: TiaItem; source: string }
export type TiaJob = { vendor: 'tia'; kind: Job['kind']; bytes: Buffer; query: TiaQuery }

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

// Reject unpaired UTF-16 surrogates even if they arrived as JSON escape sequences.
function text(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\ud800-\udfff]/u.test(value)
}

function name(value: unknown): value is string {
  return (
    text(value) &&
    value.length > 0 &&
    value.length <= 256 &&
    value === value.trim() &&
    value !== '.' &&
    value !== '..' &&
    !/[\x00-\x1f\x7f-\x9f\\/:*?"<>|]/.test(value)
  )
}

function tiaTarget({ plc, groups, block }: Record<string, unknown>): TiaTarget {
  if (
    !name(plc) ||
    !name(block) ||
    !Array.isArray(groups) ||
    groups.length > 32 ||
    !Array.from(groups).every(name)
  )
    throw Error('TIA 只读目标无效，请分别指定 PLC、块组和块名')
  return { plc, groups: [...groups], block }
}

export function checkTiaQuery(value: unknown): TiaQuery {
  if (fields(value, ['action']) && value.action === 'catalog') return { action: 'catalog' }
  if (fields(value, ['action', 'plc', 'groups', 'block']) && value.action === 'read')
    return { action: 'read', ...tiaTarget(value) }
  throw Error('TIA 只读请求仅允许列出块或读取指定块')
}

function tiaItem(value: unknown): TiaItem {
  if (!fields(value, ['plc', 'groups', 'block', 'language', 'readable', 'note']))
    throw Error('工程站返回的 TIA 块信息不完整')
  const { language, readable, note } = value
  if (
    !text(language) ||
    !language.trim() ||
    language !== language.trim() ||
    language.length > 64 ||
    /[\x00-\x1f\x7f-\x9f]/.test(language) ||
    typeof readable !== 'boolean' ||
    (readable && (!['SCL', 'LAD', 'GRAPH'].includes(language) || note !== '')) ||
    !text(note) ||
    note.length > 1024
  )
    throw Error('工程站返回的 TIA 块信息无效')
  return { ...tiaTarget(value), language, readable, note }
}

// Keep group boundaries and exact spelling. Root-level blocks use an empty array.
function targetKey({ plc, groups, block }: TiaTarget) {
  return JSON.stringify([plc, groups, block])
}

export function checkTiaReply(value: unknown, query: TiaQuery): TiaReply {
  if (query.action === 'catalog' && fields(value, ['action', 'items']) && value.action === 'catalog') {
    if (!Array.isArray(value.items) || value.items.length > 2000)
      throw Error('TIA 目录无效或超过 2000 个块')
    const items = Array.from(value.items, tiaItem)
    const seen = new Map<string, boolean>()
    for (const item of items) {
      const key = targetKey(item)
      if (seen.has(key) && (item.readable || seen.get(key))) throw Error('TIA 目录含有歧义的可读块')
      seen.set(key, item.readable)
    }
    return { action: 'catalog', items }
  }
  if (
    query.action === 'read' &&
    fields(value, ['action', 'item', 'source']) &&
    value.action === 'read'
  ) {
    const item = tiaItem(value.item)
    if (!item.readable || targetKey(item) !== targetKey(query))
      throw Error('TIA 回执与请求的可读块不匹配')
    const { source } = value
    if (!text(source) || !source.trim() || Buffer.byteLength(source) > MAX_SOURCE)
      throw Error('TIA 返回内容必须是非空 UTF-8 文本且不能超过 1 MiB')
    if (item.language !== 'SCL' && (!/^\s*</.test(source) || /<!DOCTYPE/i.test(source)))
      throw Error('TIA 图形块需要无文档类型声明的 XML')
    return { action: 'read', item, source }
  }
  throw Error('TIA 只读回执与请求操作不符')
}

export function validateJob(job: Job) {
  if (job.vendor !== 'tia' && job.vendor !== 'twincat') throw Error('不支持此编译器')
  if (job.kind !== 'zip' && !(job.kind === 'zap20' && job.vendor === 'tia'))
    throw Error('请上传含完整工程目录的 ZIP 或 TIA V20 的 .zap20 归档')
  if (!Buffer.isBuffer(job.bytes) || !job.bytes.length || job.bytes.length > MAX_ARCHIVE)
    throw Error('工程不能为空，且不能超过 128 MiB')

  const { source, target } = job
  if (
    target !== undefined &&
    (typeof target !== 'string' ||
      target.length > 512 ||
      /[\x00-\x1f:*?"<>|]/.test(target) ||
      target.split(/[\\/]/).some((s) => !s || s === '..' || s === '.'))
  )
    throw Error('请指定有效的工程内目标')
  if (source !== undefined) {
    if (
      typeof source !== 'string' ||
      !source.trim() ||
      source.includes('\0') ||
      Buffer.byteLength(source) > MAX_SOURCE
    )
      throw Error('候选源码不能为空，且不能超过 1 MiB')
    if (job.vendor === 'tia' && /[^\x00-\x7f]/.test(source))
      throw Error('TIA V20 外部源仅支持 ASCII，请检查标识符和注释')
    if (job.vendor === 'twincat' && !target?.toLowerCase().endsWith('.tcpou'))
      throw Error('请填写要替换的 .TcPOU 文件在 ZIP 内的相对路径')
  }
}

export function checkReport(value: unknown, expectedApplied: boolean): BuildReport {
  const report = value as Partial<BuildReport> | null
  if (
    typeof report?.ok !== 'boolean' ||
    typeof report.log !== 'string' ||
    typeof report.applied !== 'boolean' ||
    !report.log.trim()
  )
    throw Error('编译桥返回的结果格式无效')
  if (report.applied !== expectedApplied) throw Error('编译范围与请求不符，不能作为此次变更的编译结果')
  return { ok: report.ok, log: report.log, applied: report.applied }
}

export function validToken(token: string | undefined): token is string {
  return !!token && /^[!-~]{32,256}$/.test(token)
}
