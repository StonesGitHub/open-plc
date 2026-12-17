import test from 'node:test'
import assert from 'node:assert/strict'
import { measureTravel } from '../src/capture-model.ts'

test('固定机位按两帧中心位移估算行程和平均速度', () => {
  const start = {
    image: {} as HTMLCanvasElement,
    x: 10,
    y: 20,
    width: 160,
    height: 80,
    widthMm: 80,
    depthMm: 40,
  }
  const end = { x: 169, y: 20, width: 162, height: 80 }
  assert.deepEqual(measureTravel(start, end, 0.8), { strokeMm: 80, speedMmS: 100 })
  for (const seconds of [0, -1, NaN]) assert.throws(() => measureTravel(start, end, seconds))
  for (const patch of [{ x: 0 }, { y: 60 }, { width: 210 }, { height: 50 }])
    assert.throws(() => measureTravel(start, { ...end, ...patch }, 0.8))
})
