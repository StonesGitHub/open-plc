import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, FileSearch, FileUp, X } from 'lucide-react'
import type { Station } from '../shared/workspace.ts'
import {
  compareEplan,
  currentCatalog,
  directionLabel,
  physicalAddress,
  statuses,
  tagCatalog,
  type Check,
} from '../shared/eplan.ts'
import { readPointTable, readText, type DrawingPoint } from '../shared/eplan-table.ts'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import example from '../examples/eplan-io.csv?raw'
import { err, saveFile } from './lib.ts'
import './eplan.css'

type Input = {
  filename: string
  digest?: string
  points: DrawingPoint[]
  doc?: PDFDocumentProxy
  skipped?: number[]
}
type Filter = '全部' | Check['status']
type Props = { station: Station; onLocate: (line: number, network?: number) => void }
const pageSize = 40
const tableTypes = '.csv,.tsv,.txt'
const warning =
  '按单台 PLC 逐点核对符号、地址、方向与类型。字段相符仅限本次静态对照，未验证接线、控制行为或安全功能。'

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  if (!crypto.subtle) return
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function Preview({ doc, page, close }: { doc: PDFDocumentProxy; page: number; close: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const view = dialog.current!
    view.showModal()
    let dead = false
    let cancel: undefined | (() => void)
    async function render() {
      const p = await doc.getPage(page)
      if (dead) return
      const surface = canvas.current!
      const { width, height } = p.getViewport({ scale: 1 })
      const viewport = p.getViewport({ scale: Math.min(3, 2400 / Math.max(width, height)) })
      surface.width = viewport.width
      surface.height = viewport.height
      const task = p.render({ canvas: surface, viewport })
      cancel = () => task.cancel()
      await task.promise
    }
    render().catch((e) => {
      if (!dead) setError(err(e))
    })
    return () => {
      dead = true
      cancel?.()
      view.close()
    }
  }, [doc, page])
  return (
    <dialog className="ep-preview" ref={dialog} onCancel={close}>
      <div>
        <b>原图 · PDF 第 {page} 页</b>
        <button onClick={close} aria-label="关闭原图">
          <X />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <canvas ref={canvas} aria-label={'PDF 第 ' + page + ' 页'} />
    </dialog>
  )
}

