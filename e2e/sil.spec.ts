import { test, expect, type Page } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'
import { readFile } from 'node:fs/promises'
import { defaultSource } from '../shared/engine.ts'
import { previewScans, type SilJob, type SilRun } from '../shared/sil.ts'

const click = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).first().click()
async function download(p: Page, name: string) {
  const wait = p.waitForEvent('download')
  await click(p, name)
  const file = await wait
  return readFile(await file.path())
}
async function upload(p: Page, job: SilJob, run: SilRun) {
  await p.getByLabel('回执文件').setInputFiles({
    name: 'test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ job, run })),
  })
}
test('联调程序导出、离线回执校验、定位差异、交接及复验', async ({ page: p }) => {
  await p.goto('/')
  await click(p, '虚拟 PLC')
  await expect(p.getByText('执行原厂联调')).toBeDisabled()
  await expect(p.locator('.sil-result')).toContainText('本地参考波形')
  await expect(p.locator('.sil-result')).toContainText('701')
  const zip = unzipSync(await download(p, '导出联调程序'))
  expect(strFromU8(zip['FB_OpenPlcSil.scl'])).toContain('%IB7')
  await click(p, '输入重放')
  await expect(p.locator('.sil-result')).toContainText('504')
  const job: SilJob = JSON.parse((await download(p, '导出任务')).toString())
  expect(job.digest).toBe(JSON.parse(strFromU8(zip['manifest.json'])).digest)
  expect(job.plan.kind).toBe('replay')
  const run = await previewScans(job, defaultSource('tia'))
  run.identity = '本机测试回执'
  run.output[111] ^= 4
  await upload(p, job, { ...run, input: run.input.slice(0, -1) })
  await expect(p.getByRole('alert')).toContainText('不完整')
  await upload(p, job, run)
  await expect(p.locator('.sil-result')).toContainText('来源未认证')
  await expect(p.locator('.sil-result')).toContainText('1 / 3024')
  await expect(p.locator('.sil-conflict')).toContainText('机器人请求')
  await expect(p.getByLabel('联调游标')).toHaveValue('111')
  await click(p, '交接联调记录')
  await click(p, '创建交接单')
  await expect(p.locator('.review')).toContainText('本机测试回执')
  await click(p, '对比当前程序')
  await expect(p.locator('.compare')).toContainText('1 处差异')
  await click(p, '打开回放')
  await expect(p.locator('.sil-result')).toContainText('交接附件')
  await expect(p.locator('.sil-conflict')).toContainText('机器人请求')
  await click(p, '调试台')
  await expect(p.locator('.timer')).toHaveText('00:02.220')
})
test('TwinCAT 导出包含专用符号和程序，窄屏可访问闭环任务', async ({ page: p }) => {
  await p.goto('/')
  await click(p, '程序开发')
  await p.getByLabel('新建模板').selectOption('twincat')
  await click(p, '打开调试')
  await click(p, '虚拟 PLC')
  await expect(p.locator('.sil-page')).toContainText('TwinCAT Usermode')
  const zip = unzipSync(await download(p, '导出联调程序'))
  expect(strFromU8(zip['PRG_OpenPlcSil.TcPOU'])).toContain('GVL_OpenPlcSil.Response[15]')
  expect(strFromU8(zip['GVL_OpenPlcSil.TcGVL'])).toContain('Request : ARRAY[0..7]')
  await p.setViewportSize({ width: 390, height: 844 })
  await p.getByLabel('联调时长').selectOption('120')
  await expect(p.locator('.sil-result')).toContainText('6001')
  expect(
    await p.locator('.sil-grid').evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(1)
  const job = JSON.parse((await download(p, '导出任务')).toString())
  expect(job.plan.scans).toBe(6001)
})

for (const vendor of ['tia', 'twincat']) {
  test(vendor + ' · 先载入独立 IEC 证据，再导出并重新导入回执', async ({ page: p }) => {
    await p.goto('/')
    if (vendor === 'twincat') {
      await click(p, '程序开发')
      await p.getByLabel('新建模板').selectOption('twincat')
      await click(p, '打开调试')
    }
    await click(p, '虚拟 PLC')
    await click(p, '载入丢反馈示例')
    await expect(p.locator('.sil-result')).toContainText('未调用厂商运行时')
    await expect(p.getByLabel('联调游标')).toHaveValue('260')
    await expect(p.locator('.sil-result')).toContainText('0 / 4206')
    await expect(p.locator('.sil-metrics')).toContainText('5.20 s')
    const data = JSON.parse((await download(p, '导出回执')).toString())
    expect(data.job.vendor).toBe(vendor)
    await click(p, '返回设置')
    await upload(p, data.job, data.run)
    await expect(p.locator('.sil-result')).toContainText('来源未认证')
    await expect(p.getByLabel('联调游标')).toHaveValue('260')
  })
}
