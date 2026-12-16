import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

type Point = [number, number, number]
type Axis = 'x' | 'y' | 'z'

// Local origin is the middle of the pallet surface. +Z faces the operator.
export function driveUnit(parent: T.Group): void {
  const cast = 0xb0bdc7,
    satin = 0xd3dce2,
    turned = 0xe8eef2,
    recess = 0x687e90
  const steel = 0x475b6b,
    bracket = 0x293b4c,
    gasket = 0x11202a,
    socket = 0x08141d
  const hv = 0xff6608,
    boot = 0xc74709,
    cyan = 0x00bdd8
  const metals: T.BufferGeometry[] = [],
    plastics: T.BufferGeometry[] = []
  const halfPi = Math.PI / 2
  const polar = (count: number, fn: (c: number, s: number, angle: number) => void) => {
    for (let i = 0; i < count; i++) {
      const a = (i * Math.PI * 2) / count
      fn(Math.cos(a), Math.sin(a), a)
    }
  }

  // Bake each part into pallet coordinates, then batch by surface finish.
  function add(geometry: T.BufferGeometry, color: number, p: Point) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry
    g.translate(...p)
    g.deleteAttribute('uv')
    const rgb = new T.Color(color)
    const colors = new Float32Array(3 * g.attributes.position.count)
    for (let i = 0; i < colors.length; i += 3) rgb.toArray(colors, i)
    g.setAttribute('color', new T.BufferAttribute(colors, 3))
    const batch = [hv, boot, gasket, socket, cyan].includes(color) ? plastics : metals
    batch.push(g)
  }

  function box(color: number, p: Point, size: Point, radius = 0) {
    add(radius ? new RoundedBoxGeometry(...size, 1, radius) : new T.BoxGeometry(...size), color, p)
  }

  function orient(g: T.BufferGeometry, axis: Axis) {
    if (axis === 'x') g.rotateZ(halfPi)
    if (axis === 'z') g.rotateX(halfPi)
    return g
  }

  function cylinder(color: number, axis: Axis, p: Point, r: number, length: number, sides = 32) {
    add(orient(new T.CylinderGeometry(r, r, length, sides), axis), color, p)
  }

  // A turned lip, with a real bore and a chamfer at the outer edge.
  function ring(color: number, axis: Axis, p: Point, outer: number, inner: number, depth: number) {
    const rim = new T.Shape()
    rim.absarc(0, 0, outer, 0, 2 * Math.PI, false)
    const bore = new T.Path()
    bore.absarc(0, 0, inner, 0, 2 * Math.PI, true)
    rim.holes.push(bore)
    const b = Math.min(0.005, depth * 0.2, (outer - inner) * 0.25)
    const g = new T.ExtrudeGeometry(rim, {
      depth: depth - 2 * b,
      bevelSegments: 1,
      bevelSize: b,
      bevelThickness: b,
      curveSegments: 18,
    }).translate(0, 0, b - depth / 2)
    if (axis === 'x') g.rotateY(-halfPi)
    if (axis === 'y') g.rotateX(-halfPi)
    add(g, color, p)
  }

  // Dowel blocks, transverse cradle feet and elastomer bearing pads.
  for (const x of [-0.57, 0.63]) {
    box(bracket, [x, 0.041, 0], [0.25, 0.082, 1.215], 0.016)
    box(steel, [x, 0.108, 0], [0.192, 0.066, 0.82], 0.011)
    for (const side of [-1, 1]) {
      box(bracket, [x, 0.156, side * 0.293], [0.174, 0.157, 0.158], 0.018)
      box(gasket, [x, 0.244, side * 0.287], [0.17, 0.043, 0.16], 0.008)
      cylinder(recess, 'y', [x, 0.092, side * 0.505], 0.062, 0.025, 16)
      cylinder(turned, 'y', [x, 0.118, side * 0.505], 0.039, 0.032, 6)
    }
  }

  // Traction motor, axial cooling ribs, machined end bell and splined shaft.
  const y = 0.489,
    z = -0.024
  const motor = (color: number, x: number, radius: number, length: number) =>
    cylinder(color, 'x', [x, y, z], radius, length, 48)
  motor(recess, -0.27, 0.342, 0.932)
  polar(24, (c, s, a) => {
    const rib = new RoundedBoxGeometry(0.857, 0.065, 0.024, 1, 0.008).rotateX(a)
    add(rib, satin, [-0.27, y + c * 0.357, z + s * 0.357])
  })
  for (const x of [-0.696, 0.141]) {
    motor(cast, x, 0.393, 0.072)
    motor(turned, x - 0.026, 0.397, 0.016)
  }
  motor(gasket, -0.736, 0.377, 0.012)
  motor(satin, -0.765, 0.38, 0.048)
  motor(recess, -0.794, 0.286, 0.017)
  ring(turned, 'x', [-0.803, y, z], 0.295, 0.265, 0.032)
  polar(10, (c, s, a) => {
    const u = y + 0.339 * c,
      v = z + 0.339 * s
    cylinder(steel, 'x', [-0.796, u, v], 0.032, 0.016, 12)
    cylinder(turned, 'x', [-0.815, u, v], 0.021, 0.03, 6)
    add(new T.BoxGeometry(0.036, 0.147, 0.018).rotateX(a), cast, [-0.815, y + c * 0.205, z + s * 0.205])
  })
  motor(satin, -0.829, 0.154, 0.058)
  motor(steel, -0.866, 0.122, 0.026)
  ring(turned, 'x', [-0.882, y, z], 0.129, 0.089, 0.042)
  motor(gasket, -0.891, 0.087, 0.035)
  motor(recess, -0.977, 0.065, 0.171)
  polar(12, (c, s, a) => {
    add(new T.BoxGeometry(0.119, 0.014, 0.013).rotateX(a), satin, [-0.991, y + c * 0.066, z + s * 0.066])
  })
  motor(turned, -1.06, 0.061, 0.013)
  motor(socket, -1.067, 0.027, 0.005)

  // The reducer has a stepped casting and a separate bolted bearing carrier.
  const profile = new T.Shape()
  profile.moveTo(0.177, 0.726)
  profile.lineTo(0.205, 0.316)
  profile.lineTo(0.414, 0.183)
  profile.quadraticCurveTo(0.735, 0.009, 0.95, 0.246)
  profile.quadraticCurveTo(1.113, 0.466, 0.934, 0.698)
  profile.lineTo(0.784, 0.823)
  profile.lineTo(0.606, 0.864)
  profile.lineTo(0.244, 0.819)
  profile.closePath()
  function casting(color: number, start: number, depth: number, bevel: number) {
    const g = new T.ExtrudeGeometry(profile, {
      depth,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 2,
      curveSegments: 8,
    })
    add(g, color, [0, 0, start])
  }
  casting(cast, -0.372, 0.635, 0.024)
  casting(gasket, 0.284, 0.014, 0.014)
  casting(satin, 0.311, 0.035, 0.018)
  const gx = 0.683,
    gy = 0.458
  for (const [x, h] of [
    [0.239, 0.69],
    [0.268, 0.349],
    [0.491, 0.194],
    [0.75, 0.146],
    [0.951, 0.324],
    [0.969, 0.593],
    [0.768, 0.779],
    [0.555, 0.805],
  ]) {
    const dx = x - gx,
      dy = h - gy
    const rib = new T.BoxGeometry(Math.hypot(dx, dy), 0.026, 0.053).rotateZ(Math.atan2(dy, dx))
    add(rib, cast, [(x + gx) / 2, (h + gy) / 2, 0.381])
    cylinder(cast, 'z', [x, h, 0.377], 0.043, 0.074, 16)
    cylinder(steel, 'z', [x, h, 0.425], 0.024, 0.022, 6)
  }
  const flange = (color: number, front: number, outer: number, inner: number, depth: number) =>
    ring(color, 'z', [gx, gy, front], outer, inner, depth)
  flange(recess, 0.413, 0.255, 0.084, 0.119)
  flange(turned, 0.468, 0.257, 0.222, 0.044)
  flange(bracket, 0.487, 0.21, 0.083, 0.06)
  flange(satin, 0.532, 0.197, 0.103, 0.05)
  flange(turned, 0.568, 0.125, 0.095, 0.056)
  cylinder(socket, 'z', [gx, gy, 0.405], 0.087, 0.077)
  polar(8, (c, s) => {
    const u = gx + c * 0.161,
      v = gy + s * 0.161
    cylinder(recess, 'z', [u, v, 0.56], 0.024, 0.011, 12)
    cylinder(socket, 'z', [u, v, 0.569], 0.016, 0.012, 6)
  })

  // Inverter cold plate, gasket, ribbed case and flat cover.
  box(recess, [0, 0.857, 0], [1.096, 0.086, 0.832], 0.03)
  box(cast, [0, 0.956, 0], [1.016, 0.165, 0.746], 0.036)
  for (const side of [-1, 1]) {
    for (let i = -3; i <= 3; i++)
      box(satin, [0.508 * side, 0.954, 0.084 * i], [0.042, 0.153, 0.025], 0.006)
    for (let i = 0; i < 6; i++)
      box(satin, [0.025 + i * 0.08, 0.954, 0.375 * side], [0.022, 0.144, 0.038], 0.005)
  }
  box(satin, [0, 1.027, 0], [1.073, 0.029, 0.794], 0.014)
  box(gasket, [0, 1.049, 0], [1.064, 0.021, 0.787], 0.01)
  box(satin, [0, 1.078, 0], [1.076, 0.044, 0.8], 0.02)
  box(bracket, [0.239, 0.951, 0.403], [0.362, 0.111, 0.027], 0.009)
  box(cyan, [0.115, 0.951, 0.42], [0.068, 0.067, 0.009])
  for (const i of [0, 1, 2]) {
    box(i ? satin : cyan, [0.278, 0.977 - 0.026 * i, 0.42], [i === 2 ? 0.145 : 0.204, 0.012, 0.009])
  }

  // Tool centres. The lid is at 1.100 and only the four socket heads reach 1.130.
  for (const x of [-0.44, 0.44]) {
    for (const z of [-0.31, 0.31]) {
      cylinder(steel, 'y', [x, 1.103, z], 0.056, 0.006, 20)
      cylinder(turned, 'y', [x, 1.117, z], 0.043, 0.022, 6)
      cylinder(socket, 'y', [x, 1.129, z], 0.02, 0.002, 6)
    }
  }

  // Twin shrouded HV connectors loop down to the motor terminal box.
  box(steel, [-0.268, 0.95, 0.392], [0.406, 0.141, 0.085], 0.02)
  box(bracket, [0.067, 0.481, 0.387], [0.319, 0.195, 0.133], 0.022)
  for (const side of [-1, 1]) {
    const inlet = -0.265 + side * 0.087,
      outlet = 0.067 + side * 0.073
    cylinder(boot, 'z', [inlet, 0.949, 0.454], 0.071, 0.061, 10)
    cylinder(hv, 'z', [inlet, 0.949, 0.493], 0.064, 0.068, 10)
    cylinder(gasket, 'z', [inlet, 0.949, 0.534], 0.048, 0.034, 12)
    cylinder(hv, 'z', [outlet, 0.481, 0.469], 0.061, 0.087, 10)
    cylinder(boot, 'z', [outlet, 0.481, 0.522], 0.049, 0.023, 10)
    const points: Point[] = [
      [inlet, 0.949, 0.54],
      [inlet, 0.932, 0.614],
      [inlet + 0.03, 0.827, 0.662],
      [outlet - 0.066, 0.583, 0.643],
      [outlet, 0.497, 0.603],
      [outlet, 0.481, 0.518],
    ]
    const cable = new T.CatmullRomCurve3(points.map((p) => new T.Vector3(...p)))
    add(new T.TubeGeometry(cable, 22, 0.035, 10, false), hv, [0, 0, 0])
  }

  for (const [parts, metalness, roughness] of [
    [metals, 0.39, 0.4],
    [plastics, 0.05, 0.52],
  ] as const) {
    const surface = new T.MeshStandardMaterial({ vertexColors: true, metalness, roughness })
    const mesh = new T.Mesh(mergeGeometries(parts), surface)
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
  }
}