function DrawingPanel({ station, onLocate }: Props) {
  const [drawing, setDrawing] = useState<Input>()
  const [table, setTable] = useState<Input>()
  const [source, setSource] = useState('block')
  const [encoding, setEncoding] = useState('utf-8')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('全部')
  const [page, setPage] = useState(0)
  const [preview, setPreview] = useState<number>()
  const drawInput = useRef<HTMLInputElement>(null),
    tagInput = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(
    () => () => {
      void drawing?.doc?.loadingTask.destroy()
    },
    [drawing],
  )
  const plcs = station.project?.tiaPrograms ?? []
  const tags = plcs[Number(source)]
  const current = useMemo(() => currentCatalog(station), [station.source, station.addresses])
  const selected = useMemo(() => {
    if (source === 'file' && table) return tagCatalog(table.points, table.filename, current)
    if (tags)
      return tagCatalog(
        tags.tags
          .filter((t) => physicalAddress(t.address))
          .map((t) => ({
            ...t,
            symbol: t.name,
            direction: '',
          })),
        tags.name + ' · 工程变量表',
        current,
      )
    return current
  }, [source, table, tags, current])
  const rows = useMemo(
    () => (drawing ? compareEplan(drawing.points, selected) : []),
    [drawing, selected],
  )
  const basis =
    source === 'file' && table ? table.filename : tags ? tags.name + ' · 物理 I/O 变量表' : '当前块接口'
  const found = useMemo(() => {
    const text = query.trim().toLowerCase()
    return !text
      ? rows
      : rows.filter(({ drawing: d, plc: p, issues }) =>
          [
            d?.symbol,
            d?.address,
            d?.device,
            d?.terminal,
            d?.page,
            d?.pdf?.page,
            d?.pdf?.text,
            p?.address,
            p?.symbol,
            ...issues,
          ]
            .join(' ')
            .toLowerCase()
            .includes(text),
        )
  }, [rows, query])
  const visible = filter === '全部' ? found : found.filter((item) => item.status === filter)
  const pages = Math.max(1, Math.ceil(visible.length / pageSize))
  const active = Math.min(pages - 1, page)
  function reset() {
    setPage(0)
    setQuery('')
    setFilter('全部')
    setError('')
    setPreview(undefined)
  }
  function clear() {
    reset()
    setDrawing(undefined)
    setTable(undefined)
    setSource('block')
  }
  async function load(file: File, isTable: boolean) {
    reset()
    setBusy('读取 ' + file.name)
    if (isTable) {
      setSource('block')
      setTable(undefined)
    } else setDrawing(undefined)
    try {
      const pdf = !isTable && /\.pdf$/i.test(file.name)
      if (file.size > (pdf ? 24 : 4) * 1024 * 1024) throw Error('PDF 限 24 MiB，文本表格限 4 MiB')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const digest = await sha256(bytes)
      const result: Input = pdf
        ? {
            filename: file.name,
            digest,
            ...(await (await import('./EplanPdf.ts')).readPdf(bytes, setBusy)),
          }
        : { filename: file.name, digest, points: readPointTable(readText(bytes, encoding)) }
      if (!alive.current) {
        await result.doc?.loadingTask.destroy()
        return
      }
      if (isTable) {
        setTable(result)
        setSource('file')
      } else setDrawing(result)
    } catch (e) {
      setError('读取失败 · ' + err(e))
    } finally {
      setBusy('')
    }
  }
  async function report() {
    const sourceDigest = await sha256(new TextEncoder().encode(station.source))
    saveFile('eplan-comparison.json', {
      format: 'openplc.eplan.v1',
      created: new Date().toISOString(),
      drawing: drawing?.filename,
      drawingSha256: drawing?.digest,
      sourceSha256: sourceDigest,
      variableTableSha256: source === 'file' ? table?.digest : undefined,
      skippedPages: drawing?.skipped,
      station: station.name,
      vendor: station.vendor,
      project: station.project?.filename,
      projectDigest: station.project?.digest,
      block: station.path,
      plcSource: basis,
      note: selected.note,
      scope: warning,
      rows,
    })
  }
  return (
    <section className="ep-board" aria-label="EPLAN 图纸比对">
      <div className="ep-header">
        <div>
          <h3>EPLAN 图纸与 PLC 对照</h3>
          <small>文件仅在本页处理，不上传图纸或修改程序。</small>
        </div>
        <div className="ep-actions">
          <button
            disabled={!!busy}
            onClick={() => {
              clear()
              setDrawing({ filename: '托盘工位 · 合成图纸示例', points: readPointTable(example) })
            }}
          >
            载入图纸示例
          </button>
          <button disabled={!!busy} className="primary" onClick={() => drawInput.current?.click()}>
            <FileUp />
            导入 EPLAN 图纸
          </button>
          <input
            ref={drawInput}
            hidden
            type="file"
            accept={tableTypes + ',.pdf'}
            aria-label="选择 EPLAN 图纸或连接点表"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void load(f, false)
            }}
          />
        </div>
      </div>
      <div className="ep-config">
        <span>PLC 侧</span>
        <select
          aria-label="选择 PLC 对照来源"
          disabled={!!busy}
          value={source}
          onChange={(e) => {
            reset()
            setSource(e.target.value)
          }}
        >
          <option value="block">当前块接口 · {current.points.length} 点</option>
          {plcs.map((plc, i) => (
            <option value={i} key={i}>
              {i + 1}. {plc.name} · 工程变量表
            </option>
          ))}
          {table && <option value="file">变量表 · {table.filename}</option>}
        </select>
        <button disabled={!!busy} onClick={() => tagInput.current?.click()}>
          导入 PLC 变量表
        </button>
        <input
          ref={tagInput}
          hidden
          type="file"
          accept={tableTypes}
          aria-label="选择 PLC 变量表"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void load(f, true)
          }}
        />
        <label>
          表格编码{' '}
          <select
            aria-label="表格编码"
            value={encoding}
            disabled={!!busy}
            onChange={(e) => setEncoding(e.target.value)}
          >
            <option value="utf-8">UTF-8 / UTF-16 BOM</option>
            <option value="gb18030">GB18030</option>
            <option value="windows-1252">Windows-1252</option>
          </select>
        </label>
        {(drawing || table) && (
          <button disabled={!!busy} onClick={clear}>
            清空
          </button>
        )}
      </div>
      {error && (
        <div className="ep-error" role="alert">
          {error}
        </div>
      )}
      {busy && <div role="status">{busy}</div>}
      <p className="ep-summary">
        {selected.note}{' '}
        {tags &&
          '工程表仅列可识别的 I/Q 地址，共 ' +
            selected.points.length +
            ' 个，另有 ' +
            (tags.tags.length - selected.points.length) +
            ' 个变量未纳入。'}
      </p>
      {!drawing && !busy && !error && (
        <div className="ep-hero">
          <FileSearch size={35} />
          <div>
            <h3>导入带文字层的电气图 PDF 或 PLC 连接点表</h3>
            <p>
              每次选一台 PLC。CSV、TSV 或制表符文本请保留表头，建议包含页码、设备位号、连接点代号、PLC
              地址、符号地址、方向和数据类型。
            </p>
            <p>
              PDF 提取的文字可能与原图位置有偏差，需逐页核对。扫描图和 EPLAN 原生工程请先在 EPLAN
              导出连接点表。
            </p>
            <button onClick={() => saveFile('eplan-io.csv', '\uFEFF' + example)}>
              <Download />
              下载示例表
            </button>
          </div>
        </div>
      )}
      {drawing && !busy && !error && (
        <>
          <div className="ep-source">
            <b>{drawing.filename}</b>
            <span>
              图纸 {drawing.points.length} 点　/　PLC {selected.points.length} 点
            </span>
            <button onClick={report}>
              <Download />
              导出完整比对报告
            </button>
          </div>
          {drawing.doc && (
            <p className="ep-notice">
              PDF 共 {drawing.doc.numPages} 页。文字位置与符号仅为候选，请打开原图复核。
              {drawing.skipped?.length ? '未识别地址的页码为 ' + drawing.skipped.join('、') + '。' : ''}
            </p>
          )}
          <div className="ep-results">
            {(['全部', ...statuses] as const).map((s) => (
              <button
                key={s}
                aria-pressed={s === filter}
                className={s === filter ? 'active' : ''}
                onClick={() => {
                  setFilter(s)
                  setPage(0)
                }}
              >
                {s} {s === '全部' ? found.length : found.filter((v) => v.status === s).length}
              </button>
            ))}
            <input
              type="search"
              aria-label="搜索图纸点位"
              placeholder="搜索位号、页码、符号或地址"
              value={query}
              onChange={(e) => {
                setPage(0)
                setQuery(e.target.value)
              }}
            />
          </div>
          <div className="ep-table" key={[active, filter, query, basis].join('|')}>
            <table aria-label="EPLAN 逐点差异">
              <thead>
                <tr>
                  <th>图纸来源</th>
                  <th>图纸点位</th>
                  <th>PLC 侧</th>
                  <th>核对结果</th>
                  <th>当前块定位</th>
                </tr>
              </thead>
              <tbody>
                {visible
                  .slice(active * pageSize, (active + 1) * pageSize)
                  .map(({ drawing: d, plc: p, issues, status }, i) => (
                    <tr key={i}>
                      <td data-label="图纸来源">
                        {d ? (
                          <>
                            {d.pdf && (
                              <button className="link" onClick={() => setPreview(d.pdf!.page)}>
                                原图第 {d.pdf.page} 页
                              </button>
                            )}
                            <span>
                              {d.page || (!d.pdf ? '页码未知' : '')} · 第 {d.row} 行
                            </span>
                            <small>
                              {d.device}
                              {d.terminal ? ' / ' + d.terminal : ''}
                            </small>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      {[d, p].map((v, j) => (
                        <td key={j} data-label={j === 0 ? '图纸点位' : 'PLC 侧'}>
                          {v ? (
                            <>
                              <code>{v.symbol || '符号未知'}</code>
                              <small>
                                {v.address || '地址未知'} · {directionLabel(v)} · {v.type || '类型未知'}
                              </small>
                              {j === 0 && d?.pdf && (
                                <details>
                                  <summary>文字依据</summary>
                                  {d.pdf.text}
                                </details>
                              )}
                              {j === 1 && p?.caution && <small>{p.scope}</small>}
                              {j === 1 && p?.tableRow && <small>变量表第 {p.tableRow} 行</small>}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      ))}
                      <td data-label="核对结果">
                        <b data-state={status}>{status}</b>
                        <small>{issues.join('，')}</small>
                      </td>
                      <td data-label="当前块定位">
                        {p && (p.uses.length || p.declaration) ? (
                          <>
                            {p.declaration && (
                              <button className="link" onClick={() => onLocate(p.declaration!)}>
                                声明行 {p.declaration}
                              </button>
                            )}
                            {p.uses[0] && (
                              <button
                                className="link"
                                onClick={() => onLocate(p.uses[0].line, p.uses[0].network)}
                              >
                                网络 {p.uses[0].network} · 行 {p.uses[0].line}
                              </button>
                            )}
                            {p.uses.length > 1 && (
                              <details>
                                <summary>另 {p.uses.length - 1} 个网络</summary>
                                {p.uses.slice(1).map((u) => (
                                  <button
                                    key={u.network}
                                    className="link"
                                    onClick={() => onLocate(u.line, u.network)}
                                  >
                                    网络 {u.network} · 行 {u.line}
                                  </button>
                                ))}
                              </details>
                            )}
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
            {!visible.length && <p>当前条件下没有记录</p>}
          </div>
          <div className="ep-bottom">
            <small>{warning}</small>
            {pages > 1 && (
              <div>
                <button disabled={!active} aria-label="上一页差异" onClick={() => setPage(active - 1)}>
                  <ChevronLeft />
                </button>
                <span>
                  {active + 1} / {pages}
                </span>
                <button
                  disabled={active + 1 >= pages}
                  aria-label="下一页差异"
                  onClick={() => setPage(active + 1)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
          </div>
          {drawing.doc && preview !== undefined && (
            <Preview doc={drawing.doc} page={preview} close={() => setPreview(undefined)} />
          )}
        </>
      )}
    </section>
  )
}

export function Eplan(props: Props) {
  return <DrawingPanel key={props.station.id + '@' + (props.station.project?.id ?? '')} {...props} />
}
