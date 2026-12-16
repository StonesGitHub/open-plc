import { authHeaders } from './lib.ts'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  Activity,
  ArrowRight,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Download,
  FileInput,
  History,
  Network,
  Pause,
  Play,
  Radio,
  RotateCcw,
  ScanLine,
  TriangleAlert,
  Unplug,
  X,
} from 'lucide-react'
import {
  conflictingIds,
  demoSamples,
  diagnose,
  identityFields,
  identityKeys,
  parseSamples,
  type Analysis,
  type FieldSample,
  type FieldStatus,
} from '../shared/field.ts'
import type { Signal } from '../shared/contract.ts'
import { profiles } from '../shared/job-contract.ts'
import ngTrace from '../examples/field-job-ng.json'
import { labels } from '../shared/workspace.ts'
import './field.css'

type Recording = { samples: FieldSample[]; title: string }
type Source = 'live' | 'demo' | 'ng' | 'file'
type Channel = Signal | 'REQ' | 'ACK' | 'DONE'
type Pair = { name: string; request: Signal; response: Signal }
const pairs: Pair[] = [
  { name: '托盘输送', request: 'Conveyor', response: 'PartPresent' },
  { name: '定位夹具', request: 'Clamp', response: 'Clamped' },
  { name: '六轴机器人', request: 'RobotReq', response: 'RobotDone' },
  { name: '视觉扫码', request: 'ScanReq', response: 'ScanOK' },
  { name: '出料检测', request: 'Release', response: 'ExitClear' },
]
const qualityNames = { good: '良好', uncertain: '不确定', bad: '异常' }
const connectionNames = {
  disabled: '未配置',
  connecting: '连接中',
  online: '已订阅',
  offline: '已断开',
  error: '连接异常',
}
const levelNames = { ok: '正常观察', unknown: '缺少证据', warning: '注意', alarm: '报警' }
const signs = { ok: CircleCheck, unknown: CircleHelp, warning: TriangleAlert, alarm: CircleAlert }
const demoTitle = '合成示例 · 机器人回执超时'
const demo = { title: demoTitle, samples: demoSamples }
const ng = { title: '合成示例 · 电池包拧紧轴 NG', samples: parseSamples(ngTrace) }
const dateString = (ts: number) =>
  new Date(ts).toLocaleString('sv-SE', { hour12: false }) + '.' + String(ts % 1000).padStart(3, '0')
const time = (ts: number) => dateString(ts).slice(11)
function recording(data: unknown): Recording {
  if (!data || typeof data !== 'object' || !('samples' in data)) throw Error('交接单没有可回放的记录')
  return {
    samples: parseSamples(data.samples),
    title: 'title' in data && typeof data.title === 'string' ? data.title : '交接记录',
  }
}

function download(samples: FieldSample[], title: string) {
  const anchor = document.createElement('a')
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(samples, null, 2)], { type: 'application/json' }),
  )
  anchor.href = url
  anchor.download = title.replace(/[^\p{L}\d_.-]/gu, '_').slice(0, 80) + '-' + samples[0].ts + '.json'
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function valueAt(sample: FieldSample, key: Channel) {
  if (sample.quality !== 'good') return undefined
  if (key === 'REQ') return sample.job?.command.request
  if (key === 'ACK') return sample.job?.feedback.ack
  if (key === 'DONE') return sample.job?.feedback.done
  return sample.io[key]
}

function bit(sample: FieldSample, key: Channel) {
  const value = valueAt(sample, key)
  return (
    <span
      className={
        'field-bit ' + (value === true ? 'field-on' : value === false ? 'field-off' : 'field-null')
      }
    >
      {value === undefined ? '—' : value ? '1' : '0'}
    </span>
  )
}

