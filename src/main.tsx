import { DuGuide } from './DuPanel.tsx'
import { duStatus, duLabels, duFaults, channelName, duSteps } from '../shared/du-profile.ts'
import type { DuFrame } from '../shared/contract.ts'
import { jobSource } from '../shared/job-code.ts'
import { Jobs } from './Jobs.tsx'
import { isJobSource, sampledJob } from '../shared/job-engine.ts'
import type { JobRecord } from '../shared/job-contract.ts'
import { CaptureLab } from './CaptureLab.tsx'
import type { ReplayTarget, TrialSettings } from '../shared/verification.ts'
import { Sil } from './Sil.tsx'
import type { Snapshot } from '../shared/workspace.ts'
import { Line } from './Line.tsx'
import { Block } from './Block.tsx'
import { verify } from '../shared/recipes.ts'
import { lazy, Suspense, useState, useEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Play,
  Pause,
  StepForward,
  RotateCcw,
  ChevronDown,
  CircuitBoard,
  FolderPlus,
  Boxes,
  MonitorCog,
  Cable,
  Users,
  Stethoscope,
  Activity,
  Sparkles,
  FileInput,
  Timer,
  TriangleAlert,
  ArrowRightLeft,
  ClipboardCheck,
  ListChecks,
  CircleHelp,
  X,
  FolderOpen,
  Check,
  ScrollText,
  Cpu,
  UserRound,
  Bug,
  ArrowLeft,
} from 'lucide-react'
import { createSimulation, stepNames, expected } from '../shared/engine.ts'
import {
  inputs,
  type Input,
  type Simulation,
  type Frame,
  type Overrides,
  type Signal,
  type ScenarioResult,
} from '../shared/contract.ts'
import { type Station, type Ticket, labels, platforms } from '../shared/workspace.ts'
import { api, authenticate, blankFrame, freshStation, cleanStation, clock, err } from './lib.ts'
import { Rack } from './Rack.tsx'
import { Scene } from './Scene.tsx'
import { Signals } from './Signals.tsx'
import { Trace } from './Trace.tsx'
import { Editor, Assistant, Compiler, NewProject, ProjectPane, Suite } from './Editor.tsx'
import { Field } from './Field.tsx'
import { Twin, Handoff, Team } from './Workflow.tsx'
import {
  DemoGuide,
  loadDemo,
  packLink,
  demoRequested,
  photoDemo,
  demoFile,
  demoCode,
  duLink,
  type DemoStage,
} from './PackDemo.tsx'
import './style.css'

const Verification = lazy(() => import('./Verification.tsx'))
const pages = [
  ['程序开发', CircuitBoard],
  ['虚拟调试', MonitorCog],
  ['工程验证', ListChecks],
  ['设备联调', Cable],
  ['现场诊断', Stethoscope],
  ['数字孪生', Boxes],
  ['班组协作', Users],
] as const
const roles = ['设备工程师', '设备技师']
type Page = (typeof pages)[number][0]
const store = 'openplc.workspace.v1'
function initial(restore = true) {
  try {
    const data = JSON.parse(restore ? (localStorage.getItem(store) ?? '{}') : '{}') as {
      stations: Station[]
      id: string
    }
    if (data.stations?.length && data.stations.some((s) => s.id === data.id)) return data
  } catch {}
  const s = freshStation()
  return { stations: [s], id: s.id }
}
function runtime(s: Station, seed = false) {
  let sim: Simulation | undefined
  const trace: Frame[] = []
  try {
    sim = createSimulation(s.source, s.settings)
    trace.push(sim.frame)
    if (seed) for (let i = 0; i < 503 && !sim.frame.io.Alarm; i++) trace.push(sim.advance())
    return { sim, trace, error: '' }
  } catch (e) {
    return { sim: undefined, trace: [blankFrame()], error: err(e) }
  }
}

