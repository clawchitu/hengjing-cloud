// 操作日志（plan-v2 N4，接口文档 v2 第 12 节 GetOperateLogs）：后端实体 → 页面用的行。
// 后端省略值为 0 的字段（12/8 实测：有的操作项没有 result；控制屏上操作的记录没有 user_name），缺失一律按「没有」处理。

export interface RawOperateContent {
  device_id?: string | number
  device_name?: string
  value?: string
  content?: string
  /** 1 成功，2 失败；缺失或其它值 = 未知 */
  result?: number
  fail_reason?: string
}
export interface RawOperateLog {
  id?: string
  project_id?: string
  log_type?: number
  /** 秒，字符串或数字 */
  operate_time?: string | number
  user_id?: string
  user_name?: string
  content?: RawOperateContent[]
}
export interface RawOperateLogs { entities?: RawOperateLog[]; total?: string | number }

export type LogResult = 'ok' | 'fail' | 'unknown'
export interface LogItem {
  /** content[].content 原样（含首尾空白）；缺失或不是字符串为 '' */
  text: string
  result: LogResult
  /** 只在失败时有意义；后端没给为 '' */
  failReason: string
}
export interface LogRow {
  id: string
  /** 北京时间 YYYY-MM-DD HH:mm:ss；时间缺失、为 0 或不合法时为 null（不显示成 1970 年） */
  time: string | null
  /** 操作人名称；没有为 '' */
  userName: string
  projectId: string
  items: LogItem[]
  /** 有任何一条失败 */
  hasFail: boolean
}
export interface LogPage { rows: LogRow[]; total: number }

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

const FMT = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
/** 秒级时间戳（字符串或数字）→ 北京时间 YYYY-MM-DD HH:mm:ss；缺失、0、负数、非数字返回 null */
export function secondsToBeijing(v: unknown): string | null {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^\d+$/.test(v.trim()))) return null
  const n = Number(v)
  // 上限 1e11 秒（约公元 5138 年）：13 位的毫秒值不当成秒显示成几万年后
  if (!Number.isSafeInteger(n) || n <= 0 || n >= 1e11) return null
  const d = new Date(n * 1000)
  if (Number.isNaN(d.getTime())) return null
  const p = Object.fromEntries(FMT.formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`
}

export const toResult = (v: unknown): LogResult => (v === 1 ? 'ok' : v === 2 ? 'fail' : 'unknown')

function toItem(c: RawOperateContent | null | undefined): LogItem {
  const result = toResult(c?.result)
  // 操作内容原样保留（不去首尾空格、不拼接）；只有不是字符串时才当作没有
  return { text: typeof c?.content === 'string' ? c.content : '', result, failReason: result === 'fail' ? str(c?.fail_reason) : '' }
}

export function toLogRow(e: RawOperateLog, index: number): LogRow {
  const items = Array.isArray(e.content) ? e.content.map(toItem) : []
  return {
    id: str(e.id) || `row-${index}`,
    time: secondsToBeijing(e.operate_time),
    userName: str(e.user_name),
    projectId: str(e.project_id),
    items,
    hasFail: items.some((i) => i.result === 'fail'),
  }
}

/** total 是字符串（int64）；缺失 = 0（后端省略 0）；不合法时退回本页条数，分页不至于坏掉 */
export function toLogPage(raw: RawOperateLogs | null | undefined): LogPage {
  const list = Array.isArray(raw?.entities) ? raw.entities.filter((e): e is RawOperateLog => !!e && typeof e === 'object') : []
  const rows = list.map(toLogRow)
  const t = raw?.total
  const n = t === undefined || t === null || t === '' ? 0 : Number(t)
  const total = Number.isSafeInteger(n) && n >= 0 ? Math.max(n, 0) : rows.length
  return { rows, total }
}

export const LOG_PAGE_SIZE = 20
/** 一条记录里先显示的操作条数；多出的折叠 */
export const LOG_FOLD_AT = 8

export const LOGS_TEXT = {
  loading: '正在加载…',
  failed: '加载失败',
  retryNote: '请稍后重试',
  empty: '暂无操作日志',
  emptyNote: '当前账号下还没有操作记录',
  unknownProject: '未知项目',
  noReason: '未返回原因',
  emptyPage: '这一页没有记录',
} as const
