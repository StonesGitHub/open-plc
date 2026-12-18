// Translate only the supported, fully connected XML subset. Never infer a
// missing wire, execute an expression from an XML attribute or discard a block.
import { parseST } from '../shared/st.ts'
import type { Vendor } from '../shared/contract.ts'
import type { TiaSequence } from '../shared/workspace.ts'

type Xml = Record<string, unknown>
type Element = {
  kind: 'rail' | 'contact' | 'coil' | 'or'
  inputs: string[]
  name?: string
  inverted?: boolean
}
type Graphic = { vendor: Vendor; format: string; text?: string; error?: string; sequence?: TiaSequence }

function requireValue(ok: unknown, message = '图元、参数或连线不受支持'): asserts ok {
  if (!ok) throw Error(message)
}
function node(value: unknown): Xml {
  requireValue(value && typeof value === 'object' && !Array.isArray(value))
  return value as Xml
}
function list(value: unknown): Xml[] {
  return value === undefined ? [] : (Array.isArray(value) ? value : [value]).map(node)
}
function word(value: unknown) {
  requireValue(
    typeof value === 'string' && /^[A-Za-z_]\w{0,62}$/.test(value.trim()),
    '只支持简单局部符号名',
  )
  return value.trim()
}
function id(value: unknown) {
  requireValue(typeof value === 'string' && /^\d+$/.test(value))
  return value
}
function flag(value: unknown) {
  requireValue(value === undefined || ['true', 'false', '1', '0'].includes(String(value)))
  return value === 'true' || value === '1'
}
function subset(value: Xml, keys: string[]) {
  for (const key of Object.keys(value)) {
    if (key.startsWith('@_') || (key === '#text' && !String(value[key]).trim())) continue
    requireValue(keys.includes(key), '暂不支持 ' + key)
  }
}
function add(parts: Map<string, Element>, key: string, value: Element) {
  requireValue(!parts.has(key) && parts.size < 256, '图元编号重复或数量超限')
  parts.set(key, value)
}
function ladder(parts: Map<string, Element>, prefix: string) {
  const used = new Set<string>()
  let budget = 512
  function path(key: string, level: number): string {
    const part = parts.get(key)
    requireValue(
      part && part.kind !== 'coil' && --budget >= 0 && level <= 32,
      '梯形图断线、循环或过于复杂',
    )
    used.add(key)
    if (part.kind === 'rail') return ''
    const prior = merge(part.inputs, level + 1)
    if (part.kind === 'or') return prior
    return (prior ? prior + ' AND ' : '') + (part.inverted ? 'NOT ' : '') + prefix + part.name
  }
  function merge(keys: string[], level: number) {
    requireValue(keys.length)
    const paths = keys.map((k) => path(k, level))
    if (paths.length === 1) return paths[0]
    requireValue(paths.every(Boolean))
    return '(' + paths.join(' OR ') + ')'
  }
  const lines: string[] = [],
    outputs = new Set<string>()
  for (const [key, part] of parts) {
    if (part.kind !== 'coil') continue
    used.add(key)
    const value = merge(part.inputs, 0)
    requireValue(value && part.name && !outputs.has(part.name.toUpperCase()))
    outputs.add(part.name.toUpperCase())
    lines.push(prefix + part.name + ' := ' + value + ';')
  }
  // With multiple coils we cannot assume an order for feedback dependencies.
  if (lines.length > 1)
    for (const part of parts.values())
      requireValue(part.kind !== 'contact' || !outputs.has(part.name!.toUpperCase()))
  requireValue(lines.length && used.size === parts.size, '存在孤立图元或缺少线圈')
  return lines.join('\n')
}

