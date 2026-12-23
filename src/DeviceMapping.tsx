import { useState } from 'react'
import { RotateCcw, Plus, Trash2 } from 'lucide-react'
import { plantCatalog, type PlantDevice, type PlantPlan } from '../shared/plant.ts'
import type { Program } from '../shared/st.ts'
import type { Interlock } from '../shared/verification.ts'

export function DeviceMapping({
  program,
  plan,
  edit,
  restore,
  rule,
  setRule,
}: {
  program: Program
  plan: PlantPlan
  edit: (plan: PlantPlan) => void
  restore: () => void
  rule?: Interlock
  setRule: (rule?: Interlock) => void
}) {
  const { devices } = plan
  const [kind, setKind] = useState(plantCatalog[0].kind)
  const catalog = plantCatalog.find((c) => c.kind === kind)!
  const ins = program.variables.filter((v) => v.scope === 'VAR_INPUT')
  const pins = ins.filter((v) => v.type === 'BOOL').map((v) => v.name)
  const outs = program.variables
    .filter((v) => v.scope === 'VAR_OUTPUT' && v.type === 'BOOL')
    .map((v) => v.name)
  const free = ins.filter((v) => !devices.some((d) => d.feedback === v.name))
  const unbound = free.find((v) => v.type === 'BOOL')
  function remap(next: PlantDevice[]) {
    const used = new Set(next.map((d) => d.feedback))
    const inputs = Object.fromEntries(Object.entries(plan.inputs ?? {}).filter(([k]) => !used.has(k)))
    edit({ ...plan, fault: undefined, devices: next, inputs })
  }
  function patch(id: string, data: Partial<PlantDevice>) {
    remap(
      devices.map((d) => (d.id !== id ? d : { ...d, ...data, reason: '手动修改，请复核信号与依赖' })),
    )
  }
  return (
    <div>
      <div className="ev-heading">
        <div>
          <h2>设备与信号映射</h2>
          <p>按当前块的端口推断建议。请复核每台设备的命令、反馈和时延，实际地址在图纸比对中核查。</p>
        </div>
        <button onClick={restore}>
          <RotateCcw />
          重新识别
        </button>
      </div>
      <div className="ev-panel">
        <div className="ev-row">
          <h3>标准设备库</h3>
          <small>{plantCatalog.length} 种行为模板</small>
          <div className="grow" />
          <button
            disabled={!unbound || !outs.length || devices.length >= 32}
            className="primary"
            onClick={() => {
              if (unbound)
                remap([
                  ...devices,
                  {
                    id: crypto.randomUUID(),
                    name: catalog.name,
                    kind,
                    feedback: unbound.name,
                    command: outs.find((o) => !devices.some((d) => d.command === o)) ?? outs[0],
                    delayMs: catalog.delayMs,
                    reason: '手工添加，默认使用空闲端口，需复核',
                  },
                ])
            }}
          >
            <Plus />
            添加设备
          </button>
        </div>
        <div className="ev-presets">
          {plantCatalog.map((c) => (
            <button
              key={c.kind}
              aria-pressed={kind === c.kind}
              className={kind === c.kind ? 'active' : ''}
              onClick={() => setKind(c.kind)}
            >
              {c.name}
              <small>{c.delayMs} ms</small>
            </button>
          ))}
        </div>
        <small>
          {catalog.description}{' '}
          {!unbound
            ? '无空闲 BOOL 反馈口，可更换已绑定设备的模板。'
            : !outs.length
              ? '缺少 BOOL 命令输出。'
              : ''}
        </small>
      </div>
      <div className="ev-panel">
        <div className="ev-row">
          <h3>设备映射</h3>
          <small>{devices.length} 台 · 反馈只能由一台设备写入</small>
        </div>
        {devices.length > 0 ? (
          <div className="ev-scroll">
            <table className="ev-map">
              <thead>
                <tr>
                  <th>设备名称 / 识别依据</th>
                  <th>模板</th>
                  <th>PLC 命令 →</th>
                  <th>到位反馈</th>
                  <th>延时 ms</th>
                  <th>前置 / 复位条件</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {devices.map((d, i) => {
                  const others = devices.filter((x) => x.id !== d.id)
                  return (
                    <tr key={d.id}>
                      <td>
                        <input
                          aria-label={'设备名称 ' + (i + 1)}
                          value={d.name}
                          maxLength={128}
                          onChange={(e) => patch(d.id, { name: e.target.value })}
                        />
                        <small>{d.reason}</small>
                      </td>
                      <td>
                        <select
                          aria-label={'设备模板 ' + (i + 1)}
                          value={d.kind}
                          onChange={(e) => {
                            const t = plantCatalog.find((c) => c.kind === e.target.value)!
                            patch(d.id, { kind: t.kind, name: t.name, delayMs: t.delayMs })
                          }}
                        >
                          {plantCatalog.map((c) => (
                            <option key={c.kind} value={c.kind}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select
                          aria-label={'设备命令 ' + (i + 1)}
                          value={d.command}
                          onChange={(e) => patch(d.id, { command: e.target.value })}
                        >
                          {outs.map((k) => (
                            <option key={k}>{k}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select
                          aria-label={'设备反馈 ' + (i + 1)}
                          value={d.feedback}
                          onChange={(e) => patch(d.id, { feedback: e.target.value })}
                        >
                          {pins.map((k) => (
                            <option key={k}>{k}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          aria-label={'设备延时 ' + (i + 1)}
                          type="number"
                          min={0}
                          max={120000}
                          value={d.delayMs}
                          onChange={(e) => patch(d.id, { delayMs: e.target.valueAsNumber })}
                        />
                      </td>
                      <td>
                        <details>
                          <summary>
                            前置 {d.requires?.length ?? 0} · {d.resetBy ? '锁存' : '跟随'}
                          </summary>
                          {others.map((o) => (
                            <label key={o.id}>
                              <input
                                type="checkbox"
                                checked={d.requires?.includes(o.feedback) ?? false}
                                onChange={(e) =>
                                  patch(d.id, {
                                    requires: e.target.checked
                                      ? [...(d.requires ?? []), o.feedback]
                                      : d.requires?.filter((v) => v !== o.feedback),
                                  })
                                }
                              />
                              {o.feedback}
                            </label>
                          ))}
                          <select
                            aria-label={'复位反馈 ' + (i + 1)}
                            value={d.resetBy ?? ''}
                            onChange={(e) => patch(d.id, { resetBy: e.target.value || undefined })}
                          >
                            <option value="">随命令复位</option>
                            {others.map((o) => (
                              <option key={o.id} value={o.feedback}>
                                {o.feedback} 复位
                              </option>
                            ))}
                          </select>
                          <button
                            className="link"
                            onClick={() => patch(d.id, { requires: [], resetBy: undefined })}
                          >
                            清除依赖
                          </button>
                        </details>
                      </td>
                      <td>
                        <button
                          title={'移除 ' + d.name}
                          aria-label={'移除 ' + d.name}
                          onClick={() => remap(devices.filter((x) => x !== d))}
                        >
                          <Trash2 />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p>暂无可确定的信号对。请选择模板并绑定命令和反馈。</p>
        )}
        <small>修改映射后将重置故障条件和附加场景。未能确认的映射不会送到现场。</small>
      </div>
      <div className="ev-panel">
        <div className="ev-row">
          <h3>独立联锁检查</h3>
          <small>由工程师定义，逐拍观察，候选程序不能修改条件</small>
        </div>
        <div className="ev-row">
          <select
            aria-label="联锁输出"
            value={rule?.output ?? ''}
            onChange={(e) =>
              setRule(
                e.target.value
                  ? { output: e.target.value, requires: rule?.requires ?? pins[0] }
                  : undefined,
              )
            }
          >
            <option value="">不检查联锁</option>
            {pins.length > 0 && outs.map((k) => <option key={k}>{k}</option>)}
          </select>
          {rule && (
            <>
              置位时必须有
              <select
                aria-label="联锁前提"
                value={rule.requires}
                onChange={(e) => setRule({ ...rule, requires: e.target.value })}
              >
                {pins.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              为高
            </>
          )}
        </div>
        {free.length > 0 && (
          <>
            <h3>独立输入</h3>
            <div className="ev-row">
              {free.map((v) => {
                const value = plan.inputs?.[v.name] ?? program.initial[v.index]
                return (
                  <label key={v.index}>
                    {v.name} · {v.type}
                    {v.type === 'BOOL' ? (
                      <input
                        type="checkbox"
                        checked={!!value}
                        onChange={(e) =>
                          edit({ ...plan, inputs: { ...plan.inputs, [v.name]: e.target.checked } })
                        }
                      />
                    ) : (
                      <input
                        type="number"
                        value={Number(value)}
                        onChange={(e) =>
                          edit({ ...plan, inputs: { ...plan.inputs, [v.name]: e.target.valueAsNumber } })
                        }
                      />
                    )}
                  </label>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
