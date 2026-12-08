// 两处「故障报警」的查询。查询键带账号和项目；不留缓存（gcTime 0），切走再回来重新取，不先显示旧结果。
// 只有翻页（账号、项目都没变）时保留上一页的表格；晚回来的旧请求由 TanStack 按查询键丢弃。
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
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
}

function useAlarmQuery<T>(cond: readonly unknown[], page: number, fetch: (signal: AbortSignal) => Promise<T>, poll?: number): AlarmLoad<T> {
  const { userKey, authed } = useSession()
  const permitted = can(ALARMS_ROUTE)
  const base = ['alarms', userKey, ...cond]
  const q = useQuery<T>({
    queryKey: [...base, page],
    queryFn: ({ signal }) => fetch(signal),
    enabled: authed && !!userKey && permitted,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: poll ?? false,
    refetchOnWindowFocus: !!poll,
    placeholderData: (prev, prevQuery) => (prevQuery && hashKey(prevQuery.queryKey.slice(0, -1)) === hashKey(base) ? (prev as never) : undefined),
  })
  // 报警页每取到一次新数据，菜单角标跟着更新（正在取的不重发）
  const qc = useQueryClient()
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
  }
}

/** 所有项目的报警 */
export const useAlarms = (page: number) => useAlarmQuery(['list'], page, (signal) => fetchAlarms(page, signal))

/** 某个项目当前存在的故障，每 60 秒刷新 */
export const useOngoingAlarms = (projectId: string, page: number) =>
  useAlarmQuery(['ongoing', projectId], page, (signal) => fetchOngoing(projectId, page, signal), ONGOING_POLL_MS)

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
