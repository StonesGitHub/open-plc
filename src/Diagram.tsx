import { useEffect, useMemo, useState, useRef, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowRight,
  Braces,
  Check,
  ChevronsRight,
  CircuitBoard,
  GitFork,
  ListTree,
  Monitor,
  Plus,
  TableProperties,
} from 'lucide-react'
import {
  draw,
  slice,
  staticTarget,
  stepTitle,
  terminal,
  type Chart,
  type Drawing,
  type Guard,
  type Network,
} from '../shared/diagram.ts'
import type { Term, Value, Variable, ScanReads } from '../shared/st.ts'
import { guardResult, type DiagramReplay } from '../shared/replay.ts'
import { MonitorPanel, useMonitor } from './Replay.tsx'
import { labels } from '../shared/workspace.ts'
import { stepNames } from '../shared/engine.ts'
import { duSteps } from '../shared/du-profile.ts'
import { err } from './lib.ts'
import { VisualEdit, type Request } from './VisualEdit.tsx'
import './diagram.css'

const tabs = [
  ['lad', '梯形图 LAD', CircuitBoard],
  ['graph', '顺序图 GRAPH', GitFork],
  ['vars', '变量表', TableProperties],
  ['code', '源码', Braces],
] as const
type Mode = (typeof tabs)[number][0]
const direction = { VAR_INPUT: '输入', VAR_OUTPUT: '输出', VAR: '内部' }
const signals: Record<string, string> = {
  ...labels,
  StepNo: '当前步',
  Alarm: '故障报警',
  Armed: '反馈已复位',
  Started: '已启动',
  TimeoutMs: '超时限值',
  ElapsedMs: '已用时间',
  CycleCount: '循环次数',
  TightenReq: '拧紧请求',
  TightenDone: '拧紧完成',
  TestReq: '气密请求',
  TestDone: '检测完成',
  FaultCode: '故障码',
}
function alias(d: Drawing, name: string) {
  const title = d.captions.get(name)?.title
  if (title) return title
  return ['FB_PackCell', 'FB_DUSeal'].includes(d.program.name) && Object.hasOwn(signals, name)
    ? signals[name]
    : name
}
function expression(d: Drawing, term: Term, invert = false): string {
  if (term.op === 'NOT') return expression(d, term.right!, !invert)
  if (term.name) return (invert ? '非 ' : '') + alias(d, term.name)
  if (term.left && term.right) {
    const symbol = term.op === 'AND' ? '且' : term.op === 'OR' ? '或' : term.op
    const operand = (part: Term) => (part.left ? '(' + expression(d, part) + ')' : expression(d, part))
    const text = operand(term.left) + ' ' + symbol + ' ' + operand(term.right)
    return invert ? '非 (' + text + ')' : text
  }
  const text = slice(d.source, term).replace(/#(?=[A-Za-z_])/g, '')
  return invert ? '非 ' + text : text
}

type Context = {
  d: Drawing
  edit: (request: Request) => void
  tech: boolean
  values?: readonly Value[]
  reads?: ScanReads
}
function Guards({ guards, ctx }: { guards: Guard[]; ctx: Context }) {
  const { d, tech, edit } = ctx
  return (
    <span className="guards">
      {guards.map((guard, i) => {
        const { test, inverted, choice } = guard
        const result = guardResult(guard, ctx.reads)
        return (
          <span key={i}>
            {i > 0 && <small>且</small>}
            <button
              disabled={tech || choice !== undefined}
              data-result={ctx.reads && (result === undefined ? 'skipped' : String(result))}
              title={
                slice(d.source, test) +
                (ctx.reads
                  ? result === undefined
                    ? ' · 未求值'
                    : result
                      ? ' · 满足'
                      : ' · 不满足'
                  : '')
              }
              onClick={() => edit({ kind: 'term', term: test, shared: true, inverted })}
            >
              {expression(d, test, inverted)}
              {choice !== undefined && (choice === 'else' ? ' 为其他值' : ' = ' + choice)}
            </button>
          </span>
        )
      })}
    </span>
  )
}

function ContactSymbol({ closed = false, coil = false }: { closed?: boolean; coil?: boolean }) {
  return (
    <svg
      width="48"
      height="28"
      viewBox="0 0 48 28"
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      {coil ? (
        <path d="M0 14 H10 M18 2 C7 5 7 23 18 26 M30 2 C41 5 41 23 30 26 M38 14 H48" />
      ) : (
        <>
          <path d="M0 14 H18 M18 2 V26 M30 2 V26 M30 14 H48" />
          {closed && <path d="M12 26 L36 2" />}
        </>
      )}
    </svg>
  )
}

function ContactTree({
  ctx,
  term,
  parent,
  sibling,
}: {
  ctx: Context
  term: Term
  parent?: Term
  sibling?: Term
}) {
  const { d, edit, tech, reads } = ctx
  if (term.op === 'OR' || term.op === 'AND') {
    const left = <ContactTree ctx={ctx} term={term.left!} parent={term} sibling={term.right} />
    const right = <ContactTree ctx={ctx} term={term.right!} parent={term} sibling={term.left} />
    return term.op === 'OR' ? (
      <div className="lad-parallel">
        <div className="lad-arm">{left}</div>
        <div className="lad-arm">{right}</div>
      </div>
    ) : (
      <div className="lad-series">
        {left}
        {right}
      </div>
    )
  }
  const closed = term.op === 'NOT'
  const name = closed ? term.right?.name : term.name
  const active = reads?.get(term)
  return (
    <div className="lad-branch">
      <button
        className={'lad-part' + (active ? ' energized' : '')}
        disabled={tech}
        onClick={() => edit({ kind: 'term', term, sibling, parent })}
        data-result={reads && (active === undefined ? 'skipped' : String(active))}
        title={
          slice(d.source, term) +
          (reads ? (active === undefined ? ' · 未求值' : active ? ' · 真' : ' · 假') : '')
        }
        aria-label={name ? (closed ? '常闭触点 ' : '常开触点 ') + name : '条件 ' + expression(d, term)}
      >
        <b>{name ? alias(d, name) : term.op ? '比较 / 运算' : '常量'}</b>
        {name ? (
          <ContactSymbol closed={closed} />
        ) : (
          <span className="lad-test">{expression(d, term)}</span>
        )}
        <small>{name && alias(d, name) !== name ? name : name ? (closed ? '常闭' : '常开') : ''}</small>
      </button>
    </div>
  )
}
function Rung({ ctx, network, n }: { ctx: Context; network: Network; n: number }) {
  const { d, edit, tech } = ctx
  const { row, guards } = network
  const isCall = row.kind === 'call'
  const name = isCall ? row.name : row.dest.name
  const coil = !isCall && row.dest.type === 'BOOL'
  const term = isCall ? row.input : row.value
  const active = ctx.reads?.get(term)
  const executed = active !== undefined
  return (
    <section className="lad-network" data-network={row.start} data-executed={ctx.reads && executed}>
      <div className="lad-title">
        <span>网络 {String(n).padStart(2, '0')}</span>
        <b>{alias(d, name)}</b>
        {ctx.reads && <small className="scan-write">{executed ? '已执行' : '未执行'}</small>}
        {guards.length > 0 && (
          <>
            <small>仅在</small>
            <Guards guards={guards} ctx={ctx} />
            <small>时执行</small>
          </>
        )}
        <div className="grow" />
        <small>
          {isCall ? row.block : direction[row.dest.scope]} · {name}
        </small>
      </div>
      <div className="lad-scroll">
        <div className="lad-wire">
          {term.type === 'BOOL' ? (
            <ContactTree ctx={ctx} term={term} />
          ) : (
            <span className="lad-move">{expression(d, term)}</span>
          )}
          <div className="lad-fill" />
          {coil ? (
            <button
              className={'lad-part lad-coil' + (active ? ' energized' : '')}
              disabled={tech}
              aria-label={'线圈 ' + name}
              title={name}
              onClick={() => edit({ kind: 'coil', row, standalone: !guards.length })}
            >
              <b>{alias(d, name)}</b>
              <ContactSymbol coil />
              <small>
                {name}
                {executed ? ' = ' + Number(active) : ''}
              </small>
            </button>
          ) : (
            <span className="lad-move">
              {isCall ? (
                <>
                  {row.block} · {name}
                  {row.pt && <small>PT　{slice(d.source, row.pt)}</small>}
                  {row.outputs.map((x) => (
                    <small key={x}>{x}</small>
                  ))}
                </>
              ) : (
                <>
                  写入　{name}
                  {executed && <small>{String(active)}</small>}
                </>
              )}
            </span>
          )}
        </div>
      </div>
    </section>
  )
}

export function LadderPreview({ source }: { source: string }) {
  const d = useMemo(() => draw(source), [source])
  const ctx = { d, tech: true, edit: () => {} }
  return (
    <div className="lad-preview" aria-label="离线逻辑预览">
      {d.networks.map((network, i) => (
        <Rung key={i} ctx={ctx} network={network} n={i + 1} />
      ))}
    </div>
  )
}

// Only associate coils with an explicit step comparison in a conjunction.
// Other conditions on these coils can still block them, as shown in LAD.
function related(term: Term, chart: Chart, label: number): boolean | undefined {
  if (term.op === 'AND') {
    const a = related(term.left!, chart, label),
      b = related(term.right!, chart, label)
    return a === false || b === false ? false : (a ?? b)
  }
  if (term.left?.name === chart.state.name && term.right?.literal !== undefined) {
    const n = term.right.literal
    switch (term.op) {
      case '=':
        return label === n
      case '>=':
        return label >= n
      case '<=':
        return label <= n
      case '<':
        return label < n
      case '>':
        return label > n
    }
  }
}

function SequenceView({
  ctx,
  chart,
  showLad,
}: {
  ctx: Context
  chart: Chart
  showLad: (output?: Variable) => void
}) {
  const { d, tech, edit, values } = ctx
  const initial = d.program.initial[chart.state.index]
  const standard =
    d.program.name === 'FB_PackCell' ? stepNames : d.program.name === 'FB_DUSeal' ? duSteps : {}
  return (
    <section className="sequence">
      {!!chart.guards.length && (
        <div className="chart-gates">
          步序使能 <Guards ctx={ctx} guards={chart.guards} />
        </div>
      )}
      {chart.steps.map((step, i) => {
        const { choice, transitions, actions } = step
        const label = choice.label
        const name = stepTitle(d.source, choice).name || standard[label] || '工步 ' + label
        const next = chart.steps[i + 1]?.choice.label
        const outputs = d.networks.flatMap(({ row, guards }) =>
          row.kind === 'write' &&
          !guards.length &&
          row.dest.type === 'BOOL' &&
          related(row.value, chart, label)
            ? [row.dest]
            : [],
        )
        const link = transitions.some(
          (t) => staticTarget(d.source, t.row) === next && next !== undefined,
        )
        return (
          <div key={label} className={'chart-node' + (link ? ' connected' : '')}>
            <div className="chart-row">
              <button
                className={
                  'chart-step' +
                  (label === initial ? ' initial' : '') +
                  (values?.[chart.state.index] === label ? ' running' : '')
                }
                disabled={tech}
                onClick={() => edit({ kind: 'step', chart, step, name })}
              >
                <span>S{label}</span>
                <b>{name}</b>
              </button>
              <div className="chart-actions">
                {initial === label && <span className="initial-tag">初始步</span>}
                {ctx.reads?.get(chart.sequence.selector) === label && (
                  <span className="scan-selected">本拍选中</span>
                )}
                {values?.[chart.state.index] === label && (
                  <span className="current-tag">
                    <Check />
                    {ctx.reads?.size ? '拍末步' : '当前步'}
                  </span>
                )}
                {!!outputs.length && (
                  <>
                    <small>关联线圈</small>
                    {outputs.map((v, index) => (
                      <button onClick={() => showLad(v)} title={'在梯形图中查看 ' + v.name} key={index}>
                        {alias(d, v.name)}
                      </button>
                    ))}
                  </>
                )}
                {!!actions.length && (
                  <details>
                    <summary>{actions.length} 项动作</summary>
                    {actions.map(({ row, guards }, index) => (
                      <div key={index}>
                        {!!guards.length && <Guards ctx={ctx} guards={guards} />} <ArrowRight />
                        <b>
                          {row.kind === 'write'
                            ? alias(d, row.dest.name) + ' 取 ' + expression(d, row.value)
                            : row.block + ' · ' + row.name}
                        </b>
                      </div>
                    ))}
                  </details>
                )}
              </div>
            </div>
            {terminal(step) ? (
              <div className="chart-transition">
                <button
                  disabled={tech || chart.steps.length < 2}
                  onClick={() => edit({ kind: 'link', chart, step })}
                >
                  <Plus />
                  添加转移
                </button>
                <small>停留在此步</small>
              </div>
            ) : (
              transitions.map(({ row, guards }, j) => {
                const target = staticTarget(d.source, row)
                return (
                  <div className="chart-transition" key={j} data-taken={ctx.reads?.has(row.value)}>
                    <span className="chart-tick">
                      T{i + 1}
                      {transitions.length > 1 ? '.' + (j + 1) : ''}
                    </span>
                    {ctx.reads?.has(row.value) && <b className="scan-taken">已执行</b>}
                    {guards.length ? <Guards ctx={ctx} guards={guards} /> : <small>无条件</small>}
                    <button
                      className="chart-target"
                      disabled={tech || target === undefined}
                      onClick={() => edit({ kind: 'link', chart, step, edge: row })}
                    >
                      {target === next && target !== undefined ? <ArrowDown /> : <ArrowRight />}
                      {target === undefined ? expression(d, row.value) : 'S' + target}
                    </button>
                  </div>
                )
              })
            )}
          </div>
        )
      })}
      <button className="link chart-detail" onClick={() => showLad()}>
        <ListTree />
        查看完整网络、联锁与步序外逻辑
        <ChevronsRight />
      </button>
    </section>
  )
}
function Variables({ ctx }: { ctx: Context }) {
  const { d, values, tech, edit } = ctx
  return (
    <table className="logic-table">
      <thead>
        <tr>
          <th>变量名</th>
          <th>方向</th>
          <th>类型</th>
          <th>初值</th>
          {values && <th>当前值</th>}
        </tr>
      </thead>
      <tbody>
        {d.program.variables.map((v) => (
          <tr key={v.name}>
            <td>
              {!tech && d.captions.has(v.name) ? (
                <button
                  className="link"
                  title={'编辑 ' + v.name}
                  onClick={() => edit({ kind: 'field', v })}
                >
                  {v.name}
                </button>
              ) : (
                v.name
              )}
              {alias(d, v.name) !== v.name && <small>　{alias(d, v.name)}</small>}
            </td>
            <td>{direction[v.scope]}</td>
            <td>{v.type}</td>
            <td>{String(d.program.initial[v.index])}</td>
            {values && <td>{String(values[v.index])}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
function Canvas({
  d,
  mode,
  replay,
  locateNetwork,
  switchMode,
  tech,
  save,
}: {
  d: Drawing
  mode: Mode
  replay?: DiagramReplay
  locateNetwork?: number
  switchMode: (mode: Mode) => void
  tech: boolean
  save: (source: string) => void
}) {
  const [request, edit] = useState<Request>()
  const [all, showAll] = useState(false)
  const canvas = useRef<HTMLDivElement>(null)
  const [focus, locate] = useState<number | 'last'>()
  useEffect(() => {
    if (locateNetwork === undefined) return
    const network = d.networks[locateNetwork - 1]
    if (network) {
      showAll(true)
      locate(network.row.start)
    }
  }, [d, locateNetwork])
  useEffect(() => {
    if (mode !== 'lad' || focus === undefined) return
    const target =
      focus === 'last'
        ? canvas.current?.querySelector('.lad-network:last-child')
        : canvas.current?.querySelector('[data-network="' + focus + '"]')
    target?.scrollIntoView({ block: 'center' })
    if (target) {
      target.setAttribute('tabindex', '-1')
      ;(target as HTMLElement).focus({ preventScroll: true })
    }
    target?.animate([{ background: '#ddebff' }, { background: 'white' }], { duration: 1400 })
    locate(undefined)
  }, [mode, focus])
  const [index, select] = useState(0)
  const chart = d.charts[index] ?? d.charts[0]
  const monitor = useMonitor(d, replay, mode !== 'code' && !request)
  useEffect(() => {
    edit(undefined)
  }, [d])
  const ctx: Context = { d, edit, tech, values: monitor.frame?.values, reads: monitor.reads }
  const graph = mode === 'graph'
  const lad = mode === 'lad'
  const direct = ({ row, guards }: Network) =>
    !guards.length && row.kind === 'write' && row.dest.scope === 'VAR_OUTPUT' && row.dest.type === 'BOOL'
  const count = d.networks.filter(direct).length
  const filtered = !!count && count !== d.networks.length
  return (
    <>
      <div className="drawing-tools">
        {lad &&
          (filtered ? (
            <select
              aria-label="网络范围"
              value={all ? 'all' : 'out'}
              onChange={(ev) => showAll(ev.target.value === 'all')}
            >
              <option value="out">
                直接输出 · {count} / {d.networks.length}
              </option>
              <option value="all">全部网络 · {d.networks.length}</option>
            </select>
          ) : (
            <b>{d.networks.length} 个网络</b>
          ))}
        {graph &&
          (d.charts.length > 1 ? (
            <select aria-label="步序" value={index} onChange={(e) => select(+e.target.value)}>
              {d.charts.map((c, i) => (
                <option key={i} value={i}>
                  {c.state.name} · {i + 1}
                </option>
              ))}
            </select>
          ) : (
            <b>{chart ? chart.steps.length + ' 个工步 · ' + chart.state.name : '尚无步序'}</b>
          ))}
        {mode === 'vars' && <b>{d.program.variables.length} 个变量</b>}
        <button
          className="link"
          disabled={tech}
          onClick={() =>
            edit(
              graph
                ? chart
                  ? { kind: 'add', chart }
                  : { kind: 'start' }
                : lad
                  ? { kind: 'network' }
                  : { kind: 'variable' },
            )
          }
        >
          <Plus />
          {graph ? (chart ? '添加工步' : '建立顺序图') : lad ? '新建网络' : '添加变量'}
        </button>
        <div className="grow" />
        <button
          className={monitor.live ? 'active' : ''}
          aria-pressed={!!monitor.live}
          onClick={() => (monitor.live ? monitor.close() : monitor.open())}
        >
          <Monitor />
          {monitor.live ? '退出监测' : '离线监测'}
        </button>
      </div>
      <MonitorPanel
        monitor={monitor}
        label={(name) => alias(d, name)}
        locate={(start) => {
          showAll(true)
          locate(start)
          switchMode('lad')
        }}
      />
      <div ref={canvas} className="drawing" key={mode}>
        {lad &&
          d.networks.map((network, i) =>
            !all && filtered && !direct(network) ? null : (
              <Rung key={i} network={network} n={i + 1} ctx={ctx} />
            ),
          )}
        {graph && chart && (
          <SequenceView
            ctx={ctx}
            chart={chart}
            showLad={(v) => {
              showAll(v?.scope !== 'VAR_OUTPUT')
              if (v)
                locate(
                  d.networks.find((n) => !n.guards.length && n.row.kind === 'write' && n.row.dest === v)
                    ?.row.start,
                )
              switchMode('lad')
            }}
          />
        )}
        {mode === 'vars' && !!d.program.variables.length && <Variables ctx={ctx} />}
        {((lad && !d.networks.length) ||
          (graph && !chart) ||
          (mode === 'vars' && !d.program.variables.length)) && (
          <div className="diagram-empty">
            {graph ? <GitFork /> : lad ? <CircuitBoard /> : <TableProperties />}
            <h3>{graph ? '此块没有可识别的步序' : lad ? '从第一条梯形图网络开始' : '添加第一个信号'}</h3>
            <p>
              {graph
                ? '建立初始步后，添加工步、转移条件和动作。'
                : lad
                  ? '点击「新建网络」选择触点和线圈，可直接输入信号名。'
                  : '为控制逻辑定义输入、输出和内部变量。'}
            </p>
          </div>
        )}
      </div>
      {request && !tech && (
        <VisualEdit
          request={request}
          drawing={d}
          close={() => edit(undefined)}
          save={(source) => {
            save(source)
            if (request.kind === 'network') {
              showAll(true)
              locate('last')
            }
          }}
        />
      )}
    </>
  )
}
export function Diagram({
  source,
  tech,
  save,
  replay,
  locateLine,
  locateNetwork,
  children,
}: {
  source: string
  replay?: DiagramReplay
  locateNetwork?: number
  locateLine?: number
  tech: boolean
  save: (source: string) => void
  children: ReactNode
}) {
  const [tab, choose] = useState<Mode>()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (locateNetwork !== undefined) choose('lad')
    else if (locateLine !== undefined) choose('code')
    else if (replay) choose(undefined)
  }, [locateNetwork, locateLine, replay?.text, replay?.tick])

  const result = useMemo(() => {
    try {
      return { drawing: draw(source) }
    } catch (e) {
      return { error: err(e) }
    }
  }, [source])
  const d = result.drawing
  const mode = tab ?? (d?.charts.length ? 'graph' : 'lad')
  useEffect(() => {
    if (mode !== 'code' || !locateLine || locateLine < 1) return
    const area = box.current?.querySelector('textarea')
    if (!area) return
    const lines = area.value.split('\n')
    if (locateLine > lines.length) return
    const start = lines.slice(0, locateLine - 1).reduce((n, line) => n + line.length + 1, 0)
    area.focus()
    area.setSelectionRange(start, start + lines[locateLine - 1].length)
    area.scrollTop =
      (locateLine - 1) * parseFloat(getComputedStyle(area).lineHeight) - area.clientHeight / 2
  }, [mode, locateLine])
  return (
    <>
      <div className="logic-tabs">
        {tabs.map(([key, label, Icon]) => (
          <button key={key} aria-pressed={key === mode} onClick={() => choose(key)}>
            <Icon />
            {label}
          </button>
        ))}
      </div>
      <div className="logic-surface" hidden={mode === 'code'}>
        {d ? (
          <Canvas
            d={d}
            locateNetwork={locateNetwork}
            replay={replay}
            mode={mode}
            switchMode={choose}
            tech={tech}
            save={save}
          />
        ) : (
          <div className="diagram-empty">
            <CircuitBoard />
            <h3>{source ? '此程序暂时无法还原为可编辑图形' : '原工程已保留，尚未读取程序块'}</h3>
            <p>{source ? result.error : '请从工程站读取支持的功能块，或导入导出的块文件。'}</p>
            {source && <button onClick={() => choose('code')}>查看源码</button>}
          </div>
        )}
      </div>
      <div ref={box} className="code-box" hidden={mode !== 'code'}>
        {children}
      </div>
    </>
  )
}
