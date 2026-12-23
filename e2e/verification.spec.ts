import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { defaultSource } from '../shared/engine.ts'
import { previewScans, type SilJob } from '../shared/sil.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const click = (page: Page, name: string) => button(page, name).click()
const jsonFile = (data: unknown) => ({
  name: 'input.json',
  mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify(data)),
})
const missing = '作业机器人 · RobotDone 缺失'

async function download(page: Page, name: string) {
  const event = page.waitForEvent('download')
  await click(page, name)
  return JSON.parse(await readFile(await (await event).path(), 'utf8'))
}
test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await click(page, '工程验证')
  await expect(button(page, '运行闭环')).toBeEnabled()
})

test('闭环从零拍开始，回到程序图时第 225 拍映射到单块第 226 拍', async ({ page }) => {
  const timeline = page.getByLabel('闭环回放位置')
  await click(page, '运行闭环')
  await timeline.press('End')
  await expect(timeline).toHaveValue('700')
  await page.getByText('全部变量 · 第 700 拍').click()
  await expect(page.getByText('CycleCount = 2', { exact: true })).toBeVisible()
  await page.getByLabel('故障场景').selectOption({ label: missing })
  await expect(timeline).toHaveCount(0)
  await click(page, '运行闭环')
  await expect(timeline).toHaveValue('225')
  await expect(page.getByText('反馈不符', { exact: true })).toBeVisible()
  await expect(page.getByText(/第 260 拍出现报警/)).toBeVisible()
  await click(page, '在图中回放')
  await expect(page.getByLabel('回放拍次', { exact: true })).toHaveValue('226')
  await expect(page.getByLabel('图形离线监测')).toContainText('0 拍偏差')
  await click(page, '工程验证')
  await expect(timeline).toHaveValue('225')
})

test('映射校验、配置指纹与实测延时应用均只影响试验副本', async ({ page }) => {
  await click(page, '设备映射')
  const pins = page.getByLabel('设备反馈 3', { exact: true })
  await pins.selectOption('Clamped')
  await expect(page.getByText('Clamped 只能由一台设备写入')).toBeVisible()
  await expect(button(page, '保存配置')).toBeDisabled()
  await pins.selectOption('RobotDone')
  const delay = page.getByLabel('设备延时 3', { exact: true })
  await delay.fill('2040')
  const config = await download(page, '保存配置')
  expect(config.plan.devices[2]).toMatchObject({ feedback: 'RobotDone', delayMs: 2040 })
  await click(page, '重新识别')
  await expect(delay).toHaveValue('2300')
  const file = page.getByLabel('验证配置文件')
  await file.setInputFiles(jsonFile({ ...config, digest: '0'.repeat(64) }))
  await expect(page.getByText(/指纹不匹配/)).toBeVisible()
  await expect(delay).toHaveValue('2300')
  await file.setInputFiles(jsonFile(config))
  await expect(delay).toHaveValue('2040')
  await click(page, '实测校准')
  await click(page, '载入校准样例')
  const robot = page.getByRole('row').filter({ hasText: 'RobotReq' })
  await expect(robot).toContainText('2040 → 2100 ms')
  await expect(robot).toContainText('100 → 40 ms')
  await robot.getByRole('button', { name: '应用到副本' }).click()
  await click(page, '设备映射')
  await expect(delay).toHaveValue('2100')
  await click(page, '程序开发')
  await click(page, '源码')
  await expect(page.getByLabel('PLC 源码')).toHaveValue(defaultSource('tia'))
})

test('候选程序回归区分同输入和独立闭环，首差可回到图形回放', async ({ page }) => {
  await page.getByLabel('故障场景').selectOption({ label: missing })
  await click(page, '候选回归')
  await page.getByLabel('候选超时').fill('2980')
  await click(page, '从原版生成超时候选')
  await click(page, '批量回归')
  await expect(page.getByText(/固定输入第 259 拍首次不同/)).toBeVisible({ timeout: 15000 })
  const report = await download(page, '导出对照报告')
  expect(report.source).toBe(defaultSource('tia'))
  expect(report.candidate).toBe(defaultSource('tia', 2980))
  expect(report.results.length).toBeGreaterThanOrEqual(16)
  expect(report.results[0]).toMatchObject({
    fixed: { count: 442, first: { tick: 259 } },
    independent: { first: { tick: 259 } },
    beforeAlarm: 260,
    afterAlarm: 259,
  })
  await expect(button(page, '另存为候选工位')).toBeDisabled()
  await click(page, '原图对照候选')
  await expect(page.getByLabel('回放拍次', { exact: true })).toHaveValue('260')
  await expect(page.getByLabel('图形离线监测')).toContainText('442 拍偏差')
})

