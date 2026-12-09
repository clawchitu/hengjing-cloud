// 操作日志的两个数据源，按运行时配置 dataSource 选择（与 src/features/weather/source.ts 同样的做法）：
// - real：POST /ctrl/operate-logs { page_options: { page, limit }, project_id? }。只读查询，不是设备下发，不经 guard.ts。
//   只按项目筛（负责人 12/9 加，项目从组织范围的下拉里选；ctrlcb.proto GetOperateLogsRequest 第 2 号，内部 id、精确匹配，测试服 12/9 实测生效）。
//   其他参数不带（负责人 12/8：接口里多出来的参数不用管）。数据范围由后端按账号决定。
// - mock：演示数据（src/mock/logs.ts），不发请求。交付包（__HJC_MOCK__ = false）里恒为 real。
import { isMockMode } from '@/api/config'
import { ApiError } from '@/api/errors'
import { request } from '@/api/http'
import { mockOperateLogs } from '@/mock/logs'
import { toLogPage, type LogPage, type RawOperateLogs } from './model'

export const OPERATE_LOGS_PATH = '/ctrl/operate-logs'
/** permission_paths 里的写法 */
export const OPERATE_LOGS_ROUTE = '/v1/ctrl/operate-logs'

export interface LogsSource {
  readonly kind: 'real' | 'mock'
  /** projectId：内部 id；null 不按项目筛 */
  page(page: number, limit: number, projectId: string | null, signal?: AbortSignal): Promise<LogPage>
}

export const realSource: LogsSource = {
  kind: 'real',
  page: async (page, limit, projectId, signal) => {
    const r = toLogPage(await request<RawOperateLogs>(OPERATE_LOGS_PATH, { body: { page_options: { page, limit }, ...(projectId !== null && { project_id: projectId }) }, signal }))
    // 后端没按项目筛（混进了别的项目），条数和列表都不可信，按读取失败处理
    if (projectId !== null && r.rows.some((x) => x.projectId !== projectId)) throw new ApiError('bad_request', '返回了其他项目的操作日志')
    return r
  },
}
const mockSource: LogsSource = {
  kind: 'mock',
  page: async (page, limit, projectId) => toLogPage(mockOperateLogs(page, limit, projectId)),
}
export const logsSource = (): LogsSource => (__HJC_MOCK__ && isMockMode() ? mockSource : realSource)
