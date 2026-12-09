// 操作日志的数据 hook（TanStack Query，沿用全局默认值：服务器错误、网络、超时重试 1 次）。
// - 服务端分页，一页一个查询键；查询键带账号和项目，换账号、换项目不串；
// - 只翻页时保留上一页的数据（页面把旧表格调淡），晚回来的旧请求由查询键区分，不会盖掉新的一页；
//   换了项目（或不再按项目查）不保留：不能让上一个项目的记录留在新条件下面；
// - 没有该接口权限（permission_paths 里没有，或后端回 403）时 status='forbidden'，前者不发请求。
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { isApiError } from '@/api/errors'
import { can, useSession } from '@/data/session'
import { LOG_PAGE_SIZE, type LogPage } from './model'
import { logsSource, OPERATE_LOGS_ROUTE } from './source'

export const LOGS_FORBIDDEN_TEXT = '当前账号未开通操作日志功能'
export const logsKeys = {
  all: ['operate-logs'] as const,
  page: (userKey: string | null, kind: string, projectId: string | null, page: number, limit: number) => ['operate-logs', userKey, kind, projectId, page, limit] as const,
}

export interface LogsLoad {
  status: 'loading' | 'success' | 'error' | 'forbidden'
  data: LogPage | null
  /** data 是不是当前这一页的（false = 还在显示上一页，新一页加载中或失败） */
  current: boolean
  /** 正在请求（首次、翻页、手动刷新） */
  fetching: boolean
  /** error 时后端给的原因；没有为 '' */
  errorText: string
  refetch: () => void
}

/** projectId：按项目查（内部 id），null 不按项目；enabled=false 不查询（项目 ID 对不上时），status 停在 loading、不发请求 */
export function useOperateLogs(page: number, projectId: string | null = null, opts: { enabled?: boolean; limit?: number } = {}): LogsLoad {
  const { enabled = true, limit = LOG_PAGE_SIZE } = opts
  const { userKey, authed } = useSession()
  const src = logsSource()
  const permitted = can(OPERATE_LOGS_ROUTE)
  const q = useQuery({
    queryKey: logsKeys.page(userKey, src.kind, projectId, page, limit),
    queryFn: ({ signal }) => src.page(page, limit, projectId, signal),
    enabled: authed && !!userKey && permitted && enabled,
    // 只在同一个账号、同一个数据源、同一个项目条件内翻页时保留上一页；换了账号、换了项目不留旧数据
    placeholderData: (prev, prevQuery) => (prevQuery && prevQuery.queryKey[1] === userKey && prevQuery.queryKey[2] === src.kind && prevQuery.queryKey[3] === projectId ? keepPreviousData(prev) : undefined),
    // 日志随时在增加：每次进页面、翻页都取新的
    staleTime: 0,
    gcTime: 0,
  })
  const refetch = () => { void q.refetch() }
  const base = { fetching: q.isFetching, refetch }
  if (!permitted) return { ...base, status: authed ? 'forbidden' : 'loading', data: null, current: false, errorText: '', fetching: false }
  if (q.isError) {
    if (isApiError(q.error) && q.error.kind === 'forbidden') return { ...base, status: 'forbidden', data: null, current: false, errorText: '' }
    return { ...base, status: 'error', data: null, current: false, errorText: isApiError(q.error) ? q.error.message : '' }
  }
  if (q.data !== undefined) return { ...base, status: 'success', data: q.data, current: !q.isPlaceholderData, errorText: '' }
  return { ...base, status: 'loading', data: null, current: false, errorText: '' }
}
