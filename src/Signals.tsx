import { DuMeters } from './DuPanel.tsx'
import { duLabels, channelName } from '../shared/du-profile.ts'
import { useState } from 'react'
import {
  Search,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  X,
  Cpu,
  Activity,
} from 'lucide-react'
import {
  inputs,
  outputs,
  signals,
  type Input,
  type Signal,
  type Frame,
  type Overrides,
} from '../shared/contract.ts'
import { labels, address, controllers, type Station } from '../shared/workspace.ts'
import { signalFor } from './lib.ts'
export function Signals({
  frame,
  trace,
  station,
  overrides,
  force,
  focus,
  onFocus,
  disabled,
  rack,
}: {
  rack: () => void
  trace: Frame[]
  frame: Frame
  station: Station
  overrides: Overrides
  force: (o: Overrides) => void
  focus?: Input
  onFocus: (k?: Input) => void
  disabled: boolean
}) {
  const [search, setSearch] = useState(''),
    [edit, setEdit] = useState<Input>(),
    [open, setOpen] = useState([true, true])
  const naming = frame.du ? duLabels : labels
  const pin = (k: Signal) => channelName(k, !!frame.du)
  const addr = (k: Signal) => station.addresses[k] || address(station.vendor, k)
  const visible = (k: Signal) =>
    (!focus || signalFor(k) === focus) &&
    [pin(k), naming[k], addr(k)].join(' ').toLowerCase().includes(search.toLowerCase())
  return (
    <div className={frame.du ? 'signals du-signals' : 'signals'}>
      {frame.du && <DuMeters frame={frame} trace={trace} testMs={station.settings.delays.ScanOK} />}
      <div className="search">
        <Search size={15} />
        <input placeholder="搜索信号、地址" value={search} onChange={(e) => setSearch(e.target.value)} />
        {search && <X size={15} onClick={() => setSearch('')} />}
      </div>
      {focus && (
        <button className="chip" onClick={() => onFocus()}>
          {station.names[focus]}
          <X />
        </button>
      )}
      <div className="table-header">
        <span>信号名称</span>
        <span>地址</span>
        <span>值</span>
      </div>
      <div className="scroll">
        {([inputs, outputs] as const).map((items, i) => (
          <div key={i}>
            <button className="group" onClick={() => setOpen(open.map((v, j) => (j === i ? !v : v)))}>
              {open[i] ? <ChevronDown /> : <ChevronRight />}
              {i ? <ArrowUpFromLine /> : <ArrowDownToLine />}
              {i ? '数字输出' : '数字输入'} <span>{items.filter(visible).length}</span>
            </button>
            {open[i] &&
              items.filter(visible).map((k) => {
                const j = k as Input,
                  val = frame.io[k],
                  mock = j in overrides,
                  bad = station.settings.missing.includes(j)
                return (
                  <div key={k}>
                    <button
                      className={'signal ' + (edit === k ? 'editing' : '')}
                      title={pin(k) + (i ? ' · PLC 输出' : ' · 设置模拟输入')}
                      onClick={() => (i ? onFocus(signalFor(k)) : setEdit(edit === j ? undefined : j))}
                      disabled={i === 1 && k === 'Alarm'}
                    >
                      <span>
                        <i className={'led ' + (val ? 'on' : '')} />
                        {naming[k]}
                        {(mock || bad) && <small>{mock ? '强制' : '缺失'}</small>}
                      </span>
                      <code title={addr(k)}>{addr(k)}</code>
                      <b className={'value ' + (val ? 'on' : '')}>{Number(val)}</b>
                    </button>
                    {!i && edit === k && (
                      <div className="edit">
                        <div>
                          <code>{pin(k)}</code>
                          <small>下一扫描生效</small>
                        </div>
                        <div>
                          {[undefined, false, true].map((v) => (
                            <button
                              key={String(v)}
                              disabled={disabled}
                              className={overrides[j] === v ? 'active' : ''}
                              onClick={() => {
                                const o = { ...overrides }
                                if (v === undefined) delete o[j]
                                else o[j] = v
                                force(o)
                              }}
                            >
                              {v === undefined ? '自动' : '强制 ' + Number(v)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
          </div>
        ))}
        {!signals.some(visible) && <p className="hint">没有匹配的信号</p>}
      </div>
      {Object.keys(overrides).length > 0 ? (
        <button className="clear" disabled={disabled} onClick={() => force({})}>
          <SlidersHorizontal />
          解除全部强制 ({Object.keys(overrides).length})
        </button>
      ) : (
        <button className="cpu" onClick={rack} title="查看虚拟 I/O 模块与强制设置">
          <Cpu />
          <span>{controllers[station.vendor]}</span>
          <div className="grow" />
          <Activity />
          虚拟 I/O <ChevronRight />
        </button>
      )}
    </div>
  )
}
