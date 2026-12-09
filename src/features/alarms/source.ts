// 报警查询（只读，POST /device-alarms）。演示数据走 src/mock/alarms.ts 的假接口，和真实接口共用下面的全部逻辑。
// 交付包（__HJC_MOCK__ = false）里恒为真实接口。
import { isMockMode } from '@/api/config'
import { ApiError } from '@/api/errors'
import { request } from '@/api/http'
import { getSessionView } from '@/data/session'
import { mockDeviceAlarms } from '@/mock/alarms'
import type { AlarmQuery } from './filter'
import { isOngoing, toAlarmPage, type AlarmPage, type RawAlarms } from './model'

export const PAGE_SIZE = 20

/** 请求体里的筛选参数（口径见 filter.ts 开头） */
interface AlarmBody {
  project_id?: string
  only_ongoing?: true
  start_time?: number
  end_time?: number
}

/**
 * 每个报警请求都带 only_integrated: true：只要集成项目的报警（后端唐工 12/9 口头新增，bool，字段号待后端给）。
 * 不带时非集成项目的报警也在里面（测试服 12/9 实测：平台账号 896 条里只有 158 条是集成项目的）。
 * 恒境云只管集成项目，所以没有「不限」的用法，这里统一加，调用方不用管。
 */
async function fetchPage(q: AlarmBody, page: number, signal?: AbortSignal): Promise<AlarmPage> {
  const body = { page_options: { page, limit: PAGE_SIZE }, only_integrated: true as const, ...q }
  return toAlarmPage(__HJC_MOCK__ && isMockMode() ? await mockDeviceAlarms(body, getSessionView().user) : await request<RawAlarms>('/device-alarms', { body, signal }))
}

/**
 * 取一页；这一页已经空了（数据变少）就退到最后一页，再空就回第 1 页。
 * 只有第 1 页空、且 total 是 0 才算真的没有
 */
async function fetchPageOrLast(q: AlarmBody, page: number, signal?: AbortSignal): Promise<AlarmPage & { page: number }> {
  let r = await fetchPage(q, page, signal)
  if (!r.rows.length && page > 1) {
    page = Math.max(1, Math.min(page - 1, Math.ceil(r.total / PAGE_SIZE)))
    r = await fetchPage(q, page, signal)
    if (!r.rows.length && page > 1) r = await fetchPage(q, (page = 1), signal)
  }
  if (!r.rows.length && r.total > 0) throw new ApiError('server', '报警数据不完整')
  return { ...r, page }
}

/**
 * 两处「故障报警」页共用的查询：服务端分页，筛选全部交给接口（翻页和总数都跟着筛选走），不在前端对已加载的页做过滤。
 * page 是实际的页（要的那页空了会往前退）。
 * 返回的内容和筛选条件对不上，说明后端没按它筛，条数和列表都不可信，按读取失败处理：
 * - 筛了未结束却出现带结束时间的（不把已结束的当成当前故障）；
 * - 筛了项目却出现别的项目的；
 * - 筛了时间却出现开始时间在范围之外的（没有开始时间的不判）。
 */
export async function fetchAlarmList(q: AlarmQuery, page: number, signal?: AbortSignal) {
  const body: AlarmBody = {
    ...(q.projectId !== null && { project_id: q.projectId }),
    ...(q.ongoing && { only_ongoing: true as const }),
    // 两个必须一起传，毫秒
    ...(q.window && { start_time: q.window.start, end_time: q.window.end }),
  }
  const r = await fetchPageOrLast(body, page, signal)
  if (q.ongoing && !r.rows.every(isOngoing)) throw new ApiError('bad_request', '返回了已结束的报警，当前故障读取异常')
  if (q.projectId !== null && r.rows.some((a) => a.projectId !== q.projectId)) throw new ApiError('bad_request', '返回了其他项目的报警')
  const w = q.window
  if (w && r.rows.some((a) => a.start !== null && (a.start < w.start || a.start > w.end))) throw new ApiError('bad_request', '返回了所选时间范围之外的报警')
  return r
}

/**
 * 当前存在的故障（没有结束时间：end_timestamp 缺失或 0），菜单角标用。projectId 为 null 查所有项目。
 * 由后端按 only_ongoing 筛（ctrl.proto：「仅查询当前故障（没有结束时间 end_timestamp）」，测试服 12/8 实测已生效）。
 */
export const fetchOngoing = (projectId: string | null, page: number, signal?: AbortSignal) =>
  fetchAlarmList({ projectId, ongoing: true, window: null }, page, signal)