function TaskEvidence({ sample }: { sample: FieldSample }) {
  const { job } = sample
  if (!job || sample.quality !== 'good')
    return (
      <section className="field-box field-no-job">
        {job ? '采样质量不佳，暂不显示任务值。' : '这一帧没有任务快照。'}
      </section>
    )
  const { command, feedback, operation } = job
  const { name, label, unit } = profiles[operation]
  const active = feedback.ack || feedback.done
  const mismatches = conflictingIds(job)
  return (
    <section className="field-box field-job">
      <div className="field-heading">
        <Network size={16} />
        {name}
        <span className="field-sub">任务回执</span>
      </div>
      <div className="field-job-flags">
        <span>请求 REQ {bit(sample, 'REQ')}</span>
        <span>确认 ACK {bit(sample, 'ACK')}</span>
        <span>完成 DONE {bit(sample, 'DONE')}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>标识</th>
            <th>PLC 指令</th>
            <th>设备回执</th>
          </tr>
        </thead>
        <tbody>
          {identityKeys.map((key) => (
            <tr key={key}>
              <th>{identityFields[key]}</th>
              <td>{command[key]}</td>
              <td className={mismatches.includes(key) ? 'field-conflict' : ''}>
                {active ? feedback[key] : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="field-job-result">
        <div>
          {label}
          <b>{feedback.done ? feedback.value + ' ' + unit : '—'}</b>
        </div>
        <div>
          设备结果码<b>{feedback.done ? feedback.resultCode : '—'}</b>
        </div>
      </div>
    </section>
  )
}

function Diagnosis({ analysis, hasJob }: { analysis: Analysis; hasJob: boolean }) {
  const Icon = signs[analysis.level]
  return (
    <section className={'field-box field-diagnosis field-' + analysis.level}>
      <div className="field-heading">
        <Activity size={16} />
        诊断结果<span className="field-level">{levelNames[analysis.level]}</span>
      </div>
      <div className="field-evidence">
        <div>
          <Icon size={19} />
          {analysis.title}
        </div>
        <p>{analysis.detail}</p>
      </div>
      <strong>下一步核查</strong>
      <ol>
        {analysis.checks.map((check, i) => (
          <li key={i}>{check}</li>
        ))}
      </ol>
      <div className="field-foot">
        {hasJob
          ? '任务结果来自设备，工艺标准由工厂另行核对'
          : '离散反馈按采样判断，示例超时阈值 3,000 ms'}
      </div>
    </section>
  )
}

// Sample order is the horizontal axis. Break traces at missing frames and bad values.
function wave(records: FieldSample[], key: Channel) {
  let path = '',
    prior: FieldSample | undefined
  for (let i = 0; i < records.length; i++) {
    const row = records[i]
    const x = (i * 1000) / Math.max(1, records.length - 1)
    const value = valueAt(row, key)
    if (value === undefined) {
      prior = undefined
      continue
    }
    const y = value ? 4 : 22
    const connected =
      prior &&
      row.seq === prior.seq + 1 &&
      row.ts > prior.ts &&
      row.ts - prior.ts <= 500 &&
      (!(key === 'REQ' || key === 'ACK' || key === 'DONE') ||
        prior.job?.operation === row.job?.operation)
    path += connected ? 'H' + x + 'V' + y : 'M' + x + ',' + y + 'h0.1'
    prior = row
  }
  return path
}

function Timeline({
  samples,
  position,
  pair,
  seek,
  playing,
  setPlaying,
  locked,
  jobView,
}: {
  samples: FieldSample[]
  position: number
  pair: Pair
  seek: (index: number) => void
  playing: boolean
  setPlaying: (value: boolean) => void
  locked: boolean
  jobView: boolean
}) {
  const current = samples[position]
  const last = samples.length - 1
  const alarm = samples.findIndex((s) => s.quality === 'good' && s.io.Alarm === true)
  const fault = jobView
    ? samples.findIndex(
        (s) =>
          s.quality === 'good' &&
          s.job &&
          (conflictingIds(s.job).length > 0 || (s.job.feedback.done && s.job.feedback.resultCode !== 0)),
      )
    : -1
  const pct = (100 * position) / Math.max(1, last) + '%'
  const rows: Channel[] = jobView ? ['REQ', 'ACK', 'DONE'] : [pair.request, pair.response, 'Alarm']
  return (
    <section className="field-box field-timeline">
      <div className="field-heading">
        <History size={16} />
        信号回放
        <span className="field-sub">
          {jobView ? '任务握手' : pair.name} · {position + 1} / {samples.length} 帧
        </span>
        <div className="field-play">
          {fault >= 0 && (
            <button onClick={() => seek(fault)}>
              <TriangleAlert />
              首个异常结果
            </button>
          )}
          {alarm >= 0 && (
            <button onClick={() => seek(alarm)}>
              <CircleAlert />
              首个报警
            </button>
          )}
          <button
            aria-label="上一帧"
            title="上一帧"
            disabled={position === 0}
            onClick={() => seek(position - 1)}
          >
            <ChevronLeft />
          </button>
          <button
            disabled={last === 0}
            onClick={() => {
              if (!playing && position === last) seek(0)
              setPlaying(!playing)
            }}
          >
            {playing ? <Pause /> : position === last ? <RotateCcw /> : <Play />}
            {playing ? '暂停' : position === last ? '重放' : '播放'}
          </button>
          <button
            aria-label="下一帧"
            title="下一帧"
            disabled={position === last}
            onClick={() => seek(position + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>
      <div className="field-waveforms">
        <div className="field-keys">
          {rows.map((key) => (
            <div key={key}>
              {key}
              {bit(current, key)}
            </div>
          ))}
        </div>
        <div className="field-lines">
          {rows.map((key, i) => (
            <svg aria-hidden="true" key={key} viewBox="0 0 1000 26" preserveAspectRatio="none">
              <path
                stroke={['#2463ed', '#0ea574', jobView ? '#8a56db' : '#e2524a'][i]}
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeWidth="2"
                d={wave(samples, key)}
              />
            </svg>
          ))}
          <span className="field-cursor" style={{ left: pct }} />
          <input
            type="range"
            aria-label="回放帧"
            min={0}
            max={Math.max(1, last)}
            step={1}
            value={position}
            disabled={!last}
            onChange={(e) => seek(Number(e.target.value))}
          />
        </div>
        <div className="field-axis">{locked ? '现场跟随' : '按帧排列'}</div>
        <div className="field-axis">
          <span>{time(samples[0].ts)}</span>
          <b>游标 {time(current.ts)}</b>
          <span>{time(samples[last].ts)}</span>
        </div>
      </div>
    </section>
  )
}

export function Field({
  replayJob,
  handoff,
  initial,
}: {
  replayJob: (samples: FieldSample[]) => void
  handoff: (note: string, field: unknown) => void
  initial?: unknown
}) {
  const [source, setSource] = useState<Source>('live')
  const [live, setLive] = useState<FieldStatus>()
  const [file, setFile] = useState<Recording>()
  const [freeze, setFreeze] = useState<Recording>()
  const [error, setError] = useState('')
  const [cursor, setCursor] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [selected, setSelected] = useState(2)
  const [panel, setPanel] = useState<'io' | 'job'>()
  const fileRef = useRef<HTMLInputElement>(null)
  const liveMode = source === 'live' && !freeze
  const online = liveMode && live?.state === 'online'
  const view =
    source === 'live'
      ? (freeze ?? { title: online ? '现场只读订阅' : '断线前的采样', samples: live?.samples ?? [] })
      : source === 'demo'
        ? demo
        : source === 'ng'
          ? ng
          : file!
  const samples = view.samples
  const position = liveMode ? samples.length - 1 : Math.min(cursor, samples.length - 1)
  const current = samples[position]
  const hasJobs = samples.some((s) => s.job)
  const hasIo = samples.some((s) => Object.keys(s.io).length > 0)
  const jobView = hasJobs && (!hasIo || panel === 'job' || (!panel && !!current?.job))
  const analysis = liveMode && live ? live.analysis : diagnose(samples.slice(0, position + 1))

  function switchSource(next: Source, target?: Recording) {
    setError('')
    setPlaying(false)
    setFreeze(undefined)
    setPanel(undefined)
    setCursor((target?.samples.length ?? 1) - 1)
    setSource(next)
    if (next === 'file' && target) setFile(target)
    const signal = diagnose(target?.samples ?? []).signal
    const index = pairs.findIndex((pair) => pair.response === signal)
    setSelected(index < 0 ? 2 : index)
  }
  useEffect(() => {
    if (initial !== undefined && initial !== null) {
      try {
        switchSource('file', recording(initial))
      } catch {
        setError('交接记录格式有误，无法回放')
      }
    }
  }, [initial])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    let timer: number
    const poll = async () => {
      try {
        const response = await fetch('/api/field', {
          headers: authHeaders(),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]),
        })
        if (!response.ok) throw Error()
        const snapshot = (await response.json()) as FieldStatus
        if (active) setLive(snapshot)
      } catch {
        if (active)
          setLive({
            state: 'error',
            message: '无法获取现场网关状态',
            samples: [],
            analysis: diagnose([]),
          })
      }
      if (active) timer = window.setTimeout(poll, liveMode ? 1000 : 5000)
    }
    void poll()
    return () => {
      active = false
      controller.abort()
      clearTimeout(timer)
    }
  }, [liveMode])

  function seek(index: number) {
    if (liveMode) setFreeze({ samples, title: '现场采样回放' })
    setPlaying(false)
    setCursor(index)
  }
  useEffect(() => {
    if (!playing) return
    if (position >= samples.length - 1) {
      setPlaying(false)
      return
    }
    const dt = samples[position + 1].ts - samples[position].ts
    const timer = setTimeout(() => setCursor(position + 1), Math.min(1000, Math.max(20, dt)))
    return () => clearTimeout(timer)
  }, [playing, samples, position])

  async function openFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      if (f.size > 2_000_000) throw Error('记录超过 2 MB，请分段导入')
      switchSource('file', { title: '导入 · ' + f.name, samples: parseSamples(await f.text()) })
    } catch (err) {
      setError(err instanceof Error ? err.message : '记录格式有误')
    }
  }
  function transfer() {
    setPlaying(false)
    const snapshot = { samples: samples.slice(0, position + 1), title: view.title }
    handoff([view.title, dateString(current.ts), analysis.title, analysis.detail].join(' · '), snapshot)
  }

  return (
    <div className="field-page">
      <div className="field-wrap">
        <div className="field-top">
          <div className="field-tabs">
            <button aria-pressed={source === 'live'} onClick={() => switchSource('live')}>
              <Radio />
              现场只读
              <span className={live?.state === 'online' ? 'field-online' : ''}>
                {live ? connectionNames[live.state] : '检查中'}
              </span>
            </button>
            <button aria-pressed={source === 'demo'} onClick={() => switchSource('demo', demo)}>
              <History />
              示例回放
            </button>
            <button aria-pressed={source === 'ng'} onClick={() => switchSource('ng', ng)}>
              <ScanLine />
              拧紧 NG 示例
            </button>
            {file && (
              <button aria-pressed={source === 'file'} onClick={() => switchSource('file', file)}>
                <FileInput />
                离线记录
              </button>
            )}
          </div>
          <div className="field-actions">
            <input
              ref={fileRef}
              type="file"
              hidden
              accept=".json,application/json"
              onChange={openFile}
            />
            <button onClick={() => fileRef.current?.click()}>
              <FileInput />
              导入 JSON
            </button>
            <button disabled={!current} onClick={() => download(samples, view.title)}>
              <Download />
              导出记录
            </button>
            <button className="primary" disabled={!current} onClick={transfer}>
              <ArrowRightLeft />
              发起交接
            </button>
          </div>
        </div>
        {error && (
          <div className="field-error" role="alert">
            <TriangleAlert size={16} />
            {error}
            <button aria-label="关闭提示" onClick={() => setError('')}>
              <X />
            </button>
          </div>
        )}
        {!current ? (
          <div className="field-box field-empty">
            <div className="field-empty-icon">
              {live?.state === 'online' ? <Radio size={32} /> : <Unplug size={32} />}
            </div>
            <h2>{live?.message ?? '正在检查网关连接'}</h2>
            <p>
              通过网关只读采集 PLC、机器人、拧紧轴和视觉设备的数据。
              <br />
              可先回放合成数据，查看机器人请求与完成回执。
            </p>
            <button className="primary" onClick={() => switchSource('demo', demo)}>
              <Play />
              打开示例记录
            </button>
            <details>
              <summary>接入配置与记录格式</summary>
              <p>
                在服务端配置 PLC_MQTT_URL 和 PLC_MQTT_TOPIC
                后重启。请使用工厂授权的只读账号，远程连接需使用 mqtts。
              </p>
              <p>
                离线导入接受 1 至 2,000 帧的 JSON 数组，每帧包含时间戳 ts（毫秒）、序号 seq、质量 quality
                和布尔值快照 io。可选的 job 保存任务与回执，只有任务时 io
                使用空对象。可导出示例作为模板。
              </p>
            </details>
          </div>
        ) : (
          <>
            <div className="field-context">
              <span className={'field-source ' + (online ? '' : 'field-replay')}>
                {online ? '现场只读' : liveMode ? '断线快照' : '历史回放'}
              </span>
              <strong>{liveMode ? live?.message : view.title}</strong>
              {hasJobs && hasIo && (
                <div className="field-tabs">
                  <button aria-pressed={jobView} onClick={() => setPanel('job')}>
                    任务回执
                  </button>
                  <button aria-pressed={!jobView} onClick={() => setPanel('io')}>
                    离散 I/O
                  </button>
                </div>
              )}
              {jobView && current.job?.feedback.done && (
                <button
                  disabled={liveMode && (!online || live?.analysis.level === 'unknown')}
                  onClick={() => {
                    try {
                      setPlaying(false)
                      replayJob(samples.slice(0, position + 1))
                    } catch (e) {
                      setError(e instanceof Error ? e.message : '采样无法复测')
                    }
                  }}
                >
                  用采样复测
                </button>
              )}
              {freeze && (
                <button onClick={() => switchSource('live')}>
                  <Radio />
                  返回现场
                </button>
              )}
              <div className="field-time">
                {dateString(current.ts)} <span>#{current.seq}</span>{' '}
                <span>采样质量 · {qualityNames[current.quality]}</span>
              </div>
            </div>
            <div className="field-split">
              {jobView ? (
                <TaskEvidence sample={current} />
              ) : (
                <section className="field-box">
                  <div className="field-heading">
                    <Network size={16} />
                    设备握手<span className="field-sub">选择设备查看波形</span>
                  </div>
                  <div className="field-table">
                    <div className="field-columns">
                      <span>设备</span>
                      <span>PLC 指令</span>
                      <span />
                      <span>设备反馈</span>
                    </div>
                    {pairs.map((pair, i) => (
                      <button
                        key={pair.name}
                        className="field-row"
                        aria-pressed={i === selected}
                        onClick={() => setSelected(i)}
                      >
                        <span>{pair.name}</span>
                        <span title={labels[pair.request]}>
                          {pair.request}
                          {bit(current, pair.request)}
                        </span>
                        <ArrowRight size={14} />
                        <span title={labels[pair.response]}>
                          {pair.response}
                          {bit(current, pair.response)}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="field-legend">
                    <ScanLine size={14} /> 1 有效　0 无效　— 未采集或质量不佳
                  </div>
                </section>
              )}
              <Diagnosis analysis={analysis} hasJob={!!current.job} />
            </div>
            <Timeline
              {...{ samples, position, seek, playing, setPlaying }}
              pair={pairs[selected]}
              locked={online}
              jobView={jobView}
            />
          </>
        )}
      </div>
    </div>
  )
}
