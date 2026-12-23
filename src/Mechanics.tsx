import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpFromLine, Download, Focus, RotateCcw, TriangleAlert } from 'lucide-react'
import {
  defaultBinding,
  directions,
  mechanicalLimit,
  mechanicalState,
  readMesh,
  saveBindings,
  loadBindings,
  scales,
  type Part,
  type Binding,
  type Unit,
} from '../shared/mechanics.ts'
import type { PlantDevice, PlantFrame } from '../shared/plant.ts'
import sampleFile from '../examples/mechanics-vise.obj?raw'
import { err, saveFile } from './lib.ts'
import { mechanicsView } from './mechanics-view.ts'
import './mechanics.css'

type Model = { source: string; parts: Part[]; bindings: Binding[] }
function sample(devices: PlantDevice[]): Model {
  const parts = readMesh('mechanics-vise.obj', new TextEncoder().encode(sampleFile).buffer)
  const bindings = parts.map(() => defaultBinding())
  const d = devices.find((d) => d.kind === 'cylinder') ?? devices[0]
  bindings[3] = { ...bindings[3], travel: 116, driver: d && pin(d) }
  return { parts, bindings, source: '导轨工装 · 合成示例' }
}
function pin({ id, command, feedback }: PlantDevice) {
  return { id, command, feedback }
}
function value(n: number) {
  return Number(n.toFixed(3))
}

