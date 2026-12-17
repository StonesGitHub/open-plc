import { useEffect, useRef, useState } from 'react'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { DuPhoto } from '../shared/du-case.ts'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { Frame } from '../shared/contract.ts'

function build(host: HTMLDivElement, image: HTMLImageElement, duPhoto: DuPhoto) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  renderer.domElement.setAttribute('aria-label', duPhoto.title + '三维简模')
  host.append(renderer.domElement)
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-330, 330, 220, -220, 1, 3000)
  camera.position.set(315, 385, 980)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(-54, 18, 20)
  controls.maxPolarAngle = Math.PI / 2 - 0.09
  controls.minZoom = 0.6
  controls.maxZoom = 5
  controls.update()
  const sun = new T.DirectionalLight(0xfff7ec, 2.4)
  sun.position.set(-350, 900, 560)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  Object.assign(sun.shadow.camera, { left: -480, right: 480, top: 420, bottom: -420, far: 2000 })
  sun.shadow.normalBias = 1
  scene.add(sun, new T.HemisphereLight(0xf3faff, 0xe1eaff, 1.85))
  const metal = (color: number) => new T.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.15 })
  function block(x: number, y: number, z: number, w: number, h: number, d: number, color: number) {
    const m = new T.Mesh(new RoundedBoxGeometry(w, h, d, 2, 2), metal(color))
    m.castShadow = m.receiveShadow = true
    m.position.set(x, y, z)
    scene.add(m)
    return m
  }
  const carrier = new T.Group()
  scene.add(carrier)
  // Map the selected photograph polygon into local XY. The back and sides are synthetic.
  const xs = duPhoto.outline.map((p) => p[0]),
    ys = duPhoto.outline.map((p) => p[1])
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2,
    cy = (Math.min(...ys) + Math.max(...ys)) / 2
  const scale = duPhoto.widthMm / (Math.max(...xs) - Math.min(...xs))
  const halfH = (Math.max(...ys) - cy) * scale
  const halfW = duPhoto.widthMm / 2
  const home = -halfW - duPhoto.axis.strokeMm - 18
  const middle = (50 - halfH) / 2
  const grid = new T.GridHelper(3000, 60, 0x9aaec6, 0x9aaec6)
  grid.material.transparent = true
  grid.material.opacity = 0.24
  grid.position.y = -halfH - 32
  const ground = new T.Mesh(
    new T.PlaneGeometry(3000, 3000),
    new T.ShadowMaterial({ color: 0x374863, opacity: 0.18 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  ground.position.y = grid.position.y + 0.1
  scene.add(grid, ground)
  block(-60, -halfH - 21, 18, 558, 22, 196, 0x526175)
  for (const z of [8, 66]) block(-60, -halfH - 5, z, 540, 10, 18, 0xa8b7c8)
  for (const x of [-94, 94]) block(x, 46, -48, 18, halfH * 2 + 112, 28, 0xa8b7c8)
  block(halfW + 21, middle, 37, 42, halfH + 50, 92, 0x66778c)
  block(home - 77, middle, 37, 70, 65, 74, 0xa8b7c8)
  block(home - 77, (middle - 32 - halfH) / 2, 37, 58, halfH + middle - 32, 74, 0x526175)
  const jaw = block(home, middle, 37, 36, halfH + 50, 92, 0xff7415)
  const rod = block(0, middle, 37, 24, 20, 20, 0xd6e2ee)
  const shape = new T.Shape(
    duPhoto.outline.map(([x, y]) => new T.Vector2((x - cx) * scale, (cy - y) * scale)),
  )
  const body = new T.ExtrudeGeometry(shape, { depth: duPhoto.depthMm, bevelEnabled: false })
  const casting = new T.Mesh(body, metal(0xa8b7c8))
  casting.castShadow = casting.receiveShadow = true
  carrier.add(casting)
  const face = new T.ShapeGeometry(shape)
  const pos = face.getAttribute('position'),
    uv = face.getAttribute('uv')
  for (let i = 0; i < pos.count; i++)
    uv.setXY(
      i,
      (pos.getX(i) / scale + cx) / image.naturalWidth,
      1 - (cy - pos.getY(i) / scale) / image.naturalHeight,
    )
  const map = new T.Texture(image)
  map.colorSpace = T.SRGBColorSpace
  map.needsUpdate = true
  const skin = new T.Mesh(face, new T.MeshBasicMaterial({ map }))
  skin.position.z = duPhoto.depthMm + 0.1
  carrier.add(skin)
  const heads = [-72, -24, 24, 72].map((x) => block(x, 0, 43, 17, 53, 20, 0xa8b7c8))
  const bridge = block(0, 0, 17, 206, 20, 102, 0x526175)
  const lamp = block(halfW + 21, 55, 37, 29, 10, 37, 0x607686)
  const render = () => renderer.render(scene, camera)
  controls.addEventListener('change', render)
  const resize = new ResizeObserver(() => {
    const w = host.clientWidth,
      h = host.clientHeight
    if (!w || !h) return
    const half = Math.max(halfH + 138, (334 * h) / w)
    camera.top = half
    camera.bottom = -half
    camera.left = (-half * w) / h
    camera.right = -camera.left
    camera.updateProjectionMatrix()
    renderer.setSize(w, h)
    render()
  })
  resize.observe(host)
  return {
    update(f: Frame) {
      jaw.position.x = home + f.positionMm!
      rod.scale.x = 1 + f.positionMm! / 24
      rod.position.x = home - 30 + f.positionMm! / 2
      carrier.visible = f.io.PartPresent
      const down = f.io.RobotReq ? Math.min(1, f.elapsed / 300) * 35 : 0
      bridge.position.y = halfH + 98 - down
      heads.forEach((head, i) => {
        head.position.y = bridge.position.y - 36.5
        head.material.color.set(f.du!.torques[i] ? 0x07976f : 0xa8b7c8)
      })
      lamp.material.color.set(
        f.io.Alarm ? 0xff4a43 : f.io.Release ? 0x56ed9c : f.io.ScanReq ? 0xffb140 : 0x607686,
      )
      render()
    },
    dispose() {
      resize.disconnect()
      controls.dispose()
      scene.traverse((n) => {
        if (n instanceof T.Mesh || n instanceof T.GridHelper) {
          n.geometry.dispose()
          n.material.dispose()
        }
      })
      map.dispose()
      sun.shadow.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}

export default function DuPhotoView({
  image,
  frame,
  photo,
}: {
  image: HTMLImageElement
  frame: Frame
  photo: DuPhoto
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<ReturnType<typeof build>>(undefined)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    try {
      view.current = build(host.current!, image, photo)
    } catch {
      setFailed(true)
    }
    return () => {
      view.current?.dispose()
      view.current = undefined
    }
  }, [image, photo])
  useEffect(() => view.current?.update(frame), [frame, image, photo])
  return (
    <div ref={host} style={{ position: 'absolute', inset: 0 }}>
      {failed && '3D 需要 WebGL 2，仍可检查逐拍信号'}
    </div>
  )
}
