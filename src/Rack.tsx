import { duLabels, channelName } from '../shared/du-profile.ts'
import { inputs, outputs, type Frame, type Input, type Overrides } from '../shared/contract.ts'
import { controllers, labels, address, type Station } from '../shared/workspace.ts'
import { Download } from 'lucide-react'
import { saveFile } from './lib.ts'

export function Rack({
  s,
  frame,
  overrides,
  force,
  disabled,
}: {
  s: Station
  frame: Frame
  overrides: Overrides
  force: (o: Overrides) => void
  disabled: boolean
}) {
  const naming = frame.du ? duLabels : labels
  const tia = s.vendor === 'tia'
  const count = tia ? 16 : 8
  const modules = tia ? ['SM 521 · DI 16', 'SM 522 · DQ 16'] : ['EL1008 · DI 8', 'EL2008 · DO 8']
  const groups = [inputs, outputs] as const
  function readBit(i: number, bit: number) {
    const key = groups[i][bit]
    return key && frame.io[key] ? 1 : 0
  }
  function change(k: Input) {
    const next = { ...overrides }
    if (next[k] === undefined) next[k] = !frame.io[k]
    else delete next[k]
    force(next)
  }
  const rack = groups.map((group, i) => ({
    module: modules[i],
    busWidth: count,
    channels: group.map((k, j) => ({
      channel: j + (tia ? 0 : 1),
      key: channelName(k, !!frame.du),
      tag: s.addresses[k] || address(s.vendor, k),
      value: frame.io[k],
      override: overrides[k as Input],
    })),
  }))
  return (
    <div className="rack">
      <h3>
        {controllers[s.vendor]} · 第 {frame.tick} 拍
      </h3>
      <p>
        虚拟数字量通道，按工位点表顺序绑定。高亮表示本拍读数
        1，虚线通道未分配。信号级模型不模拟总线、电气或厂商固件。
      </p>
      {groups.map((group, i) => (
        <section key={i}>
          <b>{modules[i]}</b>
          <div className="bits">
            {Array.from({ length: count }, (_, j) => {
              const k = group[j]
              const ch = j + (tia ? 0 : 1)
              return (
                <button
                  className={readBit(i, j) ? 'energized' : ''}
                  disabled={!k || i !== 0 || disabled}
                  key={ch}
                  title={k ? naming[k] : '未分配'}
                  onClick={() => {
                    if (i === 0 && !disabled) change(k as Input)
                  }}
                >
                  {ch}
                </button>
              )
            })}
          </div>
          {group.map((k, j) => (
            <div key={k} className="pin">
              <code>{j + (tia ? 0 : 1)}</code>
              <span>{naming[k]}</span>
              <code>{s.addresses[k] || address(s.vendor, k)}</code>
              {i === 0 ? (
                <select
                  aria-label={channelName(k, !!frame.du)}
                  disabled={disabled}
                  value={String(overrides[k as Input])}
                  onChange={(e) => {
                    const next = { ...overrides }
                    if (e.target.value === 'undefined') delete next[k as Input]
                    else next[k as Input] = e.target.value === 'true'
                    force(next)
                  }}
                >
                  <option value="undefined">自动</option>
                  <option value="false">强制 0</option>
                  <option value="true">强制 1</option>
                </select>
              ) : (
                <b>{Number(frame.io[k])}</b>
              )}
            </div>
          ))}
        </section>
      ))}
      <p>输入设置在下一次扫描生效。复位时释放所有强制。</p>
      <button
        onClick={() =>
          saveFile('virtual-io.json', { tick: frame.tick, controller: controllers[s.vendor], rack })
        }
      >
        <Download />
        导出点表与当前值
      </button>
    </div>
  )
}