function tiaNetwork(unit: Xml) {
  const attr = node(unit.AttributeList)
  requireValue(attr.ProgrammingLanguage === 'LAD', '仅支持纯 LAD 网络')
  const network = node(node(attr.NetworkSource).FlgNet)
  subset(network, ['Parts', 'Wires'])
  subset(node(network.Wires), ['Wire'])
  const elements = node(network.Parts)
  subset(elements, ['Access', 'Part'])
  const refs = new Map<string, string>(),
    parts = new Map<string, Element>()
  for (const access of list(elements.Access)) {
    const key = id(access['@_UId'])
    requireValue(access['@_Scope'] === 'LocalVariable' && !refs.has(key), '仅支持局部变量')
    subset(access, ['Symbol'])
    subset(node(access.Symbol), ['Component'])
    const component = node(node(access.Symbol).Component)
    subset(component, [])
    refs.set(key, word(component['@_Name']))
  }
  add(parts, 'rail', { kind: 'rail', inputs: [] })
  for (const part of list(elements.Part)) {
    const key = id(part['@_UId'])
    const name = part['@_Name']
    requireValue(!refs.has(key) && (name === 'Contact' || name === 'Coil' || name === 'O'))
    subset(part, name === 'O' ? ['TemplateValue'] : ['Negated'])
    if (part.Negated !== undefined)
      requireValue(name === 'Contact' && node(part.Negated)['@_Name'] === 'operand')
    add(parts, key, {
      kind: name === 'Contact' ? 'contact' : name === 'Coil' ? 'coil' : 'or',
      inputs: [],
      inverted: part.Negated !== undefined,
    })
  }
  const pins = new Set<string>()
  for (const wire of list(node(network.Wires).Wire)) {
    subset(wire, ['IdentCon', 'NameCon', 'Powerrail'])
    const ends = list(wire.NameCon)
    const rail = wire.Powerrail !== undefined
    requireValue(ends.length)
    for (const end of ends) {
      const pin = id(end['@_UId']) + '.' + word(end['@_Name'])
      requireValue(parts.has(id(end['@_UId'])) && !pins.has(pin))
      pins.add(pin)
    }
    if (wire.IdentCon !== undefined) {
      const symbol = refs.get(id(node(wire.IdentCon)['@_UId']))
      requireValue(symbol && !rail && ends.length === 1 && ends[0]['@_Name'] === 'operand')
      const part = parts.get(id(ends[0]['@_UId']))!
      requireValue(part.kind !== 'or')
      part.name = symbol
    } else {
      const outputs = ends.filter((e) => e['@_Name'] === 'out')
      requireValue(outputs.length === (rail ? 0 : 1) && ends.length > outputs.length)
      const from = rail ? 'rail' : id(outputs[0]['@_UId'])
      requireValue(parts.get(from)?.kind !== 'coil')
      for (const end of ends) {
        if (end === outputs[0]) continue
        const part = parts.get(id(end['@_UId']))!
        requireValue(
          part.kind === 'or' ? /^in[1-9]\d*$/.test(word(end['@_Name'])) : end['@_Name'] === 'in',
        )
        part.inputs.push(from)
      }
    }
  }
  for (const [key, part] of parts) {
    if (part.kind === 'rail') continue
    if (part.kind === 'or') {
      requireValue(
        part.inputs.length >= 2 && part.inputs.every((_, i) => pins.has(key + '.in' + (i + 1))),
      )
    } else requireValue(part.name && part.inputs.length === 1)
  }
  return ladder(parts, '#')
}
function declaration(section: string, vars: string[]) {
  return vars.length ? section + '\n    ' + vars.join('\n    ') + '\nEND_VAR\n' : ''
}
function tiaBlock(block: Xml) {
  const attr = node(block.AttributeList)
  requireValue(attr.ProgrammingLanguage === 'LAD', '此博途块不是受支持的 LAD 功能块')
  let decl = 'FUNCTION_BLOCK "' + word(attr.Name) + '"\n'
  for (const section of list(node(node(attr.Interface).Sections).Section)) {
    const vars = list(section.Member)
    if (!vars.length) continue
    const scope = section['@_Name']
    requireValue(
      scope === 'Input' || scope === 'Output' || scope === 'Static',
      '仅支持输入、输出和静态变量',
    )
    decl += declaration(
      scope === 'Input' ? 'VAR_INPUT' : scope === 'Output' ? 'VAR_OUTPUT' : 'VAR',
      vars.map((v) => {
        requireValue(String(v['@_Datatype']).toUpperCase() === 'BOOL' && !v.Member, '仅支持 BOOL 变量')
        const init = v.StartValue
        const value = typeof init === 'string' ? init.trim().toLowerCase() : init
        return word(v['@_Name']) + ' : BOOL' + (flag(value) ? ' := TRUE' : '') + ';'
      }),
    )
  }
  const units = list(node(block.ObjectList)['SW.Blocks.CompileUnit'])
  requireValue(units.length)
  return decl + 'BEGIN\n' + units.map(tiaNetwork).join('\n') + '\nEND_FUNCTION_BLOCK'
}

