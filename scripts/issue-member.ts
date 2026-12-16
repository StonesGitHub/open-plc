import { issue, type Member } from '../server/members.ts'
const [name, role] = process.argv.slice(2)
const { entry, token } = issue({ name, role: role as Member['role'] })
console.log('仅交给成员的凭证（不要写入仓库或成员配置）\n' + token)
console.log('服务端成员配置数组内添加以下对象\n' + JSON.stringify(entry))
