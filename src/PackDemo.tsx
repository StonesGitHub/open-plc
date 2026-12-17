import { strFromU8, unzipSync } from 'fflate'
import { CircleCheck, RefreshCw, RotateCcw, Wrench, ScanSearch } from 'lucide-react'
import { createSimulation } from '../shared/engine.ts'
import { caseManifest } from '../shared/du-case.ts'
import { validateStation, type Station, type Project } from '../shared/workspace.ts'
import type { Frame } from '../shared/contract.ts'
import { api } from './lib.ts'
import './pack-demo.css'

export const packLink = '/?demo=pack'
export const duLink = '/?demo=du'
const choice = new URLSearchParams(location.search).get('demo')
export const photoDemo = choice === 'tesla-du' || choice === 'ev'
const isDu = choice === 'du' || photoDemo
export const demoCode = photoDemo ? 'DU-SH' : isDu ? 'DU-01' : 'EV-PACK-01'
export const demoFile = '/demo/' + demoCode + '.zip'
export const demoRequested = isDu || choice === 'pack'
const configFile = isDu ? 'OP40.json' : 'ST-20.json'
export type DemoStage = 'loss' | 'retest' | 'manual'

export async function loadDemo(): Promise<Station> {
  const response = await fetch(demoFile)
  if (!response.ok) throw Error('示例工程未找到')
  const blob = await response.blob()
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()), {
    filter: (e) =>
      (e.name === configFile || (photoDemo && e.name === 'case.json')) && e.originalSize <= 64000,
  })
  if (
    photoDemo &&
    (!files['case.json'] ||
      JSON.stringify(JSON.parse(strFromU8(files['case.json']))) !== JSON.stringify(caseManifest))
  ) {
    throw Error('影像工程与当前版本的轮廓、素材或扫描参数不一致，请重新生成 DU-SH.zip')
  }
  const manifest = files[configFile]
  if (!manifest) throw Error('示例工程没有工位配置')
  const station = JSON.parse(strFromU8(manifest)) as Station
  validateStation(station)
  const form = new FormData()
  form.append('file', blob, demoCode + '.zip')
  const project = await api<Project>('import', form)
  const source = project.sources.find(
    (v) => v.path === (isDu ? 'PLC/FB_DUSeal.scl' : 'PLC/FB_PackCell.scl'),
  )
  if (
    !source ||
    !!station.settings.du !== isDu ||
    source.text !== station.source ||
    project.vendor !== station.vendor ||
    project.buildable
  )
    throw Error('示例工位和源文件不匹配')
  // The local interpreter must actually accept the source before showing mock success.
  createSimulation(source.text, station.settings)
  return { ...station, source: source.text, path: source.path, project }
}

export function DemoGuide({
  stage,
  frame,
  history,
  trace,
  replay,
  seek,
  compiled,
  playing,
}: {
  stage: DemoStage
  frame: Frame
  history: boolean
  trace: Frame[]
  compiled: boolean
  playing: boolean
  replay: (repair: boolean) => void
  seek: (tick: number) => void
}) {
  const retry = stage === 'retest'
  const manual = stage === 'manual'
  const failed = !manual && !retry && frame.io.Alarm && frame.cycles === 1
  const passed = retry && frame.cycles === 1 && frame.io.ExitClear && !frame.io.Alarm && !playing
  const request = failed ? trace.find((f) => f.cycles === frame.cycles && f.io.RobotReq) : undefined
  const phase = manual
    ? '自由调试'
    : passed
      ? '复测通过'
      : retry
        ? '恢复复测'
        : failed
          ? '第 2 件超时'
          : frame.cycles
            ? '第 2 件'
            : '第 1 件'
  const message = manual
    ? '已切换为手动操作'
    : passed
      ? '机器人已应答，扫码通过，托盘已放行'
      : failed
        ? 'RobotDone 缺失，等待 3.00 s 后报警'
        : retry
          ? '恢复完成信号，验证整套动作'
          : frame.cycles
            ? '首件已放行，本件模拟丢失 RobotDone'
            : '正常上料、夹紧、装配、扫码和放行'
  return (
    <section
      className={'demo-guide ' + (failed ? 'loss' : passed ? 'passed' : '')}
      aria-label="调试演示"
    >
      {compiled && (
        <span className="demo-build" title="仅本地解析 SCL，未调用博途编译器">
          <CircleCheck size={15} />
          模拟编译通过
        </span>
      )}
      <div className="demo-copy">
        <b>
          {history ? '回看 · ' : ''}
          {phase}
        </b>
        <span>{message}</span>
      </div>
      {request && !history && (
        <button onClick={() => seek(request.tick)}>
          <ScanSearch />
          定位请求
        </button>
      )}
      {failed && !history ? (
        <button className="primary" onClick={() => replay(true)}>
          <Wrench />
          恢复信号并复测
        </button>
      ) : (
        compiled &&
        !manual &&
        !history && (
          <button onClick={() => replay(false)}>{passed ? <RefreshCw /> : <RotateCcw />}重新演示</button>
        )
      )}
    </section>
  )
}