function incoming(element: Xml) {
  return list(node(element.connectionPointIn).connection).map((c) => id(c['@_refLocalId']))
}
function tcLadder(ld: Xml) {
  subset(ld, ['leftPowerRail', 'rightPowerRail', 'contact', 'coil', 'comment'])
  const parts = new Map<string, Element>()
  for (const rail of list(ld.leftPowerRail))
    add(parts, id(rail['@_localId']), { kind: 'rail', inputs: [] })
  for (const kind of ['contact', 'coil'] as const) {
    for (const item of list(ld[kind])) {
      subset(item, ['position', 'connectionPointIn', 'connectionPointOut', 'variable', 'documentation'])
      const inverted = flag(item['@_negated'])
      requireValue(
        (!inverted || kind === 'contact') &&
          (item['@_edge'] ?? 'none') === 'none' &&
          (item['@_storage'] ?? 'none') === 'none',
        '不支持边沿、反向线圈或置位复位线圈',
      )
      add(parts, id(item['@_localId']), {
        kind,
        name: word(item.variable),
        inputs: incoming(item),
        inverted,
      })
    }
  }
  for (const rail of list(ld.rightPowerRail)) {
    for (const point of list(rail.connectionPointIn)) {
      for (const edge of list(point.connection))
        requireValue(parts.get(id(edge['@_refLocalId']))?.kind === 'coil', '右母线连接不完整')
    }
  }
  return ladder(parts, '')
}

