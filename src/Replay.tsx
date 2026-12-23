import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileInput,
  Pause,
  Play,
  RotateCcw,
  StepForward,
} from 'lucide-react'
import { blockPeriodMs, createBlock, fileLimit, validDint, type BlockRunner } from '../shared/block.ts'
import type { Drawing } from '../shared/diagram.ts'
import type { Variable } from '../shared/st.ts'
import type { TiaSequence } from '../shared/workspace.ts'
import {
  graphTemplate,
  loadGraphReplay,
  loadReplay,
  replayReads,
  type DiagramReplay,
} from '../shared/replay.ts'
import { err, saveFile } from './lib.ts'

function usePlayback(active: boolean, period: number, next: () => void) {
  const advance = useEffectEvent(next)
  useEffect(() => {
    if (!active) return
    // Logical steps are never skipped even if a slow renderer falls behind.
    const timer = setInterval(() => advance(), Math.max(20, period))
    return () => clearInterval(timer)
  }, [period, active])
}

function Timeline({
  tick,
  first,
  last,
  seek,
  play,
  playing,
  periodMs,
  disabled,
}: {
  tick: number
  first: number
  last: number
  seek: (tick: number) => void
  play: (on: boolean) => void
  playing: boolean
  periodMs: number
  disabled?: boolean
}) {
  const [speed, setSpeed] = useState(0.2)
  usePlayback(playing && !disabled, periodMs / speed, () => {
    if (tick < last) seek(tick + 1)
    if (tick >= last - 1) play(false)
  })
  function jump(next: number) {
    play(false)
    seek(next)
  }
  return (
    <div className="scan-timeline" role="group" aria-label="逐拍回放">
      <button
        title="上一拍"
        aria-label="上一拍"
        disabled={disabled || tick <= first}
        onClick={() => jump(tick - 1)}
      >
        <ChevronLeft />
      </button>
      <button
        title={playing ? '暂停回放' : '播放记录'}
        aria-label={playing ? '暂停回放' : '播放记录'}
        disabled={disabled || last <= first}
        onClick={() => {
          if (!playing && tick === last) seek(first)
          play(!playing)
        }}
      >
        {playing ? <Pause /> : <Play />}
      </button>
      <button
        title="下一拍"
        aria-label="下一拍"
        disabled={disabled || tick >= last}
        onClick={() => jump(tick + 1)}
      >
        <ChevronRight />
      </button>
      <input
        aria-label="回放拍次"
        type="range"
        min={first}
        max={last}
        step={1}
        value={tick}
        disabled={disabled || first === last}
        onChange={(e) => jump(Number(e.target.value))}
      />
      <button
        className="scan-last"
        disabled={disabled || tick === last}
        onClick={() => jump(last)}
        title="跳至末拍"
      >
        末拍 {last}
      </button>
      <select value={speed} aria-label="回放速度" onChange={(e) => setSpeed(+e.target.value)}>
        <option value={0.05}>0.05×</option>
        <option value={0.2}>0.2×</option>
        <option value={1}>1×</option>
      </select>
    </div>
  )
}

function ImportTrace({
  label,
  load,
  stop,
  error,
}: {
  label: string
  load: (text: string) => void
  stop: () => void
  error: (message: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )
  async function read(file: File) {
    const ticket = ++request.current
    stop()
    try {
      if (file.size > fileLimit) throw Error('轨迹文件不得超过 8 MiB')
      const text = await file.text()
      if (ticket === request.current) load(text)
    } catch (e) {
      if (ticket === request.current) error(err(e))
    }
  }
  return (
    <>
      <input
        type="file"
        accept=".json"
        hidden
        aria-label={label + '文件'}
        ref={input}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void read(f)
        }}
      />
      <button
        onClick={() => {
          stop()
          input.current?.click()
        }}
      >
        <FileInput />
        {label}
      </button>
    </>
  )
}

type Recording = {
  drawing: Drawing
  runner: BlockRunner
  tick: number
  first?: number
  draft: (string | number | boolean)[]
}

