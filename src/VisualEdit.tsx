import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import {
  DiagramEdit,
  slice,
  staticTarget,
  terminal,
  type Chart,
  type Contact,
  type Drawing,
  type Step,
} from '../shared/diagram.ts'
import type { Term, Variable, Write } from '../shared/st.ts'
import { err } from './lib.ts'

export type Request =
  | { kind: 'network' | 'start' | 'variable' }
  | { kind: 'field'; v: Variable }
  | { kind: 'coil'; row: Write; standalone: boolean }
  | { kind: 'term'; term: Term; sibling?: Term; parent?: Term; shared?: boolean; inverted?: boolean }
  | { kind: 'step'; step: Step; chart: Chart; name: string }
  | { kind: 'add'; chart: Chart }
  | { kind: 'link'; chart: Chart; step: Step; edge?: Write }

const titles = {
  network: '新建网络',
  coil: '输出线圈',
  term: '触点与条件',
  start: '建立顺序图',
  variable: '添加变量',
  field: '变量属性',
  step: '工步属性',
  add: '添加工步',
  link: '转移设置',
}
const blankContact = (): Contact => ({ name: '', closed: false })

function Signal({
  value,
  set,
  label = '触点变量',
  output = false,
  optional = false,
}: {
  value: string
  set: (v: string) => void
  label?: string
  output?: boolean
  optional?: boolean
}) {
  return (
    <label>
      {label}
      <input
        aria-label={label}
        required={!optional}
        autoComplete="off"
        list={output ? 'diagram-outputs' : 'diagram-bits'}
        value={value}
        onChange={(e) => set(e.target.value.trim())}
        placeholder={output ? '例如 Motor' : '例如 Start'}
      />
    </label>
  )
}
function Bit({ contact, set }: { contact: Contact; set: (c: Contact) => void }) {
  return (
    <>
      <Signal value={contact.name} set={(name) => set({ ...contact, name })} />
      <label>
        触点类型
        <select
          aria-label="触点类型"
          value={Number(contact.closed)}
          onChange={(e) => set({ ...contact, closed: e.target.value === '1' })}
        >
          <option value="0">常开　─┤ ├─</option>
          <option value="1">常闭　─┤/├─</option>
        </select>
      </label>
    </>
  )
}

