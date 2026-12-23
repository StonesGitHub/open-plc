import { useState } from 'react'
import { FileInput, Radio, Download } from 'lucide-react'
import { calibrate, parseReadings, sampleReadings, type Reading } from '../shared/calibration.ts'
import type { FieldStatus } from '../shared/field.ts'
import type { PlantDevice } from '../shared/plant.ts'
import { api, err, saveFile } from './lib.ts'

export function Calibration({
  devices,
  apply,
}: {
  devices: PlantDevice[]
  apply: (d: PlantDevice[], evidence: string) => void
}) {
  const [record, setRecord] = useState<{ rows: Reading[]; origin: string }>()
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  async function load(origin: string, read: () => Promise<unknown>) {
    setLoading(true)
    setMessage('')
    setRecord(undefined)
    try {
      setRecord({ origin, rows: parseReadings(await read()) })
    } catch (e) {
      setMessage(err(e))
    } finally {
      setLoading(false)
    }
  }
  const estimates = record ? calibrate(devices, record.rows) : []
  return (
    <section>
      <div className="ev-heading">
        <div>
          <h2>实测校准</h2>
          <p>匹配命令与到位反馈的上升沿，估计设备动作时延。只影响当前离线设备副本。</p>
        </div>
        <div className="ev-actions">
          <button
            disabled={loading}
            onClick={() => load('合成样例 · 四次机器人作业', async () => sampleReadings())}
          >
            载入校准样例
          </button>
          <button
            disabled={loading}
            onClick={() =>
              load('MQTT 只读快照', async () => {
                const field = await api<FieldStatus>('field')
                if (field.state !== 'online')
                  throw Error('网关未在线，请检查只读 MQTT 配置或导入现场记录')
                return field.samples
              })
            }
          >
            <Radio />
            读取网关
          </button>
          <label className="file-input">
            <FileInput />
            导入记录
            <input
              type="file"
              disabled={loading}
              hidden
              aria-label="校准记录文件"
              accept=".csv,.tsv,.json"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file)
                  void load('文件 · ' + file.name, async () => {
                    if (file.size > 4_000_000) throw Error('校准文件超过 4 MB')
                    return file.text()
                  })
              }}
            />
          </label>
        </div>
      </div>
      <div className="ev-panel">
        <div className="ev-row">
          <h3>{record ? record.origin + ' · ' + record.rows.length + ' 条采样' : '等待采样记录'}</h3>
          <div className="grow" />
          {record && (
            <button
              onClick={() =>
                saveFile('calibration.json', {
                  origin: record.origin,
                  from: record.rows[0].ts,
                  to: record.rows.at(-1)?.ts,
                  estimates,
                })
              }
            >
              <Download />
              校准报告
            </button>
          )}
        </div>
        {message && (
          <p role="alert" className="bad">
            {message}
          </p>
        )}
        {record && (
          <>
            <div className="ev-scroll">
              <table>
                <thead>
                  <tr>
                    <th>设备与信号</th>
                    <th>有效 / 剔除</th>
                    <th>中断点</th>
                    <th>最长间隔</th>
                    <th>模型 → 建议</th>
                    <th>留出样本绝对误差</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {estimates.map((x) => (
                    <tr key={x.id}>
                      <td>
                        {x.name}
                        <code>
                          {x.command} → {x.feedback}
                        </code>
                      </td>
                      <td>
                        {x.observedMs.length} / {x.skipped}
                      </td>
                      <td>{x.gaps}</td>
                      <td>{x.maxIntervalMs || '—'} ms</td>
                      <td>
                        {x.configuredMs} → {x.proposedMs ?? '待补测'} ms
                      </td>
                      <td>
                        {x.proposedMs === undefined
                          ? x.missingSignals.length
                            ? '缺少 ' + x.missingSignals.join('、')
                            : '至少需要 3 次完整动作'
                          : Math.abs(x.holdoutMs! - x.effectiveMs) +
                            ' → ' +
                            Math.abs(x.holdoutMs! - x.proposedMs) +
                            ' ms'}
                      </td>
                      <td>
                        <button
                          disabled={x.proposedMs === undefined || x.proposedMs === x.configuredMs}
                          onClick={() =>
                            apply(
                              devices.map((d) =>
                                d.id !== x.id
                                  ? d
                                  : {
                                      ...d,
                                      delayMs: x.proposedMs!,
                                      reason:
                                        '校准 · ' +
                                        record.origin.slice(0, 60) +
                                        ' · ' +
                                        x.observedMs.length +
                                        ' 次动作',
                                    },
                              ),
                              x.name + ' · ' + record.origin,
                            )
                          }
                        >
                          应用到副本
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!estimates.length && <p>请先在设备映射中配置命令和反馈。</p>}
            <p>
              最后一次完整响应用于独立核对。其余取中位数并就近对齐 20
              ms，最少一拍。误差上升时应查明工况变化。采样间隔越长，响应估计的不确定性越大。
            </p>
          </>
        )}
        <h3>采样格式</h3>
        <p>
          CSV、TSV 或网关 JSON
          数组，列名需与当前功能块一致。时间为毫秒，序号递增。低质量、缺信号、缺帧、间隔超过 500 ms
          都中断配对。采样须包含前置和复位信号。前置未满足、复位有效、反馈已高、请求撤销或计时超过 120
          秒的动作不参与拟合。基线误差采用向上对齐的实际动作拍数，最少一拍。
        </p>
        <pre>
          {
            'ts,seq,quality,RobotReq,RobotDone,PartPresent,Clamped\n1700000000000,0,good,0,0,1,1\n1700000000020,1,good,1,0,1,1\n1700000000040,2,good,1,1,1,1'
          }
        </pre>
        <button onClick={() => saveFile('samples-robot.json', sampleReadings())}>
          <Download />
          下载完整合成样例
        </button>
      </div>
    </section>
  )
}