export function useMonitor(d: Drawing, incoming: DiagramReplay | undefined, visible: boolean) {
  const [record, setRecord] = useState<Recording>()
  const [error, fail] = useState('')
  const [activity, setActivity] = useState<'record' | 'play' | 'paused'>('paused')
  function pause() {
    setActivity('paused')
  }
  function close() {
    pause()
    setRecord(undefined)
    fail('')
  }
  function open(replay?: DiagramReplay) {
    pause()
    const loaded = replay ? loadReplay(d.source, replay) : { runner: createBlock(d.source), tick: 0 }
    setRecord({ ...loaded, drawing: d, draft: loaded.runner.trace[0].values.slice() })
    fail('')
  }
  useEffect(close, [d])
  useEffect(() => {
    if (incoming) {
      try {
        open(incoming)
      } catch (e) {
        open()
        fail(err(e))
      }
    }
  }, [incoming?.text, incoming?.tick])
  useEffect(() => {
    if (!visible) pause()
  }, [visible])

  const live = record?.drawing === d ? record : undefined
  const runner = live?.runner
  const tick = live?.tick ?? 0
  const frame = runner?.trace[tick]
  const recording = activity === 'record'
  const playing = activity === 'play'
  const view = useMemo(() => {
    if (!runner) return
    try {
      return { reads: replayReads(d, runner, tick) }
    } catch (e) {
      return { message: err(e) }
    }
  }, [runner, d, tick])
  const history = runner && tick !== runner.frame.tick
  const locked = !!(
    history ||
    runner?.length ||
    runner?.complete ||
    runner?.error ||
    view?.message ||
    playing
  )
  const invalid = runner?.inputs.find((v) => {
    const value = live!.draft[v.index]
    return (
      v.type !== 'BOOL' &&
      (!/^[+-]?\d+$/.test(String(value)) ||
        !validDint(Number(value)) ||
        (v.type === 'TIME' && Number(value) < 0))
    )
  })
  const blocked = locked || !!invalid
  function step() {
    if (!runner || !live || blocked) return pause()
    try {
      const values = Object.fromEntries(
        runner.inputs.map((v) => [
          v.name,
          v.type === 'BOOL' ? !!live.draft[v.index] : Number(live.draft[v.index]),
        ]),
      )
      const next = runner.advance(values)
      setRecord({ ...live, tick: next.tick })
      if (runner.complete) pause()
      fail('')
    } catch (e) {
      pause()
      fail(err(e))
    }
  }
  usePlayback(recording && visible, blockPeriodMs, step)
  function seek(next: number) {
    if (live) setRecord({ ...live, tick: next })
  }
  function input(v: Variable, value: string | boolean) {
    if (!live || locked) return
    const draft = live.draft.slice()
    draft[v.index] = value
    setRecord({ ...live, draft })
  }
  return {
    live,
    frame,
    reads: view?.reads,
    close,
    open,
    seek,
    input,
    step,
    pause,
    playing,
    recording,
    setActivity,
    locked,
    blocked,
    fail,
    invalid,
    error:
      error ||
      view?.message ||
      frame?.mismatch ||
      (invalid
        ? invalid.name + ' 需要' + (invalid.type === 'TIME' ? '非负 TIME 毫秒值' : ' DINT 整数')
        : ''),
  }
}

