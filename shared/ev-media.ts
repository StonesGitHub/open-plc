// Only checked-in files are eligible for selection. Never use a URL from a query string as media.
export type ProductionMedia = {
  file: string
  title: string
  credit: string
  source: string
  note: string
  // Seconds in the original, before transcoding to silent WebM.
  clip?: [number, number]
}

const gyor =
  'https://www.audi.com/en/media-releases/audi-begins-production-of-electric-motors-for-the-ppe-in-gyor-15690'
const zwickau = 'https://www.volkswagen-newsroom.com/en/images/detail/automotive-plant-zwickau-'
const vwFilm =
  'https://www.volkswagen-newsroom.com/en/videos-and-footage/volkswagen-zwickau-id-5-in-series-production-transformation-to-100-e-plant-completed-6007'

export const driveAssembly: ProductionMedia = {
  file: 'gyor-drive.jpg',
  title: '奥迪 PPE · 电驱装配',
  credit: 'AUDI AG · A235949',
  source: gyor,
  note: '匈牙利杰尔。电驱壳体有清晰的外缘，可观察工件与工具的相对位置。',
}
export const axleRobot: ProductionMedia = {
  file: 'gyor-robot.jpg',
  title: '奥迪 PPE · 电驱翻转',
  credit: 'AUDI AG · A235948',
  source: gyor,
  note: '匈牙利杰尔。机器人翻转电驱总成，单张照片无法确定关节轨迹。',
}
export const evMedia: ProductionMedia[] = [
  driveAssembly,
  axleRobot,
  {
    file: 'gyor-motor.webm',
    title: '奥迪 Q6 e-tron · 电驱生产',
    credit: 'AUDI AG · 6900',
    source:
      'https://www.audi.com/en/videos/video/audi-q6-e-tron-electric-drive-systems-production-at-gyor-site-footage-6900',
    clip: [4, 11.6],
    note: '匈牙利杰尔。观察工装与电机部件的相对运动。片中没有标尺或开关信号。',
  },
  {
    file: 'zwickau-body.jpg',
    title: '大众 · 车身机器人',
    credit: 'Volkswagen AG · DB2026FA00031',
    source: zwickau + '88498',
    note: '德国茨维考。观察机械臂、车身和围栏。照片未注明具体车型。',
  },
  {
    file: 'zwickau-assembly.jpg',
    title: '大众 · 总装输送',
    credit: 'Volkswagen AG · DB2026FA00017',
    source: zwickau + '88484',
    note: '德国茨维考。可框选车身下方的橙色载具，练习用平移轴表示输送。照片未注明具体车型。',
  },
  {
    file: 'zwickau-robots.webm',
    title: '大众 ID.5 投产 · 产线设备',
    credit: 'Volkswagen AG · V2022NR0019',
    source: vwFilm,
    clip: [13.08, 16.92],
    note: '德国茨维考工厂改造片段。设备转运、机器人和操作员分属不同镜头，无法据此计算连续行程。',
  },
  {
    file: 'zwickau-inspection.webm',
    title: '大众 ID.5 投产 · 总装与检查',
    credit: 'Volkswagen AG · V2022NR0019',
    source: vwFilm,
    clip: [51, 53.2],
    note: '德国茨维考。总装与灯光检查的剪辑画面，仅用于观察工序。视频标题指投产事件，不能认定每辆车的型号。',
  },
]
