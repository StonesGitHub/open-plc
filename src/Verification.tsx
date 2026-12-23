import { lazy, Suspense, useMemo, useState, useEffect, useRef } from 'react'
import {
  ArrowRight,
  SquareChartGantt,
  Boxes,
  FileSpreadsheet,
  GitCompare,
  SlidersHorizontal,
  ClipboardList,
  Download,
  FolderOpen,
  Play,
  Cpu,
} from 'lucide-react'
import { type Station, platforms } from '../shared/workspace.ts'
import type { Frame, Input } from '../shared/contract.ts'
import { parseST, type Program } from '../shared/st.ts'
import {
  recommendDevices,
  runPlant,
  validatePlant,
  type PlantFrame,
  type PlantPlan,
  type PlantScenario,
} from '../shared/plant.ts'
import {
  type Advice,
  type Interlock,
  type TrialSettings,
  type ReplayTarget,
  explain,
  blockReplay,
  checkInterlock,
  silFrames,
  planScenarios,
  validateAdvice,
} from '../shared/verification.ts'
import { silDigest } from '../shared/sil.ts'
import { DeviceMapping } from './DeviceMapping.tsx'
import { TrialConfig, TrialTime, TrialTrace } from './TrialTrace.tsx'
import { Calibration } from './Calibration.tsx'
import { CandidateBench } from './CandidateBench.tsx'
import { Advisor } from './Advisor.tsx'
import { err, saveFile } from './lib.ts'
import './verification.css'
const Mechanics = lazy(() => import('./Mechanics.tsx').then((m) => ({ default: m.Mechanics })))
const Eplan = lazy(() => import('./Eplan.tsx').then((m) => ({ default: m.Eplan })))
type Props = {
  station: Station
  active: boolean
  model: boolean
  sessions: Map<string, TrialSettings>
  onCopy: (candidate: string, settings: TrialSettings) => void
  onLocate: (line: number, network?: number) => void
  onReplay: (target: ReplayTarget) => void
  onVendor: (trace?: Frame[]) => void
}
const tabs = [
  ['设备映射', SlidersHorizontal],
  ['闭环试验', SquareChartGantt],
  ['候选回归', GitCompare],
  ['三维联动', Boxes],
  ['实测校准', ClipboardList],
  ['图纸比对', FileSpreadsheet],
] as const
type Tab = (typeof tabs)[number][0]
export default function Verification(props: Props) {
  const { station: s, active } = props
  const [tab, setTab] = useState<Tab>('闭环试验')
  const [eplan, openEplan] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  function go(next: Tab) {
    if (next === '图纸比对') openEplan(true)
    setTab(next)
    body.current?.scrollTo(0, 0)
  }
  const view = useMemo(() => {
    try {
      return { program: parseST(s.source) }
    } catch (e) {
      return { error: err(e) }
    }
  }, [s.source])
  return (
    <section className="ev-lab" hidden={!active}>
      <div className="ev-top">
        <div className="ev-row">
          <h2>工程验证</h2>
          <span>{s.name}</span>
          <small>
            {platforms[s.vendor]} · {view.program?.name ?? '未识别功能块'}
          </small>
        </div>
        <div className="ev-actions">
          <small className="ev-vendor-hint">默认使用托盘模型，不带当前试验输入</small>
          <button onClick={() => props.onVendor()}>
            <Cpu />
            原厂对照
          </button>
        </div>
      </div>
      <div className="ev-tabs">
        {tabs.map(([name, Icon]) => (
          <button key={name} aria-pressed={tab === name} onClick={() => go(name)}>
            <Icon />
            {name}
          </button>
        ))}
      </div>
      <div className="ev-body" ref={body}>
        {eplan && (
          <div hidden={tab !== '图纸比对'}>
            <Suspense fallback={<p>载入图纸比对…</p>}>
              <Eplan station={s} onLocate={props.onLocate} />
            </Suspense>
          </div>
        )}
        {view.program ? (
          <Trial key={s.source} {...props} program={view.program} tab={tab} go={go} />
        ) : (
          tab !== '图纸比对' && (
            <div className="ev-panel">
              <h2>当前块无法启动本地闭环</h2>
              <p className="bad">{view.error}</p>
              <p>
                请在程序开发中选择支持的单个 SCL 或 ST 块。图纸比对可独立使用，原生 GRAPH
                可在导入页叠加外部步序记录。
              </p>
              <button onClick={() => go('图纸比对')}>
                核对 EPLAN 图纸 <ArrowRight />
              </button>
            </div>
          )
        )}
      </div>
    </section>
  )
}

