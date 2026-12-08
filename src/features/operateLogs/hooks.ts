// 操作日志的数据 hook（TanStack Query，沿用全局默认值：服务器错误、网络、超时重试 1 次）。
// - 服务端分页，一页一个查询键；查询键带账号，换账号不串；
// - 只翻页时保留上一页的数据（页面把旧表格调淡），晚回来的旧请求由查询键区分，不会盖掉新的一页；
// - 没有该接口权限（permission_paths 里没有，或后端回 403）时 status='forbidden'，前者不发请求。
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { isApiError } from '@/api/errors'
import { can, useSession } from '@/data/session'
import { LOG_PAGE_SIZE, type LogPage } from './model'
import { logsSource, OPERATE_LOGS_ROUTE } from './source'

export const LOGS_FORBIDDEN_TEXT = '当前账号未开通操作日志功能'
export const logsKeys = {
  all: ['operate-logs'] as const,
  page: (userKey: string | null, kind: string, page: number, limit: number) => ['operate-logs', userKey, kind, page, limit] as const,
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

export function useOperateLogs(page: number, limit = LOG_PAGE_SIZE): LogsLoad {
  const { userKey, authed } = useSession()
  const src = logsSource()
  const permitted = can(OPERATE_LOGS_ROUTE)
  const q = useQuery({
    queryKey: logsKeys.page(userKey, src.kind, page, limit),
    queryFn: ({ signal }) => src.page(page, limit, signal),
    enabled: authed && !!userKey && permitted,
    // 只在同一个账号、同一个数据源内翻页时保留上一页；换了账号不留旧账号的数据
    placeholderData: (prev, prevQuery) => (prevQuery && prevQuery.queryKey[1] === userKey && prevQuery.queryKey[2] === src.kind ? keepPreviousData(prev) : undefined),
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
