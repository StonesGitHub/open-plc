import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { zipSync, strToU8 } from 'fflate'
import { inspect, stationGraphic } from '../server/importer.ts'
import { inspectProject } from '../server/tia-offline.ts'
import { readPrograms } from '../server/tia-program.ts'
import { draw } from '../shared/diagram.ts'

const bytes = strToU8('fixture')
const zip = (paths: string[]) =>
  Buffer.from(zipSync(Object.fromEntries(paths.map((path) => [path, bytes]))))

test('原生归档和工程 ZIP 只交出唯一的 PEData.plf，入口、分卷、歧义目录与混合平台不进入读取器', () => {
  let called = 0
  const receive = (data: Uint8Array) => {
    called++
    assert.deepEqual(Array.from(data), Array.from(bytes))
  }
  const pkg = zip(['A/A.ap20', 'A/System/PEData.plf', 'A/ignored.xml'])
  for (const name of ['A.zap20', 'A.zip', 'A.zap19', 'A.zap15_1']) {
    const p = inspect(name, pkg, receive)
    assert.equal(p.vendor, 'tia')
    assert.equal(p.buildable, ['A.zap20', 'A.zip'].includes(name))
  }
  inspect('PEData.plf', Buffer.from(bytes), receive)
  assert.match(inspect('A.ap20', Buffer.from(bytes), receive).notes.join(' '), /工程入口/)
  const multi = inspect('A.zip', zip(['a/System/PEData.plf', 'b/System/PEData.plf']), receive)
  assert.match(multi.notes.join(' '), /多个工程/)
  const split = inspect('A.zap20', zip(['System/PEData.plf', 'System/PEData-01.plf']), receive)
  assert.match(split.notes.join(' '), /分卷/)
  assert.throws(() => inspect('A.zap20', zip(['System/PEData.plf', '../x']), receive), /路径/)
  assert.throws(() => inspect('A.zip', zip(['System/PEData.plf', 'B.sln']), receive), /分开/)
  assert.equal(called, 5)
})

test('未安装工具时保留原件并说明安装方法，不把 XML 配置文件作为源码', async (t) => {
  const old = process.env.PLC_TIACONV_PATH
  t.after(() => {
    if (old === undefined) delete process.env.PLC_TIACONV_PATH
    else process.env.PLC_TIACONV_PATH = old
  })
  process.env.PLC_TIACONV_PATH = 'artifacts/no-such-tool'
  const p = await inspectProject(
    'Project.zap20',
    zip(['System/PEData.plf', 'Project.ap20', 'config.xml']),
  )
  assert.match(p.notes.join(' '), /setup:tia/)
  assert.ok(p.buildable)
  assert.deepEqual(p.sources, [])
})