export function VisualEdit({
  drawing: d,
  request: r,
  close,
  save,
}: {
  drawing: Drawing
  request: Request
  close: () => void
  save: (source: string) => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const [caption, setCaption] = useState(
    r.kind === 'field' ? (d.captions.get(r.v.name)?.title ?? '') : '',
  )
  const [initial, setInitial] = useState(r.kind === 'field' ? String(d.program.initial[r.v.index]) : '')
  const term = r.kind === 'term' ? r.term : undefined
  const negated = term?.op === 'NOT'
  const bit = negated ? term.right : term
  const compare =
    term &&
    ['=', '<>', '>', '>=', '<', '<='].includes(term.op ?? '') &&
    term.left?.name &&
    term.left.type === 'DINT' &&
    /^-?\d+$/.test(slice(d.source, term.right!))
  const chart = 'chart' in r ? r.chart : undefined
  const options =
    chart?.steps.flatMap((step) =>
      terminal(step)
        ? [{ step, edge: undefined as Write | undefined }]
        : step.transitions.map((t) => ({ step, edge: t.row })),
    ) ?? []
  const [index, select] = useState(Math.max(0, options.length - 1))
  const origin = options[index]
  const [error, fail] = useState(''),
    [paths, update] = useState<Contact[][]>([[blankContact()]]),
    [coil, setCoil] = useState(r.kind === 'coil' ? r.row.dest.name : ''),
    [contact, setContact] = useState<Contact>({ name: bit?.name ?? '', closed: negated }),
    [mode, setMode] = useState(compare ? 'compare' : bit?.name ? 'replace' : 'series'),
    [target, setTarget] = useState(
      r.kind === 'link' && r.edge ? staticTarget(d.source, r.edge) : chart?.steps[0].choice.label,
    ),
    [title, setTitle] = useState(r.kind === 'step' ? r.name : r.kind === 'start' ? '初始步' : ''),
    [scope, setScope] = useState<Variable['scope']>('VAR_INPUT'),
    [type, setType] = useState<Variable['type']>('BOOL'),
    [limit, setLimit] = useState(compare ? slice(d.source, term.right!) : '0'),
    [op, setOp] = useState(term?.op ?? '=')
  useEffect(() => {
    modal.current?.showModal()
  }, [])
  function apply(remove = false) {
    try {
      const e = new DiagramEdit(d)
      switch (r.kind) {
        case 'network':
          e.addNetwork(paths, coil)
          break
        case 'coil':
          if (remove && r.standalone) e.replace(r.row, '')
          else if (coil.toUpperCase() !== r.row.dest.name.toUpperCase())
            e.replace(r.row.operand, e.newCoil(coil))
          break
        case 'field':
          e.updateField(r.v, caption.trim(), initial)
          break
        case 'variable':
          e.declare(
            title,
            scope,
            type,
            type === 'BOOL' ? '' : type === 'TIME' ? 'T#' + limit + 'ms' : limit,
          )
          break
        case 'term': {
          if (remove && r.sibling && r.parent) e.replace(r.parent, slice(d.source, r.sibling))
          else if (mode === 'compare') {
            if (!/^-?\d+$/.test(limit)) throw Error('请输入整数比较值')
            e.replace(r.term, '(' + slice(d.source, r.term.left!) + ' ' + op + ' ' + limit + ')')
          } else {
            const ref = e.contact(contact)
            const before = slice(d.source, r.term)
            const base =
              mode === 'series' && ['OR', 'XOR'].includes(r.term.op ?? '') ? '(' + before + ')' : before
            const value =
              mode === 'replace' ? ref : '(' + base + (mode === 'series' ? ' AND ' : ' OR ') + ref + ')'
            e.replace(r.term, value)
          }
          break
        }
        case 'start':
          e.startGraph(title)
          break
        case 'step':
          if (title !== r.name) e.rename(r.step.choice, title)
          if (coil) e.action(r.chart, r.step.choice.label, coil)
          break
        case 'add':
          e.addStep(r.chart, origin.step, origin.edge, title, contact, coil)
          break
        case 'link':
          if (target === undefined || !r.chart.steps.some((v) => v.choice.label === target))
            throw Error('请选择已有工步')
          if (r.edge) e.replace(r.edge.value, String(target))
          else e.connect(r.chart, r.step, target, e.contact(contact))
          break
      }
      save(e.finish())
      close()
    } catch (error) {
      fail(err(error))
    }
  }
  const bits = d.program.variables.filter((v) => v.type === 'BOOL')
  const newBit =
    ['add', 'network', 'coil', 'step'].includes(r.kind) ||
    (r.kind === 'link' && !r.edge) ||
    (r.kind === 'term' && mode !== 'compare')
  return (
    <dialog
      className="logic-dialog"
      ref={modal}
      aria-label={titles[r.kind]}
      onCancel={close}
      onClick={(ev) => {
        if (ev.target === modal.current) close()
      }}
    >
      <form
        onSubmit={(ev) => {
          ev.preventDefault()
          apply()
        }}
      >
        <div className="modal-top">
          <h3>{titles[r.kind]}</h3>
          <button type="button" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        <div className="logic-form">
          <datalist id="diagram-bits">
            {bits.map((v) => (
              <option key={v.name} value={v.name} />
            ))}
          </datalist>
          <datalist id="diagram-outputs">
            {bits
              .filter((v) => v.scope !== 'VAR_INPUT' && !v.name.includes('.'))
              .map((v) => (
                <option key={v.name} value={v.name} />
              ))}
          </datalist>
          {r.kind === 'network' && (
            <>
              {paths.map((path, i) => (
                <div className="logic-path" key={i}>
                  <strong>支路 {i + 1}</strong>
                  {path.map((c, j) => (
                    <div className="logic-line" key={j}>
                      <Bit
                        contact={c}
                        set={(next) =>
                          update(
                            paths.map((p, k) => (k === i ? p.map((v, l) => (l === j ? next : v)) : p)),
                          )
                        }
                      />
                      <button
                        type="button"
                        title="移除触点"
                        disabled={paths.length === 1 && path.length === 1}
                        onClick={() =>
                          update(
                            paths
                              .map((p, k) => (k === i ? p.filter((_, l) => l !== j) : p))
                              .filter((p) => p.length),
                          )
                        }
                      >
                        <Trash2 />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="link"
                    onClick={() => update(paths.map((p, k) => (i === k ? [...p, blankContact()] : p)))}
                  >
                    <Plus />
                    串联触点
                  </button>
                </div>
              ))}
              <button type="button" onClick={() => update([...paths, [blankContact()]])}>
                <Plus />
                并联支路
              </button>
            </>
          )}
          {r.kind === 'term' && (
            <>
              {r.shared && (
                <span className="warning">
                  {r.inverted ? '此路径要求原条件不成立。' : ''}
                  修改分支的原始条件会同时影响该分支、后续分支及其中的动作。
                </span>
              )}
              <label>
                修改方式
                <select
                  value={mode}
                  onChange={(e) => {
                    setMode(e.target.value)
                    setContact(
                      e.target.value === 'replace'
                        ? { name: bit?.name ?? '', closed: negated }
                        : blankContact(),
                    )
                  }}
                >
                  {compare && <option value="compare">调整比较条件</option>}
                  <option value="replace">替换为触点</option>
                  <option value="series">串联触点 · 同时满足</option>
                  <option value="parallel">并联触点 · 任一满足</option>
                </select>
              </label>
              {mode === 'compare' && (
                <div className="logic-line">
                  <label>
                    {term?.left?.name}
                    <select aria-label="比较符" value={op} onChange={(e) => setOp(e.target.value)}>
                      {['=', '<>', '>', '>=', '<', '<='].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    比较值
                    <input
                      required
                      value={limit}
                      type="number"
                      onChange={(e) => setLimit(e.target.value)}
                    />
                  </label>
                </div>
              )}
            </>
          )}
          {r.kind === 'field' && (
            <>
              <b>
                {r.v.name} · {r.v.type}
              </b>
              <label>
                图形说明
                <input
                  maxLength={40}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="例如 托盘到位"
                />
              </label>
              {d.program.layout.fields.get(r.v.name)?.initial && (
                <label>
                  初值{r.v.type === 'TIME' ? ' (ms)' : ''}
                  {r.v.type === 'BOOL' ? (
                    <select value={initial} onChange={(e) => setInitial(e.target.value)}>
                      <option value="true">1 · TRUE</option>
                      <option value="false">0 · FALSE</option>
                    </select>
                  ) : (
                    <input
                      type="number"
                      required
                      value={initial}
                      onChange={(e) => setInitial(e.target.value)}
                    />
                  )}
                </label>
              )}
              <small>说明保存在程序注释中。已有变量名和接线保持不变。</small>
            </>
          )}
          {r.kind === 'add' && (
            <label>
              插入位置
              <select value={index} onChange={(e) => select(+e.target.value)}>
                {options.map(({ step, edge }, i) => (
                  <option key={i} value={i}>
                    S{step.choice.label} → 新步{edge ? ' → S' + slice(d.source, edge.value) : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {['step', 'start', 'add', 'variable'].includes(r.kind) && (
            <label>
              {r.kind === 'variable' ? '变量名' : '步名称'}
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={r.kind === 'variable' ? 'Start' : '例如 等待托盘到位'}
              />
            </label>
          )}
          {r.kind === 'variable' && (
            <div className="logic-line">
              <label>
                方向
                <select value={scope} onChange={(e) => setScope(e.target.value as Variable['scope'])}>
                  <option value="VAR_INPUT">输入</option>
                  <option value="VAR_OUTPUT">输出</option>
                  <option value="VAR">内部</option>
                </select>
              </label>
              <label>
                数据类型
                <select value={type} onChange={(e) => setType(e.target.value as Variable['type'])}>
                  <option>BOOL</option>
                  <option>DINT</option>
                  <option>TIME</option>
                </select>
              </label>
              {type !== 'BOOL' && (
                <label>
                  初值{type === 'TIME' ? ' (ms)' : ''}
                  <input
                    required
                    type="number"
                    value={limit}
                    onChange={(e) => setLimit(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {r.kind === 'add' && <strong>{origin.edge ? '新步的离开条件' : '进入新步的条件'}</strong>}
          {(r.kind === 'add' ||
            (r.kind === 'link' && !r.edge) ||
            (r.kind === 'term' && mode !== 'compare')) && (
            <div className="logic-line">
              <Bit contact={contact} set={setContact} />
            </div>
          )}
          {r.kind === 'link' && (
            <label>
              目标步
              <select value={target ?? ''} required onChange={(e) => setTarget(+e.target.value)}>
                <option value="" disabled>
                  选择目标步
                </option>
                {r.chart.steps.map((s) => (
                  <option key={s.choice.label} value={s.choice.label}>
                    S{s.choice.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(r.kind === 'network' || r.kind === 'coil') && (
            <Signal output label="线圈变量" value={coil} set={setCoil} />
          )}
          {(r.kind === 'step' || r.kind === 'add') && (
            <Signal
              output
              optional
              label="新增动作输出（可选，仅该步有效）"
              value={coil}
              set={setCoil}
            />
          )}
          {newBit && (
            <small>可直接选择已有变量。新名称自动声明为 BOOL，触点对应输入，线圈和动作对应输出。</small>
          )}
          {error && (
            <span className="bad" role="alert">
              {error}
            </span>
          )}
        </div>
        <footer>
          {((r.kind === 'coil' && r.standalone) || (r.kind === 'term' && r.sibling)) && (
            <button type="button" className="bad" onClick={() => apply(true)}>
              <Trash2 />
              {r.kind === 'coil' ? '删除网络' : '移除触点'}
            </button>
          )}
          <div className="grow" />
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary">应用修改</button>
        </footer>
      </form>
    </dialog>
  )
}
