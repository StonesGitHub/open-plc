import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { graphicImport } from './graphic-import.ts'
import type { Project } from '../shared/workspace.ts'

const tia = /\.(?:zap\d+(?:_\d+)?|ap\d+(?:_\d+)?|scl|plf)$/i
const zap = /\.zap\d+(?:_\d+)?$/i
const database = /(?:^|[\\/])(?:system[\\/])?pedata(-\d+)?\.plf$/i
const tc = /\.(?:tnzip|tpzip|tszip|tsproj|plcproj|sln|tcpou|st|tcgvl|tcdut)$/i
const sourceFile = /\.(?:scl|st|tcpou|tcgvl|tcdut|xml)$/i
const MiB = 1024 * 1024

function decode(bytes: Uint8Array) {
  const enc =
    bytes[0] === 255 && bytes[1] === 254
      ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255
        ? 'utf-16be'
        : 'utf-8'
  const data = new TextDecoder(enc, { fatal: true }).decode(bytes)
  if (data.includes('\x00')) throw Error('非文本内容')
  return data
}
function readXml(raw: string) {
  if (/<!DOCTYPE/i.test(raw) || XMLValidator.validate(raw) !== true) throw Error('无法安全解析 XML')
  return new XMLParser({
    parseTagValue: false,
    ignoreAttributes: false,
    removeNSPrefix: true,
    trimValues: false,
    processEntities: false,
  }).parse(raw)
}
export function stationGraphic(raw: string, item: { block: string; language: string }) {
  const parsed = readXml(raw)
  const blocks = Object.entries(parsed?.Document ?? {}).filter(([key]) =>
    /^SW\.Blocks\.(?:FB|OB|FC)$/.test(key),
  )
  const attr = (blocks[0]?.[1] as { AttributeList?: { Name?: string; ProgrammingLanguage?: string } })
    ?.AttributeList
  if (blocks.length !== 1 || attr?.Name !== item.block || attr?.ProgrammingLanguage !== item.language)
    throw Error('工程站 XML 中的程序块或语言与所选项不符')
  return (
    graphicImport(parsed) ?? {
      vendor: 'tia',
      format: '博途 ' + item.language,
      error: '此块仅支持导出原始 XML。',
    }
  )
}
function readSource(path: string, bytes: Uint8Array): string | ReturnType<typeof graphicImport> {
  const raw = decode(bytes)
  if (!/\.(?:xml|tcpou|tcgvl|tcdut)$/i.test(path)) return raw
  const parsed = readXml(raw)
  const graphic = graphicImport(parsed)
  if (graphic) return graphic
  const obj = parsed?.TcPlcObject
  if (!obj) return
  if (!obj.POU) {
    const declaration = obj.GVL?.Declaration ?? obj.DUT?.Declaration
    return typeof declaration === 'string' ? declaration : undefined
  }
  const { Declaration, Implementation } = obj.POU
  if (typeof Declaration !== 'string' || typeof Implementation?.ST !== 'string') return
  const kind = Declaration.match(/^\s*(PROGRAM|FUNCTION_BLOCK|FUNCTION)\s+/im)?.[1].toUpperCase()
  if (!kind) return
  return [Declaration.trimEnd(), Implementation.ST.trim(), 'END_' + kind].join('\n')
}

