import { test, expect, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHandler } from '../bridge/host.ts'
import type { Job, TiaQuery } from '../bridge/protocol.ts'
import { defaultSource } from '../shared/engine.ts'

const archive = Buffer.from('synthetic-v20-for-test-only')
const host = '127.0.0.1'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).first()
async function upload(p: Page, bytes = archive) {
  await p
    .locator('.drop input')
    .setInputFiles({ name: 'Fixture.zap20', mimeType: 'application/octet-stream', buffer: bytes })
  await expect(p.locator('.modal h3').filter({ hasText: 'Fixture.zap20' })).toBeVisible()
}

test('没有工程站时保留 TIA 原包，可稍后配置，不把模板当作导入的源码', async ({ page: p }) => {
  await p.goto('/')
  await button(p, '导入工程').click()
  await upload(p)
  await expect(button(p, '读取博途块清单')).toBeDisabled()
  await button(p, '仅打开原工程').click()
  await expect(p.getByLabel('PLC 源码')).toHaveValue('')
  await button(p, '厂商编译').click()
  await expect(button(p, '开始编译')).toBeDisabled()
})

// Exercise the real browser, SQLite storage, server, protocol and HTTP bridge.
// Only the proprietary Windows worker is replaced by known synthetic data.
test('TIA 原包校验、跨 PLC 搜索、保护块、只读预览、重载和候选目标', async ({ page: p }) => {
  const token = randomBytes(32).toString('hex')
  const digest = createHash('sha256').update(archive).digest('hex')
  const queries: TiaQuery[] = []
  const builds: Job[] = []
  const target = { plc: 'PLC_02', groups: ['装配线', '托盘'], block: 'FB_PackCell' }
  const item = { ...target, language: 'SCL', readable: true, note: '' }
  const source = defaultSource('tia')
  const lad = { ...item, plc: 'PLC_01', language: 'LAD', block: 'FB_Motor' }
  const graph = { ...item, plc: 'PLC_01', language: 'GRAPH', block: 'FB_Flow' }
  const fixture = createServer(
    makeHandler(
      token,
      [digest],
      async (job) => {
        builds.push(job)
        return { ok: false, applied: !!job.source, log: '示范编译诊断' }
      },
      async (job) => {
        queries.push(job.query)
        if (job.query.action === 'catalog')
          return {
            action: 'catalog',
            items: [
              lad,
              graph,
              { ...item, plc: 'PLC_01' },
              item,
              { ...item, block: 'Protected', readable: false, note: '受保护' },
            ],
          }
        if (job.query.block === lad.block)
          return {
            action: 'read',
            item: lad,
            source: await readFile('examples/FB_Motor.LAD.xml', 'utf8'),
          }
        if (job.query.block === graph.block)
          return {
            action: 'read',
            item: graph,
            source: await readFile('examples/FB_Flow.GRAPH.xml', 'utf8'),
          }
        return { action: 'read', item, source }
      },
    ),
  )
  fixture.listen(0, host)
  await once(fixture, 'listening')
  const addr = fixture.address()
  if (!addr || typeof addr === 'string') throw Error('回环地址无效')
  const socket = createServer()
  socket.listen(0, host)
  await once(socket, 'listening')
  const slot = socket.address()
  if (!slot || typeof slot === 'string') throw Error('工作区端口无效')
  socket.close()
  await once(socket, 'close')
  const dir = await mkdtemp(join(tmpdir(), 'tia-ui-test-'))
  const server = spawn(process.execPath, ['server/main.ts', '--production'], {
    env: {
      PORT: String(slot.port),
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      PLC_DATA_DIR: dir,
      PLC_BRIDGE_URL: 'http://' + host + ':' + addr.port,
      PLC_BRIDGE_TOKEN: token,
    },
  })
  try {
    await once(server.stdout, 'data', { signal: AbortSignal.timeout(8000) })
    await p.goto('http://' + host + ':' + slot.port)
    await button(p, '导入工程').click()
    await upload(p, Buffer.from('unapproved'))
    await button(p, '读取博途块清单').click()
    await expect(p.locator('.tia-blocks')).toContainText('403')
    expect(queries).toHaveLength(0)
    await upload(p)
    await button(p, '读取博途块清单').click()
    await expect(p.getByRole('button', { name: /Protected/ })).toBeDisabled()
    await p.locator('.tia-list button').filter({ hasText: 'FB_Flow' }).click()
    await expect(p.getByLabel('博途 GRAPH 步序')).toContainText('夹紧')
    await expect(button(p, '在新工位打开此块')).toHaveCount(0)
    await p.locator('.tia-list button').filter({ hasText: 'FB_Motor' }).click()
    await expect(p.getByLabel('离线逻辑预览')).toBeVisible()
    await expect(button(p, '保存博途 XML')).toBeVisible()
    expect(queries.splice(1).map((q) => q.action === 'read' && q.block)).toEqual([
      graph.block,
      lad.block,
    ])
    await p.getByLabel('搜索博途块').fill('plc_02')
    await expect(p.locator('.tia-list button')).toHaveCount(2)
    await p.locator('.tia-list button').filter({ hasText: 'FB_PackCell' }).click()
    await expect(p.locator('.tia-blocks pre')).toContainText('FUNCTION_BLOCK')
    expect(queries).toEqual([{ action: 'catalog' }, { action: 'read', ...target }])
    expect(builds).toHaveLength(0)
    await button(p, '在新工位打开此块').click()
    await expect(p.getByLabel('PLC 源码')).toHaveValue(source)
    await p.reload()
    await button(p, '程序开发').click()
    await expect(p.getByLabel('PLC 源码')).toHaveValue(source)
    await button(p, '厂商编译').click()
    await expect(p.getByLabel(/PLC 软件名/)).toHaveValue('PLC_02')
    await expect(p.getByRole('dialog')).toContainText('PLC_02/装配线/托盘/FB_PackCell.scl')
    await p.getByLabel('编译范围').selectOption('1')
    await button(p, '开始编译').click()
    await expect(p.getByRole('dialog')).toContainText('示范编译诊断')
    expect(builds).toEqual([{ vendor: 'tia', kind: 'zap20', bytes: archive, target: 'PLC_02', source }])
  } finally {
    fixture.closeAllConnections()
    fixture.close()
    if (server.exitCode === null && server.signalCode === null) {
      const done = once(server, 'exit')
      server.kill()
      await done
    }
    await rm(dir, { recursive: true, force: true })
  }
})