export function Mechanics({
  devices,
  frame,
  active,
}: {
  devices: PlantDevice[]
  frame?: PlantFrame
  active: boolean
}) {
  const [model, setModel] = useState(() => sample(devices))
  const [selected, select] = useState(3)
  const { parts, bindings } = model
  const binding = bindings[selected]
  const [notice, notify] = useState('')
  const [success, done] = useState('')
  const liveDevices = useRef(devices)
  liveDevices.current = devices
  const [loading, busy] = useState(false)
  const [failed, failure] = useState(false)
  const [append, appendNext] = useState(false)
  const [unit, selectUnit] = useState<Unit>('mm')
  const area = useRef<HTMLDivElement>(null)
  const handle = useRef<ReturnType<typeof mechanicsView>>(undefined)
  const refit = useRef(false)
  const state = useMemo(
    () => mechanicalState(parts, bindings, devices, frame),
    [parts, bindings, devices, frame],
  )
  const pose = state.poses[selected]
  const stale = state.lost.includes(selected)
  const driver = stale ? undefined : devices.find((d) => d.id === binding.driver?.id)
  useEffect(() => {
    if (!active || !area.current) return
    try {
      handle.current = mechanicsView(area.current, parts, select)
      failure(false)
    } catch {
      failure(true)
    }
    return () => {
      handle.current?.dispose()
      handle.current = undefined
    }
  }, [active, parts])
  useEffect(() => {
    if (!active || !handle.current) return
    handle.current.update(state, selected)
    if (refit.current) handle.current.fit()
    refit.current = false
  }, [state, selected, active])
  async function load(files: File[]) {
    if (!files.length) return
    done('')
    busy(true)
    notify('')
    try {
      if (files.length > 32 || files.reduce((n, f) => n + f.size, 0) > mechanicalLimit)
        throw Error('单次导入最多 32 个文件，合计不超过 8 MiB')
      const next = append ? parts.slice() : []
      const first = next.length
      for (const file of files) {
        next.push(...readMesh(file.name, await file.arrayBuffer()))
        if (next.length > 32 || next.reduce((n, p) => n + p.vertices.length / 9, 0) > 100000)
          throw Error('场景最多 32 个部件、10 万个三角面。请先简化网格。')
      }
      setModel({
        source: append ? '组合场景' : files.length === 1 ? files[0].name : files.length + ' 个机械文件',
        parts: next,
        bindings: next.map((_, i) => (i < first ? bindings[i] : defaultBinding(unit))),
      })
      select(first)
    } catch (e) {
      notify(err(e))
    } finally {
      busy(false)
    }
  }
  async function exchange(file?: File) {
    busy(true)
    done('')
    notify('')
    try {
      if (file) {
        if (file.size > 256 * 1024) throw Error('机械绑定文件过大')
        const restored = await loadBindings(devices, parts, await file.text())
        if (liveDevices.current !== devices) throw Error('设备配置已变化，请重新载入')
        setModel({ ...model, bindings: restored })
        refit.current = true
        done('已核对模型和设备，恢复 ' + restored.length + ' 个部件的绑定。')
      } else {
        saveFile('mechanical-bindings.json', await saveBindings(devices, parts, bindings))
        done('已导出绑定和运动参数。请另行保存机械模型及设备配置。')
      }
    } catch (e) {
      notify(err(e))
    } finally {
      busy(false)
    }
  }
  function edit(change: Partial<Binding>) {
    done('')
    notify('')
    if (change.unit || change.offset) refit.current = true
    setModel({ ...model, bindings: bindings.map((b, i) => (i === selected ? { ...b, ...change } : b)) })
  }
  const assigned = binding.driver
  const rotated = binding.motion === 'rotate'
  const feedback = driver && frame?.values[driver.feedback]
  const pieces = parts.reduce((n, p) => n + p.vertices.length / 9, 0)
  const names = parts.map((p, i) => String(i + 1).padStart(2, '0') + ' · ' + p.name)
  return (
    <div className="mech">
      <div className="mech-head">
        <div>
          <b>{model.source}</b>
          <small>
            · {parts.length} 部件 · {pieces.toLocaleString()} 三角面
          </small>
        </div>
        <div className="mech-tools">
          <label>
            <input
              type="checkbox"
              disabled={loading}
              checked={append}
              onChange={(e) => appendNext(e.target.checked)}
            />
            追加部件
          </label>
          <label>
            源单位
            <select
              aria-label="导入机械单位"
              value={unit}
              onChange={(e) => selectUnit(e.target.value as Unit)}
            >
              {Object.keys(scales).map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <label className="file-input">
            <ArrowUpFromLine />
            {loading ? '读取中…' : '导入机械模型'}
            <input
              type="file"
              aria-label="机械模型文件"
              hidden
              accept=".stl,.obj"
              multiple
              disabled={loading}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? [])
                e.target.value = ''
                void load(files)
              }}
            />
          </label>
          <button
            title="下载工装 OBJ"
            aria-label="下载工装 OBJ"
            onClick={() => saveFile('mechanics-vise.obj', sampleFile)}
          >
            <Download />
          </button>
        </div>
      </div>
      {notice && (
        <p role="alert" className="bad">
          {notice} 当前装配未更改。
        </p>
      )}
      <div className="mech-grid">
        <div className="mech-board">
          <div ref={area} className="mech-frame" />
          {failed && <p className="mech-error">WebGL 2 不可用，可继续核对部件位置及包围盒。</p>}
          <div className="mech-overlay">
            <div>
              <b>{names[selected]}</b>
              <small>
                {driver
                  ? driver.name + ' · ' + value(pose.amount * 100) + '%'
                  : stale
                    ? '绑定已失效'
                    : '固定部件'}
              </small>
            </div>
            <button title="适配视图" aria-label="适配视图" onClick={() => handle.current?.fit()}>
              <Focus />
            </button>
          </div>
          <div className="mech-bottom">
            <span>{frame ? '第 ' + frame.tick + ' 拍' : '基准姿态 · 等待试验'}</span>
            <span>Y 向上 · 单击选择 · 拖动旋转 · 滚轮缩放</span>
          </div>
        </div>
        <fieldset className="mech-pane" disabled={loading}>
          <label>
            机械部件
            <select value={selected} aria-label="机械部件" onChange={(e) => select(+e.target.value)}>
              {names.map((name, i) => (
                <option key={i} value={i}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            绑定设备
            <select
              value={stale ? '' : (assigned?.id ?? '')}
              aria-label="绑定设备"
              onChange={(e) => {
                const next = devices.find((d) => d.id === e.target.value)
                edit({ driver: next && pin(next) })
              }}
            >
              <option value="">{stale ? '请重新绑定' : '固定部件'}</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.feedback}
                </option>
              ))}
            </select>
          </label>
          <div className="mech-line">
            <label>
              模式
              <select
                disabled={!driver}
                aria-label="运动模式"
                value={binding.motion}
                onChange={(e) => edit({ motion: e.target.value as Binding['motion'] })}
              >
                <option value="slide">位移</option>
                <option value="rotate">旋转</option>
              </select>
            </label>
            <label>
              轴向
              <select
                disabled={!driver}
                aria-label="运动轴向"
                value={binding.axis}
                onChange={(e) => edit({ axis: e.target.value as Binding['axis'] })}
              >
                {directions.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
            <label>
              {rotated ? '角度 °' : '行程 mm'}
              <input
                type="number"
                disabled={!driver}
                aria-label="运动行程"
                step="any"
                value={binding.travel}
                onChange={(e) =>
                  edit({ travel: Math.max(-1e6, Math.min(1e6, Number(e.target.value) || 0)) })
                }
              />
            </label>
          </div>
          <div className="mech-line">
            <label>
              单位
              <select
                aria-label="部件源单位"
                value={binding.unit}
                onChange={(e) => edit({ unit: e.target.value as Unit })}
              >
                {Object.keys(scales).map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            {directions.map((axis, i) => (
              <label key={axis}>
                {axis} 偏置
                <input
                  type="number"
                  aria-label={axis + ' 偏置 mm'}
                  step="any"
                  value={binding.offset[i]}
                  onChange={(e) => {
                    const offset: Binding['offset'] = [...binding.offset]
                    offset[i] = Math.max(-1e7, Math.min(1e7, Number(e.target.value) || 0))
                    edit({ offset })
                  }}
                />
              </label>
            ))}
          </div>
          <div className="mech-report">
            <div>
              <span>
                {driver ? driver.feedback : '位姿'}
                {driver && typeof feedback === 'boolean' ? ' = ' + Number(feedback) : ''}
              </span>
              <b>
                {stale
                  ? '未绑定'
                  : driver && frame
                    ? value(pose.amount * binding.travel) + (rotated ? ' °' : ' mm')
                    : '基准位置'}
              </b>
            </div>
            <progress max={1} value={pose.amount} />
            <small>包围盒下界 mm　{pose.bounds.min.toArray().map(value).join(' / ')}</small>
            <small>包围盒上界 mm　{pose.bounds.max.toArray().map(value).join(' / ')}</small>
          </div>
          <div className="mech-tools">
            <button onClick={() => edit({ ...defaultBinding(), driver: undefined })}>复位部件</button>
            <button
              onClick={() => {
                setModel(sample(devices))
                select(3)
                appendNext(false)
                notify('')
                done('')
              }}
            >
              <RotateCcw />
              恢复工装样例
            </button>
          </div>
        </fieldset>
      </div>
      {state.lost.length > 0 && (
        <p className="warning" role="alert">
          设备映射或帧数据已变，下列部件暂回基准位置，请重新绑定。
          {state.lost.map((i) => names[i]).join('、')}
        </p>
      )}
      <div className={'mech-check ' + (state.pairs.length ? 'mech-hit' : '')}>
        <b>
          {!!state.pairs.length && <TriangleAlert size={16} />}本拍包围盒重叠 {state.pairs.length} 对
        </b>
        {state.pairs.slice(0, 6).map(([a, b]) => (
          <button key={a + '-' + b} onClick={() => select(b)}>
            {names[a]} × {names[b]}
          </button>
        ))}
        {state.pairs.length > 6 && <small>仅显示前 6 对</small>}
        <small>按当前姿态做轴对齐包围盒粗检，可能误报或漏掉拍间干涉。请在原机械系统复核。</small>
      </div>
      <div className="mech-tools mech-port">
        <button disabled={loading || state.lost.length > 0} onClick={() => void exchange()}>
          <Download />
          导出机械绑定（不含几何）
        </button>
        <label className="file-input">
          载入机械绑定
          <input
            type="file"
            accept=".json"
            hidden
            disabled={loading}
            aria-label="机械绑定文件"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void exchange(file)
            }}
          />
        </label>
        <small role="status">{success || '仅同一模型、部件顺序和设备标识可恢复绑定。'}</small>
      </div>
      <small className="mech-help">
        本机读取 OBJ 或 STL，合计 ≤ 8 MiB。默认替换当前场景，保留原坐标，偏置单位
        mm。旋转中心为所选部件包围盒中心。动作随模型进度变化，传感器故障可能使反馈与姿态不一致。
      </small>
    </div>
  )
}
