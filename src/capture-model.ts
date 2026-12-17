export type CapturedPart = {
  image: HTMLCanvasElement
  x: number
  y: number
  width: number
  height: number
  widthMm: number
  depthMm: number
}

// Orthographic synthetic fixture, two pixels per millimetre.
export function exampleClamp(): CapturedPart {
  const image = document.createElement('canvas')
  image.width = 960
  image.height = 540
  const c = image.getContext('2d')!
  function plate(x: number, y: number, w: number, h: number, colors: string[]) {
    const g = c.createLinearGradient(x, y, x, y + h)
    colors.forEach((v, i) => g.addColorStop(i / (colors.length - 1), v))
    c.fillStyle = g
    c.fillRect(x, y, w, h)
  }
  const steel = ['#f4fbff', '#899cad', '#cad4de', '#687786']
  plate(0, 0, 960, 540, ['#f4f5f6', '#d9dfe4'])
  for (const y of [136, 360]) {
    plate(45, y, 870, 44, steel)
    for (let x = 72; x < 910; x += 64) {
      c.fillStyle = '#253345'
      c.beginPath()
      c.arc(x, y + 22, 7, 0, 2 * Math.PI)
      c.fill()
    }
  }
  plate(60, 206, 225, 128, steel)
  plate(280, 244, 110, 52, steel)
  plate(710, 125, 110, 290, steel)
  plate(390, 125, 160, 290, ['#ffc875', '#f3a431', '#d88313'])
  for (const x of [430, 510, 765])
    for (const y of [158, 382]) {
      c.fillStyle = '#334252'
      c.beginPath()
      c.arc(x, y, 15, 0, Math.PI * 2)
      c.fill()
      c.fillStyle = '#9dafbd'
      c.fillRect(x - 8, y - 2, 16, 4)
    }
  c.fillStyle = '#49596a'
  c.font = 'bold 22px monospace'
  c.fillText('CLAMP   /   01', 48, 73)
  c.fillRect(710, 474, 160, 4)
  c.fillText('80 mm', 758, 464)
  return { image, x: 390, y: 125, width: 160, height: 290, widthMm: 80, depthMm: 45 }
}

export function measureTravel(
  home: CapturedPart,
  end: Pick<CapturedPart, 'x' | 'y' | 'width' | 'height'>,
  seconds: number,
) {
  if (!(seconds > 0)) throw Error('请选择起点之后的到位帧')
  const dx = end.x + end.width / 2 - home.x - home.width / 2
  const dy = end.y + end.height / 2 - home.y - home.height / 2
  if (dx <= 0) throw Error('到位框应在起点右侧')
  if (
    Math.abs(dy) > Math.max(3, home.height * 0.1) ||
    Math.abs(end.width - home.width) > Math.max(3, home.width * 0.1) ||
    Math.abs(end.height - home.height) > Math.max(3, home.height * 0.1)
  )
    throw Error('两帧框尺寸或高度差异过大，请固定机位并框选同一部件')
  const distance = (dx * home.widthMm) / home.width
  const strokeMm = Number(distance.toFixed(2)),
    speedMmS = Number((distance / seconds).toFixed(2))
  if (!(strokeMm > 0 && speedMmS > 0 && strokeMm <= 100000 && speedMmS <= 100000))
    throw Error('估算结果超出范围，请检查框选与时间')
  return { strokeMm, speedMmS }
}
