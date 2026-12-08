// 操作日志的两个数据源，按运行时配置 dataSource 选择（与 src/features/weather/source.ts 同样的做法）：
// - real：POST /ctrl/operate-logs { page_options: { page, limit } }。只读查询，不是设备下发，不经 guard.ts。
//   只带分页，不带任何筛选参数（负责人 12/8：页面只要列表和分页；数据范围由后端按账号决定）。
// - mock：演示数据（src/mock/logs.ts），不发请求。交付包（__HJC_MOCK__ = false）里恒为 real。
import { isMockMode } from '@/api/config'
import { request } from '@/api/http'
import { mockOperateLogs } from '@/mock/logs'
import { toLogPage, type LogPage, type RawOperateLogs } from './model'

export const OPERATE_LOGS_PATH = '/ctrl/operate-logs'
/** permission_paths 里的写法 */
export const OPERATE_LOGS_ROUTE = '/v1/ctrl/operate-logs'

export interface LogsSource {
  readonly kind: 'real' | 'mock'
  page(page: number, limit: number, signal?: AbortSignal): Promise<LogPage>
}

export const realSource: LogsSource = {
  kind: 'real',
  page: async (page, limit, signal) => toLogPage(await request<RawOperateLogs>(OPERATE_LOGS_PATH, { body: { page_options: { page, limit } }, signal })),
}
const mockSource: LogsSource = {
  kind: 'mock',
  page: async (page, limit) => toLogPage(mockOperateLogs(page, limit)),
}
export const logsSource = (): LogsSource => (__HJC_MOCK__ && isMockMode() ? mockSource : realSource)
