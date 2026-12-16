import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRightToLine,
  Braces,
  Download,
  FileInput,
  History,
  ListChecks,
  LogIn,
  LogOut,
  Pause,
  Play,
  RotateCcw,
  Search,
  StepForward,
  TriangleAlert,
  X,
} from 'lucide-react'
import { blockPeriodMs, createBlock, fileLimit, validDint, type BlockRunner } from '../shared/block.ts'
import type { Value, Variable } from '../shared/st.ts'
import { err, saveFile } from './lib.ts'
import './block.css'

type Props = { source: string; onClose: () => void }
const sections = [
  { scope: 'VAR_INPUT', label: '输入', Icon: LogIn },
  { scope: 'VAR_OUTPUT', label: '输出', Icon: LogOut },
  { scope: 'VAR', label: '内部状态', Icon: Braces },
]
const display = (value: Value) => String(value).toUpperCase()
const numeric = (value: Value | string, type: Variable['type']) =>
  (type !== 'TIME' || Number(value) >= 0) && /^[-+]?\d+$/.test(String(value)) && validDint(Number(value))
const initials = (runner: BlockRunner): (Value | string)[] => runner.trace[0].values.slice()

export function Block({ source, onClose }: Props) {
  const parsed = useMemo(() => {
    try {
      return { runner: createBlock(source) }
    } catch (e) {
      return { message: err(e) }
    }
  }, [source])
  if (!parsed.runner)
    return (
      <div className="block-lab">
        <div className="empty">
          <TriangleAlert size={32} className="warning" />
          <h3>无法启动功能块测试</h3>
          <div role="alert" className="bad">
            {parsed.message}
          </div>
          <small>
            请在编辑器中打开单个 FUNCTION_BLOCK。支持 BOOL、DINT、TIME、IF、CASE、TON、TOF、TP
            与边沿检测。
          </small>
          <button onClick={onClose}>
            <ArrowLeft />
            返回编辑器
          </button>
        </div>
      </div>
    )
  return <Bench key={source} runner={parsed.runner} onClose={onClose} />
}