type Status = {
  lab: boolean
  sil: boolean
  vendor: boolean
  model: boolean
  member?: { name: string; role: string }
}
function Entry() {
  const [demo, setDemo] = useState<Station>()
  const [ready, setReady] = useState<Status>(),
    [login, setLogin] = useState(false),
    [message, setMessage] = useState('')
  async function start(token = '') {
    try {
      authenticate(token)
      if (!token && (await api<{ required: boolean }>('access')).required) {
        setLogin(true)
        return
      }
      const status = await api<Status>('status')
      if (demoRequested && !status.member) setDemo(await loadDemo())
      setReady(status)
    } catch (e) {
      authenticate('')
      setMessage(err(e))
    }
  }
  useEffect(() => {
    start()
  }, [])
  if (ready) return <App status={ready} demo={demo} />
  return (
    <div className="entry">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          start(String(new FormData(e.currentTarget).get('token') || '').trim())
        }}
      >
        <div className="brand">
          <img src="/mark.svg" alt="" />
          OpenPLC
        </div>
        {login ? (
          <>
            <p>使用管理员分配的成员凭证登录。此模式下编辑草稿仅保存在当前标签页，退出前请导出。</p>
            <input autoComplete="off" name="token" type="password" required placeholder="成员凭证" />
            <button className="primary">进入工作区</button>
          </>
        ) : message ? (
          <button>重新连接</button>
        ) : (
          <p>正在连接工作区…</p>
        )}
        {message && <p className="bad">{message}</p>}
      </form>
    </div>
  )
}
function App({ status, demo }: { status: Status; demo?: Station }) {
  const [work, setWork] = useState(() =>
    demo ? { stations: [demo], id: demo.id } : initial(!status.member),
  )
  const [demoStage, setDemoStage] = useState<DemoStage>(demo ? 'loss' : 'manual')
  const [previousDu, setPreviousDu] = useState<DuFrame>()
  const [sceneReady, setSceneReady] = useState(!demo)
  const s = work.stations.find((v) => v.id === work.id)!
  const [first] = useState(() => {
    const example = freshStation(s.vendor)
    return runtime(
      s,
      !s.project &&
        s.source === example.source &&
        JSON.stringify(s.settings) === JSON.stringify(example.settings),
    )
  })
  const recording = useRef(first.trace)
  const sim = useRef(first.sim),
    [trace, setTrace] = useState(first.trace),
    [error, setError] = useState(first.error)
  const [lab, setLab] = useState<'line' | 'block' | 'sil' | 'capture' | undefined>(
    demo && photoDemo ? 'capture' : undefined,
  )
  const verificationSessions = useRef(new Map<string, TrialSettings>())
  const [openedVerification, setOpenedVerification] = useState(false)
  const [trialInput, setTrialInput] = useState<Frame[]>()
  const [inspect, setInspect] = useState<{ replay?: ReplayTarget; line?: number; network?: number }>()
  const [jobRecord, setJobRecord] = useState<JobRecord>()
  const [attachment, setAttachment] = useState<Snapshot>()
  const [page, setPage] = useState<Page>(
      status.member?.role === roles[1]
        ? '现场诊断'
        : isJobSource(s.source)
          ? '设备联调'
          : first.error
            ? '程序开发'
            : '虚拟调试',
    ),
    [modal, setModal] = useState(''),
    [toast, setToast] = useState('')
  const [role, setRole] = useState(status.member?.role ?? roles[0]),
    tech = role === roles[1]
  const [agent, setAgent] = useState(false),
    [playing, setPlaying] = useState(!!demo && !photoDemo),
    [speed, setSpeed] = useState(1)
  const [focus, setFocus] = useState<Input>(),
    [overrides, setOverrides] = useState<Overrides>({})
  const [watched, setWatched] = useState<Signal[]>(
    demo?.settings.du
      ? ['ScanReq', 'ScanOK', 'Release', 'Alarm']
      : demo
        ? ['RobotReq', 'RobotDone', 'Release', 'Alarm']
        : ['PartPresent', 'Clamped', 'RobotReq', 'RobotDone'],
  )
  const [tick, setTick] = useState<number>(),
    [suite, setSuite] = useState<ScenarioResult[]>()
  const [undoStack, setUndoStack] = useState<Station[]>([])
  const [evidence, setEvidence] = useState<Ticket>(),
    [field, setField] = useState<unknown>(),
    [note, setNote] = useState('')
  const [refresh, setRefresh] = useState(0)
  const frame = trace.find((f) => f.tick === tick) ?? trace.at(-1)!
  const history = tick !== undefined || !!evidence
  const wait = expected[frame.step]
  const alert = frame.io.Alarm
  const naming = frame.du ? duLabels : labels
  const injected =
    !!s.settings.du?.ngEvery ||
    s.settings.missing.length > 0 ||
    Object.values(s.settings.dropEvery ?? {}).some(Boolean)
  const debug = page === '虚拟调试',
    edit = page === '程序开发'
  useEffect(() => {
    if (status.member || demo) return
    try {
      localStorage.setItem(store, JSON.stringify({ ...work, stations: work.stations.map(cleanStation) }))
    } catch {
      setToast('浏览器空间不足，请导出工位保存修改')
    }
  }, [work])
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(''), 3800)
      return () => clearTimeout(t)
    }
  }, [toast])
  useEffect(() => {
    document.title = (demo ? demoCode + ' · 演示 · ' : 'OpenPLC Studio · ') + page
  }, [page])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') setModal('')
      if (
        e.code === 'Space' &&
        !lab &&
        debug &&
        !modal &&
        !error &&
        !alert &&
        !history &&
        !(e.target as HTMLElement).closest('textarea, input, select, button')
      ) {
        e.preventDefault()
        setPlaying((v) => !v)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [debug, modal, error, alert, history, lab])
  function advance(n = 1) {
    let stopped = false
    const frames: Frame[] = []
    try {
      for (let i = 0; i < n && sim.current; i++) {
        const f = sim.current.advance(overrides)
        frames.push(Object.keys(overrides).length ? { ...f, forced: { ...overrides } } : f)
        if (f.io.Alarm || (demoStage === 'retest' && f.cycles === 1 && f.io.ExitClear)) {
          stopped = true
          break
        }
      }
    } catch (e) {
      setError(err(e))
      stopped = true
    }
    if (stopped) setPlaying(false)
    if (frames.length) {
      recording.current = recording.current.concat(frames).slice(-6001)
      setTrace(recording.current.slice(s.settings.du ? -751 : -601))
    }
    return stopped
  }
  useEffect(() => {
    if (!playing || !sceneReady) return
    let base = performance.now()
    const id = setInterval(() => {
      if (demo && document.hidden) {
        base = performance.now()
        return
      }
      const now = performance.now(),
        n = Math.min(50, Math.floor(((now - base) * speed) / 20))
      if (n) {
        base += (n * 20) / speed
        // Stop the timer before React commits the pause. A queued scan would
        // overwrite the one-scan completion pulse on slow GPU frames.
        if (advance(n)) clearInterval(id)
      }
    }, 40)
    return () => clearInterval(id)
  }, [playing, speed, overrides, sceneReady, demoStage])
  function reset(station = s) {
    setPlaying(false)
    setTick(undefined)
    setOverrides({})
    setFocus(undefined)
    setEvidence(undefined)
    const next = runtime(station)
    sim.current = next.sim
    recording.current = next.trace
    setTrace(next.trace)
    setError(next.error)
  }
  function change(next: Station, undo = false, stage: DemoStage = 'manual') {
    setInspect(undefined)
    setTrialInput(undefined)
    setDemoStage(stage)
    if (next.id !== s.id) setUndoStack([])
    else if (!undo) setUndoStack((list) => [...list.slice(-19), s])
    setWork((w) => ({
      id: next.id,
      stations: w.stations.some((v) => v.id === next.id)
        ? w.stations.map((v) => (v.id === next.id ? next : v))
        : [...w.stations, next],
    }))
    reset(next)
    setSuite(undefined)
  }
  function runDemo(repair: boolean) {
    if (!demo) return
    setPreviousDu(repair ? frame.du : undefined)
    const du = demo.settings.du
    const next = repair
      ? {
          ...demo,
          settings: {
            ...demo.settings,
            dropEvery: {},
            ...(du && { du: { ...du, ngEvery: 0, firstSerial: frame.du?.serial ?? du.firstSerial } }),
          },
        }
      : demo
    change(next, false, repair ? 'retest' : 'loss')
    setAgent(false)
    setPlaying(true)
  }
  function forceSignals(next: Overrides) {
    if (demo) setDemoStage('manual')
    setOverrides(next)
  }
  function go(next: Page) {
    setPlaying(false)
    setModal('')
    setPage(next)
    if (next === '工程验证') setOpenedVerification(true)
    setInspect(undefined)
    setTrialInput(undefined)
    setLab(undefined)
    setJobRecord(undefined)
    if (evidence && next !== '虚拟调试') {
      setEvidence(undefined)
      setTick(undefined)
      setOverrides({})
      recording.current = [sim.current?.frame ?? blankFrame()]
      setTrace(recording.current)
    }
    if (next !== '现场诊断') setField(undefined)
  }
  function locate(target: { replay?: ReplayTarget; line?: number; network?: number }) {
    go('程序开发')
    setInspect(target)
    if (target.replay) setToast('单块第 1 拍对应试验第 0 拍，显示本地重放与输入记录的对照')
  }
  function dialog(name: string) {
    setPlaying(false)
    setModal(name)
  }
  function test() {
    try {
      setSuite(verify(s.source, s.settings))
      if (debug) dialog('回归测试')
    } catch (e) {
      setToast(err(e))
    }
  }
  function assign(text?: string, recording?: unknown, snapshot?: Snapshot) {
    setAttachment(snapshot)
    setField(recording)
    setNote(
      text ??
        (frame.du
          ? s.name +
            ' · DU-' +
            frame.du.serial +
            ' · ' +
            duStatus(frame) +
            ' · 压降 ' +
            frame.du.decayPa +
            ' Pa，上限 ' +
            frame.du.limitPa +
            ' Pa · 故障码 ' +
            frame.du.fault
          : s.name +
            ' · ' +
            (stepNames[frame.step] ?? '待检查') +
            (wait ? '，等待' + labels[wait] + ' ' + frame.elapsed + ' ms' : '') +
            (alert ? '，报警锁存' : '') +
            '。'),
    )
    dialog('创建交接单')
  }
  function replay(t: Ticket) {
    const snap = t.snapshot
    if (snap.job) {
      go('设备联调')
      setJobRecord(snap.job)
      return
    }
    if (snap.field) {
      setField(snap.field)
      go('现场诊断')
      return
    }
    const copy = {
      ...snap.station,
      id: crypto.randomUUID(),
      name: snap.station.name.slice(0, 73) + ' · 回放',
    }
    change(copy)
    recording.current = snap.trace
    setTrace(snap.trace)
    setTick(snap.frame.tick)
    setEvidence(t)
    if (snap.sil) setLab('sil')
    setOverrides(snap.overrides)
    setSuite(snap.suite)
    setPage('虚拟调试')
    setAgent(false)
  }
  function fault(k?: Input) {
    const st = {
      ...s,
      settings: {
        ...s.settings,
        missing: k ? [k] : [],
        dropEvery: {},
        ...(s.settings.du && { du: { ...s.settings.du, ngEvery: 0 } }),
      },
    }
    change(st)
    setModal('')
    if (!error) setPlaying(true)
  }
  let content: ReactNode
  switch (modal) {
    case '虚拟 I/O 模块':
      content = (
        <Rack
          s={s}
          frame={frame}
          overrides={history ? (frame.forced ?? {}) : overrides}
          force={forceSignals}
          disabled={history || !!error}
        />
      )
      break
    case '新建工程':
      content = (
        <NewProject
          vendor={s.vendor}
          load={(v) => {
            change(v)
            go('程序开发')
          }}
        />
      )
      break
    case '导入工程':
      content = (
        <ProjectPane
          s={s}
          stations={work.stations}
          ready={status.vendor}
          tech={tech}
          load={(v) => {
            change(v)
            go('程序开发')
          }}
        />
      )
      break
    case '厂商编译':
      content = (
        <Compiler
          s={s}
          ready={status.vendor}
          example={!!demo && demo.project?.id === s.project?.id && demo.source === s.source}
        />
      )
      break
    case '切换工位':
      content = (
        <div className="options">
          {work.stations.map((v) => (
            <button
              key={v.id}
              onClick={() => {
                change(v)
                go(
                  edit || (!isJobSource(v.source) && runtime(v).error)
                    ? '程序开发'
                    : isJobSource(v.source)
                      ? '设备联调'
                      : '虚拟调试',
                )
              }}
            >
              <Boxes />
              {v.line} / {v.name}
              <div className="grow" />
              {v.id === s.id ? <Check /> : platforms[v.vendor]}
            </button>
          ))}
          <button onClick={() => go('数字孪生')}>
            <FolderOpen />
            管理工厂与工位
          </button>
        </div>
      )
      break
    case '角色切换':
      content = status.member ? (
        <>
          <h3>
            {status.member.name} · {role}
          </h3>
          <p>编辑器草稿仅保存在当前标签页。退出前请导出，交接记录仍保留在工作区。</p>
          <button onClick={() => location.reload()}>退出登录</button>
        </>
      ) : (
        <div className="options">
          <p>角色切换为本机演示。技师以诊断和回放为主，工程师可修改程序和模型。</p>
          {roles.map((r) => (
            <button
              key={r}
              onClick={() => {
                setRole(r)
                go(r === roles[1] ? '现场诊断' : '虚拟调试')
              }}
            >
              <UserRound />
              {r}
              <div className="grow" />
              {role === r && <Check />}
            </button>
          ))}
        </div>
      )
      break
    case '故障注入':
      content = (
        <div className="options">
          <p>选择场景后从第 0 帧运行，解除手动强制与间歇性故障。故障持续到恢复正常场景。</p>
          <button onClick={() => fault()}>
            <RotateCcw />
            恢复正常场景
            <div className="grow" />
            {!injected && <Check />}
          </button>
          {inputs.map((k) => (
            <button key={k} onClick={() => fault(k)}>
              <TriangleAlert />
              {naming[k]}缺失
              <div className="grow" />
              <code>{channelName(k, !!frame.du)}</code>
              {s.settings.missing.includes(k) && <Check />}
            </button>
          ))}
        </div>
      )
      break
    case '回归测试':
      content = (
        <>
          <p>
            基于当前源码与设备延时，在隔离仿真中运行，忽略手动强制。{suite?.filter((t) => t.ok).length} /{' '}
            {suite?.length} 通过。
          </p>
          <Suite results={suite ?? []} />
        </>
      )
      break
    case '创建交接单':
      content = (
        <Handoff
          snapshot={
            attachment ?? { station: s, frame, trace: recording.current, overrides, suite, field }
          }
          initial={note}
          role={role}
          sent={() => {
            setRefresh((v) => v + 1)
            go('班组协作')
          }}
        />
      )
      break
    case '使用指南':
      content = s.settings.du ? (
        <div className="guide">
          <h3>01　看终拧扭矩和压降</h3>
          <p>
            OP40
            对电驱逆变器上盖做四轴拧紧和气密检测。点三维设备标签筛选信号，点输入行可强制虚拟输入。波形每
            20 ms 采样一次。
          </p>
          <h3>02　区分完成与合格</h3>
          <p>
            在默认演示中，DU-2401 压降 18 Pa，合格放行。DU-2402 在 14 秒收到检测完成信号，压降 56
            Pa，超过 30 Pa 上限，触发故障 41。PLC 保持禁止放行。
          </p>
          <h3>03　定位与复测</h3>
          <p>
            点击「定位检测」回到请求发出那一拍，点「回到最新」。在「PLC Agent」中询问“为什么气密
            NG”。点「模拟修复并复测」让同号工件重新走完流程，对比两次压降。
          </p>
          <h3>04　验证与交接</h3>
          <p>
            点「回归测试」检查压降临界值、各轴扭矩越界、超时和残留信号。报警后可点「保存交接」记录源码和轨迹，供另一位同事复查。
          </p>
          <p>本工位采用合成数据和本地 SCL 仿真，未连接产线。所有参数仅供演示。</p>
        </div>
      ) : (
        <div className="guide">
          <h3>01　离线复现</h3>
          <p>
            打开示例时已预跑 10.06 秒。运行或按空格继续，单步为 20
            ms。点设备标签筛选信号，点输入行设置强制。拖动波形查看历史。
          </p>
          <h3>02　制造一次握手异常</h3>
          <p>
            选择故障注入 →
            机器人完成缺失。程序在报警时暂停。用交接单保存记录，再从故障注入中恢复正常场景。
          </p>
          <h3>03　开发与验证</h3>
          <p>
            选择「新建工程」搭建空白梯形图或顺序图，也可导入博途或 TwinCAT 程序块。
            在「程序开发」点触点、线圈或转移条件编辑，打开「离线监测」切换输入、单步检查。 内置执行器支持
            ST/SCL 子集，厂商编译需要授权 Windows 工程站。
          </p>
          <h3>04　虚拟 PLC 联调</h3>
          <p>
            在调试台选择「虚拟 PLC」。导出隔离工程用的联调程序，将设备闭环或输入重放任务交给 Windows
            仿真工程站，导入回执即可逐拍对比。联调只检查单个工位功能块。
          </p>
          <h3>05　设备联调</h3>
          <p>
            选机器人、拧紧轴或读码器，模拟旧任务、工件错配及不合格回执。打开程序后可改写
            FB_TraceJob，复测同一份输入。实验室联调需单独的仿真网络。
          </p>
          <h3>06　现场诊断</h3>
          <p>
            现场只读。未连接时可打开合成示例。这里的数字孪生仅表示信号和工序，不能作安全、碰撞或投产验收依据。
          </p>
        </div>
      )
      break
  }
  return (
    <div className="app">
      <header>
        <div className="brand">
          <img src="/mark.svg" alt="" />
          OpenPLC
        </div>
        <em />
        <button className="project" onClick={() => dialog('切换工位')}>
          <FolderOpen />
          <span>{s.line}</span>
          <ChevronDown />
        </button>
        <span className="platform">
          <Cpu />
          {platforms[s.vendor]}
        </span>
        <div className="grow" />
        {!status.member &&
          (demo ? (
            <a className="demo-link" href="/" title="退出后示例草稿将清空，请先导出修改">
              退出演示
            </a>
          ) : (
            <>
              <a className="demo-link du-link" href={duLink} target="_blank" rel="noopener">
                <Play />
                DU 演示
              </a>
              <a className="demo-link" href={packLink} target="_blank" rel="noopener">
                <Play />
                调试演示
              </a>
            </>
          ))}
        {demo && (
          <a className="demo-link demo-file" href={demoFile} download>
            <FolderOpen />
            下载示例
          </a>
        )}
        <button
          className="import"
          aria-label="新建工程"
          title="新建工程"
          onClick={() => dialog('新建工程')}
          disabled={tech}
        >
          <FolderPlus />
          新建工程
        </button>
        <button
          className="import"
          aria-label="导入工程"
          title="导入工程"
          onClick={() => dialog('导入工程')}
          disabled={tech}
        >
          <FileInput />
          导入工程
        </button>
        <button
          className="share"
          onClick={() => assign()}
          disabled={
            !!lab ||
            page === '工程验证' ||
            page === '现场诊断' ||
            page === '设备联调' ||
            isJobSource(s.source)
          }
        >
          <ArrowRightLeft />
          交接
        </button>
        <em />
        <button className="role" onClick={() => dialog('角色切换')}>
          <div className="avatar">
            <UserRound />
          </div>
          <span>{status.member?.name ?? role}</span>
          <ChevronDown />
        </button>
      </header>
      <main>
        <nav>
          {pages
            .filter(([name]) => name !== '工程验证' || !tech)
            .map(([name, Icon]) => (
              <button key={name} className={page === name ? 'current' : ''} onClick={() => go(name)}>
                <Icon />
                {name}
              </button>
            ))}
          <div className="grow" />
          <button onClick={() => dialog('使用指南')}>
            <CircleHelp />
            使用指南
          </button>
        </nav>
        {openedVerification && !tech && (
          <Suspense
            fallback={page === '工程验证' && !lab ? <div className="row">正在载入工程验证…</div> : null}
          >
            <Verification
              key={s.id}
              station={s}
              sessions={verificationSessions.current}
              active={!lab && page === '工程验证'}
              model={status.model}
              onLocate={(line, network) => locate({ line, network })}
              onReplay={(replay) => locate({ replay })}
              onVendor={(frames) => {
                setTrialInput(frames)
                setLab('sil')
              }}
              onCopy={(source, settings) => {
                const id = crypto.randomUUID()
                verificationSessions.current.set(id, settings)
                change({
                  ...s,
                  id,
                  name: s.name.slice(0, 70) + ' · 候选副本',
                  source,
                  project: undefined,
                  path: undefined,
                })
                go('程序开发')
                setToast('已复制候选源码和验证配置，原工位未改动')
              }}
            />
          </Suspense>
        )}
        {page === '设备联调' && (
          <Jobs
            key={s.id}
            station={s}
            initial={jobRecord}
            tech={tech}
            ready={status.lab}
            handoff={(note, snap) => assign(note, undefined, snap)}
            edit={(source, vendor, jobConfig) => {
              if (source !== s.source || vendor !== s.vendor) {
                change({
                  ...s,
                  name: s.name.slice(0, 65) + ' · 设备联调',
                  id: crypto.randomUUID(),
                  project: undefined,
                  path: undefined,
                  source,
                  vendor,
                  jobConfig,
                })
              } else change({ ...s, jobConfig })
              go('程序开发')
            }}
          />
        )}
        {lab === 'line' && (
          <Line
            stations={work.stations.filter(
              (a) => a.line === s.line && a.factory === s.factory && !isJobSource(a.source),
            )}
            onClose={() => setLab(undefined)}
          />
        )}
        {lab === 'capture' && <CaptureLab key={s.id} station={s} onClose={() => setLab(undefined)} />}
        {lab === 'sil' && (
          <Sil
            station={s}
            ready={status.sil}
            tech={tech}
            trace={trialInput ?? recording.current}
            fixedTrace={!!trialInput}
            onGraph={(replay) => locate({ replay })}
            initial={evidence?.snapshot.sil}
            handoff={(text, snap) => assign(text, undefined, snap)}
            onClose={() => setLab(undefined)}
          />
        )}
        {lab === 'block' && <Block source={s.source} onClose={() => setLab(undefined)} />}
        {!lab && (debug || edit) && (
          <div className="desk">
            {debug ? (
              <div className={'bench' + (demo ? ' demo-bench' : '')}>
                <div className="bar tools">
                  {history ? (
                    <button
                      className="primary"
                      onClick={() => (evidence ? reset() : setTick(undefined))}
                    >
                      <ArrowLeft />
                      {evidence ? '退出回放' : '回到最新'}
                    </button>
                  ) : (
                    <button
                      className="primary play"
                      disabled={!!error || alert}
                      onClick={() => setPlaying(!playing)}
                    >
                      {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                      {playing ? '暂停' : '运行'}
                    </button>
                  )}
                  <button disabled={playing || history || alert || !!error} onClick={() => advance()}>
                    <StepForward />
                    单步
                  </button>
                  <button onClick={() => reset()} title="复位并清除手动强制">
                    <RotateCcw />
                    复位
                  </button>
                  <select
                    aria-label="仿真速度"
                    value={speed}
                    onChange={(e) => setSpeed(Number(e.target.value))}
                  >
                    {[0.25, 0.5, 1, 2, 4, 8].map((v) => (
                      <option value={v} key={v}>
                        {v}×
                      </option>
                    ))}
                  </select>
                  <em />
                  <div className="timer">
                    <Timer />
                    <code>{clock(frame.tick)}</code>
                  </div>
                  <div className="grow" />
                  {!history && !error && (
                    <button
                      aria-label={frame.du ? '特斯拉 DU 影像案例、奥迪电驱与大众整车' : '影像建模'}
                      title={frame.du ? '特斯拉与奥迪 DU 案例、大众生产影像' : '影像建模'}
                      onClick={() => {
                        setPlaying(false)
                        setLab('capture')
                      }}
                    >
                      <Boxes />
                      <span>{frame.du ? 'DU 影像案例' : '影像建模'}</span>
                    </button>
                  )}
                  {!frame.du && (
                    <button
                      aria-label="虚拟 PLC"
                      title="虚拟 PLC"
                      onClick={() => {
                        setPlaying(false)
                        setLab('sil')
                      }}
                    >
                      <Cpu />
                      <span>虚拟 PLC</span>
                    </button>
                  )}
                  <button onClick={test} aria-label="回归测试" title="回归测试">
                    <ClipboardCheck />
                    <span>回归测试</span>
                  </button>
                  <button onClick={() => dialog('故障注入')} className={injected ? 'injected' : ''}>
                    <Bug />
                    {s.settings.du?.ngEvery ? '故障预设' : injected ? '故障中' : '故障注入'}
                  </button>
                </div>
                {demo &&
                  s.id === demo.id &&
                  !!frame.du === !!demo.settings.du &&
                  !evidence &&
                  (frame.du ? (
                    <DuGuide
                      stage={demoStage}
                      frame={frame}
                      playing={playing}
                      previous={previousDu}
                      compiled={!error && demo.source === s.source && demo.project?.id === s.project?.id}
                      history={history}
                      trace={trace}
                      replay={runDemo}
                      seek={(t) => {
                        setPlaying(false)
                        setTick(t)
                      }}
                    />
                  ) : (
                    <DemoGuide
                      stage={demoStage}
                      frame={frame}
                      playing={playing}
                      compiled={!error && demo.source === s.source && demo.project?.id === s.project?.id}
                      history={history}
                      trace={trace}
                      replay={runDemo}
                      seek={(t) => {
                        setPlaying(false)
                        setTick(t)
                      }}
                    />
                  ))}
                {!!error ? (
                  <div className="scene empty">
                    <ScrollText size={34} />
                    <h2>无法启动本地扫描</h2>
                    <p>{error}</p>
                    <button className="primary" onClick={() => go('程序开发')}>
                      检查程序
                    </button>
                  </div>
                ) : (
                  <Scene
                    onReady={() => setSceneReady(true)}
                    frame={frame}
                    station={s}
                    history={history}
                    select={(i) => {
                      setFocus(i)
                      setAgent(false)
                    }}
                  />
                )}
                {alert && (
                  <div className="alarm-banner">
                    <TriangleAlert />
                    {frame.du ? (
                      <span>
                        故障 {frame.du.fault} · {duFaults[frame.du.fault] ?? duSteps[frame.step]}
                        {frame.du.fault === 41 ? ' · 检测已完成，请核对密封与检具记录' : ''}
                      </span>
                    ) : (
                      <>
                        {stepNames[frame.step]}报警 · 请核对{wait && labels[wait]}与联锁记录
                      </>
                    )}
                    <div className="grow" />
                    <button onClick={() => assign()}>保存交接</button>
                  </div>
                )}
                {frame.step !== 0 && (
                  <Trace
                    trace={trace}
                    frame={frame}
                    seek={(t) => {
                      setPlaying(false)
                      setTick(t)
                    }}
                    watched={watched}
                    setWatched={setWatched}
                  />
                )}
              </div>
            ) : (
              <Editor
                key={s.id}
                replay={inspect?.replay}
                locateLine={inspect?.line}
                locateNetwork={inspect?.network}
                block={() => setLab('block')}
                s={s}
                change={change}
                openImport={() => dialog('导入工程')}
                openBuild={() => dialog('厂商编译')}
                run={() =>
                  isJobSource(s.source) ? go('设备联调') : error ? setLab('block') : go('虚拟调试')
                }
                test={test}
                tech={tech}
                undo={
                  undoStack.length
                    ? () => {
                        change(undoStack.at(-1)!, true)
                        setUndoStack(undoStack.slice(0, -1))
                      }
                    : undefined
                }
                notify={setToast}
                results={suite}
              />
            )}
            <aside>
              {debug ? (
                <div className="subtabs">
                  <button className={!agent ? 'selected' : ''} onClick={() => setAgent(false)}>
                    <Activity />
                    信号监控
                  </button>
                  <button className={agent ? 'selected' : ''} onClick={() => setAgent(true)}>
                    <Sparkles />
                    PLC Agent
                  </button>
                </div>
              ) : (
                <div className="subtabs">
                  <button className="selected">
                    <Sparkles />
                    PLC Agent
                  </button>
                </div>
              )}
              <div className="side-body" hidden={agent || edit}>
                {frame.step === 0 ? (
                  <div className="empty">没有可显示的工位采样</div>
                ) : (
                  <Signals
                    trace={trace}
                    rack={() => dialog('虚拟 I/O 模块')}
                    frame={frame}
                    station={s}
                    overrides={history ? (frame.forced ?? {}) : overrides}
                    force={forceSignals}
                    focus={focus}
                    onFocus={setFocus}
                    disabled={history || !!error}
                  />
                )}
              </div>
              <div className="side-body" hidden={!agent && !edit}>
                <Assistant
                  key={s.id}
                  s={s}
                  frame={frame}
                  technician={tech}
                  apply={(v) => {
                    change(v)
                    go('程序开发')
                    setToast('提案已应用，可撤销')
                  }}
                  model={status.model}
                  protectedTech={!!status.member && tech}
                  notify={setToast}
                />
              </div>
            </aside>
          </div>
        )}
        {!lab && page === '数字孪生' && (
          <Twin
            line={() => setLab('line')}
            s={s}
            stations={work.stations}
            tech={tech}
            open={change}
            save={(v) => {
              change(v)
              go(isJobSource(v.source) ? '设备联调' : '虚拟调试')
            }}
            notify={setToast}
          />
        )}
        {page === '现场诊断' && (
          <Field
            handoff={assign}
            initial={field}
            replayJob={(samples) => {
              const r = sampledJob(
                samples,
                s.vendor,
                isJobSource(s.source) ? s.source : jobSource(s.vendor),
              )
              go('设备联调')
              setJobRecord(r)
            }}
          />
        )}
        {page === '班组协作' && (
          <Team station={s} key={refresh} role={role} replay={replay} newTicket={() => assign()} />
        )}
      </main>
      {modal && (
        <div
          className="mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setModal('')
          }}
        >
          <div className="modal" role="dialog" aria-label={modal}>
            <div className="modal-top">
              <h3>{modal}</h3>
              <button aria-label="关闭" onClick={() => setModal('')}>
                <X />
              </button>
            </div>
            <div className="content">{content}</div>
          </div>
        </div>
      )}
      {toast && (
        <button className="toast" onClick={() => setToast('')}>
          {toast}
          <X />
        </button>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Entry />)
