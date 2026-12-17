import { useEffect, useRef, useState } from 'react'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { CapturedPart } from './capture-model.ts'
import type { AxisConfig } from '../shared/axis.ts'

function createView(host: HTMLElement, renderer: T.WebGLRenderer, part: CapturedPart) {
  const { image, x, y, width, height, widthMm, depthMm } = part
  const mm = widthMm / width
  const heightMm = height * mm
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera()
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.minZoom = 0.55
  controls.maxZoom = 12
  controls.minAzimuthAngle = -1.4
  controls.maxAzimuthAngle = 1.4
  controls.minPolarAngle = 0.3
  controls.maxPolarAngle = Math.PI - 0.3
  const texture = new T.CanvasTexture(image)
  texture.colorSpace = T.SRGBColorSpace
  const photo = new T.MeshBasicMaterial({ map: texture })
  const slider = new T.Group()
  scene.add(slider)

  // World units are mm. Origin is the moving part's centre at home, on the photo plane.
  const originX = x + width / 2
  const originY = y + height / 2
  function patch(parent: T.Object3D, left: number, top: number, w: number, h: number, z = 0) {
    if (w <= 0 || h <= 0) return
    const geometry = new T.PlaneGeometry(w * mm, h * mm)
    const uv = geometry.getAttribute('uv')
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (left + uv.getX(i) * w) / image.width, 1 - (top + (1 - uv.getY(i)) * h) / image.height)
    }
    const mesh = new T.Mesh(geometry, photo)
    mesh.position.set((left + w / 2 - originX) * mm, (originY - top - h / 2) * mm, z)
    parent.add(mesh)
  }
  // The occluded region is unknown. Leave a hole instead of duplicating the actuator.
  patch(scene, 0, 0, image.width, y)
  patch(scene, 0, y + height, image.width, image.height - y - height)
  patch(scene, 0, y, x, height)
  patch(scene, x + width, y, image.width - x - width, height)
  patch(slider, x, y, width, height, depthMm)

  const body = new T.BoxGeometry(widthMm, heightMm, depthMm)
  const block = new T.Mesh(
    body,
    new T.MeshStandardMaterial({
      color: 0x8795a3,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  )
  block.position.z = depthMm / 2
  slider.add(block)
  const edge = new T.LineBasicMaterial({ color: 0x07976f })
  const outline = new T.LineSegments(new T.EdgesGeometry(body), edge)
  outline.position.copy(block.position)
  slider.add(outline)
  const sun = new T.DirectionalLight(0xfffaf4, 2)
  sun.position.set(4, 7, 3)
  scene.add(new T.HemisphereLight(0xffffff, 0x94a8bc, 1.6), sun)

  const unit = new T.BoxGeometry()
  const track = new T.Mesh(unit, new T.MeshBasicMaterial({ color: 0xacbbce }))
  const limit = new T.Mesh(unit, new T.MeshBasicMaterial({ color: 0xffaf46 }))
  const marker = new T.Mesh(unit, new T.MeshBasicMaterial({ color: 0x07976f }))
  scene.add(track, limit, marker)
  let stroke = -1
  const bounds = new T.Box3()
  const render = () => renderer.render(scene, camera)
  function resize() {
    const w = host.clientWidth,
      h = host.clientHeight
    if (!w || !h || stroke < 0) return
    renderer.setSize(w, h)
    const size = bounds.getSize(new T.Vector3())
    const half = Math.max(((size.x + size.z * 0.4) * h) / w, size.y + size.z * 0.4) * 0.56
    camera.left = (-half * w) / h
    camera.right = -camera.left
    camera.top = half
    camera.bottom = -half
    camera.updateProjectionMatrix()
    render()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  controls.addEventListener('change', render)
  return {
    update(position: number, { strokeMm, thresholdMm }: AxisConfig) {
      if (stroke === strokeMm && slider.position.x === position && limit.position.x === thresholdMm)
        return
      slider.position.x = marker.position.x = position
      limit.position.x = thresholdMm
      if (stroke !== strokeMm) {
        stroke = strokeMm
        const scale = Math.max(image.width * mm, image.height * mm, stroke + widthMm, depthMm)
        const r = scale * 0.006
        const railY = -heightMm / 2 - 5 * r
        track.scale.set(stroke, r, r)
        track.position.set(stroke / 2, railY, depthMm + r)
        limit.scale.set(r, r * 8, r)
        limit.position.set(thresholdMm, railY, depthMm + 2 * r)
        marker.scale.set(2 * r, 4 * r, 2 * r)
        marker.position.set(position, railY, depthMm + 4 * r)
        bounds.setFromObject(scene)
        bounds.expandByPoint(new T.Vector3(-widthMm / 2, 0, 0))
        bounds.expandByPoint(new T.Vector3(stroke + widthMm / 2, 0, 0))
        bounds.getCenter(controls.target)
        camera.near = scale * 0.01
        camera.far = scale * 10
        camera.position.set(scale, scale * 0.65, scale * 3).add(controls.target)
        controls.update()
        resize()
      } else render()
    },
    render,
    dispose() {
      observer.disconnect()
      controls.dispose()
      texture.dispose()
      unit.dispose()
      photo.dispose()
      scene.traverse((node) => {
        if (node instanceof T.Mesh || node instanceof T.LineSegments) {
          if (node.geometry !== unit) node.geometry.dispose()
          if (node.material !== photo) node.material.dispose()
        }
      })
    },
  }
}

export function CaptureView({
  part,
  positionMm,
  config,
}: {
  part: CapturedPart
  positionMm: number
  config: AxisConfig
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<ReturnType<typeof createView>>(undefined)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const target = host.current!
    let renderer: T.WebGLRenderer | undefined
    const onLost = () => setFailed(true)
    const onRestored = () => {
      view.current?.render()
      setFailed(false)
    }
    try {
      renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
      renderer.domElement.setAttribute('aria-label', '夹具三维模型，可拖动旋转和滚轮缩放')
      target.append(renderer.domElement)
      renderer.domElement.addEventListener('webglcontextrestored', onRestored)
      renderer.domElement.addEventListener('webglcontextlost', onLost)
      view.current = createView(target, renderer, part)
      setFailed(false)
    } catch {
      setFailed(true)
    }
    return () => {
      view.current?.dispose()
      view.current = undefined
      renderer?.domElement.removeEventListener('webglcontextlost', onLost)
      renderer?.domElement.removeEventListener('webglcontextrestored', onRestored)
      renderer?.domElement.remove()
      renderer?.dispose()
    }
  }, [part])
  useEffect(() => view.current?.update(positionMm, config), [part, positionMm, config])
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        color: 'var(--muted)',
      }}
    >
      <div ref={host} style={{ flex: 1, minHeight: 0, overflow: 'hidden' }} />
      <div
        style={{
          fontSize: 12,
          padding: '6px 10px',
          display: 'flex',
          gap: 12,
          justifyContent: 'center',
          flexWrap: 'wrap',
        }}
      >
        {failed ? (
          '3D 显示需要 WebGL 2，可继续调试信号。'
        ) : (
          <>
            <span className="good">当前位置 {positionMm.toFixed(1)} mm</span>
            <span className="warning">阈值 {config.thresholdMm} mm</span>
            <span>拖动旋转 · 滚轮缩放</span>
          </>
        )}
      </div>
    </div>
  )
}
