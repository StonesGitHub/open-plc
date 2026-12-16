import { JobReview } from './Jobs.tsx'
import { useState, useEffect } from 'react'
import {
  Box,
  Boxes,
  ChevronRight,
  ClipboardList,
  Copy,
  Download,
  Factory,
  FileInput,
  FolderOpen,
  Plus,
  Save,
  Send,
  Users,
  Workflow,
  RotateCcw,
} from 'lucide-react'
import {
  inputs,
  outputs,
  type DuSettings,
  type Frame,
  type Input,
  type Signal,
} from '../shared/contract.ts'
import { channelName, duLabels, duNames, duSettings, duStatus } from '../shared/du-profile.ts'
import { duSource } from '../shared/du.ts'
import {
  address,
  devices,
  labels,
  platforms,
  validateStation,
  type Station,
  type Snapshot,
  type Ticket,
} from '../shared/workspace.ts'
import { api, cleanStation, err, freshStation, parseStation, saveFile, seconds } from './lib.ts'
import { defaultSettings, stepNames } from '../shared/engine.ts'
import { Suite } from './Editor.tsx'
import { compare, type Comparison } from '../shared/compare.ts'
const variants: Record<Input, string[]> = {
  PartPresent: ['AGV 到站', '皮带输送线'],
  Clamped: ['伺服压紧台', '模组定位销'],
  RobotDone: ['点胶机器人', '螺栓拧紧站'],
  ScanOK: ['RFID 读头', '视觉检测站'],
  ExitClear: ['对接输送机', 'AMR 取料站'],
}
// Synthetic response times for commissioning examples, not manufacturer specifications.
const timings: Record<Input, number[]> = {
  PartPresent: [2200, 1200],
  Clamped: [1100, 600],
  RobotDone: [2600, 1800],
  ScanOK: [340, 1100],
  ExitClear: [1200, 2400],
}

const duFields: [keyof DuSettings, string][] = [
  ['firstSerial', '起始序列号'],
  ['ngEvery', '每 N 件使用异常压降（0 关闭）'],
  ['passPa', '常规压降 (Pa)'],
  ['rejectPa', '异常压降 (Pa)'],
]

function DuMeasurements({ value, change }: { value: DuSettings; change: (v: DuSettings) => void }) {
  return (
    <section aria-label="电驱测量设置">
      <h3>气密检测仪 · 模拟压降</h3>
      <div className="address-grid">
        {duFields.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              min={key === 'firstSerial' ? 1 : 0}
              max={key === 'ngEvery' ? 10000 : 2147483647}
              step={1}
              value={Number.isFinite(value[key]) ? value[key] : ''}
              onChange={(e) => change({ ...value, [key]: e.currentTarget.valueAsNumber })}
            />
          </label>
        ))}
      </div>
      <small>
        从本轮第 1 件开始计数。检测完成后，PLC 按程序中的 LimitPa 判定。修改模拟压降不会修改上限。
      </small>
    </section>
  )
}

