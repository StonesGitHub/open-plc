import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Part, MechanicalState } from '../shared/mechanics.ts'

const colors = [0x364960, 0xa5b6c9, 0x2667b9, 0x12a88c, 0x6d819a, 0xffad3f, 0x8694c0, 0x3c87ad]
export function mechanicsView(host: HTMLElement, parts: Part[], pick: (index: number) => void) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
  const canvas = renderer.domElement
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  host.prepend(canvas)
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera()
  const controls = new OrbitControls(camera, canvas)
  controls.maxPolarAngle = Math.PI / 2 - 0.015
  controls.minZoom = 0.12
  controls.maxZoom = 22
  const key = new T.DirectionalLight(0xfffbf3, 2.35)
  key.castShadow = true
  key.shadow.mapSize.set(1024, 1024)
  const fill = new T.DirectionalLight(0xcfe7ff, 1.6)
  fill.position.set(2, 4, -6)
  scene.add(key, key.target, fill, new T.HemisphereLight(0xe4f3ff, 0xc0dbec, 1.9))
  const floor = new T.Mesh(
    new T.PlaneGeometry(9, 9),
    new T.ShadowMaterial({ color: 0x32496a, opacity: 0.22 }),
  )
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  const grid = new T.GridHelper(8, 96, 0x8da9bd, 0xadc2d3)
  grid.material.transparent = true
  grid.material.opacity = 0.4
  scene.add(grid, floor)
  const models = parts.map(({ vertices }, i) => {
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.BufferAttribute(vertices, 3))
    geometry.computeVertexNormals()
    const material = new T.MeshStandardMaterial({
      color: colors[i % colors.length],
      side: T.DoubleSide,
      roughness: 0.54,
      metalness: 0.24,
      flatShading: true,
    })
    const mesh = new T.Mesh(geometry, material)
    mesh.matrixAutoUpdate = false
    mesh.castShadow = mesh.receiveShadow = true
    const outline = new T.Box3Helper(new T.Box3(), 0x2965d9)
    scene.add(mesh, outline)
    return { mesh, outline, material }
  })
  let ready = false,
    scale = 0,
    width = 0,
    height = 0
  const render = () => {
    if (!ready || !width || !height) return
    renderer.render(scene, camera)
  }
  const resize = () => {
    width = host.clientWidth
    height = host.clientHeight
    if (!width || !height || !scale) return
    renderer.setSize(width, height, false)
    const x = scale * Math.max(1, (width / height) * 0.64) * 0.68
    const y = (x * height) / width
    Object.assign(camera, { left: -x, right: x, top: y, bottom: -y })
    camera.updateProjectionMatrix()
    render()
  }
  function fit() {
    const total = new T.Box3()
    for (const m of models) total.union(m.outline.box)
    const center = total.getCenter(new T.Vector3())
    scale = Math.max(0.00001, total.getSize(new T.Vector3()).length())
    camera.position.copy(center).addScaledVector(new T.Vector3(0.84, 0.98, 1.8), scale)
    camera.near = scale * 0.01
    camera.far = scale * 20
    camera.zoom = 1
    controls.target.copy(center)
    controls.update()
    floor.position.set(center.x, total.min.y - 0.002 * scale, center.z)
    floor.scale.setScalar(scale)
    grid.position.copy(floor.position)
    grid.scale.setScalar(scale)
    key.target.position.copy(center)
    key.position.copy(center).addScaledVector(new T.Vector3(-1, 2, 1), scale)
    Object.assign(key.shadow.camera, {
      left: -scale,
      right: scale,
      top: scale,
      bottom: -scale,
      near: 0.1 * scale,
      far: 5 * scale,
    })
    key.shadow.camera.updateProjectionMatrix()
    key.shadow.normalBias = scale * 0.001
    key.shadow.bias = -0.0002
    ready = true
    resize()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  controls.addEventListener('change', render)
  let down = [-1e3, -1e3]
  const ray = new T.Raycaster()
  function press(e: PointerEvent) {
    down = [e.clientX, e.clientY]
  }
  function release(e: PointerEvent) {
    if (e.button !== 0 || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return
    const rect = canvas.getBoundingClientRect()
    ray.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    )
    const hit = ray.intersectObjects(
      models.map((m) => m.mesh),
      false,
    )[0]
    if (hit) pick(models.findIndex((m) => m.mesh === hit.object))
  }
  canvas.addEventListener('pointerdown', press)
  canvas.addEventListener('pointerup', release)
  return {
    fit,
    update(state: MechanicalState, selected: number) {
      const hit = new Set(state.pairs.flat())
      models.forEach(({ mesh, outline, material }, i) => {
        mesh.matrix.copy(state.poses[i].matrix)
        mesh.matrixWorldNeedsUpdate = true
        outline.box.copy(state.poses[i].bounds)
        outline.visible = i === selected || hit.has(i)
        const color = hit.has(i) ? 0xde562f : 0x2262ea
        ;(outline.material as T.LineBasicMaterial).color.setHex(color)
        material.emissive.setHex(color)
        material.emissiveIntensity = hit.has(i) ? 0.36 : i === selected ? 0.12 : 0
      })
      if (!ready) fit()
      else render()
    },
    dispose() {
      ready = false
      observer.disconnect()
      controls.dispose()
      canvas.removeEventListener('pointerdown', press)
      canvas.removeEventListener('pointerup', release)
      for (const m of models) {
        m.mesh.geometry.dispose()
        m.material.dispose()
        m.outline.dispose()
      }
      grid.dispose()
      key.shadow.dispose()
      floor.geometry.dispose()
      floor.material.dispose()
      renderer.dispose()
      canvas.remove()
    },
  }
}
