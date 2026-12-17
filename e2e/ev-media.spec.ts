import { test, expect } from '@playwright/test'
import { evMedia } from '../shared/ev-media.ts'

test('奥迪电驱轮廓套用同一 OP40，切换上海案例清空状态', async ({ page }) => {
  await page.goto('/?demo=ev')
  const select = page.getByLabel('工位影像')
  await expect(select).toHaveValue('gyor-drive.jpg')
  await expect(page.locator('.cap-lab')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(page.locator('.du-photos svg')).toHaveAttribute('viewBox', '0 0 960 640')
  await page.getByRole('button', { name: '按轮廓生成三维简模' }).click()
  const model = page.locator('.cap-stage canvas')
  await expect(model).toBeVisible()
  await expect(model).toHaveAccessibleName(/奥迪杰尔/)
  await expect(page.locator('.cap-view')).toHaveCSS('background-image', /radial-gradient/)
  await page.getByLabel('DU 影像逐拍回看').fill('90')
  await expect(page.locator('.cap-signals b')).toHaveText(['1', '60', '1', '1', '0'])
  await page.getByRole('button', { name: '查看结果' }).click()
  await expect(page.locator('.cap-stage')).toContainText('已放行 1 件')
  await page.getByLabel('DU 影像逐拍回看').fill('200')
  if (process.env.AUDI_SCREENSHOT) await page.screenshot({ path: process.env.AUDI_SCREENSHOT })
  await select.selectOption('drive.jpg')
  await expect(model).toHaveCount(0)
  await expect(page.locator('.du-photos svg')).toHaveAttribute('viewBox', '0 0 1024 683')
  await expect(page.getByRole('button', { name: '按轮廓生成三维简模' })).toBeEnabled()
})

test('车企素材本地解码、预览、暂停选帧、框选并带入 PLC 单步', async ({ page }) => {
  test.setTimeout(60000)
  await page.goto('/')
  await page.getByRole('button', { name: '影像建模' }).click()
  const select = page.getByLabel('工位影像')
  const canvas = page.getByLabel('框选运动件')
  const ready = async () => {
    await expect(canvas).toBeVisible()
    await expect(canvas.locator('..')).toHaveCSS('opacity', '1')
  }
  const frame = () => canvas.evaluate((el) => (el as HTMLCanvasElement).toDataURL('image/jpeg', 0.1))
  for (const item of evMedia) {
    await select.selectOption(item.file)
    await ready()
    await expect(page.locator('.ci-hint a')).toHaveAttribute('href', item.source)
    if (item.clip) {
      const video = page.locator('.cap-preview video')
      await expect(video).toBeVisible()
      await expect(page.getByText('标记起点，测量行程和速度')).toHaveCount(0)
      const initial = await frame()
      const duration = await video.evaluate(async (el: HTMLVideoElement) => {
        await el.play()
        return el.duration
      })
      expect(duration).toBeCloseTo(item.clip[1] - item.clip[0], 2)
      await expect
        .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
        .toBeGreaterThan(0)
      await page.getByLabel('视频选帧').fill('1.5')
      await ready()
      await expect(video).toHaveJSProperty('paused', true)
      await expect(video).toHaveJSProperty('currentTime', 1.5)
      expect(await frame()).not.toBe(initial)
    } else {
      await expect(page.locator('.cap-preview img')).toHaveJSProperty('complete', true)
      expect(await canvas.evaluate((c) => (c as HTMLCanvasElement).width)).toBeGreaterThan(700)
    }
  }
  if (process.env.VW_SCREENSHOT) await page.screenshot({ path: process.env.VW_SCREENSHOT })
  const rect = (await canvas.boundingBox())!
  await page.mouse.move(rect.x + rect.width * 0.39, rect.y + rect.height * 0.27)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.7, rect.y + rect.height * 0.8)
  await page.mouse.up()
  await page.getByLabel('框宽（mm）').fill('80')
  await page.getByLabel('厚度（mm）').fill('30')
  await page.getByRole('button', { name: '生成 3D 模型' }).click()
  await expect(page.locator('.cap-view canvas')).toBeVisible()
  await page.getByRole('button', { name: '单步', exact: true }).click()
  await expect(page.locator('.cap-view').locator('..')).toContainText('1 拍')
  await select.selectOption('zwickau-assembly.jpg')
  await ready()
  await expect(page.getByLabel('框宽（mm）')).toHaveValue('')
  await expect(page.locator('.cap-view canvas')).toHaveCount(0)
  await expect(page.getByLabel('视频选帧')).toHaveCount(0)
})

test('大众总装照片可驱动 DU 教学单轴，并在切换素材后停止仿真', async ({ page }) => {
  await page.goto('/?demo=ev&media=zwickau-assembly.jpg')
  const canvas = page.getByLabel('框选运动件')
  await expect(canvas).toBeVisible()
  const rect = (await canvas.boundingBox())!
  await page.mouse.move(rect.x + rect.width * 0.26, rect.y + rect.height * 0.72)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.58, rect.y + rect.height * 0.89)
  await page.mouse.up()
  await page.getByLabel('框宽（mm）').fill('80')
  await page.getByLabel('厚度（mm）').fill('30')
  await page.getByRole('button', { name: '生成 3D 模型' }).click()
  await page.getByRole('button', { name: '运行一轮' }).click()
  await expect(page.locator('.cap-signals')).toContainText('输出 TightenReq')
  await expect(page.locator('.cap-stage:visible')).toContainText('本轮完成', { timeout: 15000 })
  await page.getByLabel('回看扫描拍').fill('90')
  await expect(page.locator('.cap-signals b')).toHaveText(['ON', '60.00', 'ON', 'ON', 'ON'])
  await page.getByLabel('工位影像').selectOption('gyor-motor.webm')
  await expect(page.locator('.cap-signals')).toHaveCount(0)
  await expect(page.getByLabel('视频选帧')).toBeVisible()
})

test('工程缺少影像标注时拒绝混用另一个工程的配置', async ({ page }) => {
  let imported = false
  page.on('request', (req) => {
    if (req.url().endsWith('/api/import')) imported = true
  })
  await page.route('**/demo/DU-SH.zip', (route) => route.fulfill({ path: 'public/demo/DU-01.zip' }))
  await page.goto('/?demo=ev')
  await expect(page.locator('.entry')).toContainText('扫描参数不一致')
  expect(imported).toBe(false)
})
