// 报警查询（只读，POST /device-alarms）。演示数据走 src/mock/alarms.ts 的假接口，和真实接口共用下面的全部逻辑。
// 交付包（__HJC_MOCK__ = false）里恒为真实接口。
import { isMockMode } from '@/api/config'
import { ApiError } from '@/api/errors'
import { request } from '@/api/http'
import { getSessionView } from '@/data/session'
import { mockDeviceAlarms } from '@/mock/alarms'
import { isOngoing, toAlarmPage, type AlarmPage, type RawAlarms } from './model'

export const PAGE_SIZE = 20

interface AlarmQuery {
  project_id?: string
  /** 只查没有结束时间的（ctrl.proto GetDeviceAlarmsRequest 第 14 号字段） */
  only_ongoing?: true
}

async function fetchPage(q: AlarmQuery, page: number, signal?: AbortSignal): Promise<AlarmPage> {
  const body = { page_options: { page, limit: PAGE_SIZE }, ...q }
  return toAlarmPage(__HJC_MOCK__ && isMockMode() ? await mockDeviceAlarms(body, getSessionView().user) : await request<RawAlarms>('/device-alarms', { body, signal }))
}

/**
 * 取一页；这一页已经空了（数据变少）就退到最后一页，再空就回第 1 页。
 * 只有第 1 页空、且 total 是 0 才算真的没有
 */
async function fetchPageOrLast(q: AlarmQuery, page: number, signal?: AbortSignal): Promise<AlarmPage & { page: number }> {
  let r = await fetchPage(q, page, signal)
  if (!r.rows.length && page > 1) {
    page = Math.max(1, Math.min(page - 1, Math.ceil(r.total / PAGE_SIZE)))
    r = await fetchPage(q, page, signal)
    if (!r.rows.length && page > 1) r = await fetchPage(q, (page = 1), signal)
  }
  if (!r.rows.length && r.total > 0) throw new ApiError('server', '报警数据不完整')
  return { ...r, page }
}

/** 主菜单「故障报警」：所有项目，服务端分页。page 是实际的页（要的那页空了会往前退） */
export const fetchAlarms = (page: number, signal?: AbortSignal) => fetchPageOrLast({}, page, signal)

/**
 * 当前存在的故障（没有结束时间：end_timestamp 缺失或 0），报警页和菜单角标共用。projectId 为 null 查所有项目。
 * 由后端按 only_ongoing 筛（ctrl.proto：「仅查询当前故障（没有结束时间 end_timestamp）」，测试服 12/8 实测已生效）。
 * 返回里万一出现带结束时间的，说明后端没按它筛，条数和列表都不可信，按读取失败处理，不把已结束的当成当前故障。
 */
export async function fetchOngoing(projectId: string | null, page: number, signal?: AbortSignal) {
  const r = await fetchPageOrLast({ ...(projectId !== null && { project_id: projectId }), only_ongoing: true }, page, signal)
  if (!r.rows.every(isOngoing)) throw new ApiError('bad_request', '返回了已结束的报警，当前故障读取异常')
  if (projectId !== null && r.rows.some((a) => a.projectId !== projectId)) throw new ApiError('bad_request', '返回了其他项目的报警')
  return r
}