export function Twin({
  s,
  stations,
  open,
  save,
  tech,
  notify,
  line,
}: {
  line: () => void
  s: Station
  stations: Station[]
  open: (s: Station) => void
  save: (s: Station) => void
  tech: boolean
  notify: (v: string) => void
}) {
  const [v, setV] = useState(s)
  const [device, setDevice] = useState<Input>('RobotDone')
  const [tab, setTab] = useState(false)
  const du = v.settings.du
  const defaults = du ? duSettings : defaultSettings
  const models = du ? duNames : devices
  const naming = du ? duLabels : labels
  const pin = (k: Signal) => channelName(k, !!du)
  const standard = models[device]
  const duration = defaults.delays[device]
  const presets: [string, number][] = du
    ? [
        [standard, duration],
        [standard + ' · 快速', duration / 2],
        [standard + ' · 慢响应', duration + 1000],
      ]
    : [
        [standard, duration],
        ...variants[device].map((n, i): [string, number] => [n, timings[device][i]]),
      ]
  useEffect(() => setV(s), [s])
  function preset(name: string) {
    const ms = presets.find(([n]) => n === name)?.[1] ?? duration
    setV({
      ...v,
      names: { ...v.names, [device]: name },
      settings: { ...v.settings, delays: { ...v.settings.delays, [device]: ms } },
    })
  }
  function applyDraft(action: (station: Station) => void) {
    try {
      validateStation(v)
      const mapped = [...inputs, ...outputs].map((k) =>
        (v.addresses[k] || address(v.vendor, k)).trim().toLowerCase(),
      )
      if (mapped.some((a) => !a) || new Set(mapped).size !== mapped.length)
        throw Error('点位地址不能为空或重复')
      action(v)
    } catch (e) {
      notify(err(e))
    }
  }
  async function read(file: File) {
    try {
      if (file.size > 2000000) throw Error('配置文件过大')
      open(parseStation(JSON.parse(await file.text())))
    } catch (e) {
      notify(err(e))
    }
  }
  return (
    <div className="twin">
      <div className="asset-tree">
        <h3>
          <Boxes /> 工厂模型
        </h3>
        {Array.from(new Set(stations.map((st) => st.factory))).map((f) => (
          <div key={f}>
            <b>
              <Factory />
              {f}
            </b>
            {Array.from(new Set(stations.filter((a) => a.factory === f).map((a) => a.line))).map(
              (line) => (
                <section key={line}>
                  <p>
                    <Workflow />
                    {line}
                  </p>
                  {stations
                    .filter((a) => a.factory === f && a.line === line)
                    .map((a) => (
                      <button
                        key={a.id}
                        className={s.id === a.id ? 'active' : ''}
                        onClick={() => open(a)}
                      >
                        <Box />
                        {a.name}
                      </button>
                    ))}
                </section>
              ),
            )}
          </div>
        ))}
        {!tech && (
          <>
            <button
              onClick={() =>
                open({
                  ...freshStation(s.vendor),
                  ...(du && {
                    source: duSource(),
                    settings: structuredClone(duSettings),
                    names: { ...duNames },
                  }),
                  factory: s.factory,
                  line: s.line,
                  name: (du ? '电驱工位 ' : '新建工位 ') + (stations.length + 1),
                })
              }
            >
              <Plus />
              新建工位
            </button>
            <button
              onClick={() =>
                applyDraft((draft) =>
                  open({ ...draft, id: crypto.randomUUID(), name: draft.name.slice(0, 77) + ' 副本' }),
                )
              }
            >
              <Copy />
              复制当前工位
            </button>
          </>
        )}
      </div>
      <div className="twin-settings">
        <div className="bar">
          <h3>工位配置</h3>
          <div className="grow" />
          <button onClick={line}>
            <Workflow />
            整线联调
          </button>
          <label className="file-input">
            <FileInput />
            导入模型
            <input
              type="file"
              accept=".json"
              disabled={tech}
              onChange={(e) => {
                if (e.target.files?.[0]) read(e.target.files[0])
              }}
            />
          </label>
          <button
            onClick={() =>
              applyDraft((draft) =>
                saveFile(draft.name + '.json', { ...draft, project: undefined, path: undefined }),
              )
            }
          >
            <Download />
            导出
          </button>
          <button className="primary" disabled={tech} onClick={() => applyDraft(save)}>
            <Save />
            保存并调试
          </button>
        </div>
        <div className="settings-content">
          <div className="triple">
            {(['factory', 'line', 'name'] as const).map((k, i) => (
              <label key={k}>
                {['工厂', '产线', '工位'][i]}
                <input
                  value={v[k]}
                  maxLength={60}
                  onChange={(e) => setV({ ...v, [k]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <div className="subtabs">
            <button onClick={() => setTab(false)} className={!tab ? 'selected' : ''}>
              设备模型
            </button>
            <button onClick={() => setTab(true)} className={tab ? 'selected' : ''}>
              I/O 映射
            </button>
          </div>
          {tab ? (
            <>
              <p>
                {platforms[v.vendor]} ·{' '}
                {du
                  ? '以下地址用于监视和导出布尔信号。模拟仪表另外提供四轴扭矩 Torque1–4（0.1 N·m）和压降 DecayPa（Pa），程序通过 FaultCode 输出故障码。'
                  : '点表标识用于信号监视与导出，现场网关按逻辑名提供数据。'}
              </p>
              <div className="address-grid">
                {[...inputs, ...outputs].map((k) => (
                  <label key={k}>
                    {naming[k]} · {pin(k)}
                    <input
                      value={v.addresses[k] ?? address(v.vendor, k)}
                      onChange={(e) =>
                        setV({ ...v, addresses: { ...v.addresses, [k]: e.target.value } })
                      }
                    />
                  </label>
                ))}
              </div>
            </>
          ) : (
            <>
              <p>
                {du
                  ? '电驱上料、定位、四轴拧紧、气密检测、放行。选择设备可调整模拟应答时间或设置反馈缺失。'
                  : '按工位顺序配置五个握手接口。设备库提供示例时延，使用相同的工序握手。几何为转运站示意。'}
              </p>
              {du && (
                <DuMeasurements
                  value={du}
                  change={(next) => setV({ ...v, settings: { ...v.settings, du: next } })}
                />
              )}
              <div className="model-list">
                {inputs.map((k, i) => (
                  <button className={k === device ? 'active' : ''} key={k} onClick={() => setDevice(k)}>
                    <span>0{i + 1}</span>
                    <b>{v.names[k]}</b>
                    <code>
                      {pin(outputs[i])} → {pin(k)}
                    </code>
                    <small>{v.settings.delays[k]} ms</small>
                    <ChevronRight />
                  </button>
                ))}
              </div>
              <h3>设备属性 · {naming[device]}</h3>
              <div className="triple">
                <label>
                  设备库
                  <select
                    value={
                      presets.some(
                        ([name, ms]) =>
                          name === v.names[device] && (!du || ms === v.settings.delays[device]),
                      )
                        ? v.names[device]
                        : ''
                    }
                    onChange={(e) => preset(e.target.value)}
                  >
                    <option disabled value="">
                      自定义
                    </option>
                    {presets.map(([n, ms]) => (
                      <option key={n} value={n}>
                        {du ? n + ' · ' + ms + ' ms' : n}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  实例名称
                  <input
                    maxLength={30}
                    value={v.names[device]}
                    onChange={(e) => setV({ ...v, names: { ...v.names, [device]: e.target.value } })}
                  />
                </label>
                <label>
                  应答延时 (ms)
                  <input
                    type="number"
                    min={0}
                    max={120000}
                    step={20}
                    value={v.settings.delays[device]}
                    onChange={(e) =>
                      setV({
                        ...v,
                        settings: {
                          ...v.settings,
                          delays: { ...v.settings.delays, [device]: Number(e.target.value) },
                        },
                      })
                    }
                  />
                </label>
              </div>
              <label>
                间歇性故障 · 每 N 个托盘丢失一次「{naming[device]}」（0 关闭）
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={v.settings.dropEvery?.[device] ?? 0}
                  onChange={(e) =>
                    setV({
                      ...v,
                      settings: {
                        ...v.settings,
                        dropEvery: { ...v.settings.dropEvery, [device]: Number(e.target.value) },
                      },
                    })
                  }
                />
              </label>
              <button
                onClick={() => setV({ ...v, settings: structuredClone(defaults), names: { ...models } })}
              >
                <RotateCcw />
                恢复设备默认参数
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
function DuSummary({ frame, replay = false }: { frame: Frame; replay?: boolean }) {
  const d = frame.du
  if (!d) return null
  const forced = inputs.filter((k) => frame.forced?.[k] !== undefined)
  return (
    <section className="du-brief" aria-label={replay ? '电驱复测采样' : '电驱仿真采样'}>
      <b>DU-{d.serial}</b>
      <span>
        {seconds(frame.tick)} · {duStatus(frame)}
      </span>
      <span className={frame.io.Alarm ? 'bad' : ''}>故障码 {d.fault}</span>
      <span>已放行 {frame.cycles} 件</span>
      <span>
        压降 {d.decayPa} Pa · 上限 {d.limitPa} Pa
        {frame.io.ScanReq && !frame.io.ScanOK ? '（测量中）' : ''}
      </span>
      <code>
        TestDone={+frame.io.ScanOK} · Release={+frame.io.Release}
      </code>
      <span>1–4 轴扭矩 {d.torques.map((t) => (t / 10).toFixed(1)).join(' / ')} N·m</span>
      {!replay && !!forced.length && (
        <span className="warning">
          已强制 {forced.map((k) => channelName(k, true) + '=' + Number(frame.forced![k])).join(' · ')}
        </span>
      )}
    </section>
  )
}

export function Handoff({
  snapshot,
  initial,
  role,
  sent,
}: {
  snapshot: Snapshot
  initial: string
  role: string
  sent: () => void
}) {
  const [note, setNote] = useState(initial),
    [owner, setOwner] = useState(role === '设备技师' ? '设备工程师' : '设备技师'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function submit() {
    setBusy(true)
    try {
      await api('tickets', {
        author: role,
        owner,
        note,
        snapshot: { ...snapshot, station: cleanStation(snapshot.station) },
      })
      sent()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <p>
        {snapshot.station.name} ·{' '}
        {snapshot.job
          ? '包含设备联调程序和 ' + snapshot.job.frames.length + ' 帧设备回执'
          : snapshot.sil
            ? '包含联调回执、任务及 ' + snapshot.trace.length + ' 帧本地参考波形'
            : snapshot.field
              ? '包含现场记录或示例快照'
              : '包含当前源码、工位配置和 ' + snapshot.trace.length + ' 帧仿真记录'}
      </p>
      {!snapshot.job && !snapshot.sil && !snapshot.field && <DuSummary frame={snapshot.frame} />}
      <label>
        接手人或班组
        <input value={owner} onChange={(e) => setOwner(e.target.value)} />
      </label>
      <label>
        问题与复验要求
        <textarea value={note} maxLength={1500} onChange={(e) => setNote(e.target.value)} />
      </label>
      <p>交接单保存在工作区服务器。复核意见供班组沟通，不代表生产放行。</p>
      {error && <p className="bad">{error}</p>}
      <button className="primary" disabled={busy || !note.trim() || !owner.trim()} onClick={submit}>
        <Send />
        创建交接单
      </button>
    </>
  )
}
type RecordItem = Omit<Ticket, 'snapshot'> & { station: string }
export function Team({
  newTicket,
  role,
  replay,
  station,
}: {
  station: Station
  newTicket: () => void
  role: string
  replay: (t: Ticket) => void
}) {
  const [tickets, setTickets] = useState<RecordItem[]>([]),
    [active, setActive] = useState<Ticket>(),
    [error, setError] = useState('')
  const [state, setState] = useState('已接手'),
    [comment, setComment] = useState('')
  async function select(id: string) {
    try {
      setActive(await api<Ticket>('tickets/' + id))
      setError('')
      setComment('')
    } catch (e) {
      setError(err(e))
    }
  }
  async function list(first = false) {
    try {
      const rows = await api<RecordItem[]>('tickets')
      setTickets(rows)
      if (first && rows.length) select(rows[0].id)
    } catch (e) {
      setError(err(e))
    }
  }
  useEffect(() => {
    list(true)
  }, [])
  async function add() {
    if (!active) return
    try {
      setActive(
        await api<Ticket>('tickets/' + active.id, {
          state,
          comment,
          actor: role,
          revision: active.actions.length,
        }),
      )
      setComment('')
      setError('')
      list()
    } catch (e) {
      setError(err(e))
    }
  }
  const snap = active?.snapshot
  return (
    <div className="team">
      <div className="asset-tree">
        <h3>
          <Users />
          班组交接
          <button title="刷新" onClick={() => list(true)}>
            <RotateCcw />
          </button>
        </h3>
        <button className="primary" onClick={newTicket}>
          <Plus />
          新建交接
        </button>
        {tickets.map((t) => (
          <button
            key={t.id}
            className={'ticket ' + (active?.id === t.id ? 'active' : '')}
            onClick={() => select(t.id)}
          >
            <b>{t.station}</b>
            <span>{t.note}</span>
            <small>
              {t.actions.at(-1)?.state ?? '待接手'} · {t.owner}
            </small>
          </button>
        ))}
      </div>
      <div className="review">
        {error && <p className="bad">{error}</p>}
        {active && snap ? (
          <>
            <div className="bar">
              <h3>
                <ClipboardList />
                {snap.station.name}
              </h3>
              <div className="grow" />
              <button onClick={() => saveFile('ticket-' + active.id + '.json', active)}>
                <Download />
                导出证据
              </button>
              <button onClick={() => replay(active)} className="primary">
                <FolderOpen />
                打开回放
              </button>
            </div>
            <div className="settings-content">
              <p>
                {active.author} → {active.owner} · {new Date(active.created).toLocaleString()}
              </p>
              <h3>{active.note}</h3>
              {snap.job ? (
                <JobReview key={active.id} record={snap.job} station={station} />
              ) : snap.field ? (
                <p>随附现场或示例采样。打开回放核对来源。</p>
              ) : snap.frame.du ? (
                <>
                  <p>
                    {platforms[snap.station.vendor]} · 电驱仿真 · {snap.trace.length} 帧
                  </p>
                  <DuSummary frame={snap.frame} />
                </>
              ) : (
                <p>
                  {platforms[snap.station.vendor]} · {stepNames[snap.frame.step]} ·{' '}
                  {seconds(snap.frame.tick)} · {snap.trace.length} 帧
                </p>
              )}
              {snap.sil && (
                <p>
                  联调附件 · {snap.sil.run.identity} ·
                  来源未认证。打开回放逐拍检查，复测时使用回执的输入和输出。
                </p>
              )}
              {snap.suite && (
                <details>
                  <summary>测试 Agent · 工位回归结果</summary>
                  <Suite results={snap.suite} />
                </details>
              )}
              <details>
                <summary>程序快照</summary>
                <pre>{snap.station.source}</pre>
              </details>
              {!snap.job && <ReplayComparison key={active.id} snapshot={snap} station={station} />}
              <h3>复核记录</h3>
              {active.actions.map((a, i) => (
                <p key={i}>
                  {new Date(a.date).toLocaleString()} · {a.actor} · {a.state}
                  <br />
                  {a.comment}
                </p>
              ))}
              <label>
                复核意见
                <textarea
                  placeholder="记录证据、复测结论或待补充项"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              </label>
              <div className="row">
                <select value={state} onChange={(e) => setState(e.target.value)}>
                  {['已接手', '退回补证', '已复测', '复核通过'].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
                <button className="primary" onClick={add} disabled={!comment.trim()}>
                  记录意见
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="empty">
            <ClipboardList size={36} />
            <h2>暂无交接记录</h2>
            <p>从仿真或现场诊断保存证据，交给下一班复核。</p>
          </div>
        )}
      </div>
    </div>
  )
}

function ReplayComparison({ snapshot, station }: { snapshot: Snapshot; station: Station }) {
  const [result, setResult] = useState<Comparison>(),
    [message, setMessage] = useState('')
  function execute() {
    try {
      setResult(compare(snapshot, station))
      setMessage('')
    } catch (e) {
      setMessage(err(e))
      setResult(undefined)
    }
  }
  return (
    <section className="compare">
      <h3>测试 Agent · 使用记录中的输入复测</h3>
      <p>
        在当前工位「{station.name}」以冷启动运行 {platforms[station.vendor]}{' '}
        程序，逐个采样时刻对比输出。只在本地执行。
        {snapshot.frame.du && !snapshot.field
          ? '沿用记录中的工件号、开关量、压降和四轴扭矩，按当前程序的限值判定并核对故障码。'
          : '两次采样之间沿用前一输入，不能还原未采集的跳变。'}
      </p>
      <button onClick={execute}>对比当前程序</button>
      {message && <p className="warning">{message}</p>}
      {result && (
        <>
          <p>
            已比对 {result.observed} 帧 · {result.checks} 个输出值，最大采样间隔 {result.interval} ms。
            <b className={result.count ? 'warning' : 'good'}>{result.count} 处差异</b>，
            {result.alarmMs === undefined ? '未触发报警' : '程序在 ' + result.alarmMs + ' ms 报警'}。
          </p>
          {result.last.du && (
            <>
              <b>当前程序 · 复测末帧</b>
              <DuSummary frame={result.last} replay />
            </>
          )}
          {result.changes.slice(0, 10).map((c) => (
            <div key={c.ms + c.key}>
              <code>
                {c.ms} ms · {c.key === 'FaultCode' ? c.key : channelName(c.key, !!result.last.du)}
              </code>
              　记录 {+c.recorded} → 当前 {+c.actual}
            </div>
          ))}
          {!!result.changes.length && (
            <small>按差异开始时间排列，最多显示前 10 项。差异表示行为变化，需结合工艺判读。</small>
          )}
        </>
      )}
    </section>
  )
}
