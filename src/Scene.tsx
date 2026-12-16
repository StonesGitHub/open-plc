import { useRef, useEffect, useState } from 'react'
import { Focus, Plus, Minus, Tags, Box, Maximize, Minimize, TriangleAlert, Rotate3D } from 'lucide-react'
import type { Frame, Input } from '../shared/contract.ts'
import { duLabels, duStatus } from '../shared/du-profile.ts'
import { stepNames, expected } from '../shared/engine.ts'
import { labels, type Station } from '../shared/workspace.ts'
import type { cell } from './cell.ts'
export function Scene({
  onReady,
  frame,
  station,
  select,
  history,
}: {
  onReady?: () => void
  frame: Frame
  station: Station
  select: (i: Input) => void
  history: boolean
}) {
  const host = useRef<HTMLDivElement>(null),
    view = useRef<ReturnType<typeof cell>>(undefined)
  const [tags, setTags] = useState(true),
    [failed, setFailed] = useState(false),
    [large, setLarge] = useState(false)
  const latest = useRef({ frame, station, select })
  latest.current = { frame, station, select }
  const du = !!frame.du
  useEffect(() => {
    let closed = false
    import('./cell.ts')
      .then(({ cell }) => {
        if (closed) return
        view.current = cell(host.current!, (k) => latest.current.select(k), du)
        view.current.update(latest.current.frame, latest.current.station.settings)
      })
      .catch((e) => {
        console.error(e)
        setFailed(true)
      })
      .finally(() => {
        if (!closed) onReady?.()
      })
    return () => {
      closed = true
      view.current?.dispose()
      view.current = undefined
    }
  }, [du])
  useEffect(() => view.current?.update(frame, station.settings), [frame, station.settings])
  const waiting = expected[frame.step]
  return (
    <div className={'scene ' + (large ? 'large' : '')}>
      <div ref={host} className={'world ' + (tags ? '' : 'hide-tags')}>
        {(['PartPresent', 'Clamped', 'RobotDone', 'ScanOK'] as const).map((input, i) => (
          <button
            key={input}
            onClick={() => select(input)}
            data-anchor={input}
            className={'tag t' + i + (waiting === input ? ' lit' : '')}
          >
            <i />
            {station.names[input]}
          </button>
        ))}
      </div>
      {failed && (
        <div className="fallback">
          <Box size={36} />
          <p>3D 视图需要 WebGL 2，可继续调试信号。</p>
          <div>
            {Object.entries(station.names).map(([key, name]) => (
              <button
                key={key}
                className={waiting === key ? 'primary' : ''}
                onClick={() => select(key as Input)}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="scene-caption">
        <span className="cap-title">{station.name}</span>
        <span className="soft">
          <Box size={14} /> {history ? '历史回放' : '离线仿真'}
        </span>
      </div>
      <div className="view-tools">
        <button title="设备标签" className={tags ? 'active' : ''} onClick={() => setTags(!tags)}>
          <Tags />
        </button>
        <button title="复位视角" onClick={() => view.current?.zoom(0)}>
          <Focus />
        </button>
        <button title={large ? '还原视图' : '放大视图'} onClick={() => setLarge(!large)}>
          {large ? <Minimize /> : <Maximize />}
        </button>
      </div>
      <div className="zoom-tools">
        <button title="放大" onClick={() => view.current?.zoom(1.2)}>
          <Plus />
        </button>
        <button title="缩小" onClick={() => view.current?.zoom(0.83)}>
          <Minus />
        </button>
      </div>
      <div className="axis">
        <svg width="58" height="50" viewBox="0 0 58 50" fill="none" strokeWidth="1.7">
          <path d="M24 30V10" stroke="#2a72db" />
          <path d="M24 30L46 22" stroke="#e45a50" />
          <path d="M24 30L10 40" stroke="#0c9e7b" />
          <text x="21" y="9" fill="#2568d5">
            Y
          </text>
          <text x="48" y="24" fill="#d9554c">
            X
          </text>
          <text x="3" y="46" fill="#069879">
            Z
          </text>
          <circle cx="24" cy="30" r="3" fill="#617189" />
        </svg>
      </div>
      <div className={'phase ' + (frame.io.Alarm ? 'alarm' : '')}>
        {frame.io.Alarm ? <TriangleAlert size={16} /> : <Rotate3D size={16} />}{' '}
        <b>{du ? duStatus(frame) : frame.io.Alarm ? '报警锁存' : (stepNames[frame.step] ?? '未运行')}</b>
        {waiting && !(du && (frame.io.Alarm || frame.io.ExitClear)) && (
          <>
            <em />
            {du && frame.io.ScanReq
              ? frame.elapsed < station.settings.delays.ScanOK / 2
                ? '充气稳压'
                : '压降测量'
              : '等待' + (du ? duLabels : labels)[waiting]}{' '}
            <code>{(frame.elapsed / 1000).toFixed(2)} s</code>
          </>
        )}
      </div>
    </div>
  )
}
