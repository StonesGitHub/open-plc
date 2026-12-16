import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { issue, loadMembers } from '../server/members.ts'
import { freshStation } from '../src/lib.ts'
import { createSimulation } from '../shared/engine.ts'
import { createServer } from 'node:net'

test('实名工作区禁止伪造操作者、技师提交构建、同人复核及旧版本更新', { timeout: 15000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'plc-team-'))
  const file = join(root, 'members.json')
  const tech = issue({ name: '王技师', role: '设备技师' })
  const eng = issue({ name: '孙工程师', role: '设备工程师' })
  const second = issue({ name: '李工程师', role: '设备工程师' })
  const members = [tech, eng, second].map((x) => x.entry)
  writeFileSync(file, JSON.stringify([...members, tech.entry]))
  assert.throws(() => loadMembers(file), /重复/)
  writeFileSync(file, JSON.stringify(members))
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const info = socket.address()
  if (!info || typeof info === 'string') throw Error('端口获取失败')
  const port = info.port
  socket.close()
  await once(socket, 'close')
  const server = spawn(process.execPath, ['server/main.ts', '--production'], {
    env: {
      ...process.env,
      PORT: String(port),
      PLC_DATA_DIR: root,
      PLC_MEMBERS_FILE: file,
      PLC_BRIDGE_URL: '',
      PLC_MQTT_URL: '',
      PLC_MODEL_URL: '',
    },
  })
  t.after(async () => {
    if (server.exitCode === null) {
      const done = once(server, 'exit')
      server.kill('SIGTERM')
      await done
    }
    rmSync(root, { recursive: true, force: true })
  })
  await once(server.stdout, 'data')
  const api = (path: string, key: string, body?: unknown) =>
    fetch('http://127.0.0.1:' + port + '/api/' + path, {
      headers: {
        Authorization: 'Bearer ' + key,
        'x-workspace': 'studio',
        'content-type': 'application/json',
      },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    })
  assert.equal((await api('field', '')).status, 401)
  assert.equal((await api('field', tech.token)).status, 200)
  for (const route of ['build', 'import', 'propose', 'sil', 'lab', 'tia-sources'])
    assert.equal((await api(route, tech.token, {})).status, 403)
  const station = freshStation()
  const frame = createSimulation(station.source, station.settings).frame
  const res = await api('tickets', eng.token, {
    owner: '装配班组',
    author: '假冒',
    note: '检查',
    snapshot: { station, frame, trace: [frame], overrides: {} },
  })
  const path = 'tickets/' + ((await res.json()) as { id: string }).id
  const review = { state: '复核通过', actor: '其他签名', comment: '通过', revision: 0 }
  assert.equal((await api(path, eng.token, review)).status, 403)
  assert.equal((await api(path, tech.token, review)).status, 403)
  const r = (await (await api(path, second.token, review)).json()) as {
    author: string
    actions: { actor: string }[]
  }
  assert.equal(r.author, eng.entry.name)
  assert.equal(r.actions[0].actor, second.entry.name)
  assert.equal((await api(path, second.token, review)).status, 400)
})
