import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { Box, ImagePlus } from 'lucide-react'
import type { ProductionMedia } from '../shared/ev-media.ts'
import { measureTravel, type CapturedPart } from './capture-model.ts'
import './capture-input.css'

type Rect = Pick<CapturedPart, 'x' | 'y' | 'width' | 'height'>

export function CaptureInput({
  example,
  preview,
  onChange,
  onMeasure,
}: {
  example?: ProductionMedia
  preview: RefObject<HTMLVideoElement | null>
  onMeasure: (axis: { strokeMm: number; speedMmS: number }) => void
  onChange: (part: CapturedPart | null) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const origin = useRef<{ x: number; y: number; id: number } | null>(null)
  const [file, setFile] = useState<File>()
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [box, setBox] = useState<Rect>()
  const [width, setWidth] = useState('')
  const [depth, setDepth] = useState('')

  const [home, setHome] = useState<{ part: CapturedPart; time: number }>()
  let estimate: ReturnType<typeof measureTravel> | undefined,
    warning = ''
  if (home && box && ready) {
    try {
      estimate = measureTravel(home.part, box, time - home.time)
    } catch (e) {
      warning = (e as Error).message
    }
  }

  function clearBox() {
    origin.current = null
    setBox(undefined)
    setReady(false)
    onChange(null)
  }

  useEffect(() => {
    if (!file && !example) return
    const isVideo = example ? !!example.clip : file!.type.startsWith('video/')
    const source = isVideo ? (preview.current ?? document.createElement('video')) : new Image()
    const url = example ? '/demo/ev/' + example.file : URL.createObjectURL(file!)
    function fail() {
      setReady(false)
      setDuration(0)
      setError('无法读取素材，请尝试 JPG、PNG 或浏览器支持的 MP4、WebM。')
    }
    function draw() {
      const target = canvas.current
      if (!target) return
      if (source instanceof HTMLVideoElement) {
        if (!source.paused || source.seeking || source.readyState < 2) return
        setTime(source.currentTime)
      }
      const [w, h] =
        source instanceof HTMLVideoElement
          ? [source.videoWidth, source.videoHeight]
          : [source.naturalWidth, source.naturalHeight]
      if (!w || !h) return fail()
      const scale = Math.min(1, 1600 / Math.max(w, h))
      target.width = Math.max(1, Math.round(w * scale))
      target.height = Math.max(1, Math.round(h * scale))
      const ctx = target.getContext('2d')
      if (!ctx) return fail()
      try {
        ctx.drawImage(source, 0, 0, target.width, target.height)
        setReady(true)
      } catch {
        fail()
      }
    }
    if (source instanceof HTMLVideoElement) {
      video.current = source
      source.muted = true
      source.playsInline = true
      source.preload = 'auto'
      source.onloadeddata = () => {
        if (!Number.isFinite(source.duration) || source.duration <= 0) return fail()
        setDuration(source.duration)
        draw()
      }
      source.onseeked = draw
      source.onseeking = clearBox
      source.onplay = clearBox
      source.onpause = draw
      source.ontimeupdate = () => setTime(source.currentTime)
    } else source.onload = draw
    source.onerror = fail
    source.src = url
    return () => {
      source.onload = source.onerror = source.onloadeddata = source.onseeked = null
      if (source instanceof HTMLVideoElement) {
        source.onseeking = source.onplay = source.onpause = source.ontimeupdate = null
        source.pause()
      }
      source.removeAttribute('src')
      if (source instanceof HTMLVideoElement) source.load()
      video.current = null
      if (file) URL.revokeObjectURL(url)
    }
  }, [file, example, preview])

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const target = event.currentTarget
    const rect = target.getBoundingClientRect()
    return {
      x: Math.max(
        0,
        Math.min(target.width, Math.round(((event.clientX - rect.left) * target.width) / rect.width)),
      ),
      y: Math.max(
        0,
        Math.min(target.height, Math.round(((event.clientY - rect.top) * target.height) / rect.height)),
      ),
    }
  }
  function drag(event: PointerEvent<HTMLCanvasElement>) {
    const start = origin.current
    if (!start || start.id !== event.pointerId) return
    const end = point(event)
    setBox({
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    })
  }
  const image = canvas.current
  const validBox = box && box.width >= 2 && box.height >= 2
  const validSize = [Number(width), Number(depth)].every(
    (value) => Number.isFinite(value) && value > 0 && value <= 100000,
  )
  return (
    <section className="capture-input">
      {!example && (
        <div className="ci-pick">
          <button type="button" onClick={() => picker.current?.click()}>
            <ImagePlus />
            {file ? '更换素材' : '选择照片或视频'}
          </button>
          <span title={file?.name}>{file?.name ?? '仅在本地处理'}</span>
          <input
            hidden
            ref={picker}
            type="file"
            aria-label="选择照片或视频"
            accept="image/*,video/*"
            onChange={(e) => {
              const next = e.target.files?.[0]
              e.target.value = ''
              if (!next) return
              clearBox()
              setError('')
              setTime(0)
              setDuration(0)
              setHome(undefined)
              setFile(next)
              setWidth('')
              setDepth('')
            }}
          />
        </div>
      )}
      <div className="ci-hint">
        {example ? (
          <a href={example.source} target="_blank" rel="noreferrer">
            © {example.credit} · 查看来源 ↗
          </a>
        ) : (
          '选取夹具回零时的正视画面，确保夹紧方向朝右 →'
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      {(file || example) && !ready && !error && !duration && <div role="status">正在读取画面…</div>}
      {duration > 0 && (
        <label className="ci-time">
          选帧
          <input
            type="range"
            aria-label="视频选帧"
            min={0}
            max={duration}
            step="0.01"
            value={time}
            onChange={(e) => {
              if (!video.current) return
              video.current.pause()
              clearBox()
              setTime(e.target.valueAsNumber)
              video.current.currentTime = e.target.valueAsNumber
            }}
          />
          <code>{time.toFixed(2)} s</code>
        </label>
      )}
      <div className="ci-frame" hidden={!ready && !duration} style={{ opacity: ready ? 1 : 0.5 }}>
        <canvas
          ref={canvas}
          aria-label="框选运动件"
          onPointerDown={(e) => {
            if (!ready || e.button !== 0 || !e.isPrimary) return
            e.currentTarget.setPointerCapture(e.pointerId)
            origin.current = { ...point(e), id: e.pointerId }
            onChange(null)
            setBox(undefined)
          }}
          onPointerMove={drag}
          onPointerUp={(e) => {
            drag(e)
            if (origin.current?.id === e.pointerId) origin.current = null
          }}
          onPointerCancel={() => {
            origin.current = null
            setBox(undefined)
          }}
        />
        {image && box && (
          <div
            className="ci-box"
            style={{
              left: (box.x / image.width) * 100 + '%',
              top: (box.y / image.height) * 100 + '%',
              width: (box.width / image.width) * 100 + '%',
              height: (box.height / image.height) * 100 + '%',
            }}
          />
        )}
      </div>
      {ready && (
        <div className="ci-hint">
          {validBox
            ? '已框选 ' + box.width + ' × ' + box.height + ' px，可重新拖选'
            : '在画面上拖动框选运动件，尽量贴合边缘。'}
        </div>
      )}
      <div className="ci-size">
        <label>
          框宽（mm）
          <input
            type="number"
            aria-label="框宽（mm）"
            placeholder="实测宽度"
            min={0}
            step="any"
            value={width}
            onChange={(e) => {
              setHome(undefined)
              setWidth(e.target.value)
              onChange(null)
            }}
          />
        </label>
        <label>
          厚度（mm）
          <input
            type="number"
            aria-label="厚度（mm）"
            placeholder="沿视线方向"
            min={0}
            step="any"
            value={depth}
            onChange={(e) => {
              setHome(undefined)
              setDepth(e.target.value)
              onChange(null)
            }}
          />
        </label>
      </div>
      {width && depth && !validSize && <div role="alert">请填写大于 0 且不超过 100000 mm 的尺寸。</div>}
      {duration > 0 && example && (
        <div className="ci-hint">公开片段仅供选帧。两帧测速请用固定机位的本地视频。</div>
      )}
      {duration > 0 &&
        !example &&
        (home ? (
          <>
            <div className="ci-hint">
              起点 {home.time.toFixed(2)} s ·
              移动时间条至刚到位时，重新框选同一运动件。修改尺寸会取消测量。
            </div>
            <button onClick={() => setHome(undefined)}>取消两帧测量</button>
            {warning && time !== home.time && <div role="alert">{warning}</div>}
            {estimate && (
              <div className="ci-hint">
                估算行程 {estimate.strokeMm} mm，平均速度 {estimate.speedMmS} mm/s。请另填开关到位位置。
              </div>
            )}
            <button
              className="primary"
              disabled={!estimate || !validBox}
              onClick={() => {
                if (!estimate) return
                onMeasure(estimate)
                onChange(home.part)
              }}
            >
              应用估算并生成起点模型
            </button>
          </>
        ) : (
          <button
            disabled={!ready || !validSize || !validBox}
            onClick={() => {
              if (!image || !validBox) return
              const snapshot = document.createElement('canvas')
              snapshot.width = image.width
              snapshot.height = image.height
              snapshot.getContext('2d')!.drawImage(image, 0, 0)
              setHome({
                time,
                part: { image: snapshot, ...box, widthMm: Number(width), depthMm: Number(depth) },
              })
              onChange(null)
            }}
          >
            标记起点，测量行程和速度
          </button>
        ))}
      {!home && (
        <button
          type="button"
          className="primary"
          disabled={!ready || !validBox || !validSize}
          onClick={() => {
            if (!image || !validBox || !ready || !validSize) return
            onChange({ image, ...box, widthMm: Number(width), depthMm: Number(depth) })
          }}
        >
          <Box />
          生成 3D 模型
        </button>
      )}
    </section>
  )
}
