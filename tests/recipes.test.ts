import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultSettings, defaultSource } from '../shared/engine.ts'
import { verify } from '../shared/recipes.ts'
import { localProposal } from '../server/agent.ts'
for (const vendor of ['tia', 'twincat'] as const) {
  for (const query of [
    '生成托盘入口计数器',
    '新建机器人握手，超时 3 秒',
    '编写传感器消抖 100 ms',
    '生成到位传感器接通延时 60 ms',
    '编写 TOF 断电延时 20 ms',
    '写一个脉冲展宽 TP 0.5 秒',
  ]) {
    test(vendor + ' · ' + query, () => {
      const p = localProposal({ vendor, source: defaultSource(vendor), query })
      assert.ok(p.code)
      assert.equal(p.vendor, vendor)
      const tests = verify(p.code, defaultSettings)
      assert.ok(tests.length >= 2 && tests.length <= 3)
      assert.ok(
        tests.every((t) => t.ok),
        JSON.stringify(tests),
      )
    })
  }
}