const ref = (name: string) => ({ name, op: 'ref', args: [], type: 'Bool' })
const coil = { name: 'Coil', uid: 3, options: [], pins: [] }
const network = {
  number: 1,
  language: 'LAD',
  content: 'graphic',
  title: 'Test',
  lines: ['not executed'],
  notes: [],
  tree_notes: [],
  elements: [{ ...coil, name: 'Contact', uid: 1 }, coil],
  statements: [{ op: 'assign', exprs: [ref('#Running'), ref('#Enable')] }],
}
const field = { name: 'Enable', section: 'Input', data_type: 'Bool', retain: false, start_value: null }
const fb = {
  type: 'FB',
  name: 'Example',
  language: 'LAD',
  number: 1,
  protection: null,
  simulatable: true,
  interface: [field, { ...field, name: 'Running', section: 'Output' }],
  code: { networks: [network] },
}
function report(...blocks: unknown[]) {
  return {
    format: 'tiaconv-program',
    schema_version: 2,
    plc: { name: 'PLC_1', type: 'CPU' },
    tags: [],
    data_blocks: [],
    blocks,
  }
}
test('按结构化语句转换，区分整块、独立网络、不可解码和受保护的程序', () => {
  const unknown = { ...network, number: 2, tree_notes: ['unlinked input'] }
  const { programs, sources } = readPrograms([
    report(
      fb,
      { ...fb, code: { networks: [network, unknown] } },
      { ...fb, simulatable: false },
      { ...fb, protection: 'know-how', code: { networks: [{ ...network, lines: ['secret'] }] } },
    ),
  ])
  assert.equal(sources.length, 2)
  assert.equal(draw(sources[0].text).program.name, 'Example')
  assert.match(sources[0].text, /#Running := #Enable;/)
  assert.doesNotMatch(sources[0].text, /not executed/)
  const [full, partial, unread, protectedBlock] = programs[0].blocks
  assert.equal(full.path, sources[0].path)
  assert.ok(!partial.path && !partial.networks[1].path)
  assert.equal(partial.networks[0].path, sources[1].path)
  assert.match(sources[1].format!, /仅网络 1/)
  assert.ok(!unread.networks.length && !protectedBlock.networks.length)
  assert.doesNotMatch(JSON.stringify(programs), /secret/)
  assert.throws(() => readPrograms([{ ...report(fb), schema_version: 3 }]))
})
test('中文标签和外部 DB 成员只进入独立网络，禁止注入声明', () => {
  const convert = (name: string) =>
    readPrograms([
      report({
        ...fb,
        code: {
          networks: [
            { ...network, statements: [{ op: 'assign', exprs: [ref('"产线".启动'), ref(name)] }] },
          ],
        },
      }),
    ])
  const { sources, programs } = convert('"到位"')
  assert.ok(!programs[0].blocks[0].path)
  const d = draw(sources[0].text)
  assert.deepEqual(Array.from(d.captions.values(), (f) => f.title).sort(), ['产线.启动', '到位'])
  assert.equal(convert('"a *) : BOOL;"').sources.length, 0)
})
test('工程站必须返回所选语言和块名，GRAPH 保留真实跳转，不生成代替逻辑', () => {
  const xml = readFileSync('examples/FB_Flow.GRAPH.xml', 'utf8')
  const graph = inspect('Graph.xml', Buffer.from(xml))
  assert.equal(graph.sources.length, 0)
  const nodes = graph.tiaSequences![0].nodes
  assert.equal(nodes.find((n) => n.initial)?.id, 'S1')
  assert.deepEqual(nodes.find((n) => n.id === 'T2')?.links, [{ kind: 'Jump', target: 'S1', port: '' }])
  const target = { block: 'FB_Flow', language: 'GRAPH' }
  assert.deepEqual(stationGraphic(xml, target).sequence, graph.tiaSequences![0])
  assert.throws(() => stationGraphic(xml, { ...target, language: 'LAD' }))
  assert.throws(() => stationGraphic(xml, { ...target, block: 'Other' }))
  assert.throws(() => stationGraphic('<!DOCTYPE Document>' + xml, target))
  assert.ok(!stationGraphic(xml.replace('<StepRef Number="5"', '<StepRef Number="42"'), target).sequence)
  const lad = stationGraphic(readFileSync('examples/FB_Motor.LAD.xml', 'utf8'), {
    block: 'FB_Motor',
    language: 'LAD',
  })
  assert.match(lad.text!, /FUNCTION_BLOCK "FB_Motor"/)
})

const fixtures = join('artifacts', 'tiaconv-source', 'tests', 'fixtures')
test(
  '真实 V21 数据库可列多台 PLC，解析电机自保持和 TON，受保护块仅显示目录',
  { skip: !existsSync(join(fixtures, 's15_motor')) },
  async () => {
    const read = async (id: string) =>
      inspectProject('PEData.plf', readFileSync(join(fixtures, id, 'System', 'PEData.plf')))
    assert.equal((await read('s07_second')).tiaPrograms?.length, 2)
    const motor = await read('s15_motor')
    assert.equal(motor.tiaPrograms?.[0].blocks.length, 3)
    assert.match(motor.sources[0].text, /#start OR #run/)
    assert.match(motor.sources[1].text, /#delay\(IN := #run, PT := T#5S\);/)
    const code = await read('s14_code')
    assert.match(code.tiaPrograms![0].blocks.find((b) => b.name === 'ZZSCL')!.reason!, /受保护/)
    assert.ok(code.sources.some((s) => s.text.includes('FUNCTION_BLOCK "ZZFB"')))
    const bad = await inspectProject('PEData.plf', Buffer.from('bad data'))
    assert.ok(!bad.sources.length && !bad.tiaPrograms)
    assert.match(bad.notes.join(' '), /未能完整读取/)
  },
)
