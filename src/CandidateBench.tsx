import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, GitCompare, FilePlus2 } from 'lucide-react'
import type { PlantPlan, PlantScenario } from '../shared/plant.ts'
import {
  blockReplay,
  type CheckResult,
  type Interlock,
  regression,
  type ReplayTarget,
  validateAdvice,
} from '../shared/verification.ts'
import type { Program } from '../shared/st.ts'
import { err, saveFile } from './lib.ts'

type Props = {
  source: string
  program: Program
  candidate: string
  setCandidate: (v: string) => void
  plan: PlantPlan
  scenarios: PlantScenario[]
  rule?: Interlock
  onCopy: (source: string) => void
  onReplay: (target: ReplayTarget) => void
  active: boolean
}
export function CandidateBench({
  source,
  candidate,
  setCandidate,
  program,
  plan,
  rule,
  scenarios,
  onCopy,
  onReplay,
  active,
}: Props) {
  const [list, setList] = useState<CheckResult[]>([])
  const [selected, select] = useState<CheckResult>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const control = useRef<AbortController | undefined>(undefined)
  const limit = program.variables.find(
    (v) => v.scope === 'VAR' && v.name.toLowerCase() === 'timeoutms' && v.type === 'DINT',
  )
  const span = limit && program.layout.fields.get(limit.name)?.initial
  const [ms, setMs] = useState(
    limit ? String(Math.max(1, Number(program.initial[limit.index]) - 20)) : '',
  )
  const [confirmed, confirm] = useState(false)
  const diff = useMemo(() => {
    const a = source.split('\n'),
      b = candidate.split('\n')
    return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i)
      .filter((i) => a[i] !== b[i])
      .map((i) => [i + 1, a[i], b[i]])
  }, [candidate, source])
  useEffect(() => {
    setList([])
    select(undefined)
    setBusy('')
    setError('')
    confirm(false)
    return () => {
      control.current?.abort()
      control.current = undefined
    }
  }, [source, candidate, plan, scenarios, rule])
  useEffect(() => {
    if (!active) {
      control.current?.abort()
      setBusy('')
    }
  }, [active])
  async function run(all: boolean) {
    control.current?.abort()
    const controller = new AbortController()
    control.current = controller
    setList([])
    select(undefined)
    setError('')
    confirm(false)
    try {
      validateAdvice({ mode: 'review', source, query: '', plan }, { message: '核对接口', candidate })
      const current = { name: '当前工况', fault: plan.fault }
      const cases = all
        ? [current, ...scenarios.filter((s) => JSON.stringify(s.fault) !== JSON.stringify(plan.fault))]
        : [current]
      const result: CheckResult[] = []
      for (const [i, s] of cases.entries()) {
        setBusy(i + 1 + ' / ' + cases.length)
        await new Promise((r) => setTimeout(r, 0))
        if (controller.signal.aborted) return
        result.push(regression(source, candidate, plan, s, rule).result)
      }
      setList(result)
      select(result.find((row) => row.after || row.fixed.count > 0) ?? result[0])
    } catch (e) {
      setError(err(e))
    } finally {
      if (control.current === controller) setBusy('')
    }
  }
  const trial = useMemo(() => {
    if (!selected || !list.includes(selected)) return
    try {
      return regression(source, candidate, plan, selected.scenario, rule).trial
    } catch {
      return
    }
  }, [selected, list, candidate, plan, source, rule])
  const first = trial?.replayDiff.first
  const unchanged = candidate.trim() === source.trim()
  const violations = list.filter((v) => v.after).length
  const triggered = list.filter((v) => v.exercised && v.exercisedAfter).length
  return (
    <section>
      <div className="ev-heading">
        <div>
          <h2>候选修改与回归</h2>
          <p>固定输入重放检查全部输出。独立闭环让两版分别推动设备，同时检查物理状态与进度。</p>
        </div>
        <div className="ev-actions">
          <button disabled={!!busy} onClick={() => setCandidate(source)}>
            还原候选
          </button>
          {busy ? (
            <button onClick={() => control.current?.abort()}>取消回归 · {busy}</button>
          ) : (
            <>
              <button onClick={() => run(false)} disabled={!candidate.trim()}>
                对照当前工况
              </button>
              <button className="primary" disabled={!candidate.trim()} onClick={() => run(true)}>
                <GitCompare />
                批量回归
              </button>
            </>
          )}
        </div>
      </div>
      <div className="ev-panel">
        <div className="ev-row">
          <h3>候选副本</h3>
          <small>{unchanged ? '与当前程序一致，可自检测试路径' : diff.length + ' 行不同'}</small>
          <div className="grow" />
          {span && span.end > span.start && (
            <>
              <label>
                超时 ms{' '}
                <input
                  aria-label="候选超时"
                  type="number"
                  min="1"
                  max="2147483647"
                  value={ms}
                  onChange={(e) => setMs(e.target.value)}
                />
              </label>
              <button
                disabled={!Number.isInteger(+ms) || +ms < 1 || +ms > 2147483647}
                onClick={() =>
                  setCandidate(source.slice(0, span.start) + String(+ms) + source.slice(span.end))
                }
              >
                从原版生成超时候选
              </button>
            </>
          )}
        </div>
        {diff.length > 0 && (
          <div className="ev-changes">
            {diff.slice(0, 4).map(([n, a, b]) => (
              <div key={n}>
                <code>行 {n}</code>
                <del>{a}</del>
                <ins>{b}</ins>
              </div>
            ))}
            {diff.length > 4 && <small>其余 {diff.length - 4} 行请展开核对</small>}
          </div>
        )}
        <details>
          <summary>对照与编辑源码</summary>
          <div className="ev-codes">
            <label>
              原版 · 只读
              <textarea readOnly value={source} spellCheck={false} />
            </label>
            <label>
              候选源码
              <textarea
                maxLength={48000}
                spellCheck={false}
                value={candidate}
                onChange={(e) => setCandidate(e.target.value)}
              />
            </label>
          </div>
        </details>
        <div className="ev-row">
          <small>
            {rule
              ? rule.output + ' 置位需要 ' + rule.requires
              : '未配置独立联锁，差异计数不能判定正确性'}{' '}
            · {plan.scans} 拍 / 场景 · 原版不变
          </small>
        </div>
      </div>
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}
      {list.length > 0 && (
        <>
          <div className="ev-panel">
            <div className="ev-row">
              <h3>逐拍对照</h3>
              <span>
                {list.length} 项 · {triggered} 项两版均触达 · {list.filter((v) => v.fixed.count).length}{' '}
                项输出有差异
              </span>
              {rule && <span className={violations ? 'bad' : ''}>候选联锁违规 {violations} 项</span>}
              <div className="grow" />
              <small>报告含原版与候选源码，请妥善保管</small>
              <button
                onClick={() =>
                  saveFile('plant-review.json', {
                    format: 'openplc.plant-review.v1',
                    periodMs: 20,
                    source,
                    candidate,
                    plan,
                    rule,
                    results: list,
                  })
                }
              >
                <Download />
                导出对照报告
              </button>
            </div>
            {selected && trial && (
              <div className="ev-insight">
                <div>
                  <strong>{selected.scenario.name}</strong>　
                  {first
                    ? '固定输入第 ' +
                      first.tick +
                      ' 拍首次不同。' +
                      first.signals
                        .slice(0, 10)
                        .map(
                          (k) =>
                            k +
                            ' ' +
                            String(trial.reference[first.tick].values[k]) +
                            ' → ' +
                            String(trial.replay[first.tick].values[k]),
                        )
                        .join('，')
                    : '所测输入的输出一致。'}
                  {selected.independent.first && (
                    <div>
                      独立闭环第 {selected.independent.first.tick} 拍首次不同 ·{' '}
                      {selected.independent.first.signals.join('、')}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => {
                    try {
                      onReplay(blockReplay(source, trial.reference, first?.tick ?? 0, trial.replay))
                    } catch (e) {
                      setError(err(e))
                    }
                  }}
                >
                  原图对照候选
                </button>
              </div>
            )}
            <div className="ev-scroll ev-results">
              <table>
                <thead>
                  <tr>
                    <th>场景</th>
                    <th>全部输出差异拍</th>
                    <th>闭环差异拍</th>
                    <th>原 / 候选报警拍</th>
                    <th>原 / 候选违规拍</th>
                    <th>触达</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r, i) => (
                    <tr key={i} className={r === selected ? 'ev-current' : ''}>
                      <td>
                        <button className="link" onClick={() => select(r)}>
                          {r.scenario.name}
                        </button>
                      </td>
                      <td>{r.fixed.count}</td>
                      <td>{r.independent.count}</td>
                      <td>
                        {r.beforeAlarm ?? '—'} / {r.afterAlarm ?? '—'}
                      </td>
                      <td className={r.after ? 'bad' : ''}>
                        {rule
                          ? (r.before?.tick ?? (r.beforeTriggered ? '—' : '未触发')) +
                            ' / ' +
                            (r.after?.tick ?? (r.afterTriggered ? '—' : '未触发'))
                          : '未设置'}
                      </td>
                      <td>
                        {!r.scenario.fault
                          ? '基线'
                          : r.exercised && r.exercisedAfter
                            ? '已触达'
                            : '需核对'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              横线表示未观察到事件。故障触达指动作实际采用了变化后的延时或反馈与物理状态分离。回到原图时，实际值为原版重放，期望值取自同输入的候选输出。试验拍次从
              0 起，单块回放从 1 起。
            </p>
          </div>
          {!unchanged && (
            <div className="ev-panel ev-row">
              <label>
                <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />{' '}
                已查看差异，仅创建独立草稿继续复核
              </label>
              <div className="grow" />
              <button disabled={!confirmed || violations > 0} onClick={() => onCopy(candidate)}>
                <FilePlus2 />
                另存为候选工位
              </button>
              {violations > 0 && <span className="bad">存在联锁违规，先修改候选并重跑</span>}
            </div>
          )}
        </>
      )}
    </section>
  )
}
