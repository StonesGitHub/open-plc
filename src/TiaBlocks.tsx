import { useState } from 'react'
import { ListTree, FileCode2 } from 'lucide-react'
import type { TiaItem, TiaReply, TiaQuery } from '../bridge/protocol.ts'
import { api, err, saveFile } from './lib.ts'
import { GraphPreview } from './TiaCatalog.tsx'
import { LadderPreview } from './Diagram.tsx'
import type { TiaSequence } from '../shared/workspace.ts'

type Exported = Extract<TiaReply, { action: 'read' }> & {
  graphic?: { format: string; text?: string; sequence?: TiaSequence; error?: string }
}
const location = (b: TiaItem) => [b.plc, ...b.groups, b.block].join(' / ')

export function TiaBlocks({
  id,
  ready,
  open,
}: {
  id: string
  ready: boolean
  open: (selection: Exported) => void
}) {
  const [catalog, setCatalog] = useState<TiaItem[]>()
  const [selection, select] = useState<Exported>()
  const [search, filter] = useState('')
  const [error, fail] = useState('')
  const [pending, setPending] = useState('')
  const matches = catalog?.filter((item) =>
    location(item).toLowerCase().includes(search.trim().toLowerCase()),
  )

  async function request(query: TiaQuery) {
    if (pending || !ready) return
    fail('')
    select(undefined)
    setPending(query.action === 'catalog' ? '正在读取块清单…' : '正在导出 ' + query.block + '…')
    try {
      const result = await api<TiaReply>('tia-sources', { id, query })
      if (result.action === 'catalog') {
        setCatalog(result.items)
        filter('')
      } else select(result)
    } catch (e) {
      fail(err(e))
    } finally {
      setPending('')
    }
  }
  return (
    <section className="tia-blocks">
      <button disabled={!ready || !!pending} onClick={() => request({ action: 'catalog' })}>
        <ListTree />
        {catalog ? '刷新块清单' : '读取博途块清单'}
      </button>
      <p className="muted">
        {ready
          ? '只读操作会把原包发送至已配置的 V20 工程站。支持 SCL、LAD 和 GRAPH，受保护块仅显示清单。'
          : '未配置 Windows 编译桥。连接已授权的博途 V20 工程站后可读取块。'}
      </p>
      {catalog && matches && (
        <>
          <input
            type="search"
            aria-label="搜索博途块"
            placeholder="搜索 PLC、块组或块名"
            value={search}
            disabled={!!pending}
            onChange={(e) => {
              filter(e.target.value)
              select(undefined)
              fail('')
            }}
          />
          <small>
            匹配 {matches.length} / {catalog.length} · 可读取 {matches.filter((b) => b.readable).length}{' '}
            个
          </small>
          <div className="tia-list">
            {matches.map((item, i) => (
              <button
                key={i}
                disabled={!item.readable || !!pending}
                className={selection && location(selection.item) === location(item) ? 'active' : ''}
                onClick={() =>
                  request({ action: 'read', plc: item.plc, groups: item.groups, block: item.block })
                }
              >
                <FileCode2 />
                <span>
                  {location(item)}
                  {item.note && <small>{item.note}</small>}
                </span>
                <code>{item.language}</code>
              </button>
            ))}
          </div>
        </>
      )}
      {pending && <p role="status">{pending}</p>}
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}
      {selection && (
        <>
          <b>{location(selection.item)}</b>
          {selection.graphic ? (
            <>
              {selection.graphic.sequence && <GraphPreview graph={selection.graphic.sequence} />}
              {selection.graphic.text && <LadderPreview source={selection.graphic.text} />}
              {selection.graphic.error && <p className="warning">{selection.graphic.error}</p>}
              <button onClick={() => saveFile(selection.item.block + '.xml', selection.source)}>
                保存博途 XML
              </button>
            </>
          ) : (
            <pre>
              {selection.source.slice(0, 3600)}
              {selection.source.length > 3600 && '\n… 预览已截断，打开可查看完整源码'}
            </pre>
          )}
          {(selection.item.language === 'SCL' || selection.graphic?.text) && (
            <button className="primary" onClick={() => open(selection)}>
              在新工位打开此块
            </button>
          )}
        </>
      )}
    </section>
  )
}
