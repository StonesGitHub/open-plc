import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Play, Pause, StepForward, RotateCcw } from 'lucide-react'
import { validateAxis, type AxisConfig } from '../shared/axis.ts'
import type { Frame } from '../shared/contract.ts'
import { createSimulation, stepNames } from '../shared/engine.ts'
import { periodMs } from '../shared/iec.ts'
import { duSteps } from '../shared/du-profile.ts'
import { audiPhoto, duPhoto } from '../shared/du-case.ts'
import { evMedia, type ProductionMedia } from '../shared/ev-media.ts'
import type { Station } from '../shared/workspace.ts'
import { CaptureInput } from './CaptureInput.tsx'
import { DuCase } from './DuCase.tsx'
import { type CapturedPart, exampleClamp } from './capture-model.ts'
import './capture.css'

const View = lazy(() => import('./CaptureView.tsx').then((m) => ({ default: m.CaptureView })))
const dimensions = [
  ['strokeMm', '行程 mm'],
  ['speedMmS', '速度 mm/s'],
  ['thresholdMm', '到位 mm'],
] as const

export function CaptureLab({ station, onClose }: { station: Station; onClose: () => void }) {
  const du = !!station.settings.du
  const cases = du ? [duPhoto, audiPhoto] : []
  const [choice, choose] = useState(() => {
    const query = new URLSearchParams(location.search)
    const requested = query.get('media')
    if (requested && evMedia.some((m) => m.file === requested)) return requested
    if (!du) return ''
    return query.get('demo') === 'ev' ? audiPhoto.image : duPhoto.image
  })
  const photo = cases.find((p) => p.image === choice)
  const example = evMedia.find((m) => m.file === choice)
  return (
    <div className="cap-lab">
      <div className="cap-top">
        <button onClick={onClose}>
          <ArrowLeft />
          返回调试
        </button>
        <strong>{photo ? 'DU 影像案例' : '影像建模'}</strong>
        <select aria-label="工位影像" value={choice} onChange={(e) => choose(e.target.value)}>
          {du && (
            <optgroup label="已标注 · 可直接生成工件">
              {cases.map((p) => (
                <option key={p.image} value={p.image}>
                  {p.title}
                </option>
              ))}
            </optgroup>
          )}
          <option value="">本地照片、视频或合成示例</option>
          {['生产视频', '生产照片'].map((group, index) => (
            <optgroup key={group} label={group}>
              {evMedia
                .filter((m) => !!m.clip === (index === 0) && !cases.some((p) => p.image === m.file))
                .map((m) => (
                  <option key={m.file} value={m.file}>
                    {m.title}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <span>{photo ? 'OP40 夹紧、拧紧与气密检测' : station.name}</span>
        <small>独立仿真 · 切换素材或退出后清除</small>
      </div>
      {photo ? (
        <DuCase key={choice} station={station} photo={photo} />
      ) : (
        <AxisLab key={choice} station={station} example={example} />
      )}
    </div>
  )
}

function AxisLab({ station, example }: { station: Station; example?: ProductionMedia }) {
  const preview = useRef<HTMLVideoElement>(null)
  const [sample] = useState(exampleClamp)
  const [part, setPart] = useState<CapturedPart | null>(example ? null : sample)
  const defaults =
    station.settings.du && example
      ? duPhoto.axis
      : {
          strokeMm: 80,
          speedMmS: 100,
          thresholdMm: 79,
          jammed: false,
        }
  const [config, setConfig] = useState<AxisConfig>(defaults)
  const [lost, setLost] = useState(false)
  const [generation, setGeneration] = useState(0)
  const [inputKey, setInputKey] = useState(0)
  function changePart(next: CapturedPart | null) {
    setPart(next)
    setGeneration((n) => n + 1)
  }
  let error = ''
  try {
    if (!config.thresholdMm) throw Error('请在「到位 mm」填写实际传感器触发位置')
    validateAxis(config)
    if (dimensions.some(([k]) => config[k] > 100000)) throw Error('参数不能超过 100000')
  } catch (e) {
    error = (e as Error).message
  }
  return (
    <div className="cap-grid">
      <div className="cap-form">
        <div className="cap-line">
          <strong>01　标定运动件</strong>
          <button
            onClick={() => {
              setInputKey((k) => k + 1)
              setConfig(defaults)
              setLost(false)
              changePart(example ? null : sample)
            }}
          >
            {example ? '重新标定' : '使用示例'}
          </button>
        </div>
        <CaptureInput
          key={inputKey}
          example={example}
          preview={preview}
          onChange={changePart}
          onMeasure={(m) => setConfig({ ...config, ...m, thresholdMm: 0 })}
        />
        <hr />
        <strong>02　配置夹紧轴</strong>
        <div className="cap-fields">
          {dimensions.map(([k, label]) => (
            <label key={k}>
              {label}
              <input
                type="number"
                min="0"
                max="100000"
                step="any"
                value={config[k] || ''}
                onChange={(e) => setConfig({ ...config, [k]: Number(e.target.value) })}
              />
            </label>
          ))}
        </div>
        <small>示例参数需按实测修改。得电向右，失电等速退回。更改参数将复位。</small>
        <hr />
        <strong>03　验证 PLC 反馈</strong>
        <div className="cap-line">
          <label>
            <input
              type="checkbox"
              checked={config.jammed}
              onChange={(e) => setConfig({ ...config, jammed: e.target.checked })}
            />
            夹具卡死
          </label>
          <label>
            <input type="checkbox" checked={lost} onChange={(e) => setLost(e.target.checked)} />
            丢失 Clamped
          </label>
        </div>
        <small>运行当前程序，位置开关替代夹紧延时。保留工位原有故障设置，仅验证信号与时序。</small>
      </div>
      {example && (
        <div className="cap-stage cap-preview" hidden={!!part}>
          <div className="cap-line">
            <strong>{example.title}</strong>
            {example.clip ? (
              <span>
                原片 {example.clip[0].toFixed(2)} – {example.clip[1].toFixed(2)} s · 无声节选
              </span>
            ) : (
              <a href={'/demo/ev/' + example.file} target="_blank" rel="noreferrer">
                查看原图 ↗
              </a>
            )}
          </div>
          {example.clip ? (
            <video ref={preview} aria-label={example.title} controls muted playsInline />
          ) : (
            <img alt={example.title} src={'/demo/ev/' + example.file} />
          )}
          <p>
            {example.note}
            {!station.settings.du && example.file === audiPhoto.image && (
              <a href="/?demo=ev" target="_blank" rel="noreferrer">
                {' '}
                打开已标注的 DU 案例 ↗
              </a>
            )}
          </p>
          <small>
            {example.clip && '暂停视频或拖动选帧条后，'}在左侧框选部件。可用 80 × 30 mm
            练习单轴平移。尺寸与动作均为教学假设。
          </small>
        </div>
      )}
      {example && !part ? null : error || !part ? (
        <div className="cap-empty" role="status">
          {error || '框选运动件并填写尺寸，生成三维简模后开始调试。'}
        </div>
      ) : (
        <Experiment
          key={JSON.stringify([generation, config, lost, station.source, station.settings])}
          station={station}
          config={config}
          lost={lost}
          part={part}
          sample={part === sample}
          reset={() => setGeneration((n) => n + 1)}
        />
      )}
    </div>
  )
}

function Experiment({
  station,
  config,
  lost,
  part,
  sample,
  reset,
}: {
  station: Station
  config: AxisConfig
  lost: boolean
  part: CapturedPart
  sample: boolean
  reset: () => void
}) {
  const [run] = useState(() => {
    const sim = createSimulation(station.source, station.settings, config)
    return { sim, frames: [sim.frame] }
  })
  const [playing, setPlaying] = useState(false)
  const [cursor, setCursor] = useState(0)
  const [error, setError] = useState('')
  const frame = run.frames[cursor],
    last = run.sim.frame
  const position = frame.positionMm!
  const reached = position >= config.thresholdMm
  function finished(f: Frame) {
    return f.io.Alarm || f.cycles > 0 || f.tick * periodMs >= 60000
  }
  const stop = !!error || finished(last)
  function advanceTo(tick: number) {
    try {
      // A delayed render can skip pictures, never PLC scans or the first alarm.
      while (run.sim.frame.tick < tick && !finished(run.sim.frame)) {
        run.frames.push(run.sim.advance(lost ? { Clamped: false } : {}))
      }
      if (finished(run.sim.frame)) setPlaying(false)
    } catch (e) {
      setError(String(e))
      setPlaying(false)
    }
    setCursor(run.sim.frame.tick)
  }
  useEffect(() => {
    if (!playing) return
    const start = performance.now()
    const initial = run.sim.frame.tick
    const id = setInterval(() => {
      const due = initial + Math.floor((performance.now() - start) / periodMs)
      advanceTo(Math.min(due, run.sim.frame.tick + 20))
    }, periodMs)
    return () => clearInterval(id)
  }, [playing])
  return (
    <div className="cap-stage">
      <div className="cap-line">
        <strong>
          {sample ? '合成示例' : '影像简模'} · {part.widthMm} ×{' '}
          {((part.height * part.widthMm) / part.width).toFixed(1)} × {part.depthMm} mm
        </strong>
        <span>
          {(frame.du ? duSteps : stepNames)[frame.step] ?? '步 ' + frame.step} · {frame.tick} 拍
        </span>
      </div>
      <div className="cap-view scene">
        <Suspense fallback="加载三维视图…">
          <View part={part} positionMm={position} config={config} />
        </Suspense>
      </div>
      <div className="cap-signals">
        {(
          [
            ['输出 Clamp', frame.io.Clamp],
            ['位置 mm', position.toFixed(2)],
            ['几何到位', reached],
            ['输入 Clamped', frame.io.Clamped],
            [frame.du ? '输出 TightenReq' : '输出 RobotReq', frame.io.RobotReq],
          ] as const
        ).map(([name, value]) => (
          <div key={name}>
            {name}
            <b data-on={!!value}>{typeof value === 'string' ? value : value ? 'ON' : 'OFF'}</b>
          </div>
        ))}
      </div>
      <div className="cap-line">
        <span>{((frame.tick * periodMs) / 1000).toFixed(2)} s</span>
        <input
          aria-label="回看扫描拍"
          type="range"
          min={0}
          max={last.tick}
          value={cursor}
          disabled={playing}
          onChange={(e) => setCursor(+e.target.value)}
        />
        <span>{((last.tick * periodMs) / 1000).toFixed(2)} s</span>
      </div>
      <div className="cap-line">
        {cursor !== last.tick ? (
          <button onClick={() => setCursor(last.tick)}>回到最新</button>
        ) : (
          <>
            <button className="primary" disabled={stop} onClick={() => setPlaying(!playing)}>
              {playing ? <Pause /> : <Play />}
              {playing ? '暂停' : '运行一轮'}
            </button>
            <button disabled={playing || stop} onClick={() => advanceTo(last.tick + 1)}>
              <StepForward />
              单步
            </button>
          </>
        )}
        <button onClick={reset}>
          <RotateCcw />
          复位
        </button>
        <span className={frame.io.Alarm || error ? 'cap-error' : ''}>
          {error ||
            (cursor !== last.tick
              ? '历史回看'
              : frame.io.Alarm
                ? 'PLC 报警'
                : frame.cycles > 0
                  ? '本轮完成'
                  : stop
                    ? '已达 60 s'
                    : playing
                      ? '运行中'
                      : '已暂停')}
        </span>
      </div>
    </div>
  )
}
