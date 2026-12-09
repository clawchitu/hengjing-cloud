// 两处「故障报警」的查询。查询键带账号和筛选条件（含项目）；不留缓存（gcTime 0），切走再回来重新取，不先显示旧结果。
// 只有翻页（账号、筛选条件都没变）时保留上一页的表格；晚回来的旧请求由 TanStack 按查询键丢弃。
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { isApiError } from '@/api/errors'
import { can, useSession } from '@/data/session'
import { bjDate, type AlarmFilter, type AlarmQuery } from './filter'
import { fetchAlarmList, fetchOngoing } from './source'

export const ALARMS_ROUTE = '/v1/device-alarms'
export const ALARMS_FORBIDDEN_TEXT = '当前账号未开通故障报警功能'
/** 项目内故障报警、菜单角标多久自动刷新一次 */
export const ONGOING_POLL_MS = 60_000

export interface AlarmLoad<T> {
  /** error 只在没有数据可显示时出现；有旧数据时刷新失败看 stale */
  status: 'loading' | 'error' | 'success' | 'forbidden'
  data: T | undefined
  errorText: string
  stale: boolean
  /** 正在翻页，data 还是上一页的 */
  paging: boolean
  updatedAt: number
  refetch: () => void
  /** 翻到第几页；当前显示的是第几页看 data.page */
  goPage: (page: number) => void
}

/**
 * 页码：n 每次翻页加一，want 是这次翻页要的页。要的那页没了会退到前面的页（data.page），之后的刷新都从实际停在的页取，
 * 数据又变多时不会自己跳回去。不把实际页写回查询键，所以不会因此多发请求或闪加载。
 */
function useAlarmQuery<T extends { page: number }>(cond: readonly unknown[], fetch: (page: number, signal: AbortSignal) => Promise<T>, opts: { poll?: number; enabled?: boolean } = {}): AlarmLoad<T> {
  const qc = useQueryClient()
  const { poll, enabled = true } = opts
  const { userKey, authed } = useSession()
  const permitted = can(ALARMS_ROUTE)
  const base = ['alarms', userKey, ...cond]
  const baseKey = hashKey(base)
  const [turned, setWant] = useState({ page: 1, n: 0, of: baseKey })
  // 筛选条件（或账号）变了：之前翻到的页不算数，回到第 1 页
  const want = turned.of === baseKey ? { page: turned.page, n: turned.n } : { page: 1, n: 0 }
  const q = useQuery<T>({
    queryKey: [...base, want],
    queryFn: ({ signal, queryKey }) => fetch(qc.getQueryData<T>(queryKey)?.page ?? want.page, signal),
    enabled: authed && !!userKey && permitted && enabled,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: poll ?? false,
    refetchOnWindowFocus: !!poll,
    placeholderData: (prev, prevQuery) => (prevQuery && hashKey(prevQuery.queryKey.slice(0, -1)) === baseKey ? (prev as never) : undefined),
  })
  // 报警页每取到一次新数据，菜单角标跟着更新（正在取的不重发）
  const { dataUpdatedAt } = q
  useEffect(() => {
    if (dataUpdatedAt) void qc.refetchQueries({ queryKey: ['alarms', userKey, 'count'], type: 'active' }, { cancelRefetch: false })
  }, [qc, userKey, dataUpdatedAt])
  return {
    status: authed && !permitted ? 'forbidden' : q.data !== undefined ? 'success' : q.isError ? 'error' : 'loading',
    data: q.data,
    errorText: (isApiError(q.error) && q.error.message) || '请稍后重试',
    stale: q.data !== undefined && q.isError,
    paging: q.isPlaceholderData,
    updatedAt: q.dataUpdatedAt,
    refetch: () => { void q.refetch() },
    goPage: (page) => { if (page !== q.data?.page) setWant((w) => ({ page, n: (w.of === baseKey ? w.n : 0) + 1, of: baseKey })) },
  }
}

/**
 * 按筛选条件查报警，两处「故障报警」页共用。筛选条件变了回到第 1 页、不沿用旧结果。
 * poll：多久自动刷新一次（项目内那页用）；enabled=false 时不请求（比如填的项目 ID 对不上任何项目）。
 */
export const useAlarmList = (query: AlarmQuery, opts: { poll?: number; enabled?: boolean } = {}) =>
  useAlarmQuery(['list', query.projectId, query.ongoing, query.window?.start ?? null, query.window?.end ?? null], (page, signal) => fetchAlarmList(query, page, signal), opts)

/**
 * 菜单角标：当前存在的故障条数。projectId 为 null 是所有项目，空串（没有可用项目）不请求。
 * 还没读到、读取失败（哪怕有旧数字）、没有权限都是 null，不提示。
 * 只是后台轮询：标签页不可见时暂停，也不算用户操作（idle.ts 只认点击、按键等），不影响空闲退出。
 */
export function useOngoingCount(projectId: string | null): number | null {
  const { userKey, authed } = useSession()
  const q = useQuery({
    queryKey: ['alarms', userKey, 'count', projectId],
    queryFn: ({ signal }) => fetchOngoing(projectId, 1, signal).then((r) => r.total),
    enabled: authed && !!userKey && projectId !== '' && can(ALARMS_ROUTE),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: ONGOING_POLL_MS,
    refetchOnWindowFocus: true,
  })
  return q.isError ? null : q.data ?? null
}

export interface AlarmFilterState {
  filter: AlarmFilter
  /** 北京时间的今天（YYYY-MM-DD），「今天 / 近 7 天 / 近 30 天」按它算；每次改筛选时更新 */
  today: string
  /** 和这页的默认条件一样（没有筛选） */
  isDefault: boolean
  set: (patch: Partial<AlarmFilter>) => void
  reset: () => void
}

const sameFilter = (a: AlarmFilter, b: AlarmFilter) => a.code === b.code && a.ended === b.ended && a.range === b.range && a.from === b.from && a.to === b.to

/** 筛选条件的状态。defaults 是这页不筛选时的样子（主菜单：全部；项目内：未结束） */
export function useAlarmFilter(defaults: AlarmFilter): AlarmFilterState {
  const [s, setS] = useState(() => ({ filter: defaults, today: bjDate(Date.now()) }))
  // 页面开着过了零点：「今天 / 近 7 天」跟着换到新的一天（每分钟看一次，日期没变不重画）
  useEffect(() => {
    const t = setInterval(() => setS((p) => { const today = bjDate(Date.now()); return today === p.today ? p : { ...p, today } }), 60_000)
    return () => clearInterval(t)
  }, [])
  return {
    ...s,
    isDefault: sameFilter(s.filter, defaults),
    set: (patch) => setS((p) => ({ filter: { ...p.filter, ...patch }, today: bjDate(Date.now()) })),
    reset: () => setS({ filter: defaults, today: bjDate(Date.now()) }),
  }
}

