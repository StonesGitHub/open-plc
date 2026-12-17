import { lazy, Suspense, useState, useEffect, useMemo } from 'react'
import { caseTrace, firstClampTick, scenarios, type CaseName, type DuPhoto } from '../shared/du-case.ts'
import { periodMs } from '../shared/iec.ts'
import { duSteps, duFaults } from '../shared/du-profile.ts'
import type { Station } from '../shared/workspace.ts'
import './capture.css'
const Model = lazy(() => import('./DuPhotoView.tsx'))
export function DuCase({ station, photo }: { station: Station; photo: DuPhoto }) {
  const base = '/demo/' + photo.folder + '/'
  const [image, setImage] = useState<HTMLImageElement>()
  const [built, build] = useState(false)
  const [scenario, select] = useState<CaseName>('normal')
  const [tick, seek] = useState(0)
  const [playing, play] = useState(false)
  const [failed, fail] = useState(false)
  const result = useMemo(() => {
    try {
      const frames = caseTrace(station.source, station.settings, scenario, photo)
      return { frames, start: firstClampTick(frames) }
    } catch (e) {
      return { error: String(e) }
    }
  }, [station, scenario, photo])
  const last = (result.frames?.length ?? 1) - 1
  const f = result.frames?.[Math.min(last, tick)]
  const d = f?.du
  useEffect(() => {
    if (!playing) return
    const start = performance.now(),
      initial = tick
    const id = setInterval(() => {
      const t = Math.min(last, initial + Math.floor((performance.now() - start) / periodMs))
      seek(t)
      if (t >= last) {
        clearInterval(id)
        play(false)
      }
    }, 40)
    return () => clearInterval(id)
  }, [playing, last, scenario])
  function jump(t: number) {
    play(false)
    seek(t)
  }
  return (
    <div className="cap-grid">
      <div className="cap-form">
        <strong>01　核对照片与轮廓</strong>
        <div className="du-photos">
          <a href={base + photo.image} target="_blank" rel="noreferrer">
            <img
              alt={photo.title}
              src={base + photo.image}
              onLoad={(e) => {
                const img = e.currentTarget
                if (img.naturalWidth !== photo.pixels[0] || img.naturalHeight !== photo.pixels[1])
                  fail(true)
                else setImage(img)
              }}
              onError={() => fail(true)}
            />
            <svg viewBox={'0 0 ' + photo.pixels.join(' ')}>
              <polygon
                points={photo.outline.join(' ')}
                stroke="#07976f"
                fill="#07976f22"
                strokeWidth="6"
              />
            </svg>
          </a>
          <a href={base + photo.context} target="_blank" rel="noreferrer">
            <img alt={photo.contextLabel} src={base + photo.context} />
          </a>
        </div>
        <small>
          <a href={photo.article} target="_blank" rel="noreferrer">
            图片 © {photo.credit} ↗
          </a>
        </small>
        <p>绿线为人工标出的壳体轮廓。工装、被遮挡面和尺寸均为示意，照片无法确认该工序的真实布局。</p>
        <button
          className="primary"
          disabled={!image || built || !d}
          onClick={() => {
            build(true)
            jump(result.start ?? 0)
          }}
        >
          {failed ? '照片不可用或尺寸不符' : built ? '已生成三维简模' : '按轮廓生成三维简模'}
        </button>
        <hr />
        <strong>02　绑定 FB_DUSeal</strong>
        <p>
          Clamp 驱动 {photo.axis.strokeMm} mm 夹具，以 {photo.axis.speedMmS} mm/s 伸缩。到达{' '}
          {photo.axis.thresholdMm} mm 后 Clamped 置位，允许 TightenReq。
        </p>
        <small>
          壳体宽 {photo.widthMm} mm，挤出 {photo.depthMm}{' '}
          mm。全部尺寸、节拍、扭矩及压降为假设值。沿用当前 DU 程序，故障由下方场景单独指定。
        </small>
        <hr />
        <strong>03　故障与复测</strong>
        <div className="du-modes">
          {(Object.keys(scenarios) as CaseName[]).map((k) => (
            <button
              key={k}
              className={scenario === k ? 'active' : ''}
              aria-pressed={scenario === k}
              disabled={!built}
              onClick={() => {
                select(k)
                jump(0)
              }}
            >
              {scenarios[k]}
            </button>
          ))}
        </div>
        <small>
          对比卡死与断线时的最终位置。气密超限后，选同号复测并重新运行，保留工件号和程序限值。
        </small>
      </div>
      {result.error || !f || !d ? (
        <div className="cap-empty">{result.error}</div>
      ) : !built || !image ? (
        <div className="cap-stage cap-preview">
          <strong>{photo.contextLabel}</strong>
          <img src={base + photo.context} alt={photo.contextLabel} />
          <small>
            {result.start == null
              ? '当前程序未发出夹紧指令，将从第 0 拍开始。'
              : '点击「按轮廓生成三维简模」进入夹紧指令发出的第 ' + result.start + ' 拍。'}
          </small>
        </div>
      ) : (
        <div className="cap-stage">
          <div className="cap-line">
            <strong>
              DU-{d.serial}　{scenarios[scenario]}
            </strong>
            <span>
              {duSteps[f.step]} · 第 {f.tick} 拍
            </span>
          </div>
          <div className="cap-view scene">
            <Suspense fallback="加载三维工位…">
              <Model frame={f} image={image} photo={photo} />
            </Suspense>
          </div>
          <small>
            橙色为活动夹爪，绿色为已返回扭矩的轴。工件随 PartPresent 显隐。拖动旋转，滚轮缩放。
          </small>
          <div className="cap-signals">
            {Object.entries({
              Clamp: +f.io.Clamp,
              '位置 mm': f.positionMm,
              Clamped: +f.io.Clamped,
              TightenReq: +f.io.RobotReq,
              Release: +f.io.Release,
            }).map(([k, v]) => (
              <div key={k}>
                {k}
                <b data-on={!!v}>{v}</b>
              </div>
            ))}
          </div>
          <div className="cap-line">
            <span>四轴 {d.torques.map((t) => (t / 10).toFixed(1)).join(' / ')} N·m</span>
            <span>
              TestReq {+f.io.ScanReq} · TestDone {+f.io.ScanOK}　压降 {d.decayPa} / {d.limitPa} Pa
            </span>
          </div>
          <div className="cap-line">
            <span>{((f.tick * periodMs) / 1000).toFixed(2)} s</span>
            <input
              aria-label="DU 影像逐拍回看"
              type="range"
              min="0"
              max={last}
              value={f.tick}
              onChange={(e) => jump(+e.target.value)}
            />
            <span>{((last * periodMs) / 1000).toFixed(2)} s</span>
          </div>
          <div className="cap-line">
            <button
              className="primary"
              onClick={() => {
                if (f.tick === last) seek(0)
                play(!playing)
              }}
            >
              {playing ? '暂停' : '运行案例'}
            </button>
            <button disabled={f.tick === last} onClick={() => jump(f.tick + 1)}>
              单步
            </button>
            <button onClick={() => jump(last)}>查看结果</button>
            <button onClick={() => jump(0)}>复位</button>
            <strong className={f.io.Alarm ? 'cap-error' : ''}>
              {f.io.Alarm
                ? '故障 ' + d.fault + ' · ' + duFaults[d.fault]
                : f.cycles
                  ? '已放行 ' + f.cycles + ' 件'
                  : f.tick === last
                    ? '超过 60 s'
                    : playing
                      ? '运行中'
                      : '已暂停'}
            </strong>
          </div>
        </div>
      )}
    </div>
  )
}
