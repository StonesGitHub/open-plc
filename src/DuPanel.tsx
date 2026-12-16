import { CircleCheck, RotateCcw, ScanSearch, Wrench } from 'lucide-react'
import type { DuFrame, Frame } from '../shared/contract.ts'
import type { DemoStage } from './PackDemo.tsx'
import { duStatus } from '../shared/du-profile.ts'
import './du.css'

export function DuGuide({
  frame,
  stage,
  playing,
  trace,
  history,
  replay,
  seek,
  previous,
  compiled,
}: {
  frame: Frame
  stage: DemoStage
  playing: boolean
  trace: Frame[]
  history: boolean
  replay: (repair: boolean) => void
  seek: (t: number) => void
  previous?: DuFrame
  compiled: boolean
}) {
  const du = frame.du!
  const rejected = du.fault === 41 && frame.io.Alarm
  const passed =
    stage === 'retest' && !playing && frame.cycles === 1 && frame.io.ExitClear && !frame.io.Alarm
  const begin = rejected ? trace.find((f) => f.du?.serial === du.serial && f.io.ScanReq) : undefined
  const message = passed
    ? '复测通过 · ' +
      (previous && previous.serial === du.serial ? previous.decayPa + ' → ' : '') +
      du.decayPa +
      ' Pa，已放行'
    : rejected
      ? '气密 NG · ' + du.decayPa + ' > ' + du.limitPa + ' Pa，禁止放行'
      : frame.io.Alarm
        ? duStatus(frame)
        : stage === 'manual'
          ? '自由调试 · ' + duStatus(frame)
          : stage === 'retest'
            ? '模拟修复后复测 · 压降上限不变'
            : frame.cycles > 0 && !frame.io.ExitClear
              ? '首件已放行 · 本件模拟密封异常'
              : '四轴拧紧 → 气密检测 → 合格放行'
  return (
    <section
      aria-label="DU 调试演示"
      className={'demo-guide du-guide ' + (rejected ? 'loss' : passed ? 'passed' : '')}
    >
      {compiled && (
        <span className="demo-build" title="本地 SCL 解析与信号检查，未调用博途编译器">
          <CircleCheck size={15} />
          模拟编译通过
        </span>
      )}
      <div className="demo-copy">
        <b>
          {history ? '回看 · ' : ''}DU-{du.serial}
        </b>
        <span>{message}</span>
      </div>
      {!history && rejected && begin && (
        <button onClick={() => seek(begin.tick)}>
          <ScanSearch />
          定位检测
        </button>
      )}
      {!history &&
        compiled &&
        stage !== 'manual' &&
        (rejected ? (
          <button className="primary" onClick={() => replay(true)}>
            <Wrench />
            模拟修复并复测
          </button>
        ) : (
          <button onClick={() => replay(false)}>
            <RotateCcw />
            重新演示
          </button>
        ))}
    </section>
  )
}

export function DuMeters({ frame, trace, testMs }: { frame: Frame; trace: Frame[]; testMs: number }) {
  const du = frame.du!
  const points = trace.filter(
    (f) => f.tick <= frame.tick && f.du?.serial === du.serial && (f.io.ScanReq || f.io.ScanOK),
  )
  const full = Math.max(60, du.limitPa * 1.35, ...points.map((f) => f.du!.decayPa))
  const y = (v: number) => 44 - (40 * v) / full
  const line = points
    .map(
      (f, i) =>
        (i ? 'L' : 'M') +
        Math.min(300, (300 * (f.tick - points[0].tick) * 20) / Math.max(testMs, 20)) +
        ' ' +
        y(f.du!.decayPa),
    )
    .join(' ')
  const verdict =
    du.fault === 41
      ? 'NG'
      : (frame.step === 50 || (frame.cycles > 0 && frame.io.ExitClear)) && !frame.io.Alarm
        ? 'OK'
        : ''
  const status =
    verdict ||
    (frame.io.Alarm
      ? '中止'
      : frame.io.ScanReq
        ? frame.elapsed < testMs / 2
          ? '充气稳压'
          : '压降测量'
        : '待检测')
  return (
    <section className={'du-meters ' + (verdict === 'NG' ? 'ng' : '')} aria-label="电驱检测数据">
      <div className="du-data">
        <b>DU-{du.serial}</b>
        <small>合成数据 · 已放行 {frame.cycles} 件</small>
      </div>
      <div className="du-data">
        <span>四轴终拧扭矩</span>
        <small>9.0–11.0 N·m</small>
      </div>
      <div className="du-torque">
        {du.torques.map((t, i) => (
          <div key={i} className={t === 0 ? '' : t < 90 || t > 110 ? 'ng' : 'ok'}>
            <small>{i + 1} 轴</small>
            <b>{t ? (t / 10).toFixed(1) : '—'}</b>
          </div>
        ))}
      </div>
      <div className="du-data">
        <span>
          气密压降 <b className="du-val">{points.length || verdict ? du.decayPa : '—'} Pa</b>
        </span>
        <b className={'du-verdict ' + (verdict === 'OK' ? 'ok' : '')}>{status}</b>
      </div>
      <svg role="img" aria-label="压降趋势" viewBox="0 0 300 48" preserveAspectRatio="none">
        <path d="M0 44H300M150 4V44" stroke="#d2dfeb" fill="none" />
        <path d={'M0 ' + y(du.limitPa) + 'H300'} stroke="#d08b32" strokeDasharray="4 3" />
        {line && (
          <path
            d={line}
            fill="none"
            stroke={verdict === 'NG' ? '#d54432' : '#0a91a3'}
            strokeWidth="2.6"
            strokeLinejoin="round"
          />
        )}
      </svg>
      <div className="du-data du-label">
        <span>稳压</span>
        <span>测量</span>
        <span>上限 {du.limitPa} Pa</span>
      </div>
    </section>
  )
}