function initialPlan(s: Station): PlantPlan {
  try {
    const devices = recommendDevices(s.source)
    return {
      devices: devices.map((d) => ({
        ...d,
        delayMs: s.settings.delays[d.feedback as Input] ?? d.delayMs,
      })),
      scans: 701,
    }
  } catch {
    return { devices: [], scans: 701 }
  }
}
function Trial({
  station: s,
  active,
  model,
  tab,
  go,
  program,
  onCopy,
  sessions,
  onVendor,
  onReplay,
}: Props & { program: Program; tab: Tab; go: (t: Tab) => void }) {
  const cache = sessions.get(s.id)
  const saved = cache?.source === s.source ? cache : undefined
  const [plan, setPlan] = useState<PlantPlan>(() => saved?.plan ?? initialPlan(s))
  const [candidate, setCandidate] = useState(s.source)
  const [rule, setRule] = useState<Interlock | undefined>(() =>
    saved
      ? saved.rule
      : program.variables.some(
            (v) => v.name === 'RobotReq' && v.scope === 'VAR_OUTPUT' && v.type === 'BOOL',
          ) &&
          program.variables.some(
            (v) => v.name === 'Clamped' && v.scope === 'VAR_INPUT' && v.type === 'BOOL',
          )
        ? { output: 'RobotReq', requires: 'Clamped' }
        : undefined,
  )
  const [extra, setExtra] = useState<PlantScenario[]>(saved?.extra ?? [])
  useEffect(() => {
    sessions.set(s.id, { source: s.source, plan, rule, extra })
  }, [s.id, s.source, sessions, plan, rule, extra])
  const [frames, setFrames] = useState<PlantFrame[]>([])
  const [tick, setTick] = useState(0)
  const [playing, play] = useState(false)
  const [status, notify] = useState('')
  const [error, fail] = useState('')
  const [mechanics, open3d] = useState(false)
  const onTrial = tab === '闭环试验'
  const show3d = tab === '三维联动'

  const scenarios = useMemo(
    () => planScenarios(s.source, plan.devices, extra),
    [s.source, plan.devices, extra],
  )
  const violation = useMemo(() => checkInterlock(s.source, frames, rule), [s.source, frames, rule])
  const why = useMemo(
    () => (frames.length ? explain(frames, plan, violation) : undefined),
    [frames, plan, violation],
  )
  const invalid = useMemo(() => {
    try {
      validatePlant(s.source, plan)
      return ''
    } catch (e) {
      return err(e)
    }
  }, [s.source, plan])
  const runReady = !!frames.length && !!why
  useEffect(() => {
    if (show3d) open3d(true)
    play(false)
  }, [tab, active])
  useEffect(() => {
    if (!playing || !active || (!onTrial && !show3d)) return
    const interval = setInterval(() => setTick((i) => Math.min(i + 1, frames.length - 1)), 20)
    return () => clearInterval(interval)
  }, [playing, active, frames, show3d, onTrial])
  useEffect(() => {
    if (tick >= frames.length - 1) play(false)
  }, [tick, frames])
  function seek(t: number) {
    setTick(t)
    play(false)
  }
  function clear() {
    setFrames([])
    seek(0)
    fail('')
    notify('')
  }
  function edit(next: PlantPlan) {
    clear()
    if (next.devices !== plan.devices || next.scans !== plan.scans) {
      if (extra.length) notify('设备或时长已变更，已移除模型追加的场景，请重新核对。')
      setExtra([])
    }
    setPlan(next)
  }
  function run() {
    try {
      clear()
      const next = runPlant(s.source, plan)
      setFrames(next)
      const why = explain(next, plan, checkInterlock(s.source, next, rule))
      setTick(why.signal ? why.tick : 0)
    } catch (e) {
      fail(err(e))
    }
  }
  function accept(a: Advice) {
    if (a.devices) {
      const mapped = new Set(a.devices.map((d) => d.feedback))
      const inputs = Object.fromEntries(
        Object.entries(plan.inputs ?? {}).filter(([k]) => !mapped.has(k)),
      )
      edit({ devices: a.devices, scans: plan.scans, inputs })
      go('设备映射')
    }
    if (a.scenarios) {
      const merged = [...extra, ...a.scenarios].filter(
        (item, i, all) =>
          all.findIndex((e) => JSON.stringify(e.fault) === JSON.stringify(item.fault)) === i,
      )
      if (merged.length > 12) {
        fail('当前计划最多追加 12 条场景，原场景已保留')
        return
      }
      setExtra(merged)
      edit({ ...plan, fault: a.scenarios[0].fault })
      go('闭环试验')
    }
    if (a.candidate) {
      setCandidate(a.candidate)
      go('候选回归')
    }
    notify('已载入模型建议，仅供离线核对。请查看配置后再运行。')
  }
  function attempt(fn: () => void) {
    try {
      fail('')
      fn()
    } catch (e) {
      fail(err(e))
    }
  }
  async function load(file: File) {
    try {
      if (file.size > 512000) throw Error('配置文件超过 500 KB')
      const data = JSON.parse(await file.text())
      if (data?.format !== 'openplc.plant.v1' || data.digest !== (await silDigest(s.vendor, s.source)))
        throw Error('配置版本或功能块指纹不匹配')
      validatePlant(s.source, data.plan)
      if (data.rule !== undefined) {
        if (typeof data.rule?.output !== 'string' || typeof data.rule?.requires !== 'string')
          throw Error('校验条件无效')
        checkInterlock(s.source, [], data.rule)
        if (
          !program.variables.some((v) => v.name === data.rule.output) ||
          !program.variables.some((v) => v.name === data.rule.requires)
        )
          throw Error('请按声明填写联锁变量名')
      }
      const additional = data.extra ?? []
      if (!Array.isArray(additional)) throw Error('额外场景格式错误')
      const valid = additional.length
        ? validateAdvice(
            { mode: 'scenarios', source: s.source, plan: data.plan, query: '' },
            { message: '配置', scenarios: additional },
          ).scenarios!
        : []
      edit(data.plan)
      setExtra(valid)
      setRule(data.rule)
      notify('已恢复离线配置，请复核变量映射和独立联锁。')
    } catch (e) {
      fail(err(e))
    }
  }
  const time = runReady && (
    <TrialTime
      frames={frames}
      tick={tick}
      playing={playing}
      seek={seek}
      toggle={() => {
        if (tick === frames.length - 1) setTick(0)
        play(!playing)
      }}
    />
  )
  return (
    <div hidden={tab === '图纸比对'}>
      {(onTrial || tab === '设备映射' || show3d) && (
        <div className="ev-row ev-configbar">
          <span className="ev-tag">离线模型</span>
          <strong>{plan.devices.length} 台设备</strong>
          <small title="切换工位前请保存试验配置。机械绑定需另存。">
            20 ms / 拍 · 独立故障设置，不沿用虚拟调试的丢信号配置
          </small>
          <div className="grow" />
          <label className="file-input">
            <FolderOpen />
            载入配置
            <input
              aria-label="验证配置文件"
              hidden
              type="file"
              accept=".json"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void load(f)
              }}
            />
          </label>
          <button
            disabled={!!invalid}
            onClick={async () => {
              try {
                saveFile('plant.json', {
                  format: 'openplc.plant.v1',
                  digest: await silDigest(s.vendor, s.source),
                  plan,
                  rule,
                  extra,
                })
              } catch (e) {
                fail(err(e))
              }
            }}
          >
            <Download />
            保存配置
          </button>
          {tab === '设备映射' && (
            <button className="primary" disabled={!!invalid} onClick={() => go('闭环试验')}>
              设置场景
              <ArrowRight />
            </button>
          )}
        </div>
      )}
      {(status || error || invalid) && (
        <div className={'ev-notice ' + (error || invalid ? 'bad' : '')} role="status">
          {error || invalid || status}
        </div>
      )}
      <div hidden={!(onTrial || tab === '设备映射' || tab === '候选回归')}>
        <Advisor source={s.source} model={model} plan={plan} finding={why} accept={accept} />
      </div>
      {tab === '设备映射' && (
        <DeviceMapping
          program={program}
          plan={plan}
          edit={edit}
          restore={() => {
            edit(initialPlan(s))
            notify('已按块的信号名重新识别，请复核推断的设备和默认延时。')
          }}
          rule={rule}
          setRule={(r) => {
            clear()
            setRule(r)
          }}
        />
      )}
      {(onTrial || show3d) && (
        <div className="ev-panel">
          <div className="ev-runbar">
            <TrialConfig plan={plan} scenarios={scenarios} edit={edit} />
            <button className="primary" disabled={!!invalid} onClick={run}>
              <Play />
              运行闭环
            </button>
          </div>
          {time}
        </div>
      )}
      {onTrial && (
        <>
          {runReady ? (
            <div className="ev-panel">
              <div className="ev-row">
                <h3>逐拍诊断</h3>
                <small>
                  {frames.length} 拍 ·{' '}
                  {rule
                    ? rule.output +
                      ' 需要 ' +
                      rule.requires +
                      (violation
                        ? ' · 违规'
                        : frames.some((f) => f.values[rule.output] === true)
                          ? ' · 未观察到违规'
                          : ' · 输出未触发')
                    : '无独立联锁规则'}
                </small>
                <div className="grow" />
                <button onClick={() => attempt(() => onVendor(silFrames(s.source, frames)))}>
                  <Cpu />
                  原厂重放此输入
                </button>
                <button
                  onClick={() =>
                    attempt(() => saveFile('plant-trace.json', blockReplay(s.source, frames, tick).text))
                  }
                >
                  <Download />
                  单块记录
                </button>
              </div>
              <TrialTrace
                frames={frames}
                tick={tick}
                plan={plan}
                seek={seek}
                reason={why}
                violation={violation}
                onReplay={() => attempt(() => onReplay(blockReplay(s.source, frames, tick)))}
              />
            </div>
          ) : (
            <div className="ev-panel">
              <div className="ev-row">
                <h3>试验前核对</h3>
                <small>本地端口识别 · 可在设备映射中修改</small>
                <div className="grow" />
                <button onClick={() => go('设备映射')}>
                  检查映射
                  <ArrowRight />
                </button>
              </div>
              {plan.devices.length ? (
                <div className="ev-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>设备</th>
                        <th>命令输出</th>
                        <th>反馈输入</th>
                        <th>模型延时</th>
                        <th>物理前提</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.devices.map((d) => (
                        <tr key={d.id}>
                          <td>{d.name}</td>
                          <td>
                            <code>{d.command}</code>
                          </td>
                          <td>
                            <code>{d.feedback}</code>
                          </td>
                          <td>{d.delayMs} ms</td>
                          <td>{d.requires?.join(' + ') || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>未识别出设备。请前往设备映射手动添加。无设备时只能核对固定输入的单块行为。</p>
              )}
              <p>
                每拍用上次输出推进设备，再锁存本次反馈与输入，执行当前块。故障只注入离线模型。试验起点为第
                0 拍，未接入真实设备。
              </p>
            </div>
          )}
        </>
      )}
      <div hidden={tab !== '候选回归'}>
        <CandidateBench
          source={s.source}
          program={program}
          candidate={candidate}
          setCandidate={setCandidate}
          plan={plan}
          scenarios={scenarios}
          rule={rule}
          onCopy={(text) => onCopy(text, { source: text, plan, rule, extra })}
          onReplay={onReplay}
          active={active && tab === '候选回归'}
        />
      </div>
      {mechanics && (
        <div hidden={!show3d}>
          <Suspense fallback={<p>载入机械视图…</p>}>
            <Mechanics devices={plan.devices} frame={frames[tick]} active={active && show3d} />
          </Suspense>
        </div>
      )}
      <div hidden={tab !== '实测校准'}>
        <Calibration
          devices={plan.devices}
          apply={(devices, evidence) => {
            edit({ ...plan, devices, fault: undefined })
            notify(evidence + ' 已更新。请重新运行闭环核对。')
          }}
        />
      </div>
    </div>
  )
}