function tcSequence(sfc: Xml) {
  subset(sfc, ['step', 'transition', 'jumpStep', 'comment'])
  const steps = list(sfc.step),
    transitions = list(sfc.transition)
  requireValue(
    steps.length &&
      steps.length <= 128 &&
      transitions.length &&
      steps.filter((s) => flag(s['@_initialStep'])).length === 1,
    '顺序图需要唯一初始步和转移',
  )
  const ids = new Set<string>()
  for (const item of [...steps, ...transitions, ...list(sfc.jumpStep)]) {
    const key = id(item['@_localId'])
    requireValue(!ids.has(key))
    ids.add(key)
  }
  const labels = new Map<string, number>(),
    targets = new Map<string, number>()
  const names = steps.map((s) => word(s['@_name']))
  requireValue(new Set(names).size === steps.length)
  let initial = 0
  for (const [index, step] of steps.entries()) {
    subset(step, [
      'position',
      'connectionPointIn',
      'connectionPointOut',
      'connectionPointOutAction',
      'documentation',
    ])
    const label = (index + 1) * 10
    labels.set(id(step['@_localId']), label)
    if (flag(step['@_initialStep'])) initial = label
    if (step.connectionPointIn) {
      const refs = incoming(step)
      requireValue(refs.length <= 1)
      if (refs.length) {
        requireValue(!targets.has(refs[0]))
        targets.set(refs[0], label)
      }
    }
  }
  for (const jump of list(sfc.jumpStep)) {
    const refs = incoming(jump),
      target = names.indexOf(word(jump['@_targetName']))
    requireValue(target >= 0 && refs.length === 1 && !targets.has(refs[0]))
    targets.set(refs[0], (target + 1) * 10)
  }
  const routes = new Map<number, { guard: string; to: number }>()
  for (const transition of transitions) {
    subset(transition, [
      'position',
      'connectionPointIn',
      'connectionPointOut',
      'condition',
      'documentation',
    ])
    const refs = incoming(transition)
    const from = labels.get(refs[0]),
      to = targets.get(id(transition['@_localId']))
    requireValue(refs.length === 1 && from && to && !routes.has(from), '仅支持单路转移和跳步')
    const condition = node(transition.condition)
    subset(condition, ['inline'])
    subset(node(condition.inline), ['ST'])
    const st = node(condition.inline).ST
    const guard = typeof st === 'string' ? st : node(st).xhtml
    requireValue(
      typeof guard === 'string' && /^(?:NOT\s+)?[A-Za-z_]\w*$/i.test(guard.trim()),
      '转移条件需为单个 BOOL 信号或其取反',
    )
    routes.set(from, { guard: guard.trim(), to })
  }
  requireValue(targets.size === transitions.length)
  const reached = new Set<number>()
  let current: number | undefined = initial
  while (current !== undefined && !reached.has(current)) {
    reached.add(current)
    current = routes.get(current)?.to
  }
  requireValue(reached.size === steps.length, '顺序图中存在无法到达的工步')
  return (
    'VAR\n    StepNo : DINT := ' +
    initial +
    ';\nEND_VAR\nCASE StepNo OF\n' +
    names
      .map((name, i) => {
        const label = (i + 1) * 10
        const route = routes.get(label)
        return (
          '    ' +
          label +
          ': (* @step ' +
          name +
          ' *)\n        ' +
          (route
            ? 'IF ' + route.guard + ' THEN StepNo := ' + route.to + '; END_IF;'
            : 'StepNo := ' + label + ';')
        )
      })
      .join('\n') +
    '\nEND_CASE;'
  )
}
function tcDeclaration(pou: Xml) {
  requireValue(pou['@_pouType'] === 'functionBlock', '仅支持 PLCopen 功能块')
  const api = node(pou.interface)
  subset(api, ['inputVars', 'outputVars', 'localVars', 'documentation'])
  let decl = 'FUNCTION_BLOCK ' + word(pou['@_name']) + '\n'
  for (const [key, scope] of [
    ['inputVars', 'VAR_INPUT'],
    ['outputVars', 'VAR_OUTPUT'],
    ['localVars', 'VAR'],
  ]) {
    for (const section of list(api[key])) {
      decl += declaration(
        scope,
        list(section.variable).map((v) => {
          requireValue(node(v.type).BOOL !== undefined && !v['@_address'], '仅支持局部 BOOL 变量')
          const value =
            v.initialValue === undefined ? undefined : node(node(v.initialValue).simpleValue)['@_value']
          return word(v['@_name']) + ' : BOOL' + (flag(value) ? ' := TRUE' : '') + ';'
        }),
      )
    }
  }
  return decl
}
// Siemens GRAPH is a sequence of named nodes and explicit connections.
// Show the actual topology, never infer guards, actions or a scan order.
function tiaSequence(block: Xml): TiaSequence {
  const attr = node(block.AttributeList)
  const units = list(node(block.ObjectList)['SW.Blocks.CompileUnit'])
  requireValue(units.length === 1, '仅支持单个 GRAPH 编译单元')
  const graph = node(node(node(units[0].AttributeList).NetworkSource).Graph)
  const seq = node(graph.Sequence)
  const nodes = new Map<string, TiaSequence['nodes'][number]>()
  for (const [tag, prefix] of [
    ['Step', 'S'],
    ['Transition', 'T'],
    ['Branch', 'B'],
  ]) {
    const collection = seq[tag === 'Branch' ? 'Branches' : tag + 's']
    if (!collection || (typeof collection === 'string' && !collection.trim())) continue
    for (const item of list(node(collection)[tag])) {
      const key = prefix + id(item['@_Number'])
      requireValue(!nodes.has(key) && nodes.size < 1024, 'GRAPH 节点重复或数量超限')
      const name = item['@_Name'] ?? item['@_Type'] ?? ''
      requireValue(typeof name === 'string')
      nodes.set(key, { id: key, label: name, initial: flag(item['@_Init']), links: [] })
    }
  }
  requireValue(
    [...nodes.keys()].some((k) => k.startsWith('S')),
    '缺少 GRAPH 工步',
  )
  function endpoint(raw: unknown) {
    const ref = node(raw)
    requireValue(Object.keys(ref).filter((k) => k !== '#text').length === 1, 'GRAPH 端点有歧义')
    if (ref.EndConnection !== undefined) return 'END'
    for (const [tag, prefix] of [
      ['StepRef', 'S'],
      ['TransitionRef', 'T'],
      ['BranchRef', 'B'],
    ]) {
      if (ref[tag] === undefined) continue
      const key = prefix + id(node(ref[tag])['@_Number'])
      requireValue(nodes.has(key), 'GRAPH 连接引用未知节点')
      return key
    }
    throw Error('GRAPH 包含未知端点')
  }
  const connections = list(node(seq.Connections).Connection)
  requireValue(connections.length && connections.length <= 4096)
  for (const edge of connections) {
    const from = nodes.get(endpoint(edge.NodeFrom))
    const branch = node(edge.NodeFrom).BranchRef
    const port = branch ? id(node(branch)['@_Out']) : ''
    requireValue(from && typeof edge.LinkType === 'string')
    from.links.push({ target: endpoint(edge.NodeTo), kind: edge.LinkType, port })
  }
  return { name: String(attr.Name), nodes: Array.from(nodes.values()) }
}

