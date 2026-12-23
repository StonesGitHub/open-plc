import { labReady, withLab, labConfig } from './job-lab.ts'
import { driveJob, validateRecord, jobController } from '../shared/job-engine.ts'
import { silReady, requestSil } from './sil.ts'
import { validateEvidence } from './evidence.ts'
import { authorize, loadMembers } from './members.ts'
import express from 'express'
import multer from 'multer'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { inspect, stationGraphic } from './importer.ts'
import { inspectProject } from './tia-offline.ts'
import { compileVendor, vendorReady, requestTiaSources } from './vendor.ts'
import { checkTiaQuery } from '../bridge/protocol.ts'
import { fieldStatus, startField } from './field.ts'
import { modelReady, propose, advise } from './agent.ts'
import type { Ticket } from '../shared/workspace.ts'

const app = express(),
  server = createServer(app)
const host = '127.0.0.1',
  port = Number(process.env.PORT ?? 4173)
const data = resolve(process.env.PLC_DATA_DIR ?? '.data')
mkdirSync(data, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(resolve(data, 'workspace.sqlite'))
db.exec(
  'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY,name TEXT, data BLOB); CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY,data TEXT)',
)
const upload = multer({ limits: { fileSize: 128 * 1024 * 1024, files: 1, fields: 1 } })
app.disable('x-powered-by')
app.use((req, res, next) => {
  const authority = req.get('host')
  const allowed = [host + ':' + port, 'localhost:' + port]
  if (!allowed.includes(authority ?? '')) return res.status(403).json({ error: '仅限本机工作区' })
  if (
    req.method !== 'GET' &&
    req.method !== 'HEAD' &&
    (req.get('x-workspace') !== 'studio' ||
      (req.get('origin') && req.get('origin') !== 'http://' + authority))
  )
    return res.status(403).json({ error: '来源无效' })
  next()
})
app.use('/api', express.json({ limit: '6mb' }), (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
})
const members = loadMembers(process.env.PLC_MEMBERS_FILE)
app.get('/api/access', (_, res) => res.json({ required: !!members }))
app.use('/api', authorize(members))
app.get('/api/status', (_, res) =>
  res.json({
    vendor: vendorReady(),
    sil: silReady(),
    lab: labReady(),
    model: modelReady(),
    member: res.locals.member,
  }),
)
app.get('/api/field', (_, res) => res.json(fieldStatus()))
app.post('/api/lab', async (req, res) => {
  if (!labReady()) throw Error('未配置独立实验室 MQTT')
  const { vendor, source } = req.body
  if (!['tia', 'twincat'].includes(vendor) || typeof source !== 'string' || source.length > 48000)
    throw Error('联调程序格式无效')
  const config = labConfig(req.body.config)
  jobController(config, source)
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])
  const record = await withLab(config, signal, (exchange) =>
    driveJob(config, vendor, source, exchange, signal),
  )
  validateRecord(record)
  if (!res.destroyed) res.json(record)
})
app.post('/api/propose', async (req, res) => res.json(await propose(req.body)))
app.post('/api/verification/advice', async (req, res) => res.json(await advise(req.body)))
app.post('/api/import', upload.single('file'), async (req, res) => {
  if (!req.file) throw Error('需要上传文件')
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8')
  const p = await inspectProject(name, req.file.buffer)
  db.prepare('INSERT OR IGNORE INTO projects VALUES(?,?,?)').run(p.id, p.filename, req.file.buffer)
  res.json(p)
})
app.get('/api/project/:id', async (req, res) => {
  const row = db.prepare('SELECT * FROM projects WHERE id=?').get(req.params.id)
  if (!row) throw Error('本机未保存此工程，请重新导入')
  res.json(await inspectProject(String(row.name), Buffer.from(row.data as Uint8Array)))
})
app.post('/api/sil', async (req, res) => {
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const { job, source } = req.body
  const result = await requestSil(job, source, controller.signal)
  if (!res.destroyed) res.json(result)
})
function storedPackage(id: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw Error('工程标识无效')
  const row = db.prepare('SELECT * FROM projects WHERE id=?').get(id)
  if (!row) throw Error('请先导入工程包')
  const bytes = Buffer.from(row.data as Uint8Array)
  const { vendor, filename, buildable, id: actualId } = inspect(String(row.name), bytes)
  if (actualId !== id) throw Error('已保存的工程包与标识不匹配，请重新导入')
  if (!buildable) throw Error('需要受支持的完整工程')
  return { vendor, filename, bytes }
}
app.post('/api/tia-sources', async (req, res) => {
  if (!vendorReady()) throw Error('未配置 Windows 编译桥，尚未读取块')
  const query = checkTiaQuery(req.body.query)
  const { vendor, filename, bytes } = storedPackage(req.body.id)
  if (vendor !== 'tia') throw Error('仅读取 TIA V20 工程')
  const result = await requestTiaSources({ filename, bytes }, query)
  if (result.action === 'read' && result.item.language !== 'SCL')
    return res.json({ ...result, graphic: stationGraphic(result.source, result.item) })
  res.json(result)
})
app.post('/api/build', async (req, res) => {
  const { id, source, target } = req.body
  if (!vendorReady()) throw Error('未配置 Windows 编译桥，尚未执行编译')
  const { vendor, filename, bytes } = storedPackage(id)
  if (source !== undefined && (typeof source !== 'string' || !source.trim())) throw Error('源码为空')
  const result = await compileVendor({ vendor, filename, bytes, source, target })
  res.json(result)
})
const ticket = (data: unknown): Ticket => JSON.parse(String(data))
app.get('/api/tickets', (_, res) => {
  res.json(
    db
      .prepare(
        "SELECT json_remove(data, '$.snapshot') AS data, json_extract(data, '$.snapshot.station.name') AS station FROM tickets ORDER BY rowid DESC LIMIT 60",
      )
      .all()
      .map((r) => {
        return { ...ticket(r.data), station: r.station }
      }),
  )
})
app.get('/api/tickets/:id', (req, res) => {
  const row = db.prepare('SELECT data FROM tickets WHERE id=?').get(req.params.id)
  if (!row) throw Error('交接记录不存在')
  res.json(ticket(row.data))
})
app.post('/api/tickets', (req, res) => {
  const { note, owner, snapshot } = req.body
  const author = res.locals.member?.name ?? req.body.author
  if (
    ![note, author, owner, snapshot?.station?.name].every(
      (x) => typeof x === 'string' && x.trim() && x.length <= 2000,
    ) ||
    !Array.isArray(snapshot.trace)
  )
    throw Error('请填写交接信息')
  validateEvidence(snapshot)
  const value: Ticket = {
    id: randomUUID(),
    created: new Date().toISOString(),
    note,
    owner,
    author,
    snapshot,
    actions: [],
  }
  db.prepare('INSERT INTO tickets VALUES(?,?)').run(value.id, JSON.stringify(value))
  res.json({ id: value.id })
})
app.post('/api/tickets/:id', (req, res) => {
  const { state, comment, revision } = req.body
  const actor = res.locals.member?.name ?? req.body.actor
  const row = db.prepare('SELECT data FROM tickets WHERE id=?').get(req.params.id)
  if (!row) throw Error('交接记录不存在')
  const t = ticket(row.data)
  if (
    state === '复核通过' &&
    members &&
    (actor === t.author || res.locals.member?.role !== '设备工程师')
  )
    return res.status(403).json({ error: '复核通过需要由另一位设备工程师记录' })
  if (revision !== t.actions.length) throw Error('记录已更新，请重新打开')
  if (
    !['复核通过', '退回补证', '已接手', '已复测'].includes(state) ||
    ![actor, comment].every((x) => typeof x === 'string' && x.trim() && x.length <= 2000)
  )
    throw Error('请填写复核意见')
  t.actions.push({ date: new Date().toISOString(), state, actor, comment })
  db.prepare('UPDATE tickets SET data=? WHERE id=?').run(JSON.stringify(t), t.id)
  res.json(t)
})
app.use('/api', ((_req, res) => {
  res.status(404).json({ error: '未知请求' })
}) as express.RequestHandler)
app.use(((error, _req, res, _next) => {
  res.status(400).json({ error: error instanceof Error ? error.message : '请求失败' })
}) as express.ErrorRequestHandler)
if (process.argv.includes('--production')) app.use(express.static('dist'))
else {
  const { createServer: createVite } = await import('vite')
  const vite = await createVite({ server: { middlewareMode: true, ws: { server } } })
  app.use(vite.middlewares)
}
const stop = startField()
server.listen(port, host, () => console.log('OpenPLC Studio  http://' + host + ':' + port))
process.on('SIGTERM', () => {
  stop()
  server.close()
  db.close()
  process.exit(0)
})
