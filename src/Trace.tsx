import { useRef, useState } from 'react'
import { activityColor } from './palette.ts'
import {
  Download,
  Rows3,
  ChartNoAxesCombined,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
} from 'lucide-react'
import { inputs, signals, type Signal, type Frame } from '../shared/contract.ts'
import { duLabels, duSteps, channelName } from '../shared/du-profile.ts'
import { labels as defaultLabels } from '../shared/workspace.ts'
import { saveFile, seconds, clock } from './lib.ts'
import { stepNames as defaultSteps } from '../shared/engine.ts'

export function Trace({
  trace,
  frame,
  seek,
  watched,
  setWatched,
}: {
  trace: Frame[]
  frame: Frame
  seek: (tick?: number) => void
  watched: Signal[]
  setWatched: (w: Signal[]) => void
}) {
  const labels = frame.du ? duLabels : defaultLabels
  const stepNames = frame.du ? duSteps : defaultSteps
  const [events, setEvents] = useState(false),
    [choose, setChoose] = useState(false),
    [closed, setClosed] = useState(false)
  const plot = useRef<HTMLDivElement>(null)
  const first = trace[0],
    last = trace.at(-1)!
  const span = Math.max(300, Math.ceil((last.tick - first.tick) / 150) * 150)
  const cursor = ((frame.tick - first.tick) / span) * 100
  function changed(i: number) {
    const { du, io } = trace[i]
    const measurements =
      du && i > 0
        ? [
            ...(io.RobotDone && !trace[i - 1].io.RobotDone
              ? ['终拧 ' + du.torques.map((t) => (t / 10).toFixed(1)).join(' / ') + ' N·m']
              : []),
            ...(io.ScanOK && !trace[i - 1].io.ScanOK ? ['压降 ' + du.decayPa + ' Pa'] : []),
            ...(du.fault && du.fault !== trace[i - 1].du?.fault ? ['故障码 ' + du.fault] : []),
          ]
        : []
    return i > 0
      ? [
          ...measurements,
          ...signals
            .filter((k) => trace[i].io[k] !== trace[i - 1].io[k])
            .map((k) => labels[k] + ' → ' + Number(trace[i].io[k])),
          ...inputs
            .filter((k) => trace[i].forced?.[k] !== trace[i - 1].forced?.[k])
            .map(
              (k) =>
                labels[k] +
                (trace[i].forced?.[k] === undefined
                  ? ' 解除强制'
                  : ' 强制 ' + Number(trace[i].forced?.[k])),
            ),
        ]
      : []
  }
  function position(clientX: number) {
    const r = plot.current!.getBoundingClientRect()
    seek(
      Math.min(
        last.tick,
        Math.max(first.tick, first.tick + Math.round(((clientX - r.left) / r.width) * span)),
      ),
    )
  }
  const csv = () =>
    saveFile(
      frame.du ? 'DU-trace.csv' : 'ST-trace.csv',
      [
        'ms,step,cycles,' +
          [
            ...signals.map((k) => channelName(k, !!frame.du)),
            ...inputs.map((k) => 'forced_' + channelName(k, !!frame.du)),
            ...(frame.du
              ? ['Serial', 'Torque1', 'Torque2', 'Torque3', 'Torque4', 'DecayPa', 'LimitPa', 'FaultCode']
              : []),
          ].join(','),
        ...trace.map((f) =>
          [
            f.tick * 20,
            f.step,
            f.cycles,
            ...signals.map((k) => +f.io[k]),
            ...inputs.map((k) => (f.forced?.[k] === undefined ? '' : Number(f.forced[k]))),
            ...(f.du ? [f.du.serial, ...f.du.torques, f.du.decayPa, f.du.limitPa, f.du.fault] : []),
          ].join(','),
        ),
      ].join('\n'),
    )
  return (
    <div className={'trace ' + (closed ? 'collapsed' : '')}>
      <div className="trace-bar">
        <button
          className={!events ? 'selected' : ''}
          onClick={() => {
            setEvents(false)
            setClosed(false)
          }}
        >
          <ChartNoAxesCombined />
          信号波形
        </button>
        <button
          className={events ? 'selected' : ''}
          onClick={() => {
            setEvents(true)
            setClosed(false)
          }}
        >
          <Rows3 />
          事件记录
        </button>
        <div className="grow" />
        {frame !== last && (
          <button className="link" onClick={() => seek()}>
            <CornerDownLeft />
            回到最新
          </button>
        )}
        <span className="muted sampling">采样周期 20 ms</span>
        {!events && (
          <button title="选择波形信号" onClick={() => setChoose(!choose)}>
            <SlidersHorizontal />
          </button>
        )}
        <button title="导出 CSV" onClick={csv}>
          <Download />
        </button>
        <button title={closed ? '展开波形' : '收起波形'} onClick={() => setClosed(!closed)}>
          {closed ? <ChevronUp /> : <ChevronDown />}
        </button>
        {choose && (
          <div className="picker pop">
            <b>选择波形 · 最多 6 路</b>
            {signals.map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={watched.includes(k)}
                  disabled={watched.includes(k) ? watched.length === 1 : watched.length >= 6}
                  onChange={() =>
                    setWatched(watched.includes(k) ? watched.filter((v) => v !== k) : [...watched, k])
                  }
                />
                {labels[k]}
              </label>
            ))}
            <button className="primary" onClick={() => setChoose(false)}>
              完成
            </button>
          </div>
        )}
      </div>
      {!closed &&
        (events ? (
          <div className="events">
            {trace
              .map((f, i) => ({ f, delta: changed(i) }))
              .filter(({ delta, f }) => delta.length || f === first)
              .reverse()
              .map(({ f, delta }) => (
                <button key={f.tick} onClick={() => seek(f.tick)}>
                  <code>{clock(f.tick)}</code>
                  <b>
                    {f.du ? 'DU-' + f.du.serial + ' · ' : ''}
                    {stepNames[f.step]}
                  </b>
                  {delta.length ? delta.join('　') : '记录起点'}
                </button>
              ))}
          </div>
        ) : (
          <div className="wave">
            <div className="names">
              {watched.map((k, i) => (
                <div key={k}>
                  <i style={{ background: activityColor[i] }} />
                  {labels[k]}
                  <code>{+frame.io[k]}</code>
                </div>
              ))}
            </div>
            <div
              ref={plot}
              className="plot"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                position(e.clientX)
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) position(e.clientX)
              }}
            >
              {Array.from({ length: 7 }, (_, i) => (
                <div
                  key={i}
                  className="gridmark"
                  style={{
                    left: (i * 100) / 6 + '%',
                    opacity: Math.abs(cursor - (i * 100) / 6) < 6 ? 0 : 1,
                  }}
                >
                  <code>{Number(((first.tick + (span * i) / 6) * 0.02).toFixed(2))}s</code>
                </div>
              ))}
              {watched.map((k, i) => {
                let d = 'M0 ' + (first.io[k] ? 5 : 21)
                for (let j = 1; j < trace.length; j++)
                  if (trace[j].io[k] !== trace[j - 1].io[k])
                    d += ' H' + j + ' V' + (trace[j].io[k] ? 5 : 21)
                d += ' H' + (last.tick - first.tick)
                return (
                  <svg key={k} viewBox={'0 0 ' + span + ' 26'} preserveAspectRatio="none">
                    <path d={d + ' V24 H0 Z'} fill={activityColor[i]} fillOpacity=".09" />
                    <path
                      d={d}
                      fill="none"
                      stroke={activityColor[i]}
                      strokeWidth="1.75"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                )
              })}
              <div className="cursor" style={{ left: cursor + '%' }}>
                <code style={{ transform: 'translateX(-' + Math.max(10, Math.min(95, cursor)) + '%)' }}>
                  {seconds(frame.tick)}
                </code>
              </div>
            </div>
          </div>
        ))}
    </div>
  )
}
