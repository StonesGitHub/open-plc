import { driveUnit } from './drive-unit.ts'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { Frame, Input, Settings } from '../shared/contract.ts'

const dark = 0x263447,
  black = 0x131f2d,
  steel = 0xa8b7c8,
  silver = 0xd6e2ee,
  white = 0xf3f7fb,
  blue = 0x175abe,
  orange = 0xff7415,
  gold = 0xffbe20
type Point = [number, number, number]
type Node = T.Object3D
const up = new T.Vector3(0, 1, 0)
export function cell(host: HTMLElement, pick: (n: Input) => void, du = false) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.7))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  host.prepend(renderer.domElement)
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-6, 6, 4, -4, 0.1, 100)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.minZoom = 0.55
  controls.maxZoom = 3.4
  controls.maxPolarAngle = Math.PI / 2 - 0.09
  controls.enablePan = false
  function reset() {
    camera.position.set(-7.2, 8.2, 14)
    camera.zoom = 1
    controls.target.set(-0.29, du ? 2.0 : 1.6, 0.14)
    controls.update()
    camera.updateProjectionMatrix()
  }
  reset()
  const light = new T.DirectionalLight(0xfff6de, 2.55)
  light.position.set(-3, 10, 6)
  light.castShadow = true
  const context = renderer.getContext()
  const info = context.getExtension('WEBGL_debug_renderer_info')
  const software =
    info && /SwiftShader|llvmpipe/i.test(context.getParameter(info.UNMASKED_RENDERER_WEBGL))
  const shadowSize = software ? 768 : 2048
  light.shadow.mapSize.set(shadowSize, shadowSize)
  Object.assign(light.shadow.camera, { left: -7, right: 7, top: 6, bottom: -6, far: 32 })
  light.shadow.normalBias = 0.015
  light.shadow.bias = -0.00015
  light.shadow.radius = 4
  const fill = new T.DirectionalLight(0xc8e3ff, 1.3)
  fill.position.set(4, 6, -5)
  scene.add(light, new T.HemisphereLight(0xf3faff, 0xe1eaff, 1.85), fill)
  const ground = new T.Mesh(
    new T.PlaneGeometry(200, 200),
    new T.ShadowMaterial({ color: 0x374863, opacity: 0.185 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  const grid = new T.GridHelper(120, 160, 0x9aaec6, 0x9aaec6)
  grid.material.transparent = true
  grid.material.opacity = 0.24
  grid.position.y = -0.001
  scene.add(ground, grid)
  const mats = new Map<number, T.MeshStandardMaterial>()
  const geos = new Map<string, T.BufferGeometry>()
  const group = (g: Node, x = 0, y = 0, z = 0, input?: Input) => {
    const a = new T.Group()
    g.add(a)
    a.position.set(x, y, z)
    a.userData.input = input
    return a
  }
  function mesh(g: Node, geometry: T.BufferGeometry, c: number, x: number, y: number, z: number) {
    if (!mats.has(c))
      mats.set(
        c,
        new T.MeshStandardMaterial({
          color: c,
          metalness: [silver, steel, dark].includes(c) ? 0.42 : 0.12,
          roughness: 0.42,
        }),
      )
    const a = new T.Mesh(geometry, mats.get(c))
    a.position.set(x, y, z)
    g.add(a)
    a.castShadow = true
    a.receiveShadow = true
    return a
  }
  function box(
    g: Node,
    c: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    r = 0,
  ) {
    const key = [w, h, d, r].join('-')
    if (!geos.has(key))
      geos.set(key, r ? new RoundedBoxGeometry(w, h, d, 2, r) : new T.BoxGeometry(w, h, d))
    return mesh(g, geos.get(key)!, c, x, y, z)
  }
  function cyl(g: Node, c: number, x: number, y: number, z: number, r: number, h: number, axis = 'y') {
    const key = 'c' + r + ',' + h
    if (!geos.has(key)) geos.set(key, new T.CylinderGeometry(r, r, h, 32))
    const a = mesh(g, geos.get(key)!, c, x, y, z)
    if (axis === 'z') a.rotation.x = Math.PI / 2
    if (axis === 'x') a.rotation.z = Math.PI / 2
    return a
  }
  function wire(g: Node, c: number, r: number, ...points: Point[]) {
    mesh(
      g,
      new T.TubeGeometry(
        new T.CatmullRomCurve3(points.map((p) => new T.Vector3(...p))),
        30,
        r,
        10,
        false,
      ),
      c,
      0,
      0,
      0,
    )
  }
  function stripe(g: Node, x: number, z: number, w: number, d: number) {
    box(g, 0xeab214, x, 0.003, z, w, 0.005, d)
  }
  const conveyor = group(scene, 0, 0, 0.78, 'PartPresent')
  for (const side of [-1, 1]) {
    stripe(conveyor, 0, side * 1.5, 9.9, 0.06)
    for (const x of [-4.45, -2.52, -0.77, 0.77, 2.52, 4.45]) {
      box(conveyor, dark, x, 0.05, side * 0.84, 0.28, 0.1, 0.29, 0.015)
      box(conveyor, steel, x, 0.47, side * 0.84, 0.15, 0.84, 0.15)
      box(conveyor, silver, x, 0.49, side * 0.92, 0.07, 0.78, 0.015)
      box(conveyor, dark, x, 0.8, side * 0.94, 0.21, 0.34, 0.07)
      for (const y of [0.72, 0.88]) cyl(conveyor, silver, x, y, side * 0.983, 0.027, 0.03, 'z')
    }
    box(conveyor, dark, 0, 0.35, side * 0.84, 9.04, 0.095, 0.095)
    for (const x of [-3.18, 0, 3.18]) {
      box(conveyor, blue, x, 0.98, side * 0.99, 3.13, 0.3, 0.15, 0.025)
      box(conveyor, 0x7c98b9, x, 1.145, side * 0.99, 3.13, 0.036, 0.17)
      box(conveyor, dark, x, 0.955, side * 1.072, 2.98, 0.046, 0.013)
      for (let j = -3; j <= 3; j++)
        cyl(conveyor, silver, x + 0.43 * j, 1.055, side * 1.074, 0.02, 0.02, 'z')
    }
  }
  for (let j = -21; j <= 21; j++) {
    const x = j * 0.22
    cyl(conveyor, steel, x, 1.035, 0, 0.092, 1.86, 'z')
    for (const z of [-0.77, 0.77]) cyl(conveyor, dark, x, 1.035, z, 0.098, 0.07, 'z')
  }
  // Electric gearmotor and photoeye at the infeed.
  for (const x of [-3.74, 3.72]) {
    const motor = group(conveyor, x, 0.76, 1.16)
    box(motor, dark, 0.32, 0, 0, 0.35, 0.43, 0.34, 0.04)
    cyl(motor, blue, -0.12, 0, 0, 0.183, 0.59, 'x')
    for (let j = -3; j <= 3; j++) cyl(motor, 0x284974, -0.11 + j * 0.058, 0, 0, 0.2, 0.024, 'x')
    cyl(motor, black, -0.44, 0, 0, 0.19, 0.1, 'x')
    wire(
      motor,
      black,
      0.026,
      [0.32, 0, 0],
      [0.32, -0.24, -0.09],
      [0.01, -0.28, -0.28],
      [-0.4, -0.34, -0.31],
    )
  }
  const pack = group(conveyor)
  box(pack, dark, 0, 1.19, 0, 2.28, 0.13, 1.72, 0.03)
  box(pack, silver, 0, 1.29, 0, 2.19, 0.105, 1.63, 0.028)
  if (du) driveUnit(group(pack, 0, 1.342, 0))
  else {
    box(pack, black, 0, 1.37, 0, 2, 0.1, 1.44)
    for (const x of [-0.79, -0.47, -0.15, 0.17, 0.49, 0.81]) {
      box(pack, 0x587086, x, 1.515, 0, 0.285, 0.22, 1.29, 0.022)
      box(pack, 0x95a9c3, x, 1.626, 0, 0.274, 0.025, 1.19)
      for (const z of [-0.5, 0.5]) box(pack, 0xe69638, x, 1.65, z, 0.16, 0.027, 0.095)
    }
  }
  for (const x of [-1, 1]) for (const z of [-0.72, 0.72]) box(pack, gold, x, 1.38, z, 0.17, 0.16, 0.145)
  const fixtures = [-1, 1].map((s) => {
    const g = group(conveyor, 0, 0, 0, 'Clamped')
    for (const x of [-0.93, 0.93]) {
      box(g, dark, x, 1.09, s * 1.07, 0.33, 0.39, 0.22, 0.03)
      box(g, steel, x, 1.31, s * 1.08, 0.26, 0.12, 0.48, 0.015)
      box(g, blue, x, 1.46, s * 0.91, 0.18, 0.24, 0.14, 0.02)
      cyl(g, black, x, 1.31, s * 1.26, 0.074, 0.24, 'z')
    }
    return g
  })
  const conventional = du
    ? undefined
    : (() => {
        const robot = group(scene, 0.14, 0, -1.48, 'RobotDone')
        box(robot, 0x65788c, 0, 0.075, 0, 1.73, 0.15, 1.64, 0.03)
        box(robot, dark, 0, 0.41, 0, 1.18, 0.62, 1.16, 0.055)
        box(robot, steel, 0, 0.765, 0, 1.44, 0.12, 1.36, 0.03)
        for (const x of [-0.62, 0.62])
          for (const z of [-0.56, 0.56]) cyl(robot, black, x, 0.848, z, 0.05, 0.06)
        cyl(robot, black, 0, 0.94, 0, 0.63, 0.22)
        cyl(robot, orange, 0, 1.15, 0, 0.59, 0.23)
        const arm = group(robot, 0, 1.26, 0)
        arm.rotation.y = -0.6
        function joint(g: Node, y: number, z: number, r: number) {
          cyl(g, orange, 0, y, z, r, 0.6, 'x')
          for (const s of [-1, 1]) {
            cyl(g, dark, s * 0.312, y, z, r * 0.83, 0.05, 'x')
            cyl(g, black, s * 0.35, y, z, r * 0.62, 0.06, 'x')
            cyl(g, steel, s * 0.383, y, z, r * 0.32, 0.015, 'x')
            for (let j = 0; j < 6; j++)
              cyl(
                g,
                silver,
                s * 0.34,
                y + Math.cos(j * 1.047) * r * 0.7,
                z + Math.sin(j * 1.047) * r * 0.7,
                0.017,
                0.02,
                'x',
              )
          }
        }
        function segment(g: Node, a: Point, b: Point, w: number, d: number) {
          const from = new T.Vector3(...a),
            to = new T.Vector3(...b)
          const dir = to.clone().sub(from)
          const obj = box(g, orange, ...from.lerp(to, 0.5).toArray(), w, dir.length(), d, 0.105)
          obj.quaternion.setFromUnitVectors(up, dir.normalize())
          return obj
        }
        box(arm, orange, 0, 0.19, 0, 0.77, 0.39, 0.78, 0.08)
        joint(arm, 0.44, 0, 0.415)
        segment(arm, [0, 0.39, 0], [0, 2.04, -0.68], 0.51, 0.66)
        box(arm, black, 0.15, 1.88, -0.99, 0.52, 0.61, 0.5, 0.06)
        joint(arm, 2.08, -0.68, 0.37)
        wire(
          arm,
          black,
          0.068,
          [0.1, 0.2, -0.34],
          [0.15, 0.87, -0.85],
          [0.08, 1.83, -1.34],
          [0, 2.46, -1.04],
          [0, 2.54, -0.46],
          [0, 2.44, 0.12],
        )
        const elbow = group(arm, 0, 2.08, -0.68)
        segment(elbow, [0, 0, 0], [0, 0.22, 1.91], 0.46, 0.5)
        cyl(elbow, orange, 0, 0.22, 1.88, 0.258, 0.73, 'z')
        cyl(elbow, dark, 0, 0.22, 2.25, 0.225, 0.12, 'z')
        wire(elbow, black, 0.045, [0, 0.3, 0.49], [0, 0.56, 1.02], [0, 0.54, 1.7], [0, 0.4, 2.08])
        const wrist = group(elbow, 0, 0.22, 2.44)
        joint(wrist, 0, 0, 0.236)
        cyl(wrist, orange, 0, -0.26, 0, 0.17, 0.33)
        cyl(wrist, black, 0, -0.48, 0, 0.2, 0.14)
        box(wrist, steel, 0, -0.611, 0, 0.88, 0.11, 0.42, 0.025)
        for (const s of [-1, 1]) {
          cyl(wrist, dark, s * 0.34, -0.76, 0, 0.058, 0.23)
          cyl(wrist, black, s * 0.34, -0.89, 0, 0.09, 0.054)
        }
        // Vision gate, stack light and local controls.
        const scanner = group(conveyor, 2.42, 0, 0, 'ScanOK')
        for (const s of [-1, 1]) {
          box(scanner, dark, 0, 1.06, s * 1.17, 0.31, 0.36, 0.19)
          box(scanner, steel, 0, 1.86, s * 1.17, 0.15, 1.55, 0.15)
          box(scanner, 0x56687a, 0, 1.86, s * 1.251, 0.043, 1.55, 0.012)
          box(scanner, blue, 0, 2.68, s * 1.17, 0.22, 0.15, 0.23)
        }
        box(scanner, silver, 0, 2.6, 0, 0.16, 0.16, 2.51)
        box(scanner, dark, 0, 2.53, 0, 0.33, 0.28, 0.47, 0.023)
        box(scanner, 0x08a8c3, -0.174, 2.55, 0, 0.026, 0.13, 0.36)
        cyl(scanner, black, 0, 2.32, 0, 0.123, 0.17)
        const beam = box(scanner, 0x31faff, -0.96, 1.96, 0, 2.05, 0.023, 0.1)
        beam.rotation.z = 0.32
        return { arm, elbow, wrist, beam }
      })()
  const machine = du
    ? (() => {
        const teal = 0x058f9d
        const press = group(conveyor, 0, 0, 0, 'RobotDone')
        for (const x of [-1.49, 1.49]) {
          box(press, dark, x, 0.11, -1.66, 0.69, 0.22, 1.14, 0.04)
          box(press, steel, x, 2.1, -1.63, 0.44, 4, 0.45, 0.025)
          box(press, white, x, 2.1, -1.4, 0.33, 3.88, 0.06)
          box(press, blue, x, 2.1, -1.36, 0.085, 3.88, 0.03)
          for (const dx of [-0.26, 0.26]) cyl(press, black, x + dx, 0.245, -1.24, 0.048, 0.08)
        }
        box(press, dark, 0, 4.04, -1.63, 3.57, 0.51, 0.62, 0.04)
        box(press, blue, 0, 4.09, -1.296, 3.45, 0.17, 0.058)
        for (const x of [-0.64, 0.64]) {
          box(press, steel, x, 4.19, -0.58, 0.29, 0.32, 2.3, 0.03)
          box(press, white, x, 4.36, -0.58, 0.27, 0.05, 2.25)
          cyl(press, dark, x, 4.405, 0.32, 0.075, 0.09)
        }
        box(press, silver, 0, 4.13, 0, 1.48, 0.19, 1.08, 0.035)
        box(press, dark, 0, 4.33, 0, 0.63, 0.36, 0.56, 0.04)
        box(press, blue, 0, 4.49, 0, 0.59, 0.13, 0.58, 0.025)
        cyl(press, steel, 0, 3.83, 0, 0.155, 0.81)
        const head = group(press)
        cyl(head, black, 0, 0.93, 0, 0.205, 0.59)
        box(head, dark, 0, 0.71, 0, 1.34, 0.14, 1.01, 0.025)
        box(head, orange, 0, 0.73, 0.509, 1.25, 0.053, 0.015)
        const lights = []
        for (const x of [-0.44, 0.44])
          for (const z of [-0.31, 0.31]) {
            cyl(head, black, x, 0.062, z, 0.068, 0.124)
            cyl(head, silver, x, 0.202, z, 0.047, 0.162)
            cyl(head, steel, x, 0.289, z, 0.1, 0.068)
            cyl(head, blue, x, 0.46, z, 0.138, 0.29)
            cyl(head, black, x, 0.62, z, 0.144, 0.058)
            cyl(head, steel, x, 0.815, z, 0.136, 0.078)
            lights.push(cyl(head, 0x0fdbb7, x, 0.858, z, 0.128, 0.03))
            cyl(head, black, x, 0.898, z, 0.094, 0.059)
          }
        wire(
          press,
          black,
          0.043,
          [0, 4.47, -0.2],
          [0.24, 4.66, -0.76],
          [0.34, 4.48, -1.6],
          [0.83, 4.23, -1.81],
        )
        const test = group(conveyor, 3.06, 0, -1.81, 'ScanOK')
        box(test, dark, 0, 0.105, 0, 1.56, 0.21, 1, 0.04)
        box(test, steel, 0, 1.4, 0, 1.46, 2.55, 0.87, 0.04)
        box(test, white, 0, 1.4, 0.44, 1.4, 2.46, 0.04)
        box(test, teal, 0, 2.66, 0, 1.52, 0.16, 0.94, 0.03)
        const gauge = group(test, 0, 2.035, 0.49)
        cyl(gauge, dark, 0, 0, 0, 0.522, 0.15, 'z')
        cyl(gauge, white, 0, 0, 0.08, 0.466, 0.046, 'z')
        for (let i = -5; i <= 5; i++) {
          const tick = group(gauge)
          tick.rotation.z = i * 0.42
          box(tick, i < -1 ? orange : dark, 0, 0.383, 0.108, 0.023, 0.083, 0.01)
        }
        const pointer = group(gauge)
        box(pointer, 0xe83b22, 0, 0.137, 0.128, 0.037, 0.387, 0.019)
        cyl(gauge, black, 0, 0, 0.147, 0.058, 0.031, 'z')
        box(test, dark, 0, 1.22, 0.49, 1.12, 0.305, 0.15, 0.034)
        for (const x of [-0.34, 0, 0.34]) {
          cyl(test, x === 0 ? gold : teal, x, 1.22, 0.59, 0.088, 0.07, 'z')
          cyl(test, black, x, 0.85, 0.51, 0.094, 0.13, 'z')
        }
        wire(
          test,
          teal,
          0.045,
          [-0.34, 0.85, 0.59],
          [-0.6, 0.51, 0.61],
          [-0.87, 0.84, 0.62],
          [-0.96, 1.82, 0.15],
          [-1.1, 2.21, -0.25],
          [-2.25, 2.23, -0.22],
          [-2.66, 1.97, 0.03],
        )
        box(test, dark, -2.66, 1.84, -0.07, 0.42, 0.19, 0.37)
        cyl(test, teal, -2.66, 1.98, 0.29, 0.157, 0.63, 'z')
        const nozzle = group(test, -2.66, 1.98, 0.48)
        cyl(nozzle, silver, 0, 0, 0, 0.098, 0.48, 'z')
        cyl(nozzle, black, 0, 0, 0.24, 0.14, 0.11, 'z')
        return { pointer, head, lights, nozzle }
      })()
    : undefined
  const exit = group(conveyor, 4.13, 0, 0, 'ExitClear')
  for (const z of [-1, 1]) {
    box(exit, dark, 0, 1.32, z, 0.17, 0.38, 0.14)
    box(exit, gold, 0, 1.45, z, 0.19, 0.16, 0.16)
  }
  const cabinet = group(scene, -3.48, 0, -1.29)
  box(cabinet, dark, 0, 0.11, 0, 1.58, 0.21, 0.84)
  box(cabinet, 0xb4c3d0, 0, 1.27, 0, 1.57, 2.16, 0.8, 0.034)
  box(cabinet, white, 0, 1.28, 0.415, 1.49, 2.07, 0.035)
  box(cabinet, black, 0, 1.81, 0.46, 1.04, 0.615, 0.1, 0.03)
  box(cabinet, 0x264c70, 0, 1.81, 0.515, 0.9, 0.49, 0.01)
  for (let i = 0; i < 4; i++)
    box(cabinet, i % 2 ? 0x20bac4 : 0x368df1, -0.305 + i * 0.189, 1.81, 0.53, 0.15, 0.24, 0.015)
  for (let i = 0; i < 4; i++)
    cyl(
      cabinet,
      [0x19bf79, 0x222833, gold, 0xed3834][i],
      -0.35 + i * 0.23,
      1.23,
      0.48,
      0.073,
      0.095,
      'z',
    )
  for (let i = 0; i < 6; i++) box(cabinet, steel, -0.36, 0.38 + i * 0.056, 0.44, 0.49, 0.02, 0.02)
  cyl(cabinet, dark, 0.51, 2.61, 0, 0.041, 0.65)
  const lamps = [0x00dd88, gold, 0xff3d30].map((color, i) => {
    cyl(cabinet, black, 0.51, 2.81 + i * 0.162, 0, 0.095, 0.17)
    return cyl(cabinet, color, 0.51, 2.81 + i * 0.162, 0, 0.097, 0.134)
  })
  const sheet = group(scene, 0, 0, -2.86)
  for (let x = -4.6; x < 4.7; x += 2.3) {
    box(sheet, 0x485969, x, 1, 0, 0.088, 2.0, 0.088)
    box(sheet, dark, x, 0.05, 0, 0.26, 0.1, 0.29)
    box(sheet, gold, x, 1.98, 0, 0.1, 0.09, 0.1)
  }
  for (const y of [0.25, 1.92]) box(sheet, 0x687b8e, 0, y, 0, 9.2, 0.06, 0.064)
  const panel = new T.Mesh(
    new T.BoxGeometry(9.18, 1.65, 0.01),
    new T.MeshBasicMaterial({ color: 0x7c9ec2, opacity: 0.11, transparent: true, depthWrite: false }),
  )
  sheet.add(panel)
  panel.position.y = 1.08
  const anchors: Partial<Record<Input, Point>> = {
    PartPresent: [-3.25, 1.28, 1.4],
    RobotDone: du ? [0, 4.57, 0.14] : [0.05, 3.59, -1.81],
    ScanOK: du ? [3.09, 2.76, -1.03] : [2.52, 2.82, 0.85],
    Clamped: [-0.9, 1.34, 2.12],
  }
  const labels = [...host.querySelectorAll<HTMLElement>('[data-anchor]')]
  function render() {
    renderer.render(scene, camera)
    for (const label of labels) {
      const p = new T.Vector3(...anchors[label.dataset.anchor as Input]!).project(camera)
      const x = (p.x + 1) * 50,
        y = (1 - p.y) * 50
      label.style.left = x + '%'
      label.style.top = y + '%'
      label.style.visibility = x > 6 && x < 94 && y > 6 && y < 93 ? 'visible' : 'hidden'
    }
  }
  function resize() {
    const w = host.clientWidth,
      h = host.clientHeight
    if (!w || !h) return
    renderer.setSize(w, h, false)
    const span = Math.max(du ? 6.85 : 7.72, ((du ? 12.3 : 13.52) * h) / w)
    camera.top = span / 2
    camera.bottom = -span / 2
    camera.left = ((-span / 2) * w) / h
    camera.right = -camera.left
    camera.updateProjectionMatrix()
    render()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  controls.addEventListener('change', render)
  let pointer = [0, 0]
  renderer.domElement.onpointerdown = (e) => {
    pointer = [e.clientX, e.clientY]
  }
  renderer.domElement.onpointerup = (e) => {
    if (Math.hypot(e.clientX - pointer[0], e.clientY - pointer[1]) > 4) return
    const r = host.getBoundingClientRect(),
      ray = new T.Raycaster()
    ray.setFromCamera(
      new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2),
      camera,
    )
    for (const hit of ray.intersectObjects(scene.children)) {
      let o: Node | null = hit.object
      while (o) {
        if (o.userData.input) {
          pick(o.userData.input)
          return
        }
        o = o.parent
      }
    }
  }
  let last = ''
  return {
    zoom(k: number) {
      if (!k) reset()
      else camera.zoom = T.MathUtils.clamp(camera.zoom * k, 0.55, 3.4)
      camera.updateProjectionMatrix()
      render()
    },
    update(frame: Frame, s: Settings) {
      const { io, step, elapsed } = frame
      const progress = (input: Input) => Math.min(1, elapsed / Math.max(s.delays[input], 20))
      pack.visible = !(du && io.ExitClear && frame.cycles > 0)
      pack.position.x =
        step === 10
          ? -3.72 * (1 - (io.Conveyor ? progress('PartPresent') : 0))
          : io.Release
            ? progress('ExitClear') * 4.56
            : 0
      fixtures.forEach((f, i) => (f.position.z = (i === 0 ? -1 : 1) * (io.Clamp ? 0 : 0.24)))
      const t = io.RobotReq ? Math.sin(Math.PI * progress('RobotDone')) : 0
      if (conventional) {
        const { arm, elbow, wrist, beam } = conventional
        beam.visible = io.ScanReq
        arm.rotation.y = -0.56 * (1 - t)
        elbow.rotation.x = 0.356 * t
        wrist.rotation.x = -elbow.rotation.x
      }
      const measuring = io.ScanReq ? progress('ScanOK') : 0
      if (machine && frame.du) {
        const { head, lights, pointer, nozzle } = machine
        const stroke = T.MathUtils.smoothstep(t, 0, 0.74)
        head.position.y = 3.06 - 0.588 * stroke
        for (const l of lights) l.visible = stroke === 1
        pointer.rotation.z =
          2.1 - 4.2 * Math.min(1, frame.du.decayPa / Math.max(60, frame.du.limitPa * 1.35))
        nozzle.position.z = 0.48 + 0.47 * T.MathUtils.smoothstep(measuring, 0, 0.1)
      }
      lamps.forEach((l, i) => (l.visible = i === (io.Alarm ? 2 : 0)))
      const key = [
        pack.position.x,
        pack.visible,
        machine?.head.position.y ?? t,
        machine?.pointer.rotation.z,
        machine?.nozzle.position.z,
        io.Clamp,
        io.ScanReq,
        io.Alarm,
      ].join(',')
      if (key !== last) {
        last = key
        render()
      }
    },
    dispose() {
      observer.disconnect()
      controls.dispose()
      scene.traverse((o) => {
        if (o instanceof T.Mesh || o instanceof T.LineSegments) {
          o.geometry.dispose()
          o.material.dispose()
        }
      })
      light.shadow.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
