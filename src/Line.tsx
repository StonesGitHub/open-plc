import { useMemo, useState, type MouseEvent } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Boxes,
  ChevronLeft,
  ChevronRight,
  Download,
  FlaskConical,
  Play,
  TriangleAlert,
  Workflow,
} from 'lucide-react'
import { channelName, duSteps } from '../shared/du-profile.ts'
import { expected, stepNames } from '../shared/engine.ts'
import {
  exampleLine,
  maxStations,
  runLine,
  scanMs,
  type LineResult,
  type LineState,
} from '../shared/line.ts'
import { platforms, type Station } from '../shared/workspace.ts'
import { err, saveFile, seconds } from './lib.ts'
import './line.css'

const stateNames = { running: '运行', starved: '饥饿', blocked: '阻塞', alarm: '报警' }
const colors = {
  running: '#3576e7',
  starved: '#c5d1e1',
  blocked: '#e99432',
  alarm: '#cf4a45',
  full: '#129c7f',
}
const time = (ms: number) => (ms / 1000).toFixed(2) + ' s'
const trayName = (id: number) => 'T-' + String(id).padStart(4, '0')
const initialIds = (stations: Station[]) => stations.slice(0, maxStations).map((s) => s.id)

// Each lane uses a few SVG paths, even for a long recording with frequent transitions.
function Lane({
  samples,
  cursor,
  seek,
}: {
  samples: LineState[] | boolean[]
  cursor: number
  seek: (tick: number) => void
}) {
  const ticks = samples.length - 1
  const paths = useMemo(() => {
    const result: Partial<Record<keyof typeof colors, string>> = {}
    for (let start = 0; start < ticks;) {
      const key = samples[start]
      let end = start + 1
      while (end < ticks && samples[end] === key) end++
      if (key) {
        const state = key === true ? 'full' : key
        result[state] = (result[state] ?? '') + `M${start} 0H${end}V1H${start}Z`
      }
      start = end
    }
    return Object.entries(result).map(([key, d]) => (
      <path key={key} d={d} fill={colors[key as keyof typeof colors]} />
    ))
  }, [samples, ticks])
  function jump(e: MouseEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    seek(Math.round(((e.clientX - rect.left) / rect.width) * ticks))
  }
  return (
    <div className="ll-lane">
      <svg aria-hidden="true" viewBox={`0 0 ${ticks} 1`} preserveAspectRatio="none" onClick={jump}>
        {paths}
        {[1, 2, 3, 4, 5].map((i) => (
          <line
            key={i}
            x1={(i * ticks) / 6}
            x2={(i * ticks) / 6}
            y1="0"
            y2="1"
            stroke="#ffffff99"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <i style={{ left: (100 * cursor) / ticks + '%' }} />
    </div>
  )
}

function Report({ result }: { result: LineResult }) {
  const { rows, ticks, buffers, firstAlarm, bufferIds, trays } = result
  const [cursor, setCursor] = useState(firstAlarm?.tick ?? ticks)
  const alarmId = firstAlarm && rows[firstAlarm.index].trayIds[firstAlarm.tick]
  const [selected, select] = useState(alarmId || 1)
  const tray = trays[selected - 1]
  const location = rows.find((r) => r.trayIds[cursor] === selected)
  const slot = bufferIds.findIndex((b) => b[cursor] === selected)
  const position =
    location?.name ??
    (slot >= 0
      ? '缓冲 ' + (slot + 1)
      : tray.finished !== undefined && tray.finished <= cursor
        ? '已完工'
        : '未投料')
  const seek = (t: number) => setCursor(Math.max(0, Math.min(t, ticks)))
  const total = (key: LineState) => rows.reduce((sum, r) => sum + r.durationMs[key], 0)
  const firstBlocked = Math.min(...rows.map((r) => r.states.indexOf('blocked')).filter((t) => t >= 0))
  return (
    <div className="ll-report">
      <div className="ll-stats">
        <div>
          <small>末站完工</small>
          <b>
            {result.finished} <small>件</small>
          </b>
        </div>
        <div>
          <small>窗口折算吞吐</small>
          <b>
            {Number(result.perHour.toFixed(1))} <small>件 / h</small>
          </b>
        </div>
        <div>
          <small>各站阻塞合计</small>
          <b>{time(total('blocked'))}</b>
        </div>
        <div>
          <small>各站饥饿合计</small>
          <b>{time(total('starved'))}</b>
        </div>
      </div>
      {firstAlarm ? (
        <div className="ll-alert">
          <TriangleAlert size={17} />
          <span>
            首报警 · {seconds(firstAlarm.tick)} · {rows[firstAlarm.index].name} ·{' '}
            {(rows[firstAlarm.index].frames[firstAlarm.tick]?.du ? duSteps : stepNames)[
              firstAlarm.step
            ] ?? '工步 ' + firstAlarm.step}
            {firstAlarm.blocked ? ' · 上一拍出口阻塞' : ''}
          </span>
          {alarmId && <b>{trayName(alarmId)}</b>}
          <button
            onClick={() => {
              select(alarmId || 1)
              seek(firstAlarm.tick)
            }}
          >
            定位首报警
          </button>
        </div>
      ) : (
        <p className="ll-note">
          观察期 {seconds(ticks)}，未检测到报警。折算吞吐包含空线启动时间，仅用于比较仿真方案。
        </p>
      )}
      <div className="ll-title">
        <h3>整线时间轨迹</h3>
        {isFinite(firstBlocked) && (
          <button
            className="link"
            onClick={() => {
              select(rows.find((r) => r.states[firstBlocked] === 'blocked')?.trayIds[firstBlocked] || 1)
              seek(firstBlocked)
            }}
          >
            首次阻塞
          </button>
        )}
        <div className="grow" />
        <button aria-label="上一拍" disabled={!cursor} onClick={() => seek(cursor - 1)}>
          <ChevronLeft />
        </button>
        <code>{seconds(cursor)}</code>
        <button aria-label="下一拍" disabled={cursor === ticks} onClick={() => seek(cursor + 1)}>
          <ChevronRight />
        </button>
      </div>
      <div className="ll-key">
        {Object.entries({ ...stateNames, full: '缓冲有料' }).map(([key, label]) => (
          <span key={key}>
            <i style={{ background: colors[key as keyof typeof colors] }} />
            {label}
          </span>
        ))}
      </div>
      <div className="ll-timeline">
        <div className="ll-axis">
          <small>整线时间</small>
          <div>
            {Array.from({ length: 7 }, (_, i) => (
              <small key={i}>{Number(((((ticks * scanMs) / 1000) * i) / 6).toFixed(1))}s</small>
            ))}
          </div>
        </div>
        {rows.map((r, i) => {
          const frame = r.frames[cursor],
            state = r.states[cursor]
          const signal = expected[frame.step]
          return (
            <div key={r.id}>
              <div className="ll-row">
                <b title={r.name}>
                  {i + 1} · {r.name}
                </b>
                <Lane samples={r.states} cursor={cursor} seek={seek} />
              </div>
              <div className="ll-readout">
                <strong>{stateNames[state]}</strong>
                {!!r.trayIds[cursor] && (
                  <button className="ll-id" onClick={() => select(r.trayIds[cursor])}>
                    {trayName(r.trayIds[cursor])}
                  </button>
                )}
                {state === 'starved' ? (
                  '等待上游来料'
                ) : (
                  <>
                    {(frame.du ? duSteps : stepNames)[frame.step] ?? '工步 ' + frame.step}
                    {signal && (
                      <code>
                        {channelName(signal, !!frame.du)} = {Number(frame.io[signal])}
                      </code>
                    )}
                  </>
                )}
                <small>已完成 {frame.cycles} 件</small>
              </div>
              {buffers[i] && (
                <div className="ll-row ll-buffer">
                  <small>
                    缓冲 {i + 1}　
                    {bufferIds[i][cursor] ? (
                      <button className="ll-id" onClick={() => select(bufferIds[i][cursor])}>
                        {trayName(bufferIds[i][cursor])}
                      </button>
                    ) : (
                      '空'
                    )}
                  </small>
                  <Lane samples={buffers[i]} cursor={cursor} seek={seek} />
                </div>
              )}
            </div>
          )
        })}
        <div className="ll-row ll-slider">
          <small>逐拍回放</small>
          <input
            type="range"
            aria-label="整线时间游标"
            min="0"
            max={ticks}
            value={cursor}
            onChange={(e) => seek(+e.target.value)}
          />
        </div>
      </div>
      <section className="ll-tray">
        <div className="ll-title">
          <h3>托盘流转</h3>
          <select aria-label="追踪托盘" value={selected} onChange={(e) => select(+e.target.value)}>
            {trays.map((t) => (
              <option key={t.id} value={t.id}>
                {trayName(t.id)}
              </option>
            ))}
          </select>
          <strong>
            {seconds(cursor)} · {position}
          </strong>
        </div>
        {tray.visits.map((v) => (
          <div className="ll-visit" key={v.station}>
            <span>{rows[v.station].name}</span>
            <button onClick={() => seek(v.enter)}>占用 {seconds(v.enter)}</button>
            {v.firstBlocked !== undefined && (
              <button className="warning" onClick={() => seek(v.firstBlocked!)}>
                阻塞 {time(v.blockedMs)}
              </button>
            )}
            {v.alarm !== undefined && (
              <button className="bad" onClick={() => seek(v.alarm!)}>
                报警 {seconds(v.alarm)}
              </button>
            )}
            {v.exit !== undefined && (
              <button onClick={() => seek(v.exit!)}>
                {v.station === rows.length - 1 ? '完工' : '进入缓冲'} {seconds(v.exit)}
              </button>
            )}
          </div>
        ))}
        <small>
          编号仅在本次模拟有效。事件覆盖整个观察窗，点击可回到该拍。阻塞显示累计时长，点击定位首次阻塞。
        </small>
      </section>
      <h3>全时段统计</h3>
      <div className="ll-table">
        <table>
          <thead>
            <tr>
              <th>工位</th>
              <th>完成</th>
              <th>运行</th>
              <th>饥饿</th>
              <th>阻塞</th>
              <th>报警</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td>{r.frames[ticks].cycles}</td>
                {(['running', 'starved', 'blocked', 'alarm'] as const).map((k) => (
                  <td
                    key={k}
                    className={
                      r.durationMs[k] && (k === 'blocked' || k === 'alarm')
                        ? k === 'blocked'
                          ? 'warning'
                          : 'bad'
                        : ''
                    }
                  >
                    {time(r.durationMs[k])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        各站按 20 ms
        扫描。饥饿时在循环之间暂停，阻塞时继续计时并将出口清空反馈设为低。全时段统计不随游标变化。吞吐按本次完工数折算，未经实线校准。
      </p>
    </div>
  )
}

export function Line({ stations, onClose }: { stations: Station[]; onClose: () => void }) {
  const [demo] = useState(exampleLine)
  const [example, setExample] = useState(false)
  const [localIds, setLocalIds] = useState(() => initialIds(stations))
  const [demoIds, setDemoIds] = useState(() => initialIds(demo))
  const ids = example ? demoIds : localIds
  const [duration, setDuration] = useState(60)
  const [fault, setFault] = useState(false)
  const [error, setError] = useState('')
  const [run, setRun] = useState<{ summary: LineResult; ordered: Station[] }>()
  const catalog = example ? demo : stations
  const ordered = ids.flatMap((id) => catalog.filter((s) => s.id === id))
  const available = catalog.filter((s) => !ids.includes(s.id))
  function clear() {
    setRun(undefined)
    setError('')
  }
  function setOrder(next: string[]) {
    clear()
    if (example) setDemoIds(next)
    else setLocalIds(next)
  }
  function move(i: number, amount: number) {
    const next = ids.slice()
    next.splice(i + amount, 0, ...next.splice(i, 1))
    setOrder(next)
  }
  function start(list: Station[], inject: boolean) {
    clear()
    const arranged = list.map((s, i): Station =>
      inject && i === list.length - 1
        ? {
            ...s,
            settings: {
              ...s.settings,
              missing: [...new Set([...s.settings.missing, 'RobotDone' as const])],
            },
          }
        : s,
    )
    try {
      setRun({ summary: runLine(arranged, duration * 1000), ordered: arranged })
    } catch (e) {
      setError(err(e))
    }
  }
  function switchExample() {
    clear()
    setFault(false)
    setExample(!example)
    if (!example) {
      setDemoIds(initialIds(demo))
      start(demo, false)
    }
  }
  function download() {
    if (!run) return
    const { ticks, finished, perHour, firstAlarm, rows, trays } = run.summary
    saveFile('line-run.json', {
      example,
      scanMs,
      ticks,
      finished,
      perHour,
      firstAlarm,
      simulationTrays: trays,
      stations: run.ordered.map(({ id, factory, line, name, vendor, settings, source }, i) => ({
        id,
        factory,
        line,
        name,
        vendor,
        settings,
        source,
        durationMs: rows[i].durationMs,
        cycles: rows[i].frames[ticks].cycles,
      })),
    })
  }
  return (
    <section className="line-lab">
      <div className="bar">
        <button onClick={onClose}>
          <ArrowLeft />
          返回孪生
        </button>
        <em />
        <h3>整线联调</h3>
        <span className="soft">{example ? '两站示例' : '工位副本'} · 离线</span>
        <div className="grow" />
        <button disabled={!run} onClick={download} title="导出包括工位源码、配置与统计的 JSON">
          <Download />
          导出报告
        </button>
      </div>
      <div className="ll-layout">
        <div className="ll-config">
          <div className="ll-title">
            <Workflow size={17} />
            <h3>工位顺序</h3>
            <div className="grow" />
            <small>
              {ids.length} / {maxStations}
            </small>
          </div>
          {catalog[0] && (
            <p>
              {catalog[0].factory} / {catalog[0].line}
            </p>
          )}
          <div className="ll-order">
            {[...ordered, ...available].map((s, i) => {
              const checked = i < ordered.length
              return (
                <div className="ll-station" key={s.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && ids.length >= maxStations}
                      onChange={() =>
                        setOrder(checked ? ids.filter((id) => id !== s.id) : [...ids, s.id])
                      }
                    />
                    <span>
                      {checked ? i + 1 + ' · ' : ''}
                      {s.name}
                      <small>
                        {platforms[s.vendor]}
                        {s.settings.missing.length ? ' · 已设缺失信号' : ''}
                      </small>
                    </span>
                  </label>
                  {checked && (
                    <>
                      <button
                        aria-label={'上移 ' + s.name}
                        onClick={() => move(i, -1)}
                        disabled={i === 0}
                      >
                        <ArrowUp />
                      </button>
                      <button
                        aria-label={'下移 ' + s.name}
                        onClick={() => move(i, 1)}
                        disabled={i === ordered.length - 1}
                      >
                        <ArrowDown />
                      </button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
          <button onClick={switchExample}>
            <FlaskConical />
            {example ? '返回当前产线' : '载入两站示范'}
          </button>
          <label>
            观察时长
            <select
              value={duration}
              onChange={(e) => {
                clear()
                setDuration(+e.target.value)
              }}
            >
              {[30, 60, 120, 180].map((d) => (
                <option key={d} value={d}>
                  {d} 秒
                </option>
              ))}
            </select>
          </label>
          <label>
            故障设置
            <select
              value={Number(fault)}
              onChange={(e) => {
                clear()
                setFault(e.target.value === '1')
              }}
            >
              <option value={0}>沿用各工位参数</option>
              <option value={1}>末站缺失 RobotDone</option>
            </select>
          </label>
          <button
            className="primary"
            disabled={ordered.length < 2}
            onClick={() => start(ordered, fault)}
          >
            <Play />
            运行整线
          </button>
          <small>首站连续供料 · 站间单件缓冲 · 末站自由出料。只在本次仿真使用此顺序和故障设置。</small>
        </div>
        <div className="ll-body">
          {run ? (
            <Report key={JSON.stringify([ids, fault, duration])} result={run.summary} />
          ) : (
            <div className="empty">
              {error ? (
                <>
                  <TriangleAlert size={30} />
                  <h3>无法运行整线</h3>
                  <p role="alert" className="bad">
                    {error}
                  </p>
                </>
              ) : (
                <>
                  <Boxes size={38} />
                  <h2>{ordered.length < 2 ? '需要至少两个工位' : '按工艺顺序串联工位'}</h2>
                  <p>
                    {catalog.length < 2
                      ? '返回孪生，在同一产线新建或复制工位。'
                      : '勾选工位并调整顺序，运行后可比较各站的饥饿、阻塞和报警。'}
                    <br />
                    可载入两站示范，观察较慢的下游如何影响上游放行。
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
