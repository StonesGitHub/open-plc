import { silReplay, type ReplayTarget } from '../shared/verification.ts'
import tiaExample from '../examples/sil-tia-matiec.json'
import tcExample from '../examples/sil-twincat-matiec.json'
import { useEffect, useState, useMemo, useRef } from 'react'
import {
  ArrowLeft,
  ArrowRightLeft,
  Download,
  FileInput,
  Cpu,
  Play,
  Square,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
} from 'lucide-react'
import { strToU8, zipSync } from 'fflate'
import { type Frame, inputs, signals, type Signal } from '../shared/contract.ts'
import { labels, type Snapshot, type Station } from '../shared/workspace.ts'
import { probe } from '../shared/probe.ts'
import {
  compareRun,
  fromRecording,
  previewScans,
  referenceTrace,
  runtimes,
  silVersion,
  unpack,
  validateJob,
  type SilComparison,
  type SilEvidence,
  type SilJob,
  type SilRun,
} from '../shared/sil.ts'
import { api, clock, err, saveFile, seconds } from './lib.ts'
import './sil.css'

type Prepared = Awaited<ReturnType<typeof probe>>
type Report = SilEvidence & {
  origin: '在线联调' | '导入文件' | '交接附件' | '独立 IEC 示例'
  diff: SilComparison
}
type Props = {
  station: Station
  trace: Frame[]
  initial?: SilEvidence
  fixedTrace?: boolean
  onGraph?: (target: ReplayTarget) => void
  ready: boolean
  tech: boolean
  onClose: () => void
  handoff: (note: string, snapshot: Snapshot) => void
}

function wave(values: number[], bit: number) {
  const y = (v: number) => (v & (1 << bit) ? 3 : 17)
  let path = 'M0 ' + y(values[0])
  for (let i = 1; i < values.length; i++)
    if (y(values[i]) !== y(values[i - 1])) path += 'H' + i + 'V' + y(values[i])
  return path + 'H' + values.length
}
function Timing({
  preview,
  report,
  tick,
  seek,
}: {
  preview?: SilRun
  report?: Report
  tick: number
  seek: (tick: number) => void
}) {
  const run = report?.run ?? preview
  const paths = useMemo(
    () =>
      run &&
      signals.map((k, i) => {
        const output = i >= inputs.length
        const bit = output ? i - inputs.length : i
        const baseline = wave(output ? (report?.diff.expected ?? run.output) : run.input, bit)
        const actual = output && report ? wave(run.output, bit) : undefined
        return { k, output, baseline, changed: actual !== baseline ? actual : undefined }
      }),
    [run, report],
  )
  if (!run || !paths) return <p>等待有效的输入记录与工位程序。</p>
  const n = run.input.length
  const cursor = Math.min(tick, n - 1)
  const local = unpack(run.input[cursor], report?.diff.expected[cursor] ?? run.output[cursor])
  const response = report ? unpack(run.input[cursor], run.output[cursor]) : undefined
  const bit = (io: Frame['io'], k: Signal) => <code className={io[k] ? 'sil-high' : ''}>{+io[k]}</code>
  return (
    <>
      <div className="sil-timeline row">
        <button aria-label="上一拍" disabled={!cursor} onClick={() => seek(cursor - 1)}>
          <ChevronLeft />
        </button>
        <code>{clock(cursor)}</code>
        <button aria-label="下一拍" disabled={cursor === n - 1} onClick={() => seek(cursor + 1)}>
          <ChevronRight />
        </button>
        <input
          type="range"
          aria-label="联调游标"
          min="0"
          max={n - 1}
          value={cursor}
          onChange={(e) => seek(Number(e.target.value))}
        />
        <small>{seconds(n - 1)}</small>
      </div>
      <div className="sil-track sil-head">
        <span>信号</span>
        <span>参考</span>
        <span>回执</span>
        <div className="row">
          输入与本地响应
          <span className="grow" />
          {report && <span className="bad">红色虚线为差异输出</span>}
        </div>
      </div>
      {paths.map(({ k, output, baseline, changed }, i) => (
        <div
          className={
            'sil-track' +
            (i === 5 ? ' sil-divider' : '') +
            (output && response && response[k] !== local[k] ? ' sil-conflict' : '')
          }
          key={k}
        >
          <span title={k}>
            <i>{output ? 'Q' : 'I'}</i>
            {labels[k]}
          </span>
          {bit(local, k)}
          {response && output ? bit(response, k) : <small>—</small>}
          <svg
            aria-label={labels[k] + '波形'}
            viewBox={'0 0 ' + n + ' 20'}
            preserveAspectRatio="none"
            onClick={(e) => {
              const b = e.currentTarget.getBoundingClientRect()
              seek(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - b.left) / b.width) * n))))
            }}
          >
            <path d={baseline} stroke={output ? '#2262ea' : '#0c9b85'} />
            {changed && <path d={changed} stroke="#da493b" strokeDasharray="4 2" />}
            <path d={'M' + (cursor + 0.5) + ' 0v20'} stroke="#c97d0b" />
          </svg>
        </div>
      ))}
    </>
  )
}

