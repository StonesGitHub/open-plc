import { useEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import {
  type Advice,
  type AdviserMode,
  type AdviserInput,
  type Finding,
} from '../shared/verification.ts'
import type { PlantPlan } from '../shared/plant.ts'
import { api, err } from './lib.ts'
const choices = { mapping: '建议设备映射', scenarios: '生成故障场景', review: '分析根因与候选' }
export function Advisor({
  source,
  plan,
  model,
  finding,
  accept,
}: {
  source: string
  plan: PlantPlan
  model: boolean
  finding?: Finding
  accept: (a: Advice) => void
}) {
  const [mode, setMode] = useState<AdviserMode>('mapping')
  const [query, setQuery] = useState('')
  const [output, setOutput] = useState<Advice>()
  const [error, setError] = useState('')
  const [loading, busy] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    setOutput(undefined)
    setError('')
    busy(false)
    return () => {
      pending.current?.abort()
      pending.current = undefined
    }
  }, [mode, source, plan, finding, query])
  async function send() {
    const controller = new AbortController()
    pending.current = controller
    busy(true)
    setOutput(undefined)
    setError('')
    const request: AdviserInput = {
      mode,
      source,
      plan,
      query,
      finding: mode === 'review' ? finding : undefined,
    }
    try {
      const value = await api<Advice>('verification/advice', request, controller.signal)
      if (!controller.signal.aborted) setOutput(value)
    } catch (e) {
      if (!controller.signal.aborted) setError(err(e))
    } finally {
      if (pending.current === controller) {
        busy(false)
        pending.current = undefined
      }
    }
  }
  return (
    <details className="ev-advisor">
      <summary>
        <Sparkles /> AI 试验助手 <small>{model ? '按需请求模型' : '模型未配置 · 可使用本地规则'}</small>
      </summary>
      <p>
        {model
          ? '点击请求后，当前块源码、设备与试验参数、问题及所选诊断摘要将发送至已配置的模型。仅使用获准分享的工程。'
          : '本地支持端口识别、故障模板、逐拍诊断与超时候选。由管理员设置 PLC_MODEL_URL 和 PLC_MODEL 后可请求大模型。'}
      </p>
      <div className="ev-row">
        <select
          aria-label="模型任务"
          value={mode}
          onChange={(e) => setMode(e.target.value as AdviserMode)}
        >
          {Object.entries(choices).map(([key, label]) => (
            <option value={key} key={key}>
              {label}
            </option>
          ))}
        </select>
        <input
          className="grow"
          aria-label="工程问题"
          value={query}
          maxLength={2000}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={'补充设备约束、异常条件或具体修改要求'}
        />
        <button disabled={loading || !model || (mode === 'review' && !finding)} onClick={send}>
          {loading ? '等待模型…' : '请求模型'}
        </button>
      </div>
      {mode === 'review' && !finding && <p>请先运行一次闭环试验。</p>}
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}
      {output && (
        <div>
          <p>{output.message}</p>
          {output.devices?.map((d) => (
            <div key={d.id}>
              {d.name} · {d.command} → {d.feedback} · {d.delayMs} ms · {d.reason}
            </div>
          ))}
          {output.scenarios?.map((s, i) => (
            <div key={i}>
              {s.name} · {s.fault?.deviceId} · {s.fault?.kind}
            </div>
          ))}
          {output.devices && (
            <p className="warning">
              替换会重置故障场景，并移除由新设备接管的固定输入。对照映射后再应用。
            </p>
          )}
          {output.candidate && <pre>{output.candidate}</pre>}
          {(output.devices || output.scenarios || output.candidate) && (
            <button
              onClick={() => {
                accept(output)
                setOutput(undefined)
              }}
            >
              {output.devices ? '替换试验映射' : output.scenarios ? '加入场景列表' : '载入候选区'}
            </button>
          )}
        </div>
      )}
    </details>
  )
}
