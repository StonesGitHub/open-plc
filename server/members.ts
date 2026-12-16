import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { RequestHandler } from 'express'

export type Member = { name: string; role: '设备工程师' | '设备技师' }
type Entry = Member & { digest: string }
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
function isMember(v: Member) {
  return (
    v &&
    ['设备工程师', '设备技师'].includes(v.role) &&
    typeof v.name === 'string' &&
    v.name.trim() === v.name &&
    v.name.length > 0 &&
    v.name.length <= 48
  )
}
export function issue(member: Member) {
  if (!isMember(member)) throw Error('请给出成员名称及角色（设备工程师或设备技师）')
  const token = randomBytes(32).toString('hex')
  return { token, entry: { ...member, digest: hash(token) } }
}
export function loadMembers(file?: string) {
  if (file === undefined) return undefined
  const entries: Entry[] = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(entries) || !entries.length) throw Error('成员配置必须为非空数组')
  const map = new Map<string, Member>(),
    names = new Set<string>()
  for (const e of entries) {
    if (!isMember(e) || !/^[a-f0-9]{64}$/.test(e.digest) || names.has(e.name) || map.has(e.digest))
      throw Error('成员配置无效、重名或凭证重复')
    names.add(e.name)
    map.set(e.digest, { name: e.name, role: e.role })
  }
  return map
}
export function authorize(members?: Map<string, Member>): RequestHandler {
  return (req, res, next) => {
    if (!members) return next()
    const token = req.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
    const member = token && members.get(hash(token))
    if (!member) return res.status(401).json({ error: '请输入有效的成员凭证' })
    res.locals.member = member
    const route = req.path.toLowerCase().replace(/\/$/, '')
    if (member.role === '设备技师') {
      const view = req.method === 'GET' && /^\/(status|field|tickets(?:\/[^/]+)?)$/.test(route)
      const handoff = req.method === 'POST' && /^\/tickets(?:\/[^/]+)?$/.test(route)
      if (!view && !handoff) return res.status(403).json({ error: '此操作需要设备工程师身份' })
    }
    next()
  }
}