test('原厂对照接收故障试验输入，导入合成差异回执后回到原图', async ({ page }) => {
  await page.getByLabel('故障场景').selectOption({ label: missing })
  await click(page, '运行闭环')
  await click(page, '原厂重放此输入')
  await expect(button(page, '执行原厂联调')).toBeDisabled()
  const job: SilJob = await download(page, '导出任务')
  if (job.plan.kind !== 'replay') throw Error('必须导出固定输入')
  expect(job.plan.stimulus).toHaveLength(701)
  expect(job.plan.stimulus[225] & 4).toBe(0)
  const unrelated = structuredClone(job)
  if (unrelated.plan.kind !== 'replay') throw Error('缺少重放输入')
  unrelated.plan.stimulus[225] ^= 4
  const other = await previewScans(unrelated, defaultSource('tia'))
  await page.getByLabel('回执文件').setInputFiles(jsonFile({ job: unrelated, run: other }))
  await expect(page.getByText(/回执与当前工程验证输入不一致/)).toBeVisible()
  const run = await previewScans(job, defaultSource('tia'))
  run.identity = '本地合成回执'
  run.output[259] ^= 4
  await page.getByLabel('回执文件').setInputFiles(jsonFile({ job, run }))
  await expect(page.getByLabel('联调游标')).toHaveValue('259')
  await expect(page.getByText(/来源未认证/)).toBeVisible()
  await click(page, '图形回放')
  await expect(page.getByLabel('回放拍次', { exact: true })).toHaveValue('260')
  await expect(page.getByLabel('图形离线监测')).toContainText('1 拍偏差')
})

test('图纸点位可跳转当前块，并在返回后按独立变量表核对并导出完整报告', async ({ page }) => {
  await click(page, '图纸比对')
  await page.getByLabel('选择 EPLAN 图纸或连接点表').setInputFiles('examples/eplan-io.csv')
  const row = page.getByRole('row').filter({ hasText: 'RobotDone' })
  await expect(row).toContainText('方向不同')
  await row
    .getByRole('button', { name: /网络 .*行/ })
    .first()
    .click()
  await expect(page.locator('.lad-network:focus')).toContainText('RobotDone')
  await click(page, '工程验证')
  await row.getByRole('button', { name: /声明行/ }).click()
  const area = page.getByLabel('PLC 源码')
  await expect(area).toBeVisible()
  await expect
    .poll(() =>
      area.evaluate((node: HTMLTextAreaElement) =>
        node.value.slice(node.selectionStart, node.selectionEnd),
      ),
    )
    .toContain('RobotDone')
  await click(page, '工程验证')
  await expect(row).toContainText('方向不同')
  await page.getByLabel('选择 PLC 变量表').setInputFiles('examples/eplan-plc-tags.csv')
  for (const label of ['冲突 4', '仅图纸 1', '仅 PLC 1', '字段相符 7'])
    await expect(button(page, label)).toBeVisible()
  await click(page, '冲突 4')
  await page.getByLabel('搜索图纸点位').fill('-A21')
  await expect(row).toContainText('%Q1.2')
  const report = await download(page, '导出完整比对报告')
  expect(report.rows).toHaveLength(13)
  expect(report.variableTableSha256).toMatch(/^[a-f0-9]{64}$/)
})

test('窄屏可达各试验页，PDF 文字层识别保留待核实状态与原图', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const tab of ['设备映射', '闭环试验', '候选回归', '实测校准', '图纸比对']) {
    await click(page, tab)
    await expect(button(page, tab)).toHaveAttribute('aria-pressed', 'true')
    expect(
      await page.locator('.ev-body').evaluate((e) => e.scrollWidth - e.clientWidth),
      tab,
    ).toBeLessThanOrEqual(1)
  }
  const uploads: string[] = []
  page.on('request', (req) => {
    if (req.method() === 'POST') uploads.push(req.url())
  })
  await page.getByLabel('选择 PLC 变量表').setInputFiles('examples/eplan-plc-tags.csv')
  await page.getByLabel('选择 EPLAN 图纸或连接点表').setInputFiles('examples/eplan-sample.pdf')
  await expect(page.getByText(/PDF 共 2 页/)).toBeVisible({ timeout: 12000 })
  await expect(button(page, '待核实 7')).toBeVisible()
  await expect(button(page, '字段相符 0')).toBeVisible()
  await button(page, '原图第 2 页').first().click()
  await expect(page.getByLabel('PDF 第 2 页')).toBeVisible()
  await click(page, '关闭原图')
  expect(uploads).toEqual([])
  expect(
    await page.locator('.ev-body').evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(1)
})

