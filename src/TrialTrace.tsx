import { useMemo } from 'react'
import { ChevronLeft, ChevronRight, Pause, Play, ScanSearch } from 'lucide-react'
import type { PlantFrame, PlantPlan, PlantScenario } from '../shared/plant.ts'
import type { Finding, Violation } from '../shared/verification.ts'
import { clock } from './lib.ts'

export function TrialConfig({
  plan,
  scenarios,
  edit,
}: {
  plan: PlantPlan
  scenarios: PlantScenario[]
  edit: (p: PlantPlan) => void
}) {
  const f = plan.fault
  const current = scenarios.findIndex((s) => JSON.stringify(s.fault) === JSON.stringify(f))
  return (
    <div className="ev-config">
      <label>
        故障场景
        <select
          aria-label="故障场景"
          value={current}
          onChange={(e) => edit({ ...plan, fault: scenarios[+e.target.value]?.fault })}
        >
          {current < 0 && <option value="-1">自定义故障</option>}
          {scenarios.map((s, i) => (
            <option value={i} key={i}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        扫描拍数
        <input
          aria-label="扫描拍数"
          type="number"
          min={1}
          max={6001}
          value={plan.scans || ''}
          onChange={(e) => edit({ ...plan, scans: +e.target.value })}
        />
      </label>
      {f && (
        <>
          <label>
            开始拍
            <input
              type="number"
              min={0}
              max={plan.scans - 1}
              value={f.startTick ?? ''}
              placeholder="0"
              onChange={(e) =>
                edit({
                  ...plan,
                  fault: { ...f, startTick: e.target.value ? +e.target.value : undefined },
                })
              }
            />
          </label>
          <label>
            结束拍（含）
            <input
              type="number"
              min={0}
              max={plan.scans - 1}
              value={f.endTick ?? ''}
              placeholder={String(plan.scans - 1)}
              onChange={(e) =>
                edit({ ...plan, fault: { ...f, endTick: e.target.value ? +e.target.value : undefined } })
              }
            />
          </label>
          {f.kind === 'delay' && (
            <label>
              故障延时 ms
              <input
                type="number"
                min={0}
                max={120000}
                value={f.delayMs ?? ''}
                onChange={(e) =>
                  edit({
                    ...plan,
                    fault: { ...f, delayMs: e.target.value ? +e.target.value : undefined },
                  })
                }
              />
            </label>
          )}
        </>
      )}
    </div>
  )
}

type ReplayProps = {
  frames: PlantFrame[]
  tick: number
  playing: boolean
  seek: (n: number) => void
  toggle: () => void
}
export function TrialTime({ tick, frames, seek, playing, toggle }: ReplayProps) {
  return (
    <div className="ev-time">
      <button aria-label={playing ? '暂停回放' : '播放记录'} onClick={toggle}>
        {playing ? <Pause /> : <Play />}
      </button>
      <button aria-label="前一拍" disabled={!tick} onClick={() => seek(tick - 1)}>
        <ChevronLeft />
      </button>
      <span>
        第 <b>{tick}</b> 拍
      </span>
      <button aria-label="下一拍" disabled={tick === frames.length - 1} onClick={() => seek(tick + 1)}>
        <ChevronRight />
      </button>
      <input
        aria-label="闭环回放位置"
        type="range"
        min={0}
        max={frames.length - 1}
        step={1}
        value={tick}
        onChange={(e) => seek(+e.target.value)}
      />
      <code>
        {clock(tick)} / {clock(frames.length - 1)}
      </code>
    </div>
  )
}

function wave(frames: PlantFrame[], key: string) {
  const y = (f: PlantFrame) => (f.values[key] ? 5 : 21)
  let d = 'M0 ' + y(frames[0])
  for (let i = 1; i < frames.length; i++)
    if (y(frames[i]) !== y(frames[i - 1])) d += 'H' + i + 'V' + y(frames[i])
  return d + 'H' + frames.length
}
export function TrialTrace({
  frames,
  tick,
  plan,
  seek,
  reason,
  violation,
  onReplay,
}: {
  frames: PlantFrame[]
  tick: number
  plan: PlantPlan
  seek: (t: number) => void
  reason: Finding
  violation?: Violation
  onReplay: () => void
}) {
  const frame = frames[tick]
  const series = useMemo(
    () => plan.devices.map((d) => [wave(frames, d.command), wave(frames, d.feedback)]),
    [plan.devices, frames],
  )
  return (
    <>
      <div className={'ev-insight' + (violation || reason.signal ? ' ev-caution' : '')}>
        <div>
          <strong>{reason.title}</strong>　{reason.detail}
        </div>
        <button onClick={() => seek(reason.tick)}>定位第 {reason.tick} 拍</button>
        <button onClick={onReplay}>
          <ScanSearch />
          在图中回放
        </button>
      </div>
      <div className="ev-key">
        <span>命令</span>
        <span>反馈</span>
        <small>点击波形定位 · 物理状态由设备模型计算</small>
      </div>
      <div className="ev-scroll">
        <div className="ev-channels">
          {plan.devices.map((d, index) => {
            const fault = frame.values[d.feedback] !== frame.physical[d.id]
            return (
              <div key={d.id} className={'ev-channel' + (fault ? ' mismatch' : '')}>
                <div>
                  <strong>{d.name}</strong>
                  <small>{d.delayMs} ms</small>
                </div>
                <div>
                  {[d.command, d.feedback].map((k) => (
                    <code key={k}>
                      {k} <b>{Number(frame.values[k])}</b>
                    </code>
                  ))}
                </div>
                <div
                  className="ev-wave"
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect()
                    seek(
                      Math.min(
                        frames.length - 1,
                        Math.max(0, Math.floor(((e.clientX - rect.left) * frames.length) / rect.width)),
                      ),
                    )
                  }}
                >
                  {series[index].map((path, j) => (
                    <svg key={j} viewBox={'0 0 ' + frames.length + ' 26'} preserveAspectRatio="none">
                      <path fill="none" vectorEffect="non-scaling-stroke" d={path} />
                    </svg>
                  ))}
                  <i style={{ left: (100 * tick) / frames.length + '%' }} />
                </div>
                <div>
                  <strong>
                    {fault
                      ? '反馈不符'
                      : frame.physical[d.id]
                        ? '物理到位'
                        : frame.progress[d.id] > 0
                          ? '动作中'
                          : '待命'}
                  </strong>
                  <progress max="1" value={frame.progress[d.id]} />
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <details>
        <summary>全部变量 · 第 {tick} 拍</summary>
        <div className="ev-values">
          {Object.entries(frame.values).map(([key, value]) => (
            <code key={key}>
              {key} = {String(value)}
            </code>
          ))}
        </div>
      </details>
    </>
  )
}
