import type { Settings, Frame } from './contract.ts'
import { createSimulation } from './engine.ts'
import { axleRobot, driveAssembly, evMedia } from './ev-media.ts'
import { periodMs } from './iec.ts'

// Only the pixel contour comes from the photo. All metric values are illustrative.
export const duPhoto = {
  folder: 'du-sh',
  title: '特斯拉上海 · 电驱总成',
  contextLabel: '上海电驱产线 · 第 500 万台电驱总成下线合影',
  article:
    'https://www.teslarati.com/tesla-giga-shanghai-celebrates-5-million-electric-drive-unit-milestone/',
  credit: 'Tesla China · TESLARATI 报道',
  image: 'drive.jpg',
  context: 'line.jpg',
  pixels: [1024, 683],
  outline: [
    [358, 280],
    [364, 249],
    [389, 230],
    [432, 218],
    [451, 197],
    [516, 167],
    [563, 148],
    [565, 126],
    [596, 140],
    [662, 119],
    [693, 103],
    [723, 101],
    [731, 118],
    [765, 130],
    [805, 164],
    [840, 232],
    [862, 281],
    [844, 300],
    [841, 364],
    [809, 402],
    [755, 382],
    [720, 350],
    [648, 348],
    [614, 316],
    [524, 292],
    [447, 307],
    [398, 313],
    [365, 300],
  ],
  widthMm: 252,
  depthMm: 78,
  axis: { strokeMm: 60, thresholdMm: 60, speedMmS: 100, jammed: false },
}
export type DuPhoto = typeof duPhoto
// Swap the visible part only. The two cases share one deliberately synthetic OP40 fixture.
export const audiPhoto: DuPhoto = {
  ...duPhoto,
  folder: 'ev',
  title: '奥迪杰尔 · PPE 电驱装配',
  contextLabel: '杰尔电驱产线 · 机器人翻转 PPE 电驱总成',
  article: driveAssembly.source,
  credit: 'AUDI AG · A235949 / A235948',
  image: driveAssembly.file,
  context: axleRobot.file,
  pixels: [960, 640],
  outline: [
    [445, 433],
    [509, 429],
    [507, 388],
    [546, 380],
    [548, 316],
    [559, 308],
    [559, 255],
    [542, 242],
    [541, 225],
    [601, 197],
    [666, 180],
    [695, 175],
    [727, 138],
    [790, 133],
    [799, 203],
    [778, 221],
    [782, 269],
    [773, 271],
    [781, 320],
    [803, 318],
    [803, 340],
    [789, 341],
    [799, 368],
    [817, 454],
    [817, 579],
    [739, 580],
    [721, 558],
    [674, 545],
    [570, 542],
    [544, 523],
    [513, 484],
    [446, 481],
  ],
}
export const scenarios = {
  normal: '正常首测',
  jam: '夹具卡死',
  lost: '到位断线',
  leak: '气密超限',
  retry: '同号复测',
}
export const caseManifest = { duPhoto, audiPhoto, scenarios, evMedia, periodMs }
export type CaseName = keyof typeof scenarios
export function caseTrace(source: string, settings: Settings, name: CaseName, photo = duPhoto) {
  if (!settings.du) throw Error('需要 DU 工位程序')
  const du = { ...settings.du, firstSerial: 2402, ngEvery: name === 'leak' ? 1 : 0 }
  const sim = createSimulation(
    source,
    { ...settings, du, missing: name === 'lost' ? ['Clamped'] : [], dropEvery: {} },
    { ...photo.axis, jammed: name === 'jam' },
  )
  const frames: Frame[] = [sim.frame]
  while (!sim.frame.io.Alarm && sim.frame.cycles === 0 && sim.frame.tick * periodMs < 60000)
    frames.push(sim.advance())
  return frames
}

export function firstClampTick(frames: readonly Frame[]) {
  return frames.find((f) => f.io.Clamp)?.tick
}