export function MonitorPanel({
  monitor,
  label,
  locate,
}: {
  monitor: ReturnType<typeof useMonitor>
  label: (name: string) => string
  locate: (start: number) => void
}) {
  const {
    live,
    frame,
    reads,
    recording,
    playing,
    pause,
    setActivity,
    locked,
    blocked,
    error,
    fail,
    invalid,
    seek,
    step,
    open,
    input,
  } = monitor
  if (!live || !frame) return null
  const { drawing: d, runner, tick, first, draft } = live
  const sampled = (v: Variable) => (locked ? frame.values[v.index] : draft[v.index])
  return (
    <div className="logic-test" role="region" aria-label="图形离线监测">
      <div className="scan-tools">
        <b>{tick === 0 ? '初始状态' : '第 ' + tick + ' 拍'}</b>
        <small>
          {runner.length ? '本地重算' : '本地单块'} · {blockPeriodMs} ms
        </small>
        {!runner.length && (
          <>
            <button
              className="primary"
              disabled={!recording && blocked}
              onClick={() => (recording ? pause() : setActivity('record'))}
            >
              {recording ? <Pause /> : <Play />}
              {recording ? '暂停监测' : '连续监测'}
            </button>
            <button disabled={recording || blocked} onClick={step}>
              <StepForward />
              单步
            </button>
          </>
        )}
        <button title="复位监测" aria-label="复位监测" onClick={() => open()}>
          <RotateCcw />
        </button>
        <div className="grow" />
        <ImportTrace
          key={d.source}
          label="导入轨迹"
          load={(text) => open({ text })}
          stop={pause}
          error={fail}
        />
        <button
          title="导出单块测试记录"
          aria-label="导出轨迹"
          disabled={!runner.frame.tick}
          onClick={() => {
            pause()
            saveFile(runner.name + '.fb.json', JSON.stringify(runner.exportTrace()))
          }}
        >
          <Download />
        </button>
      </div>
      <Timeline
        first={0}
        last={runner.frame.tick}
        tick={tick}
        seek={seek}
        playing={playing}
        play={(on) => setActivity(on ? 'play' : 'paused')}
        periodMs={blockPeriodMs}
        disabled={recording}
      />
      {!!runner.inputs.length && (
        <div className="logic-inputs">
          <small>{locked ? '输入' : '下拍输入'}</small>
          {runner.inputs.map((v) =>
            v.type === 'BOOL' ? (
              <button
                key={v.name}
                title={v.name}
                disabled={locked}
                aria-pressed={!!sampled(v)}
                onClick={() => input(v, !sampled(v))}
              >
                {label(v.name)}　{Number(sampled(v))}
              </button>
            ) : (
              <label key={v.name}>
                {label(v.name)}
                <input
                  aria-invalid={invalid === v}
                  value={String(sampled(v))}
                  disabled={locked}
                  inputMode="numeric"
                  onFocus={pause}
                  onChange={(e) => input(v, e.target.value)}
                />
                {v.type === 'TIME' && ' ms'}
              </label>
            ),
          )}
        </div>
      )}
      <div className="scan-summary">
        {d.networks.length > 0 && (
          <select
            value=""
            aria-label="定位网络"
            onChange={(event) => {
              pause()
              locate(+event.target.value)
            }}
          >
            <option value="" disabled>
              定位网络
            </option>
            {d.networks.map(({ row }, i) => {
              const term = row.kind === 'write' ? row.value : row.input
              const name = row.kind === 'write' ? row.dest.name : row.name
              return (
                <option key={row.start} value={row.start}>
                  {i + 1}　{label(name)} · {reads?.has(term) ? '已执行' : '未执行'}
                </option>
              )
            })}
          </select>
        )}
        <small>绿色表示本拍为真，灰色为未执行。变量表显示拍末值。</small>
        {runner.length > 0 && (
          <small>
            {runner.checks
              ? '已核对 ' + runner.checks + ' 项 · ' + runner.failures + ' 拍偏差'
              : '仅激励，无断言'}
          </small>
        )}
        {first !== undefined && (
          <button
            className="link"
            onClick={() => {
              pause()
              seek(first)
            }}
          >
            首次偏差 · 第 {first} 拍
          </button>
        )}
        {!runner.length && runner.complete && <small>记录已满，请导出后复位</small>}
      </div>
      {error && (
        <div className="bad" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

type GraphRecord = ReturnType<typeof loadGraphReplay>
export function GraphReplay({
  graph,
  children,
}: {
  graph: TiaSequence
  children: (observed: Set<string>) => ReactNode
}) {
  const [record, setRecord] = useState<GraphRecord>()
  const [tick, seek] = useState(1)
  const [playing, play] = useState(false)
  const [error, fail] = useState('')
  const frame = record?.frames[tick - 1]
  const observed = new Set([...(frame?.steps ?? []), ...(frame?.transitions ?? [])])
  function close() {
    play(false)
    setRecord(undefined)
    seek(1)
    fail('')
  }
  return (
    <>
      <div className="graph-replay">
        <div className="scan-tools">
          <ImportTrace
            label="导入步序轨迹"
            load={(text) => {
              const loaded = loadGraphReplay(graph, text)
              play(false)
              setRecord(loaded)
              seek(1)
              fail('')
            }}
            stop={() => play(false)}
            error={fail}
          />
          <button onClick={() => saveFile(graph.name + '.graph-record.json', graphTemplate(graph))}>
            <Download />
            轨迹模板
          </button>
          {record && <button onClick={close}>退出回放</button>}
        </div>
        {error && (
          <div className="bad" role="alert">
            {error}
          </div>
        )}
        {record && frame && (
          <>
            <small>
              {record.kind === 'synthetic' ? '合成记录' : '外部记录 · 来源待核实'}　{record.origin}　
              {record.periodMs} ms
            </small>
            <Timeline
              tick={tick}
              first={1}
              last={record.frames.length}
              seek={seek}
              play={play}
              playing={playing}
              periodMs={record.periodMs}
            />
            <div className="scan-summary">
              <b>第 {tick} 拍</b>
              <span>活动步　{frame.steps.join('、') || '无'}</span>
              <span>转移　{frame.transitions ? frame.transitions.join('、') || '无' : '未采集'}</span>
            </div>
          </>
        )}
      </div>
      {children(observed)}
    </>
  )
}