export function Sil({
  fixedTrace,
  onGraph,
  station: s,
  trace,
  initial,
  ready,
  tech,
  onClose,
  handoff,
}: Props) {
  const [mode, setMode] = useState<'plant' | 'replay'>(fixedTrace ? 'replay' : 'plant')
  const [duration, setDuration] = useState(14)
  const [compiled, setCompiled] = useState<Prepared>()
  const [job, setJob] = useState<SilJob>()
  const [preview, setPreview] = useState<SilRun>()
  const [report, setReport] = useState<Report>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [tick, seek] = useState(0)
  const controller = useRef<AbortController | undefined>(undefined)
  const upload = useRef<HTMLInputElement>(null)
  const runtime = runtimes[s.vendor]
  const example = (s.vendor === 'tia' ? tiaExample : tcExample) as SilEvidence
  useEffect(() => {
    let active = true
    probe(s.vendor, s.source)
      .then((x) => {
        if (active) setCompiled(x)
      })
      .catch((e) => {
        if (active) setMessage(err(e))
      })
    return () => {
      active = false
      controller.current?.abort()
    }
  }, [s])
  useEffect(() => {
    if (!compiled) return
    let active = true
    setPreview(undefined)
    setJob(undefined)
    setMessage('')
    async function prepare(digest: string) {
      const plan =
        mode === 'plant'
          ? { kind: 'plant' as const, settings: s.settings, scans: duration * 50 + 1 }
          : fromRecording(trace)
      const next: SilJob = {
        id: crypto.randomUUID(),
        version: silVersion,
        vendor: s.vendor,
        digest,
        plan,
      }
      validateJob(next)
      const reference = await previewScans(next, s.source)
      if (active) {
        setJob(next)
        setPreview(reference)
      }
    }
    prepare(compiled.digest).catch((e) => {
      if (active) setMessage(err(e))
    })
    return () => {
      active = false
    }
  }, [compiled, mode, duration, s, trace])
  useEffect(() => {
    if (initial) void show(initial, '交接附件').catch((e) => setMessage(err(e)))
  }, [initial])

  function download() {
    if (!compiled) return
    const files = Object.fromEntries(Object.entries(compiled.files).map(([k, v]) => [k, strToU8(v)]))
    saveFile('OpenPLC-' + s.vendor + '-' + compiled.digest.slice(0, 12) + '.zip', zipSync(files))
  }
  function reset() {
    setReport(undefined)
    seek(0)
    setMessage('')
  }
  async function show({ job, run }: SilEvidence, origin: Report['origin']) {
    if (job?.vendor !== s.vendor) throw Error('回执平台与当前工位不符')
    const diff = await compareRun(job, run, s.source)
    if (fixedTrace && mode === 'replay' && origin !== '独立 IEC 示例') {
      const intended = fromRecording(trace)
      if (
        job.plan.kind !== 'replay' ||
        intended.kind !== 'replay' ||
        run.input.length !== intended.stimulus.length ||
        run.input.some((v, i) => v !== intended.stimulus[i])
      )
        throw Error('回执与当前工程验证输入不一致，请核对工况和文件')
    }
    setReport({ job, run, diff, origin })
    seek(diff.firstDifferences[0]?.tick ?? diff.firstAlarm ?? 0)
    setMessage('')
  }
  async function load(file: File) {
    reset()
    setBusy(true)
    try {
      if (file.size > 1024 * 1024) throw Error('回执文件超过 1 MiB')
      await show(JSON.parse(await file.text()), '导入文件')
    } catch (e) {
      setMessage(err(e))
    } finally {
      setBusy(false)
    }
  }
  async function run() {
    if (!job || !ready || tech || busy) return
    reset()
    setBusy(true)
    const task = { ...job, id: crypto.randomUUID() }
    controller.current = new AbortController()
    try {
      const response = await api<SilRun>(
        'sil',
        { job: task, source: s.source },
        controller.current.signal,
      )
      await show({ job: task, run: response }, '在线联调')
    } catch (e) {
      setMessage(controller.current.signal.aborted ? '联调已取消' : err(e))
    } finally {
      setBusy(false)
      controller.current = undefined
    }
  }
  function share() {
    if (!report) return
    const { job, run, origin, diff } = report
    const frames = referenceTrace(s.source, run.input)
    const first = diff.firstDifferences[0]
    handoff(
      s.name +
        ' · ' +
        origin +
        ' · ' +
        run.identity +
        ' · ' +
        diff.scans +
        ' 帧，' +
        diff.differences +
        ' 处输出差异。' +
        (first
          ? '请复核 ' + seconds(first.tick) + ' 的' + labels[first.key] + '。'
          : '请复核运行环境与工艺条件。'),
      {
        station: job.plan.kind === 'plant' ? { ...s, settings: job.plan.settings } : s,
        trace: frames,
        frame: frames[tick],
        sil: { job, run },
        overrides: {},
      },
    )
  }
  const result = report?.diff
  const current = report?.job ?? job
  const plan = current?.plan
  const settings = plan?.kind === 'plant' ? plan.settings : s.settings
  const n = result?.scans ?? preview?.input.length
  const firstAlarm = result ? result.firstExpectedAlarm : preview?.output.findIndex((v) => !!(v & 32))
  return (
    <section className="sil-page">
      <div className="bar">
        <button onClick={onClose}>
          <ArrowLeft />
          {fixedTrace ? '工程验证' : '调试台'}
        </button>
        <em />
        <h3>虚拟 PLC 联调</h3>
        <div className="grow" />
        <small>{s.name}</small>
      </div>
      <div className="sil-grid">
        <div className="sil-column">
          <article>
            <h3 className="row">
              <Cpu size={18} />
              {runtime}
            </h3>
            <p>
              {!ready
                ? '未配置 Windows 联调桥，可导出任务并带回回执。'
                : tech
                  ? '由设备工程师执行在线联调。'
                  : '已配置联调桥，实例状态在执行时核验。'}
            </p>
            {compiled && (
              <code className="sil-hash" title={compiled.digest}>
                SHA-256　{compiled.digest.slice(0, 20)}…
              </code>
            )}
            <button onClick={download} disabled={!compiled}>
              <Download />
              导出联调程序
            </button>
            <details>
              <summary>隔离工程站准备</summary>
              <p>
                在专用仿真工程中检查程序和映射，仅连接本机虚拟实例。
                {s.vendor === 'tia'
                  ? '循环 OB 调用 FB_OpenPlcSil，使用 IB0–7 与 QB0–15。'
                  : '导入 GVL 和 PRG，在循环任务调用 PRG_OpenPlcSil。'}
                审核后登记指纹，按 docs/sil.md 启动联调桥或离线执行。禁止部署至真实 PLC。
              </p>
            </details>
          </article>
          <article>
            <h3 className="row">
              <SlidersHorizontal size={17} />
              测试条件
            </h3>
            {report ? (
              <p>
                {plan?.kind === 'plant' ? '设备闭环' : '输入重放'} · {seconds(result!.scans - 1)}{' '}
                <button className="link" onClick={reset}>
                  返回设置
                </button>
              </p>
            ) : (
              <>
                {fixedTrace && (
                  <p className="warning">输入重放使用工程验证中录制的输入。设备闭环切换到原托盘模型。</p>
                )}
                <div className="row sil-mode">
                  {(['plant', 'replay'] as const).map((k) => (
                    <button
                      key={k}
                      className={mode === k ? 'active' : ''}
                      disabled={busy}
                      onClick={() => {
                        if (mode !== k) {
                          reset()
                          setMode(k)
                        }
                      }}
                    >
                      {k === 'plant' ? '设备闭环' : '输入重放'}
                    </button>
                  ))}
                </div>
                {mode === 'plant' ? (
                  <div className="row">
                    <span>逻辑时长</span>
                    <div className="grow" />
                    <select
                      aria-label="联调时长"
                      disabled={busy}
                      value={duration}
                      onChange={(e) => {
                        reset()
                        setDuration(Number(e.target.value))
                      }}
                    >
                      {[7, 14, 30, 60, 120].map((n) => (
                        <option key={n} value={n}>
                          {n} 秒
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </>
            )}
            {(plan?.kind ?? mode) === 'plant' ? (
              <>
                <p>按上一拍输出更新设备反馈，沿用设备延时与缺失设置，忽略手动强制。</p>
                {inputs.map((k) => (
                  <div className="sil-delay row" key={k}>
                    {labels[k]}
                    <div className="grow" />
                    <code>
                      {settings.missing.includes(k)
                        ? '缺失'
                        : settings.dropEvery?.[k]
                          ? '每 ' + settings.dropEvery[k] + ' 件丢失'
                          : settings.delays[k] + ' ms'}
                    </code>
                  </div>
                ))}
              </>
            ) : (
              <p>逐拍重放 {n ?? trace.length} 帧输入，包含已记录的强制。设备响应不随新输出变化。</p>
            )}
            {!report && (
              <div className="sil-actions">
                {busy ? (
                  <button onClick={() => controller.current?.abort()}>
                    <Square />
                    取消联调
                  </button>
                ) : (
                  <button className="primary" disabled={!ready || tech || !job} onClick={run}>
                    <Play />
                    执行原厂联调
                  </button>
                )}
                <button
                  disabled={!job || busy}
                  onClick={() => job && saveFile('sil-job-' + job.id + '.json', job)}
                >
                  <Download />
                  导出任务
                </button>
              </div>
            )}
          </article>
        </div>
        <article className="sil-result">
          <div className="row">
            {report && onGraph && (
              <button
                type="button"
                onClick={() => {
                  try {
                    onGraph(silReplay(s.source, report, tick))
                  } catch (e) {
                    setMessage(err(e))
                  }
                }}
              >
                图形回放
              </button>
            )}
            <h2>{report ? '逐拍对比' : '本地参考波形'}</h2>
            <div className="grow" />
            {!report && !fixedTrace && compiled?.digest === example.job.digest && (
              <button
                disabled={busy}
                onClick={() => void show(example, '独立 IEC 示例').catch((e) => setMessage(err(e)))}
                title="独立编译的托盘程序，机器人完成信号缺失"
              >
                载入丢反馈示例
              </button>
            )}
            {report && (
              <button
                onClick={() =>
                  saveFile('sil-' + report.job.id + '.json', { job: report.job, run: report.run })
                }
              >
                <Download />
                导出回执
              </button>
            )}
            <button disabled={busy || !compiled} onClick={() => upload.current?.click()}>
              <FileInput />
              导入回执
            </button>
            <input
              type="file"
              accept=".json"
              hidden
              ref={upload}
              aria-label="回执文件"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void load(file)
                e.target.value = ''
              }}
            />
          </div>
          {message && (
            <p className="bad" role="alert">
              {message}
            </p>
          )}
          {report ? (
            <p>
              {report.origin} · {report.run.identity}{' '}
              {report.origin === '独立 IEC 示例' ? (
                <span className="muted"> · 机器人完成信号缺失，未调用厂商运行时</span>
              ) : (
                report.origin !== '在线联调' && <span className="warning"> · 来源未认证</span>
              )}
            </p>
          ) : (
            <p>
              {busy
                ? '等待隔离工程站响应，离开本页会取消本次任务。'
                : '本地解释器预演，尚无原厂运行结果。每拍 20 ms，时间轴显示逻辑时间。'}
            </p>
          )}
          <div className="sil-metrics">
            <div>
              扫描帧数<b>{n ?? '—'}</b>
            </div>
            <div>
              参考首报<b>{firstAlarm !== undefined && firstAlarm >= 0 ? seconds(firstAlarm) : '—'}</b>
            </div>
            <div>
              回执首报<b>{result?.firstAlarm !== undefined ? seconds(result.firstAlarm) : '—'}</b>
            </div>
            <div>
              输出差异
              <b className={result?.differences ? 'bad' : result ? 'good' : ''}>
                {result ? result.differences + ' / ' + result.checks : '待比对'}
              </b>
            </div>
          </div>
          <Timing preview={preview} report={report} tick={tick} seek={seek} />
          {result && (
            <>
              <div className="row sil-summary">
                <strong>
                  {result.differentScans
                    ? '共 ' + result.differentScans + ' 帧存在差异'
                    : '本次输入下 6 路输出逐拍一致'}
                </strong>
                <div className="grow" />
                <button onClick={share}>
                  <ArrowRightLeft />
                  交接联调记录
                </button>
              </div>
              {result.differences > 0 && (
                <div className="sil-errors">
                  {result.firstDifferences.map(({ tick: t, key, expected, actual }) => (
                    <button key={t + key} onClick={() => seek(t)}>
                      <code>{clock(t)}</code>
                      {labels[key]} · 参考 {+expected}，回执 {+actual}
                    </button>
                  ))}
                  {result.differences > 60 && <small>仅列出前 60 处差异</small>}
                </div>
              )}
            </>
          )}
        </article>
      </div>
    </section>
  )
}