test('模型建议仅在确认后加入试验，诊断含失败拍次，候选不覆盖原块', async ({ page }) => {
  // Intercept the model at the UI boundary. No prompts or plant data leave this process.
  const calls: string[] = []
  let diagnosisTick: number | undefined
  await page.route('**/api/status', (route) =>
    route.fulfill({ json: { model: true, lab: false, vendor: false, sil: false } }),
  )
  await page.route('**/api/verification/advice', (route) => {
    const body = route.request().postDataJSON()
    calls.push(body.mode)
    if (body.mode === 'scenarios')
      return route.fulfill({
        json: {
          message: '合成故障建议',
          scenarios: [
            {
              name: '模拟模型丢反馈',
              fault: { kind: 'missing', deviceId: 'RobotDone', startTick: 220, endTick: 275 },
            },
          ],
        },
      })
    diagnosisTick = body.finding?.tick
    return route.fulfill({ json: { message: '合成修改建议', candidate: defaultSource('tia', 2980) } })
  })
  await page.reload()
  await click(page, '工程验证')
  await page.locator('.ev-advisor summary').click()
  const mode = page.getByLabel('模型任务')
  await mode.selectOption('scenarios')
  expect(calls).toEqual([])
  await click(page, '请求模型')
  await expect(button(page, '加入场景列表')).toBeVisible()
  const scenario = page.getByLabel('故障场景')
  await expect(scenario.locator('option:checked')).toHaveText('正常闭环')
  await click(page, '加入场景列表')
  await expect(scenario.locator('option:checked')).toHaveText('模拟模型丢反馈')
  await mode.selectOption('review')
  await expect(button(page, '请求模型')).toBeDisabled()
  await click(page, '运行闭环')
  await click(page, '请求模型')
  await click(page, '载入候选区')
  expect(calls).toEqual(['scenarios', 'review'])
  expect(diagnosisTick).toBe(225)
  await click(page, '对照当前工况')
  await expect(page.getByText(/固定输入第 259 拍首次不同/)).toBeVisible()
  await click(page, '程序开发')
  await click(page, '源码')
  await expect(page.getByLabel('PLC 源码')).toHaveValue(defaultSource('tia'))
})

test('候选工位继承已核对的故障和延时，原工位仍保留', async ({ page }) => {
  await click(page, '设备映射')
  await page.getByLabel('设备延时 3', { exact: true }).fill('2180')
  await click(page, '闭环试验')
  await page.getByLabel('故障场景').selectOption({ label: missing })
  await click(page, '候选回归')
  await click(page, '从原版生成超时候选')
  await click(page, '对照当前工况')
  await page.getByRole('checkbox', { name: /已查看差异/ }).check()
  await click(page, '另存为候选工位')
  await click(page, '工程验证')
  await expect(page.getByLabel('故障场景').locator('option:checked')).toHaveText(missing)
  await click(page, '设备映射')
  await expect(page.getByLabel('设备延时 3', { exact: true })).toHaveValue('2180')
  await page.getByLabel('设备延时 3', { exact: true }).fill('2200')
  await page.locator('header .project').click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /ST-20 托盘转运站 TIA Portal$/ })
    .click()
  await click(page, '工程验证')
  await expect(page.getByLabel('故障场景').locator('option:checked')).toHaveText(missing)
  await click(page, '设备映射')
  await expect(page.getByLabel('设备延时 3', { exact: true })).toHaveValue('2180')
  await click(page, '程序开发')
  await click(page, '源码')
  await expect(page.getByLabel('PLC 源码')).toHaveValue(defaultSource('tia'))
})

test('工装联动使用设备物理进度，行程和重叠提示可按绑定文件恢复', async ({ page }) => {
  await click(page, '三维联动')
  await click(page, '运行闭环')
  const time = page.getByLabel('闭环回放位置')
  await time.fill('110')
  const stroke = page.getByLabel('运动行程')
  await expect(stroke).toHaveValue('116')
  await expect(page.getByText(/本拍包围盒重叠 0 对/)).toBeVisible()
  await stroke.fill('160')
  await expect(page.getByText(/本拍包围盒重叠 2 对/)).toBeVisible()
  const saved = await download(page, '导出机械绑定（不含几何）')
  await click(page, '恢复工装样例')
  await expect(stroke).toHaveValue('116')
  await page.getByLabel('机械绑定文件').setInputFiles(jsonFile(saved))
  await expect(stroke).toHaveValue('160')
})
