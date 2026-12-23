import { useRef, useState } from 'react'
import { CircuitBoard, FolderOpen } from 'lucide-react'
import type { Project, TiaProgram } from '../shared/workspace.ts'
import { LadderPreview } from './Diagram.tsx'
import { GraphReplay } from './Replay.tsx'
import { PinDiagram } from './PinDiagram.tsx'
import './tia-catalog.css'

export function TiaFolder({
  disabled,
  inspect,
  error,
}: {
  disabled: boolean
  inspect: (file: File) => void
  error: (message: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  function select(files: FileList | null) {
    if (!files?.length) return
    const found = Array.from(files).filter((f) =>
      /(^|\/)system\/pedata(-\d+)?\.plf$/i.test(f.webkitRelativePath),
    )
    if (!found.length)
      return error('没有找到 System/PEData.plf，请选择包含 AP 文件和 System 目录的博途工程根目录。')
    if (found.some((f) => /-\d+\.plf$/i.test(f.name)))
      return error('检测到分卷数据库，暂不支持离线导入。')
    if (found.length !== 1) return error('目录内有多个工程，请只选择一个博途工程文件夹。')
    const plf = found[0]
    const root = plf.webkitRelativePath.split('/').at(-3)
    const name = root ? root.slice(0, 120) + ' · PEData.plf' : plf.name
    inspect(new File([plf], name, { type: 'application/octet-stream' }))
  }
  return (
    <div className="tia-folder">
      <button disabled={disabled} onClick={() => input.current?.click()}>
        <FolderOpen />
        选择博途工程文件夹
      </button>
      <input
        type="file"
        ref={input}
        hidden
        disabled={disabled}
        aria-label="博途工程文件夹"
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          select(e.target.files)
          e.target.value = ''
        }}
      />
      <small>选择 .apXX 所在目录，仅提交 System/PEData.plf。</small>
    </div>
  )
}

type Source = Project['sources'][number]
type Block = TiaProgram['blocks'][number]
const contains = (b: Block, path?: string) =>
  !!path && (b.path === path || b.networks.some((n) => n.path === path))
function first(items: Block[], path?: string) {
  const selected = items.findIndex((b) => contains(b, path))
  if (selected >= 0) return selected
  const full = items.findIndex((b) => b.path)
  if (full >= 0) return full
  return Math.max(
    0,
    items.findIndex((b) => b.networks.some((n) => n.path)),
  )
}
function firstNetwork(block?: Block, path?: string) {
  const selected = block?.networks.findIndex((n) => !!path && path === n.path) ?? -1
  return selected >= 0 ? selected : Math.max(0, block?.networks.findIndex((n) => n.path) ?? 0)
}

