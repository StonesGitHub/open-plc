import { expect, test, type Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'

const fixtures = join('artifacts', 'tiaconv-source', 'tests', 'fixtures')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
test('AP 引导用户选择数据库或工程文件夹', async ({ page }) => {
  await page.goto('/')
  await button(page, '导入工程').click()
  await page.locator('.drop input').setInputFiles({
    name: 'Cell.ap20',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('<Project/>'),
  })
  await expect(page.getByText(/单个 AP 文件通常只有工程入口/)).toBeVisible()
  await expect(button(page, '选择博途工程文件夹')).toBeEnabled()
})

test.describe('公开 V21 测试工程与本地 TIAconv', () => {
  test.skip(!existsSync(join(fixtures, 's15_motor')), 'npm run setup:tia 安装离线读取器和公开样本')
  test('读取目录，选择自保持网络，在图上单步，重载后再查看其他网络', async ({ page }) => {
    await page.goto('/')
    await button(page, '导入工程').click()
    await page.locator('input[webkitdirectory]').setInputFiles(join(fixtures, 's15_motor'))
    const catalog = page.getByRole('region', { name: '博途离线工程' })
    await expect(catalog).toBeVisible()
    await expect(catalog.locator('option:checked').nth(1)).toContainText('MotorLAD')
    await expect(button(page, '常开触点 interlock')).toBeVisible()
    if (process.env.TIA_SCREENSHOT)
      await page.screenshot({ path: join(process.env.TIA_SCREENSHOT, 'folder.png') })
    await button(page, '仅打开网络 1 的副本').click()
    await expect(page.getByLabel('PLC 源码')).toHaveValue(/#run := .*#start OR #run/)
    await button(page, '离线监测').click()
    for (const name of ['start', 'stop', 'interlock']) await button(page, name + ' 0').click()
    await button(page, '单步').click()
    await expect(button(page, '线圈 run')).toContainText('run = 1')
    await button(page, 'start 1').click()
    await button(page, '单步').click()
    await expect(button(page, '线圈 run')).toContainText('run = 1')
    await button(page, 'interlock 1').click()
    await button(page, '单步').click()
    await expect(button(page, '线圈 run')).toContainText('run = 0')
    await page.reload()
    await page.getByRole('button', { name: /工程块 · s15_motor/ }).click()
    await page.getByLabel('原始网络', { exact: true }).selectOption('2')
    await expect(page.getByLabel('原始网络接线图')).toBeVisible()
    await page.getByText('网络 3 · 指令与接线').click()
    await expect(catalog.getByText(/Add\[Int\].*MotorData/)).toBeVisible()
    await expect(catalog.getByRole('button', { name: /仅打开网络/ })).toHaveCount(0)
    await page.getByLabel('原始网络', { exact: true }).selectOption('1')
    await button(page, '仅打开网络 2 的副本').click()
    await expect(page.getByLabel('PLC 源码')).toHaveValue(/#delay\(IN := #run, PT := T#5S\)/)
  })
  test('ZIP 容器包裹真实数据库，受保护块仅列出名称，普通 FB 整块打开', async ({ page }) => {
    await page.goto('/')
    await button(page, '导入工程').click()
    const database = readFileSync(join(fixtures, 's14_code', 'System', 'PEData.plf'))
    const buffer = Buffer.from(zipSync({ 'Code/System/PEData.plf': database }))
    await page
      .locator('.drop input')
      .setInputFiles({ name: 'Code.zap21', mimeType: 'application/zip', buffer })
    const block = page.getByLabel('离线程序块')
    await block.selectOption('3')
    await expect(page.getByText('受保护，仅列出块名')).toBeVisible()
    await expect(button(page, '打开整块副本')).toHaveCount(0)
    await block.selectOption('1')
    await button(page, '打开整块副本').click()
    await expect(page.getByLabel('PLC 源码')).toHaveValue(/FUNCTION_BLOCK "ZZFB"/)
    await expect(button(page, '线圈 out1')).toBeVisible()
  })
})

test('公开 V20 分拣工程归档直接打开 LAD 并保留原始块', async ({ page }) => {
  test.skip(!process.env.TIA_TEST_ZAP20, '按 docs/tia-offline.md 设置公开样本路径')
  await page.goto('/')
  await button(page, '导入工程').click()
  await page.locator('.drop input').setInputFiles(process.env.TIA_TEST_ZAP20!)
  const catalog = page.getByRole('region', { name: '博途离线工程' })
  await expect(catalog).toContainText('5 个程序块 · 94 个变量 · 22 个数据块')
  await expect(catalog.locator('option:checked').nth(1)).toContainText('Panel')
  await expect(catalog.locator('.lad-preview')).toBeVisible()
  if (process.env.TIA_SCREENSHOT)
    await page.screenshot({ path: join(process.env.TIA_SCREENSHOT, 'v20.png') })
  await page.getByLabel('离线程序块').selectOption('0')
  await expect(page.getByLabel('原始网络接线图')).toBeVisible()
  if (process.env.TIA_SCREENSHOT)
    await page.screenshot({ path: join(process.env.TIA_SCREENSHOT, 'v20-wires.png') })
  await page.getByLabel('离线程序块').selectOption('1')
  await button(page, '仅打开网络 1 的副本').click()
  await expect(page.getByLabel('PLC 源码')).toHaveValue(/#Signal_1 := #M1/)
  await button(page, '厂商编译').click()
  await expect(page.getByLabel('编译范围').locator('option[value="1"]')).toHaveJSProperty(
    'disabled',
    true,
  )
})