export function graphicImport(parsed: Xml): Graphic | undefined {
  const document = parsed.Document as Xml | undefined
  const tia = document?.['SW.Blocks.FB']
  const tc = (parsed.TcPlcObject as Xml | undefined)?.POU as Xml | undefined
  const implementation = tc?.Implementation as Xml | undefined
  const project = parsed.project as Xml | undefined
  if (!tia && !(project?.types as Xml | undefined)?.pous && !implementation?.LD && !implementation?.SFC)
    return
  const vendor = tia ? 'tia' : 'twincat'
  let format = tia ? '博途 LAD' : 'PLCopen LD'
  try {
    let text: string
    if (tia && node(node(tia).AttributeList).ProgrammingLanguage === 'GRAPH') {
      format = '博途 GRAPH'
      return { vendor, format, sequence: tiaSequence(node(tia)) }
    }
    if (tia) text = tiaBlock(node(tia))
    else {
      const pou = tc ?? node(node(node(node(parsed.project).types).pous).pou)
      const body = node(pou.Implementation ?? pou.body)
      requireValue((body.LD !== undefined) !== (body.SFC !== undefined))
      format = body.LD ? 'PLCopen LD' : 'PLCopen SFC'
      subset(body, ['LD', 'SFC'])
      requireValue(
        !pou.actions && !pou.transitions && !pou.Action && !pou.Method,
        '包含未支持的动作、转移或方法',
      )
      const decl = tc ? tc.Declaration : tcDeclaration(pou)
      requireValue(typeof decl === 'string' && /^\s*FUNCTION_BLOCK\b/i.test(decl))
      const block = parseST(decl + '\nEND_FUNCTION_BLOCK')
      requireValue(
        !block.implementation &&
          !block.quotedName &&
          block.variables.every((v) => v.type === 'BOOL' && !v.name.includes('.')),
      )
      text =
        decl.trimEnd() +
        '\n' +
        (body.LD ? tcLadder(node(body.LD)) : tcSequence(node(body.SFC))) +
        '\nEND_FUNCTION_BLOCK'
    }
    parseST(text)
    return { vendor, format, text }
  } catch (e) {
    return { vendor, format, error: e instanceof Error ? e.message : '不支持此图形块' }
  }
}
