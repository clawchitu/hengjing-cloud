// 写锁（src/api/writeLock.ts，#28）在应用里的接入点，以及统一控制用到的锁目标。
//
// - 应用初始化（AppProvider）调 setupUnifiedWriteLock：configureWriteLock({ resolveProject }) 只在这里调一次。
//   resolveProject 是 S6a 组织范围的同步查询：从 QueryClient 缓存里取当前账号的集成项目与项目列表（同 useOrgScope 的 joinScope
//   口径：项目要在某个集成项目里才算可见），按 id 找回项目；缓存里还没有就按不可见（不读）。
// - 刷新恢复的锁（201 / 204 / 206）：注册核对器时组织数据多半还没加载（按不可见跳过）。集成项目列表、项目列表任一加载成功
//   （含演示数据写入缓存）时，对 localStorage 里恢复来的、结果未知的锁，按 resolveProject 能不能解析出项目决定要不要再核对一次。
// - 统一控制自己不做回读核对（12/8 需求：结果只看后端的执行记录）：它只借这把锁做「同一块屏同时只允许一条在途」的互斥，
//   发出后到这一批没有「等待中」（或 35 秒）为止，见 batch.ts；不登记核对数据、没有 203 核对器；锁落盘到 35 秒为止（互斥锁的前缀，刷新页面、别的标签页都还锁着）。
import type { QueryClient } from '@tanstack/react-query'
import { configureWriteLock, lockOf, OTHER_ACCOUNT_TEXT, parseStored, STORAGE_PREFIX, verify, type LockTarget } from '@/api/writeLock'
import { orgKeys } from '@/data/org/hooks'
import { getSessionView } from '@/data/session'
import type { Group, Project } from '@/data/org/types'

/** 同一块控制屏（或 DTU、项目）上一条下发还没结束 */
export const LOCK_BUSY_TEXT = '上一条下发还在处理中'
/** 别的账号留下的、只作互斥的锁（批量下发等结果期间，刷新 / 换账号后恢复来的）：没有「结果」一说，只说有一条在进行，不带项目 */
export const OTHER_BUSY_TEXT = '同一控制屏上有一条下发正在进行，请稍后再下发'
/** 别的账号占着的锁该显示哪一句：已发出、不带核对的互斥锁用 OTHER_BUSY_TEXT；其余（201 / 204 / 206 待核对的）用 OTHER_ACCOUNT_TEXT。都不带锁里的信息 */
export const otherAccountText = (l: { phase: string; verifiable: boolean }): string => (l.phase === 'sent' && !l.verifiable ? OTHER_BUSY_TEXT : OTHER_ACCOUNT_TEXT)

/** 加锁目标：控制屏号、DTU 号、项目 id */
export const lockTargetOf = (p: { id: string; controlScreenId?: string; dtuId?: string }): LockTarget => ({ id: p.id, controlScreenId: p.controlScreenId, dtuId: p.dtuId })

/** S6a 组织范围的同步查询：当前账号可见的项目里按 id 找（只读缓存，不发请求） */
export type SessionOf = () => { authed: boolean; userKey: string | null }
export function resolveOrgProject(qc: QueryClient, projectId: string, session: SessionOf = getSessionView): LockTarget | null {
  const { userKey, authed } = session()
  if (!authed) return null
  const groups = qc.getQueryData<Group[]>(orgKeys.groups(userKey, null))
  const projects = qc.getQueryData<Project[]>(orgKeys.projects(userKey, {}))
  if (!groups || !projects) return null
  if (!groups.some((g) => g.projectIds.includes(projectId))) return null
  const p = projects.find((x) => x.id === projectId)
  return p ? lockTargetOf(p) : null
}

const wired = new WeakSet<QueryClient>()
const resolvers = new WeakMap<QueryClient, (id: string) => LockTarget | null>()

/** 核对器注册之后补核对恢复的锁（同 setupUnifiedWriteLock 里的首次检查；尚未 setup 的 QueryClient 不做） */
export function recheckRestoredLocks(qc: QueryClient): void {
  const resolve = resolvers.get(qc)
  if (resolve) verifyRestored(resolve)
}

/**
 * 应用初始化：注入 resolveProject（configureWriteLock 只在这里调一次）、项目列表加载成功后补核对恢复的锁。同一个 QueryClient 只接一次。
 * 核对器（201 / 204 / 206）不在这里注册（见 src/app/writeLockSetup.ts）。
 */
export function setupUnifiedWriteLock(qc: QueryClient, session: SessionOf = getSessionView): void {
  if (wired.has(qc)) return
  wired.add(qc)
  const resolve = (id: string) => resolveOrgProject(qc, id, session)
  resolvers.set(qc, resolve)
  configureWriteLock({ resolveProject: resolve })
  qc.getQueryCache().subscribe((ev) => {
    const k = ev.query.queryKey
    if (k[0] !== 'org' || (k[2] !== 'projects' && k[2] !== 'groups')) return
    const loaded = (ev.type === 'updated' && ev.action.type === 'success') || (ev.type === 'added' && ev.query.state.data !== undefined)
    // added 可能在渲染期间同步发出（QueryObserver 在 useState 初始化里建）：放到微任务里，不在渲染中触发锁的 emit
    if (loaded) queueMicrotask(() => verifyRestored(resolve))
  })
  verifyRestored(resolve)
}

/** 本标签页从 localStorage 恢复来的、结果未知的锁：resolveProject 能解析出项目才核对 */
function verifyRestored(resolve: (id: string) => LockTarget | null) {
  let s: Storage
  try { if (typeof localStorage === 'undefined') return; s = localStorage } catch { return }
  const keys: string[] = []
  try { for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(STORAGE_PREFIX)) keys.push(k.slice(STORAGE_PREFIX.length)) } } catch { return }
  for (const key of keys) {
    const l = lockOf(key)
    if (!l || l.origin !== 'restored' || l.phase !== 'unknown' || l.verifying) continue
    const rec = parseStored(s.getItem(STORAGE_PREFIX + key))
    if (rec && resolve(rec.projectId)) void verify(key)
  }
}