function Bench({ runner, onClose }: { runner: BlockRunner; onClose: () => void }) {
  const [draft, setDraft] = useState(() => initials(runner))
  const [frame, setFrame] = useState(runner.frame)
  const [running, setRunning] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [cursor, setCursor] = useState<number>()
  const [search, setSearch] = useState('')
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const replay = runner.length > 0
  const selected = cursor ?? frame.tick
  const view = runner.trace[selected]
  const locked = cursor !== undefined || replay || !!runner.error || runner.complete
  const invalid =
    !replay && runner.inputs.find((v) => v.type !== 'BOOL' && !numeric(draft[v.index], v.type))
  const manual = useMemo(
    () =>
      Object.fromEntries(
        runner.inputs.map((v) => [
          v.name,
          v.type === 'BOOL' ? draft[v.index] === true : Number(draft[v.index]),
        ]),
      ),
    [runner, draft],
  )

  const advance = useCallback(
    (n: number) => {
      try {
        for (let i = 0; i < n; i++) {
          const next = runner.advance(runner.length ? {} : manual)
          if (next.mismatch || runner.complete) {
            setRunning(false)
            break
          }
        }
      } catch (e) {
        setRunning(false)
        setError(err(e))
      }
      setFrame(runner.frame)
    },
    [runner, manual],
  )

  useEffect(() => {
    if (!running) return
    let start = performance.now()
    const timer = setInterval(() => {
      const amount = Math.min(25, Math.floor(((performance.now() - start) * speed) / blockPeriodMs))
      if (amount > 0) {
        start += (amount * blockPeriodMs) / speed
        advance(amount)
      }
    }, 40)
    return () => clearInterval(timer)
  }, [advance, running, speed])

  function reset(manual = false) {
    setRunning(false)
    setError('')
    setCursor(undefined)
    setFrame({ ...runner.reset(manual) })
    setDraft(initials(runner))
  }
  function change(index: number, value: string | boolean) {
    setDraft((old) => old.map((x, i) => (i === index ? value : x)))
  }
  function jump(tick: number) {
    setRunning(false)
    setCursor(tick === frame.tick ? undefined : tick)
  }
  function input(v: Variable) {
    const value = draft[v.index]
    if (v.type === 'BOOL')
      return (
        <button
          role="switch"
          aria-checked={value === true}
          aria-label={v.name}
          className={'bl-switch' + (value ? ' on' : '')}
          onClick={() => change(v.index, !value)}
        >
          <i />
          {value ? 'TRUE' : 'FALSE'}
        </button>
      )
    return (
      <input
        aria-label={v.name}
        type="text"
        className="bl-dint"
        spellCheck={false}
        value={String(value)}
        aria-invalid={!numeric(value, v.type)}
        onFocus={() => setRunning(false)}
        onChange={(e) => change(v.index, e.target.value)}
      />
    )
  }
  const visible = runner.variables.filter((v) =>
    v.name.toLowerCase().includes(search.trim().toLowerCase()),
  )
  const rows = Math.max(2, Math.min(48, Math.floor(1400 / Math.max(1, visible.length))))
  const recent = runner.trace.slice(Math.max(0, selected - rows + 1), selected + 1).reverse()
  const warning =
    error ||
    view.mismatch ||
    (invalid &&
      invalid.name +
        (invalid.type === 'TIME'
          ? ' 需要 0 至 2147483647 的毫秒整数'
          : ' 需要 −2147483648 至 2147483647 的整数'))
  const blocked = !!error || !!invalid || cursor !== undefined
  const message =
    cursor !== undefined
      ? '历史帧只读，返回最新后继续操作。'
      : replay
        ? (runner.complete ? '重放完成' : '重放期间输入由激励序列提供') +
          ' · 核对 ' +
          runner.checks +
          ' 项 · ' +
          runner.failures +
          ' 拍有偏差'
        : runner.complete
          ? '扫描记录已满，请导出后复位。'
          : '输入在下一拍生效并保持，输出与内部状态只读。'
  return (
    <div className="block-lab">
      <div className="bl-top">
        <button onClick={onClose}>
          <ArrowLeft />
          返回编辑器
        </button>
        <h3>功能块测试台</h3>
        <code title={runner.name}>{runner.name}</code>
        <div className="grow" />
        <button
          onClick={() => {
            setRunning(false)
            setImporting(true)
          }}
        >
          <FileInput />
          导入激励
        </button>
        <button
          disabled={!frame.tick}
          onClick={() =>
            saveFile(runner.name.slice(0, 80) + '.scans.json', JSON.stringify(runner.exportTrace()))
          }
        >
          <Download />
          导出记录
        </button>
      </div>
      <div className="bl-tools">
        <button
          className="primary"
          disabled={blocked || (!replay && runner.complete)}
          onClick={() => {
            if (runner.complete) reset()
            setRunning(!running)
          }}
        >
          {running ? <Pause /> : <Play />}
          {running ? '暂停' : replay ? '重放' : '运行'}
        </button>
        <button disabled={running || blocked || runner.complete} onClick={() => advance(1)}>
          <StepForward />
          单步
        </button>
        <button onClick={() => reset()}>
          <RotateCcw />
          复位
        </button>
        <select aria-label="扫描速度" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
          {[0.1, 0.5, 1, 2, 5].map((x) => (
            <option key={x} value={x}>
              {x} ×
            </option>
          ))}
        </select>
        {replay && <button onClick={() => reset(true)}>返回手动</button>}
        <em />
        <span>{running ? '运行中' : frame.tick ? '已暂停' : '已就绪'}</span>
        <code>
          第 {frame.tick} / {runner.length || runner.limit} 拍
        </code>
        <code>{((frame.tick * blockPeriodMs) / 1000).toFixed(2)} s</code>
        <div className="grow" />
        <label className="bl-search">
          <Search size={15} />
          <input
            type="search"
            aria-label="查找变量"
            placeholder="查找变量"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      <div className={'bl-notice' + (warning ? ' bl-error' : '')} role={warning ? 'alert' : 'status'}>
        {warning ? <TriangleAlert size={15} /> : <ListChecks size={16} />}
        <strong>{replay ? '激励重放' : '手动输入'}</strong>
        <span>{warning || message}</span>
        <small>离线解释 · 20 ms / 拍</small>
      </div>
      <div className="bl-variables">
        {sections.map(({ scope, label, Icon }) => {
          const variables = visible.filter((v) => v.scope === scope)
          return (
            <section key={scope}>
              <div className="bl-label">
                <Icon size={16} />
                {label}
                <small>{variables.length}</small>
                <div className="grow" />
                <code>{scope}</code>
              </div>
              <div className="bl-scroll">
                {!variables.length && (
                  <div className="bl-none">{search ? '无匹配变量' : '没有声明' + label + '变量'}</div>
                )}
                {variables.map((v) => {
                  const value = view.values[v.index]
                  const changed = view.tick > 0 && runner.trace[view.tick - 1].values[v.index] !== value
                  return (
                    <div className={'bl-var' + (changed ? ' bl-changed' : '')} key={v.index}>
                      <code title={v.name}>{v.name}</code>
                      <small>{v.type === 'TIME' ? 'TIME (ms)' : v.type}</small>
                      {scope === 'VAR_INPUT' && !locked ? (
                        input(v)
                      ) : (
                        <output aria-label={v.name} className={value === true ? 'good' : ''}>
                          {display(value)}
                        </output>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
      <section className="bl-history">
        <div className="bl-history-bar">
          <History size={16} />
          <strong>扫描记录</strong>
          <code>#{selected}</code>
          <input
            type="range"
            min={0}
            max={frame.tick}
            disabled={!frame.tick}
            value={selected}
            aria-label="定位扫描"
            onChange={(e) => jump(Number(e.target.value))}
          />
          <small>{selected === 0 ? '声明初值' : selected * blockPeriodMs + ' ms'}</small>
          <button disabled={cursor === undefined} onClick={() => jump(frame.tick)}>
            <ArrowRightToLine />
            返回最新
          </button>
        </div>
        <div className="bl-scroll">
          <table>
            <thead>
              <tr>
                <th>扫描</th>
                {visible.map((v) => (
                  <th key={v.index} title={v.scope + ' · ' + v.name}>
                    {v.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {recent.map((row) => (
                <tr key={row.tick} className={row.tick === selected ? 'bl-current' : ''}>
                  <th>
                    <button
                      title={row.mismatch}
                      className={row.mismatch ? 'bad' : ''}
                      onClick={() => jump(row.tick)}
                    >
                      {row.mismatch && <TriangleAlert />}#{row.tick}
                    </button>
                  </th>
                  {visible.map((v) => (
                    <td
                      key={v.index}
                      className={
                        row.tick && runner.trace[row.tick - 1].values[v.index] !== row.values[v.index]
                          ? 'bl-changed'
                          : ''
                      }
                    >
                      {display(row.values[v.index])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {importing && (
        <ImportStimulus
          runner={runner}
          close={() => setImporting(false)}
          done={() => {
            reset()
            setImporting(false)
          }}
        />
      )}
    </div>
  )
}

function ImportStimulus({
  runner,
  close,
  done,
}: {
  runner: BlockRunner
  close: () => void
  done: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState(() =>
    JSON.stringify(
      [
        {
          inputs: Object.fromEntries(
            runner.inputs.map((v) => [v.name, runner.trace[0].values[v.index]]),
          ),
        },
        { inputs: {} },
      ],
      null,
      2,
    ),
  )
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  async function read(file: File) {
    setBusy(true)
    setMessage('')
    try {
      if (file.size > fileLimit) throw Error('文件大小不得超过 8 MiB')
      setText(await file.text())
    } catch (e) {
      setText('')
      setMessage(err(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog ref={dialog} onCancel={close} aria-label="导入激励序列">
      <div className="bl-top">
        <h3>导入激励序列</h3>
        <div className="grow" />
        <button aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      <div className="bl-import">
        <p>
          选择导出的扫描记录，或编辑下方 JSON。每项执行一拍，未指定的输入保持原值。可添加{' '}
          <code>expect</code> 核对输出和内部变量。
        </p>
        <input
          type="file"
          accept=".json,application/json"
          aria-label="选择激励文件"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void read(file)
            e.target.value = ''
          }}
        />
        <textarea
          aria-label="激励 JSON"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setMessage('')
          }}
          spellCheck={false}
          disabled={busy}
        />
        {message && (
          <div className="bad" role="alert">
            {message}
          </div>
        )}
        <small>最多 {runner.limit} 拍。成功载入会清空现有记录并回到声明初值。</small>
        <div className="row">
          <div className="grow" />
          <button onClick={close}>取消</button>
          <button
            className="primary"
            disabled={busy || !text.trim()}
            onClick={() => {
              try {
                runner.load(text)
                done()
              } catch (e) {
                setMessage(err(e))
              }
            }}
          >
            载入并复位
          </button>
        </div>
      </div>
    </dialog>
  )
}
