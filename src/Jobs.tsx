import { sampledInputs } from '../shared/job-samples.ts'
import { useState, useEffect, useMemo, useRef } from 'react'
import {
  Bot,
  ScanLine,
  Wrench,
  Cpu,
  Download,
  Upload,
  ArrowRightLeft,
  CodeXml,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  TriangleAlert,
  RotateCcw,
  Radio,
  Square,
} from 'lucide-react'
import { type Station, type Snapshot, platforms } from '../shared/workspace.ts'
import type { Vendor } from '../shared/contract.ts'
import { jobSource } from '../shared/job-code.ts'
import {
  profiles,
  operations,
  faults,
  jobDefaults,
  type JobRecord,
  type JobConfig,
  type JobFrame,
} from '../shared/job-contract.ts'
import {
  simulateJob,
  assess,
  validateRecord,
  isJobSource,
  jobSuite,
  checks,
  faultLabels,
  reasons,
  replayJob,
} from '../shared/job-engine.ts'
import { api, clock, err, saveFile, blankFrame } from './lib.ts'
import './jobs.css'

type Props = {
  station: Station
  tech: boolean
  ready: boolean
  initial?: JobRecord
  handoff: (note: string, snapshot: Snapshot) => void
  edit: (source: string, vendor: Vendor, c: JobConfig) => void
}
const icons = { robot: Bot, tightener: Wrench, vision: ScanLine }
const idKeys = ['jobId', 'partId', 'recipeId'] as const
const timeKeys = ['ackMs', 'durationMs', 'timeoutMs'] as const
const names = {
  jobId: '任务号',
  partId: '工件号',
  recipeId: '配方号',
  ackMs: '确认延时',
  durationMs: '作业耗时',
  timeoutMs: '总超时',
}
const tracks: [string, (f: JobFrame) => boolean][] = [
  ['请求 REQ', (f) => f.output.request],
  ['接收 ACK', (f) => f.feedback.ack],
  ['完成 DONE', (f) => f.feedback.done],
  ['通过 PASS', (f) => f.output.passed],
  ['报警 ALARM', (f) => f.output.alarm],
]
function JobChart({
  record,
  tick,
  seek,
}: {
  record: JobRecord
  tick: number
  seek: (tick: number) => void
}) {
  const { frames } = record
  const n = frames.length
  const marks = useMemo(
    () =>
      frames.filter((f, i) => {
        const prev = frames[i - 1]
        return (
          !i ||
          tracks.some(([, get]) => get(f) !== get(prev)) ||
          f.feedback.resultCode !== prev.feedback.resultCode ||
          f.feedback.value !== prev.feedback.value ||
          idKeys.some((k) => f.feedback[k] !== prev.feedback[k])
        )
      }),
    [record],
  )
  const paths = useMemo(
    () =>
      tracks.map(([, get]) => {
        const y = (i: number) => (get(frames[i]) ? 4 : 23)
        let d = 'M0 ' + y(0)
        for (let i = 1; i < n; i++) if (y(i) !== y(i - 1)) d += 'H' + i + 'V' + y(i)
        return d + 'H' + n
      }),
    [record],
  )
  const observed = useMemo(
    () => (record.origin === 'sample' ? sampledInputs(record.samples).samplesAt : undefined),
    [record],
  )
  const anchor = marks.filter((f) => f.tick <= tick).at(-1)
  return (
    <div className="job-chart">
      <div className="row">
        <h3>任务时序</h3>
        <small>20 ms / 拍</small>
        <div className="grow" />
        <button aria-label="前一拍" disabled={!tick} onClick={() => seek(tick - 1)}>
          <ChevronLeft />
        </button>
        <code>{clock(tick)}</code>
        <button aria-label="后一拍" disabled={tick >= n - 1} onClick={() => seek(tick + 1)}>
          <ChevronRight />
        </button>
      </div>
      <div className="job-scale">
        <small>#{tick}</small>
        <input
          type="range"
          min={0}
          max={n - 1}
          value={tick}
          aria-label="任务游标"
          onChange={(e) => seek(Number(e.target.value))}
        />
      </div>
      {tracks.map(([name, get], i) => (
        <div className="job-wave" key={name}>
          <span>{name}</span>
          <code>{+get(frames[tick])}</code>
          <svg
            viewBox={'0 0 ' + n + ' 27'}
            preserveAspectRatio="none"
            aria-label={name + ' 波形'}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              seek(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - rect.left) * n) / rect.width))))
            }}
          >
            <path stroke={['#2262ea', '#127ab1', '#8657d3', '#089776', '#d64435'][i]} d={paths[i]} />
            <path stroke="#bd7913" d={'M' + (tick + 0.5) + ' 0v27'} />
          </svg>
        </div>
      ))}
      {observed && (
        <div className="job-observed">
          <strong>{observed.includes(tick) ? '原始采样点' : '保持上次采样值'}</strong>
          <div>
            {observed.map((i) => (
              <button
                key={i}
                title={String(i * 20) + ' ms'}
                aria-label={'采样 ' + i}
                style={{ left: ((i + 0.5) / n) * 100 + '%' }}
                onClick={() => seek(i)}
              />
            ))}
          </div>
        </div>
      )}
      <div className="job-events">
        {marks.map((f) => {
          const { output: o, feedback: a } = f
          const prior = frames[f.tick - 1]?.feedback
          const cleared = (prior?.ack || prior?.done) && !a.ack && !a.done
          const label = cleared
            ? '回执清零'
            : o.alarm
              ? '报警 ' + o.reason
              : o.passed
                ? '通过'
                : a.done
                  ? '完成'
                  : a.ack
                    ? '已接收'
                    : o.request
                      ? '已请求'
                      : '等待'
          return (
            <button key={f.tick} className={anchor === f ? 'active' : ''} onClick={() => seek(f.tick)}>
              <code>{f.tick * 20} ms</code>
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
function inspect(record: JobRecord) {
  const result = assess(record)
  const tick = result.conflict ?? result.end ?? record.frames.length - 1
  const f = record.frames[tick]
  const title = result.ok ? reasons[result.reason] : '第 ' + tick + ' 拍程序偏离任务约定'
  return { result, tick, f, title }
}
export function JobReview({ record, station }: { record: JobRecord; station: Station }) {
  const [detail, setDetail] = useState('')
  const { title, tick } = inspect(record)
  return (
    <div className="compare">
      <h3>设备联调 · {profiles[record.config.operation].name}</h3>
      <p>
        工件 {record.config.partId} · 任务 {record.config.jobId} · {tick * 20} ms · {title}
        。请核实附件来源。
      </p>
      <button
        onClick={() => {
          try {
            const { changes, first } = replayJob(record, station.source)
            setDetail(
              '固定输入复测 · ' +
                changes +
                ' 拍差异' +
                (first ? '，首次出现在 ' + first.tick * 20 + ' ms' : ''),
            )
          } catch {
            setDetail('请先在程序开发页打开具有完整追溯握手接口的功能块。')
          }
        }}
      >
        用当前程序复测回执
      </button>
      {detail && <p>{detail}</p>}
    </div>
  )
}
export function Jobs({ station: s, tech, ready, initial, handoff, edit }: Props) {
  const [config, setConfig] = useState<JobConfig>(
    initial?.config ?? s.jobConfig ?? jobDefaults('tightener'),
  )
  const [attached, setAttached] = useState<JobRecord | undefined>(initial)
  const [origin, setOrigin] = useState(
    initial?.origin === 'sample' ? '采样推演 · 来源待核对' : '交接附件 · 来源未认证',
  )
  const [override, setOverride] = useState<number>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [suite, setSuite] = useState<ReturnType<typeof jobSuite>>()
  const file = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  const active = isJobSource(s.source)
  const source = attached?.source ?? (active ? s.source : jobSource(s.vendor))
  const vendor = attached?.vendor ?? s.vendor
  const p = profiles[config.operation]
  const preview = useMemo(() => {
    try {
      const record = attached ?? {
        ...simulateJob(config, vendor, source),
        site: { factory: s.factory, line: s.line, name: s.name },
      }
      return { record, ...inspect(record) }
    } catch (e) {
      return { error: err(e), record: undefined, result: undefined, title: undefined, tick: undefined }
    }
  }, [config, attached, source, vendor, s.factory, s.line, s.name])
  const { record, result, title } = preview
  const selected = record ? Math.min(override ?? preview.tick!, record.frames.length - 1) : 0
  const frame = record?.frames[selected]
  function set(c: JobConfig) {
    setAttached(undefined)
    setOverride(undefined)
    setError('')
    setSuite(undefined)
    setConfig(c)
  }
  function attach(r: JobRecord, label: string) {
    validateRecord(r)
    setConfig(r.config)
    setAttached(r)
    setOrigin(label)
    setOverride(undefined)
    setError('')
    setSuite(undefined)
  }
  async function upload(f: File) {
    try {
      if (f.size > 1024 * 1024) throw Error('文件超过 1 MiB')
      attach(JSON.parse(await f.text()), '导入文件 · 来源未认证')
    } catch (e) {
      setError(err(e))
    }
  }
  async function run() {
    if (!ready || tech || busy || !record || attached) return
    const task = new AbortController()
    pending.current = task
    setBusy(true)
    setError('')
    try {
      const next = await api<JobRecord>('lab', { config, source, vendor }, task.signal)
      if (
        next.origin !== 'lab' ||
        next.vendor !== vendor ||
        next.source !== source ||
        (Object.keys(config) as (keyof JobConfig)[]).some((k) => next.config[k] !== config[k])
      )
        throw Error('实验室回执与任务不匹配')
      attach({ ...next, site: record.site }, '实验室 MQTT · 仿真协议')
    } catch (e) {
      setError(task.signal.aborted ? '联调已取消，未保存部分回执' : err(e))
    } finally {
      pending.current = undefined
      setBusy(false)
    }
  }
  function share() {
    if (!record || !result) return
    const site = record.site ?? { factory: '来源待核实', line: '产线未绑定', name: '工位未绑定' }
    const station = {
      ...s,
      ...site,
      jobConfig: config,
      source,
      vendor,
      addresses: {},
      project: undefined,
      path: undefined,
    }
    handoff(
      p.name +
        ' · ' +
        (attached ? origin : '本地设备模拟') +
        ' · 工件 ' +
        config.partId +
        ' · 任务 ' +
        config.jobId +
        ' · ' +
        title +
        '。' +
        (result.ok ? checks[result.reason] : '请复核程序输出与任务标识。'),
      { station, frame: blankFrame(), trace: [], overrides: {}, job: record },
    )
  }
  const lock = busy || !!attached
  return (
    <section className="jobs">
      <div className="bar">
        <h3>设备联调</h3>
        <span className="platform">
          <Cpu />
          {platforms[vendor]}
        </span>
        <small>{attached ? '记录中的程序' : active ? '当前程序' : '内置追溯握手块'}</small>
        <div className="grow" />
        <button disabled={busy || !record || tech} onClick={() => edit(source, vendor, config)}>
          <CodeXml />
          {source === s.source ? '编辑程序' : '打开程序副本'}
        </button>
        <button disabled={busy} onClick={() => file.current?.click()}>
          <Upload />
          导入记录
        </button>
        <input
          hidden
          type="file"
          aria-label="设备联调记录"
          accept=".json"
          ref={file}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void upload(f)
            e.target.value = ''
          }}
        />
        <button
          disabled={!record || busy}
          onClick={() => record && saveFile('job-' + config.jobId + '.json', record)}
        >
          <Download />
          导出记录
        </button>
        <button disabled={!record || busy} onClick={share} className="primary">
          <ArrowRightLeft />
          交接任务
        </button>
      </div>
      <div className="jobs-body">
        <article className="job-inputs">
          <div className="row">
            <h3>虚拟设备</h3>
            <div className="grow" />
            <button
              className="link"
              disabled={busy}
              onClick={() => set(attached ? config : jobDefaults(config.operation))}
            >
              <RotateCcw />
              {attached ? '返回本地' : '恢复默认'}
            </button>
          </div>
          <div className="job-choices">
            {operations.map((key) => {
              const Icon = icons[key]
              return (
                <button
                  aria-pressed={key === config.operation}
                  key={key}
                  disabled={lock}
                  onClick={() =>
                    set({ ...jobDefaults(key), jobId: config.jobId, partId: config.partId })
                  }
                >
                  <Icon />
                  {profiles[key].name}
                </button>
              )
            })}
          </div>
          <h3>追溯条件</h3>
          {[...idKeys, ...timeKeys].map((k) => (
            <label className="job-input" key={k}>
              <span>{names[k]}</span>
              <input
                type="number"
                value={config[k] || ''}
                disabled={lock}
                min={timeKeys.some((v) => v === k) ? 20 : 1}
                step={timeKeys.some((v) => v === k) ? 20 : 1}
                max={timeKeys.some((v) => v === k) ? 10000 : 2147483647}
                onChange={(e) => set({ ...config, [k]: Number(e.target.value) })}
              />
              {timeKeys.some((v) => v === k) && <small>ms</small>}
            </label>
          ))}
          {record?.origin === 'sample' ? (
            <p>
              仅用采样窗口重建，间隔内保持上次反馈。采用示范量程和 3 秒超时。未测时刻的信号可能变化。
            </p>
          ) : (
            <label className="job-fault">
              设备行为
              <select
                value={config.fault}
                disabled={lock}
                onChange={(e) => set({ ...config, fault: e.target.value as JobConfig['fault'] })}
              >
                {faults.map((k) => (
                  <option value={k} key={k}>
                    {faultLabels[k]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="job-action">
            {busy ? (
              <button onClick={() => pending.current?.abort()}>
                <Square />
                取消联调
              </button>
            ) : (
              <button onClick={run} disabled={!ready || tech || !!attached || !record}>
                <Radio />
                运行实验室 MQTT
              </button>
            )}
          </div>
          <small>
            {!ready
              ? '实验室未配置。本地模拟随参数变化自动重算。'
              : tech
                ? '实验室联调需工程师身份。'
                : '独立实验室仿真协议，现场采集通道仅用于读取。'}
          </small>
        </article>
        <div className="job-results">
          {error && (
            <div className="job-error" role="alert">
              {error}
            </div>
          )}
          {preview.error && (
            <div className="job-error" role="alert">
              {preview.error}
            </div>
          )}
          {record && result && frame && (
            <>
              <article>
                <div className="row job-status">
                  <div>
                    <small>
                      {attached ? origin : '本地设备模拟'} · {p.name} ·{' '}
                      {record.site ? (
                        <span title={record.site.factory + ' / ' + record.site.line}>
                          {record.site.name}
                        </span>
                      ) : (
                        '工位未绑定'
                      )}
                    </small>
                    <h2 className={!result.ok || result.reason ? 'bad' : 'good'}>{title}</h2>
                  </div>
                  <div className="grow" />
                  <button onClick={() => setOverride(undefined)}>
                    定位判定拍 · {preview.tick! * 20} ms
                  </button>
                </div>
                <div className="job-data">
                  <div>
                    <small>核对项</small>
                    <small>{record.origin === 'sample' ? '复测程序' : 'PLC 请求'}</small>
                    <small>设备回执</small>
                  </div>
                  {idKeys.map((k) => {
                    const present = frame.feedback.ack || frame.feedback.done
                    const mismatch = present && frame.feedback[k] !== frame.output[k]
                    return (
                      <div key={k} className={mismatch ? 'job-mismatch' : ''}>
                        <span>{names[k]}</span>
                        <code>{frame.output[k]}</code>
                        <code>{present ? frame.feedback[k] : '—'}</code>
                      </div>
                    )
                  })}
                  <div>
                    <span>{p.label}</span>
                    <code>
                      {p.min === p.max ? p.min : p.min + '–' + p.max} {p.unit}
                    </code>
                    <code
                      className={
                        frame.feedback.done &&
                        (frame.feedback.value < p.min || frame.feedback.value > p.max)
                          ? 'bad'
                          : ''
                      }
                    >
                      {frame.feedback.done ? frame.feedback.value + ' ' + p.unit : '—'}
                    </code>
                  </div>
                  <div>
                    <span>结果码</span>
                    <code>Reason {frame.output.reason}</code>
                    <code>{frame.feedback.done ? frame.feedback.resultCode : '—'}</code>
                  </div>
                </div>
                <p className="job-help">
                  {result.ok ? <ShieldCheck /> : <TriangleAlert />}
                  <span>
                    <strong>诊断 Agent · </strong>
                    {result.ok
                      ? checks[result.reason]
                      : '程序首次偏离独立检查结果。预期' +
                        (result.end === undefined ? '继续等待' : reasons[result.reason]) +
                        '，请复核发生差异的扫描。'}
                  </span>
                </p>
              </article>
              <article>
                <JobChart record={record} tick={selected} seek={setOverride} />
              </article>
              <article>
                <div className="row">
                  <h3>测试 Agent</h3>
                  <div className="grow" />
                  <button
                    disabled={busy}
                    onClick={() => {
                      try {
                        setSuite(jobSuite(source, vendor, config.operation))
                      } catch (e) {
                        setError(err(e))
                      }
                    }}
                  >
                    运行 10 项回归
                  </button>
                </div>
                <p>用此程序和设备的默认时序，验证异常时能否拒收。示范测量范围仅用于离线逻辑测试。</p>
                {suite && (
                  <>
                    <strong className={suite.every((x) => x.ok) ? 'good' : 'bad'}>
                      {suite.filter((x) => x.ok).length} / {suite.length} 符合预期
                    </strong>
                    {suite.map((row) => (
                      <div className="row job-check" key={row.name}>
                        <span>{row.name}</span>
                        <span className="grow" />
                        <code>{row.tick * 20} ms</code>
                        <span className={row.ok ? 'good' : 'bad'}>{row.detail}</span>
                      </div>
                    ))}
                  </>
                )}
              </article>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
