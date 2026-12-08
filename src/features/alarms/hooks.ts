// 两处「故障报警」的查询。查询键带账号和项目；不留缓存（gcTime 0），切走再回来重新取，不先显示旧结果。
// 只有翻页（账号、项目都没变）时保留上一页的表格；晚回来的旧请求由 TanStack 按查询键丢弃。
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { isApiError } from '@/api/errors'
import { can, useSession } from '@/data/session'
import { fetchAlarms, fetchOngoing } from './source'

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
function useAlarmQuery<T extends { page: number }>(cond: readonly unknown[], fetch: (page: number, signal: AbortSignal) => Promise<T>, poll?: number): AlarmLoad<T> {
  const qc = useQueryClient()
  const [want, setWant] = useState({ page: 1, n: 0 })
  const { userKey, authed } = useSession()
  const permitted = can(ALARMS_ROUTE)
  const base = ['alarms', userKey, ...cond]
  const q = useQuery<T>({
    queryKey: [...base, want],
    queryFn: ({ signal, queryKey }) => fetch(qc.getQueryData<T>(queryKey)?.page ?? want.page, signal),
    enabled: authed && !!userKey && permitted,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: poll ?? false,
    refetchOnWindowFocus: !!poll,
    placeholderData: (prev, prevQuery) => (prevQuery && hashKey(prevQuery.queryKey.slice(0, -1)) === hashKey(base) ? (prev as never) : undefined),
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
    goPage: (page) => { if (page !== q.data?.page) setWant((w) => ({ page, n: w.n + 1 })) },
  }
}

/** 所有项目的报警 */
export const useAlarms = () => useAlarmQuery(['list'], fetchAlarms)

/** 某个项目当前存在的故障，每 60 秒刷新 */
export const useOngoingAlarms = (projectId: string) =>
  useAlarmQuery(['ongoing', projectId], (page, signal) => fetchOngoing(projectId, page, signal), ONGOING_POLL_MS)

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
