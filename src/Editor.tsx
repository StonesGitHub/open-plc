import { isJobSource } from '../shared/job-engine.ts'
import { parseST } from '../shared/st.ts'
import { verify } from '../shared/recipes.ts'
import { memo, useState, useEffect, useRef } from 'react'
import {
  Check,
  ClipboardCheck,
  FileCode2,
  Import,
  Download,
  History,
  Hammer,
  Play,
  Sparkles,
  SendHorizontal,
  Activity,
  ChevronRight,
  Bot,
  CircleCheck,
  CircleX,
} from 'lucide-react'
import type { Station, Project, Proposal } from '../shared/workspace.ts'
import { duNames, duSettings } from '../shared/du-profile.ts'
import { platforms, devices } from '../shared/workspace.ts'
import type { Frame, ScenarioResult, Vendor } from '../shared/contract.ts'
import { createSimulation, defaultSettings, defaultSource, toTcPou } from '../shared/engine.ts'
import { api, err, saveFile } from './lib.ts'
import { TiaBlocks } from './TiaBlocks.tsx'

function sourceProfile(s: Station, source: string, importing = false): Partial<Station> {
  const du = /^\s*FUNCTION_BLOCK\s+"?FB_DUSeal\b/im.test(source)
  if (du && (!s.settings.du || importing)) {
    return {
      settings: structuredClone(duSettings),
      names: { ...duNames },
      addresses: {},
      name: 'OP40 逆变器上盖拧紧与气密检测',
      line: 'DU-01 · 电驱总成装配线',
      project: undefined,
      path: undefined,
    }
  }
  if (!du && s.settings.du)
    return {
      settings: structuredClone(defaultSettings),
      names: { ...devices },
      addresses: {},
      name: '托盘工位',
      line: '托盘装配线',
      project: undefined,
      path: undefined,
    }
  return {}
}
type Change = (s: Station) => void
type Notify = (text: string) => void
export function Suite({ results }: { results: ScenarioResult[] }) {
  return (
    <div className="suite">
      {results.map((r) => (
        <div key={r.name}>
          {r.ok ? <CircleCheck className="good" /> : <CircleX className="bad" />}
          <span>{r.name}</span>
          <small>{r.detail}</small>
        </div>
      ))}
    </div>
  )
}
type Msg = { role: string; text: string; proposal?: Proposal; base?: string }
const Preview = memo(function Preview({ code, base, s }: { code: string; base: string; s: Station }) {
  const old = base.split('\n'),
    lines = code.split('\n')
  const delta = lines
    .flatMap((line, i) =>
      old[i] === line ? [] : [...(i < old.length ? ['− ' + old[i]] : []), '+ ' + line],
    )
    .concat(old.slice(lines.length).map((l) => '− ' + l))
  let results: ScenarioResult[] = [],
    error = ''
  try {
    results = verify(code, sourceProfile(s, code).settings ?? s.settings)
  } catch (e) {
    error = err(e)
  }
  return (
    <>
      <details open>
        <summary>变更预览 · {delta.length} 行差异</summary>
        <pre>{delta.slice(0, 160).join('\n') || '与当前代码一致'}</pre>
      </details>
      <details>
        <summary className={error || results.some((r) => !r.ok) ? 'bad' : 'good'}>
          测试 Agent ·{' '}
          {error ? '无法仿真' : results.filter((r) => r.ok).length + ' / ' + results.length + ' 通过'}
        </summary>
        {error || <Suite results={results} />}
      </details>
    </>
  )
})
export function Assistant({
  s,
  frame,
  apply,
  model,
  notify,
  technician,
  protectedTech,
}: {
  protectedTech: boolean
  s: Station
  frame: Frame
  apply: Change
  model: boolean
  notify: Notify
  technician: boolean
}) {
  const [messages, setMessages] = useState<Msg[]>([]),
    [input, setInput] = useState(''),
    [busy, setBusy] = useState(false)
  const chat = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = chat.current.scrollHeight
  }, [messages, busy])
  async function send(q: string) {
    if (busy || !q.trim()) return
    setInput('')
    setBusy(true)
    setMessages((m) => [...m, { role: 'user', text: q }])
    try {
      const p = await api<Proposal>('propose', {
        query: q,
        source: s.source,
        vendor: s.vendor,
        frame: frame.step ? frame : undefined,
        history: messages.slice(-8).map(({ role, text }) => ({ role, text })),
      })
      setMessages((m) => [...m, { role: 'assistant', text: p.message, proposal: p, base: s.source }])
    } catch (e) {
      setMessages((m) => [...m, { role: 'assistant', text: err(e) }])
    } finally {
      setBusy(false)
    }
  }
  function accept(m: Msg) {
    const p = m.proposal!
    if (m.base !== s.source) return notify('代码已变更，请重新生成提案')
    const vendor = p.vendor ?? s.vendor
    apply({
      ...s,
      ...sourceProfile(s, p.code!),
      source: p.code!,
      jobConfig: p.jobConfig,
      vendor,
      ...(vendor !== s.vendor && { project: undefined, path: undefined }),
    })
    setMessages((old) =>
      old.map((v) =>
        v === m
          ? {
              role: 'assistant',
              text: p.jobConfig
                ? '已应用追溯握手块。点「打开调试」进入设备联调。'
                : '已应用提案到工作区。请复验虚拟工位。',
            }
          : v,
      ),
    )
  }
  if (protectedTech)
    return (
      <div className="empty">
        <Bot />
        <p>技师可在现场诊断中检查采样并交接给工程师。编程助手需要设备工程师身份。</p>
      </div>
    )
  return (
    <div className="assistant">
      <div className="chat" ref={chat}>
        <div className="intro">
          <Sparkles size={23} />
          <h3>PLC 工程助手</h3>
          <p>
            {model
              ? '模型已配置。发送时会将源码、近期对话和当前帧交给指定模型。'
              : s.settings.du
                ? '本地规则可读取当前扫描数据、解释放行条件并生成压降上限修改提案。'
                : '使用本地规则，支持工位模板、握手、计数、消抖、定时器和扫描诊断。'}
          </p>
          {(s.settings.du
            ? [
                '分析当前工位卡在哪里',
                '为什么 2402 气密 NG，TestDone 已经是 1？',
                '解释四轴拧紧和气密放行条件',
                '把压降上限改成 25 Pa',
              ]
            : [
                '分析当前工位卡在哪里',
                '将全局超时改成 4 秒',
                '生成 DU 三合一电驱工位',
                '用 ' + (s.vendor === 'tia' ? 'TwinCAT' : '博途') + ' 生成托盘工位模板',
                '写一个机器人握手功能块，3 秒超时',
                '生成到位传感器接通延时 60 ms',
                '生成电池包拧紧追溯握手，超时 3 秒',
              ]
          ).map((q) => (
            <button key={q} disabled={busy} onClick={() => send(q)}>
              {q}
              <ChevronRight />
            </button>
          ))}
        </div>
        {messages.map((m, i) => (
          <div key={i} className={'msg ' + m.role}>
            {m.role === 'assistant' && (
              <b>
                <Bot /> {m.proposal?.mode ?? 'PLC Agent'}
              </b>
            )}
            <div>{m.text}</div>
            {m.proposal?.code && (
              <>
                <Preview code={m.proposal.code} base={m.base!} s={s} />
                <button
                  className="primary"
                  disabled={technician || m.base !== s.source}
                  onClick={() => accept(m)}
                >
                  <Check />
                  {m.base === s.source ? '应用到工作区' : '提案已过期'}
                </button>
              </>
            )}
          </div>
        ))}
        {busy && <p>正在准备提案…</p>}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          send(input)
        }}
      >
        <textarea
          value={input}
          placeholder="描述控制逻辑或调试问题…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send(input)
            }
          }}
        />
        <div>
          <small>
            {model ? '已连接模型配置' : '本地规则'} · {platforms[s.vendor]}
          </small>
          <button title="发送" className="primary" disabled={!input.trim() || busy}>
            <SendHorizontal />
          </button>
        </div>
      </form>
    </div>
  )
}
export function Editor({
  s,
  change,
  openImport,
  openBuild,
  run,
  undo,
  notify,
  test,
  results,
  tech,
  block,
}: {
  block: () => void
  s: Station
  change: Change
  openImport: () => void
  openBuild: () => void
  run: () => void
  undo?: () => void
  notify: Notify
  test: () => void
  results?: ScenarioResult[]
  tech: boolean
}) {
  const numbers = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')
  useEffect(() => {
    try {
      createSimulation(s.source, s.settings)
      setStatus('可在本地扫描')
    } catch (e) {
      try {
        parseST(s.source)
        setStatus(
          isJobSource(s.source)
            ? '可打开设备联调 · 追溯握手块'
            : '可使用单块测试台 · 未匹配托盘工位接口',
        )
      } catch {
        setStatus(err(e))
      }
    }
  }, [s.source, s.settings])
  function template(v: Vendor) {
    change({
      ...s,
      vendor: v,
      ...sourceProfile(s, defaultSource(v)),
      source: defaultSource(v),
      jobConfig: undefined,
      ...(s.vendor !== v && { project: undefined, path: undefined }),
    })
    notify('已载入 ' + platforms[v] + ' 模板，可撤销')
  }
  const blockName = s.source.match(/FUNCTION_BLOCK\s+"?(\w+)/i)?.[1] ?? 'PLC'
  const name = s.path?.split('/').at(-1) ?? blockName + '.' + (s.vendor === 'tia' ? 'scl' : 'st')
  return (
    <div className="editor">
      <div className="bar">
        <button onClick={openImport} disabled={tech}>
          <Import />
          导入工程
        </button>
        <select
          disabled={tech}
          value=""
          aria-label="新建模板"
          onChange={(e) => template(e.target.value as Vendor)}
        >
          <option value="" disabled>
            新建模板
          </option>
          <option value="tia">TIA · SCL</option>
          <option value="twincat">TwinCAT · ST</option>
        </select>
        <button disabled={!undo || tech} title="撤销变更" onClick={undo}>
          <History />
        </button>
        <div className="grow" />
        <button onClick={block}>单块测试台</button>
        <button onClick={test}>
          <ClipboardCheck />
          回归测试
        </button>
        <button disabled={tech} onClick={openBuild}>
          <Hammer />
          厂商编译
        </button>
        <button className="primary" onClick={run}>
          <Play />
          打开调试
        </button>
      </div>
      <div className="filebar">
        <FileCode2 />
        {name}
        <span className="muted">{platforms[s.vendor]}</span>
        <div className="grow" />
        {s.project && (
          <button className="link" disabled={tech} onClick={openImport} title={s.path}>
            {s.project.filename}
          </button>
        )}
        {s.vendor === 'twincat' && (
          <button
            onClick={() => {
              try {
                saveFile(blockName + '.TcPOU', toTcPou(s.source))
              } catch (e) {
                notify(err(e))
              }
            }}
          >
            导出 TcPOU
          </button>
        )}
        <button onClick={() => saveFile(name.replace(/\.tcpou$/i, '.st'), s.source)}>
          <Download />
          源码
        </button>
      </div>
      <div className="code-box">
        <div ref={numbers}>
          {s.source
            .split('\n')
            .map((_, i) => i + 1)
            .join('\n')}
        </div>
        <textarea
          readOnly={tech}
          value={s.source}
          spellCheck={false}
          aria-label="PLC 源码"
          wrap="off"
          onScroll={(e) => {
            numbers.current!.scrollTop = e.currentTarget.scrollTop
          }}
          onChange={(e) => change({ ...s, source: e.target.value })}
        />
      </div>
      <div className={'check ' + (status.startsWith('可') ? 'good' : 'bad')}>
        <Activity />
        {status}
      </div>
      {results && (
        <div className="editor-suite">
          <b>
            本地回归 · {results.filter((r) => r.ok).length} / {results.length} 通过
          </b>
          <Suite results={results} />
        </div>
      )}
    </div>
  )
}
export function ProjectPane({
  s,
  load,
  tech,
  ready,
}: {
  s: Station
  load: Change
  tech: boolean
  ready: boolean
}) {
  const [p, setP] = useState<Project>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [path, setPath] = useState('')
  useEffect(() => {
    if (s.project) {
      setBusy(true)
      api<Project>('project/' + s.project.id)
        .then((proj) => {
          setP(proj)
          setPath(proj.sources.find((v) => v.path === s.path)?.path ?? proj.sources[0]?.path ?? '')
        })
        .catch((e) => setError(err(e)))
        .finally(() => setBusy(false))
    }
  }, [])
  async function inspect(file?: File) {
    if (!file) return
    setError('')
    setBusy(true)
    setP(undefined)
    try {
      const form = new FormData()
      form.append('file', file)
      const p = await api<Project>('import', form)
      setP(p)
      setPath(p.sources[0]?.path ?? '')
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  function open(project: Project, file: string | undefined, source: string) {
    const suffix = project.tiaBlock ? ' · ' + project.tiaBlock.block : ''
    load({
      ...s,
      id: crypto.randomUUID(),
      name: (project.filename.slice(0, suffix ? 38 : 70) + suffix).slice(0, 80),
      ...sourceProfile(s, source, true),
      vendor: project.vendor,
      project,
      path: file,
      source,
      jobConfig: undefined,
      addresses: {},
    })
  }
  return (
    <>
      <p>
        支持 TIA 工程入口、ZAP、SCL、TwinCAT 工程归档、TcPOU、ST 与完整工程 ZIP。原文件保存在本机，限 128
        MiB。
      </p>
      <label className="drop">
        <Import />
        选择工程或源码
        <input type="file" disabled={busy || tech} onChange={(e) => inspect(e.target.files?.[0])} />
      </label>
      {error && <p className="bad">{error}</p>}
      {busy && <p>正在识别工程…</p>}
      {p && (
        <>
          <h3>
            {p.filename} · {platforms[p.vendor]}
          </h3>
          <details>
            <summary>
              {p.names.length} 个工程文件 · SHA256 {p.digest.slice(0, 12)}
            </summary>
            <pre>{p.digest + '\n' + p.names.join('\n')}</pre>
          </details>
          {p.notes.map((t, i) => (
            <p className="warning" key={i}>
              {t}
            </p>
          ))}
          {p.vendor === 'tia' && p.buildable && !tech && (
            <TiaBlocks
              key={p.id}
              id={p.id}
              ready={ready}
              open={({ item, source }) => {
                const { plc, groups, block } = item
                open(
                  { ...p, tiaBlock: { plc, groups, block } },
                  [plc, ...groups, block].join('/') + '.scl',
                  source,
                )
              }}
            />
          )}
          {!!p.sources.length && (
            <label>
              打开源码
              <select value={path} onChange={(e) => setPath(e.target.value)}>
                {p.sources.map((v) => (
                  <option key={v.path}>{v.path}</option>
                ))}
              </select>
            </label>
          )}
          <p>
            {path
              ? '在新工位打开所选文件，原工位保留。'
              : '仅打开原工程时编辑器为空，可单独编译原始工程。'}
          </p>
          <button
            className={p.vendor === 'tia' && p.buildable && ready ? '' : 'primary'}
            disabled={tech}
            onClick={() =>
              open(p, path || undefined, p.sources.find((v) => v.path === path)?.text ?? '')
            }
          >
            {path ? '打开工程' : '仅打开原工程'}
          </button>
        </>
      )}
    </>
  )
}
export function Compiler({ s, ready, example }: { s: Station; ready: boolean; example?: boolean }) {
  const [applied, setApplied] = useState(false),
    [busy, setBusy] = useState(false),
    [log, setLog] = useState('')
  const [target, setTarget] = useState(
    s.vendor === 'twincat' && s.path?.toLowerCase().endsWith('.tcpou')
      ? s.path
      : (s.project?.tiaBlock?.plc ?? ''),
  )
  async function build() {
    setBusy(true)
    setLog('')
    try {
      const r = await api<{ ok: boolean; log: string; applied: boolean }>('build', {
        id: s.project?.id,
        target: target || undefined,
        source: applied ? s.source : undefined,
      })
      setLog(
        (r.applied ? '含候选源码' : '原始工程') + ' · 编译' + (r.ok ? '成功' : '失败') + '\n' + r.log,
      )
    } catch (e) {
      setLog(err(e))
    } finally {
      setBusy(false)
    }
  }
  if (example)
    return (
      <>
        <h3 className="good">{s.project?.filename.replace(/\.zip$/i, '')} · 模拟编译通过</h3>
        <p>已读取 {s.path}，完成本地语法和工位 I/O 接口检查。演示使用 20 ms 扫描。</p>
        <p>此包为仿真示例，仅含源码、点表、工位配置和事件记录。未调用博途编译器，未下装到 PLC。</p>
      </>
    )
  return (
    <>
      <p>
        {platforms[s.vendor]} · {s.project?.filename ?? '未导入工程'}
      </p>
      {!ready && (
        <p className="warning">
          未配置 Windows 编译桥。需要已授权的 TIA V20 Openness 或 TwinCAT XAE 工程站。请参阅
          docs/bridge.md。
        </p>
      )}
      {!s.project?.buildable && <p className="warning">请先导入完整的 .zap20 或包含工程目录的 ZIP。</p>}
      {s.project?.tiaBlock && (
        <p>原始块位置 · {s.path}。候选编译由博途根据源码中的块名生成，原包保持不变。</p>
      )}
      {applied && s.vendor === 'tia' && /[^\x00-\x7f]/.test(s.source) && (
        <p className="warning">
          当前编译桥仅接受 ASCII 候选 SCL。请保留原文，使用博途核验含其他字符的块。
        </p>
      )}
      <label>
        编译范围
        <select
          disabled={busy}
          value={Number(applied)}
          onChange={(e) => {
            setApplied(e.target.value === '1')
            setLog('')
          }}
        >
          <option value="0">仅原始工程，不含编辑器修改</option>
          <option value="1">在副本中应用编辑器源码并编译</option>
        </select>
      </label>
      {(s.vendor === 'tia' || applied) && (
        <label>
          {s.vendor === 'tia' ? 'PLC 软件名（单 PLC 可留空）' : '工程内 .TcPOU 相对路径'}
          <input
            disabled={busy}
            value={target}
            onChange={(e) => {
              setTarget(e.target.value)
              setLog('')
            }}
          />
        </label>
      )}
      <button
        className="primary"
        onClick={build}
        disabled={
          busy ||
          !ready ||
          !s.project?.buildable ||
          (applied && (!s.source.trim() || (s.vendor === 'tia' && /[^\x00-\x7f]/.test(s.source))))
        }
      >
        {busy ? '正在离线编译…' : '开始编译'}
      </button>
      {log && <pre>{log}</pre>}
    </>
  )
}