export function inspect(
  filename: string,
  bytes: Buffer,
  collectDatabase?: (data: Uint8Array) => void,
): Project {
  if (
    !bytes.length ||
    bytes.length > 128 * MiB ||
    /[\x00-\x1f/\\]/.test(filename) ||
    filename.length > 240
  )
    throw Error('文件无效或超过 128 MiB')
  const nativeArchive = zap.test(filename)
  const archive =
    /\.(?:zip|tnzip|tpzip|tszip)$/i.test(filename) ||
    (nativeArchive && bytes.length >= 4 && bytes.readUInt32LE() === 0x04034b50)
  let plf: Uint8Array | undefined
  let databases = 0,
    split = false
  let files: Record<string, Uint8Array> = {}
  const names: string[] = [],
    notes: string[] = [],
    sequences: NonNullable<Project['tiaSequences']> = [],
    sources: Project['sources'] = []
  if (archive) {
    let total = 0,
      selected = 0,
      entries = 0,
      count = 0
    const seen = new Set<string>()
    files = unzipSync(bytes, {
      filter(entry) {
        const { name, originalSize: size } = entry
        if (++entries > 20000 || (total += size) > 512 * MiB) throw Error('工程展开后过大')
        if (/(^[\\/]|:|[\x00-\x1f]|(?:^|[\\/])\.\.(?:[\\/]|$))/.test(name) || name.length > 500)
          throw Error('归档路径不合法')
        if (name.endsWith('/')) return false
        const key = name.toLowerCase().replaceAll('\\', '/')
        if (seen.has(key)) throw Error('归档包含重名文件')
        seen.add(key)
        if (entry.compression === 0 && entry.size !== size) throw Error('归档文件长度不符')
        if (database.test(name)) {
          names.push(name)
          if (/-\d+\.plf$/i.test(name)) {
            split = true
            return false
          }
          return ++databases === 1 && !!collectDatabase && size <= 128 * MiB
        }
        // Native archives can contain unrelated XML, logs and other sources.
        if (nativeArchive) {
          if (/\.ap\d+(?:_\d+)?$/i.test(name)) names.push(name)
          return false
        }
        if (tia.test(name) || tc.test(name) || sourceFile.test(name)) names.push(name)
        if (!sourceFile.test(name)) return false
        if (size > MiB || selected + size > 4 * MiB || ++count > 500) {
          if (!notes.includes('部分源码超过预览限制')) notes.push('部分源码超过预览限制')
          return false
        }
        selected += size
        return true
      },
    })
  } else {
    names.push(filename)
    if (/\.plf$/i.test(filename)) {
      split = /(?:^|[\\/])pedata-\d+\.plf$/i.test(filename)
      databases = 1
      plf = bytes
    }
    if (sourceFile.test(filename)) {
      if (bytes.length > MiB) throw Error('单个源文件限 1 MiB')
      files[filename] = bytes
    }
  }
  let hasTia = nativeArchive || names.some((n) => tia.test(n))
  let hasTc = names.some((n) => tc.test(n))
  if (hasTia && hasTc) throw Error('请将两种平台的工程分开导入')
  for (const [path, body] of Object.entries(files)) {
    if (database.test(path)) {
      plf = body
      continue
    }
    try {
      const result = readSource(path, body)
      if (result && typeof result === 'object' && result.vendor) {
        if (result.vendor === 'tia') hasTia = true
        else hasTc = true
        if (result.sequence) sequences.push(result.sequence)
        else if (result.text) {
          sources.push({ path, text: result.text, format: result.format })
          notes.push(
            path + ' · ' + result.format + ' 已转为离线逻辑副本。原始图形、布局与硬件配置仍在原包中。',
          )
        } else notes.push(path + ' · 未转换图形块。' + result.error)
      } else if (typeof result === 'string' && result.trim()) sources.push({ path, text: result })
      else if (!path.endsWith('.xml') || !archive) notes.push(path + ' 未提取 ST，请用厂商工具查看')
    } catch (err) {
      if (!archive) throw err
      notes.push(path + ' 解析失败')
    }
  }
  if (hasTia && hasTc) throw Error('请将两种平台的工程分开导入')
  if (!hasTia && !hasTc && !sources.length) throw Error('未识别到 TIA 或 TwinCAT 工程及支持的源文件')
  const vendor = hasTia ? 'tia' : 'twincat'
  const buildable =
    vendor === 'tia'
      ? /\.zap20$/i.test(filename) ||
        (!nativeArchive && archive && names.some((n) => /\.ap20$/i.test(n)))
      : archive && names.some((n) => /\.sln$/i.test(n)) && names.some((n) => /\.tsproj$/i.test(n))
  if (!buildable)
    notes.push(
      vendor === 'tia'
        ? '编译桥支持 TIA V20，需完整 .ap20 工程 ZIP 或 .zap20 归档'
        : '编译需要包含 .sln 与 .tsproj 的完整工程 ZIP',
    )
  if (split || databases > 1)
    notes.push(
      split
        ? '检测到分卷数据库，已跳过离线读取，以免误用不完整的程序。'
        : '归档内有多个工程数据库，请分别导入。',
    )
  else if (databases) {
    if (plf?.length && collectDatabase) collectDatabase(plf)
    else if (collectDatabase) notes.push('工程数据库为空或超过 128 MiB，已跳过离线读取。')
  } else if (vendor === 'tia' && (nativeArchive || names.some((n) => /\.ap\d+(?:_\d+)?$/i.test(n))))
    notes.push(
      '未找到 System/PEData.plf。单个 AP 文件通常只有工程入口，请选择整个博途工程文件夹、完整归档或数据库文件。',
    )
  else if (!sources.length && !sequences.length)
    notes.push(
      vendor === 'tia' && buildable
        ? '原包已保存。可通过工程站读取 SCL 块，或在博途单独导出 SCL 后导入。'
        : '仅保留原工程，未读取可编辑源码。请另行导出 SCL 或 ST。',
    )
  if (sources.some((x) => !x.format && /\.tcpou$/i.test(x.path)))
    notes.push('仅提取 POU 主声明及 ST 主体，方法、动作和映射仍在原工程内。')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const id = createHash('sha256').update(filename).update(digest).digest('hex')
  return {
    id,
    digest,
    filename,
    vendor,
    names,
    notes,
    sources,
    buildable,
    ...(sequences.length ? { tiaSequences: sequences } : {}),
  }
}