export function TiaCatalog({
  programs,
  sources,
  initial,
  disabled,
  open,
}: {
  programs: TiaProgram[]
  sources: Source[]
  initial?: string
  disabled: boolean
  open: (source: Source) => void
}) {
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      programs.findIndex((plc) => plc.blocks.some((b) => contains(b, initial))),
    ),
  )
  const plc = programs[index]
  const [selected, setSelected] = useState(() => first(plc.blocks, initial))
  const block = plc.blocks[selected]
  const [net, setNet] = useState(() => firstNetwork(block, initial))
  const network = block?.networks[net]
  const file = sources.find((f) => f.path === (block?.path ?? network?.path))
  return (
    <section className="tia-catalog" aria-label="博途离线工程">
      <header>
        <CircuitBoard />
        <b>博途离线读取</b>
        <span>{programs.length} 台 PLC</span>
      </header>
      <select
        aria-label="离线 PLC"
        value={index}
        onChange={(e) => {
          const i = Number(e.target.value)
          const b = first(programs[i].blocks)
          setIndex(i)
          setSelected(b)
          setNet(firstNetwork(programs[i].blocks[b]))
        }}
      >
        {programs.map((v, i) => (
          <option value={i} key={i}>
            {v.name}　{v.cpu}
          </option>
        ))}
      </select>
      <details key={index}>
        <summary>
          {plc.blocks.length} 个程序块 · {plc.tags.length} 个变量 · {plc.dbs.length} 个数据块
        </summary>
        <pre>
          {[
            ...plc.tags.map((t) => [t.address, t.name, t.type].filter(Boolean).join('　')),
            ...plc.dbs,
          ].join('\n') || '没有变量或数据块'}
        </pre>
      </details>
      {block ? (
        <>
          <select
            value={selected}
            aria-label="离线程序块"
            onChange={(e) => {
              const i = Number(e.target.value)
              setSelected(i)
              setNet(firstNetwork(plc.blocks[i]))
            }}
          >
            {plc.blocks.map((b, i) => (
              <option key={i} value={i}>
                {b.kind}　{b.name}　·　{b.language}　·　
                {b.path
                  ? '整块'
                  : b.networks.some((n) => n.path)
                    ? '按网络'
                    : b.networks.length
                      ? '只读'
                      : '仅目录'}
              </option>
            ))}
          </select>
          {block.reason && <small>{block.reason}</small>}
          {network && !block.path && (
            <select value={net} aria-label="原始网络" onChange={(e) => setNet(Number(e.target.value))}>
              {block.networks.map((n, i) => (
                <option key={i} value={i}>
                  网络 {n.number}　{n.title} · {n.path ? '可独立打开' : '只读'}
                </option>
              ))}
            </select>
          )}
          {file && (
            <>
              <LadderPreview source={file.text} />
              <button className="primary" disabled={disabled} onClick={() => open(file)}>
                {block.path ? '打开整块副本' : '仅打开网络 ' + network.number + ' 的副本'}
              </button>
            </>
          )}
          {!file && network && network.parts.length > 0 && <PinDiagram parts={network.parts} />}
          {network && !block.path && (
            <details key={index + '-' + selected + '-' + net} open={!file && !network.parts.length}>
              <summary>
                网络 {network.number} · {network.parts.length ? '指令与接线' : '程序内容'}
              </summary>
              <pre>
                {[
                  network.lines.join('\n'),
                  network.parts
                    .map((el) =>
                      [
                        el.uid,
                        el.name,
                        el.instance,
                        ...el.options,
                        ...el.pins
                          .filter((p) => p.links.length)
                          .map((p) => p.name + ' = ' + p.links.join(', ')),
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    )
                    .join('\n\n'),
                ]
                  .filter(Boolean)
                  .join('\n\n') || '无可预览的内容'}
              </pre>
            </details>
          )}
          <small>读取结果用于离线开发。原始布局、硬件映射和运行状态请在博途中核对。</small>
        </>
      ) : (
        <small>此 PLC 未识别到程序块。</small>
      )}
    </section>
  )
}

export function GraphPreview({ graph }: { graph: import('../shared/workspace.ts').TiaSequence }) {
  const [active, setActive] = useState('')
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]))
  const first = graph.nodes.find((n) => n.initial) ?? graph.nodes[0]
  const seen = new Set<string>()
  const ordered: typeof graph.nodes = []
  function visit(id: string) {
    const node = nodes.get(id)
    if (!node || seen.has(id)) return
    seen.add(id)
    ordered.push(node)
    node.links.forEach((link) => visit(link.target))
  }
  visit(first.id)
  graph.nodes.forEach((n) => visit(n.id))
  return (
    <section className="tia-catalog" aria-label="博途 GRAPH 步序">
      <b>{graph.name} · GRAPH</b>
      <small>
        只读步序图 · {graph.nodes.filter((n) => n.id.startsWith('S')).length}{' '}
        步。显示原始连接，未还原转移条件、动作和监控逻辑。
      </small>
      <GraphReplay graph={graph} key={JSON.stringify(graph)}>
        {(observed) => (
          <div className="tia-flow">
            {ordered.map((n) => (
              <div
                key={n.id}
                data-kind={n.id[0]}
                data-active={active === n.id}
                data-observed={observed.has(n.id)}
              >
                <b>
                  {n.initial ? '初始步 ' : ''}
                  {n.id}
                </b>
                <span>
                  {n.label}
                  {observed.has(n.id) && <small className="scan-selected">记录命中</small>}
                </span>
                <div>
                  {n.links.map((link, i) => (
                    <button
                      key={i}
                      disabled={link.target === 'END'}
                      onClick={(e) => {
                        setActive(link.target)
                        e.currentTarget
                          .closest('.tia-flow')
                          ?.children[ordered.findIndex((o) => o.id === link.target)]?.scrollIntoView({
                            block: 'nearest',
                          })
                      }}
                    >
                      {link.port && '出口 ' + link.port + ' '}
                      {link.kind === 'Jump' ? '跳转 ↗' : '→'}{' '}
                      {link.target === 'END' ? '结束' : link.target}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </GraphReplay>
    </section>
  )
}
