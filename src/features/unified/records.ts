// 统一控制的执行记录（POST /ctrl/unified-ctrls-records，docs/api/接口文档.md 11.2）。
//
// 12/8 需求（docs/requirements-1208、docs/plan-v2.md 4.2）：「最近一次执行结果」直接显示后端的执行记录，前端不再自己读设备状态去判断。
// 状态只有后端的四种：等待中、成功、失败、超时；失败和超时在状态下面显示记录里的 message（后端给的原因）。
// - 下发后：按 batch_id 取这一批的全部记录（分页取完），见 batch.ts 的轮询。
// - 进页面：查当前账号最近的一条记录（operator_id，接口按时间倒序），再按它的 batch_id 取整批。
import { getUnifiedCtrlsRecords } from '@/api/ctrl'

export type RecordResult = 'pending' | 'success' | 'failure' | 'timeout' | 'unknown'

/** result：数字 1–4、数字字符串、或以 WAITING / PENDING / SUCCESS / FAIL(ED|URE) / TIMEOUT 结尾的枚举名；其余（含 0、缺省）认不出 */
export function normalizeResult(v: unknown): RecordResult {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN
  if (n === 1) return 'pending'
  if (n === 2) return 'success'
  if (n === 3) return 'failure'
  if (n === 4) return 'timeout'
  if (typeof v !== 'string') return 'unknown'
  const s = v.trim().toUpperCase()
  if (/(^|_)(WAITING|PENDING)$/.test(s)) return 'pending'
  if (/(^|_)SUCCESS$/.test(s)) return 'success'
  if (/(^|_)(FAIL|FAILED|FAILURE)$/.test(s)) return 'failure'
  if (/(^|_)TIMEOUT$/.test(s)) return 'timeout'
  return 'unknown'
}

/** 记录里的原因（message，失败 / 超时时显示在状态下面）：后端给什么显示什么，不截断、不合并空白，只去掉首尾空白 */
export const rawMessage = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** 单行显示的文字（项目名、认不出的状态原值）：去控制字符、合并空白、截断 80 字 */
export function cleanMessage(v: unknown): string {
  if (typeof v !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return s.length > 80 ? s.slice(0, 80) + '…' : s
}

/**
 * 记录的 operate_time（"yyyy-MM-dd HH:mm:ss"）：后端 11/26 确认是 UTC、不带时区，由前端转换。按 UTC 解析，转成北京时间
 * （Asia/Shanghai）同样格式；格式不对返回 null（结果表显示「—」）
 */
export function utcToBeijing(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(v.trim()) : null
  if (!m) return null
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  if (!Number.isFinite(t)) return null
  const d = new Date(t)
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3] || d.getUTCHours() !== +m[4] || d.getUTCMinutes() !== +m[5] || d.getUTCSeconds() !== +m[6]) return null
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
}

/** 结果表的一行：一条执行记录 */
export interface RecordRow {
  id: string
  batchId: string
  projectId: string
  projectName: string
  projectCode: string
  /** 操作人 id（只用来确认「最近一批」确实是当前账号的，不显示） */
  operatorId: string
  result: RecordResult
  /** 状态原值（认不出时照它显示） */
  rawResult: string
  message: string
  /** 操作时间（已转北京时间）；没有或格式不对为 null */
  at: string | null
}

const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')

/** 回包 → 行（按接口返回的顺序）；不是对象的条目丢掉 */
export function toRecordRows(reply: unknown): RecordRow[] {
  const list = (reply as { records?: unknown } | null)?.records
  return (Array.isArray(list) ? list : []).filter((r): r is Record<string, unknown> => !!r && typeof r === 'object').map((r) => ({
    id: text(r.id), batchId: text(r.batch_id), projectId: text(r.project_id), projectName: cleanMessage(r.project_name), projectCode: text(r.project_code), operatorId: text(r.operator_id),
    result: normalizeResult(r.result), rawResult: cleanMessage(text(r.result)), message: rawMessage(r.message), at: utcToBeijing(r.operate_time),
  }))
}

/** 状态显示：后端的四种；认不出的照原值显示（没有原值显示「—」） */
export const RESULT_LABEL: Readonly<Record<Exclude<RecordResult, 'unknown'>, string>> = Object.freeze({ pending: '等待中', success: '成功', failure: '失败', timeout: '超时' })
export const resultLabel = (r: Pick<RecordRow, 'result' | 'rawResult'>): string => (r.result === 'unknown' ? r.rawResult || '—' : RESULT_LABEL[r.result])

/** 还有「等待中」的记录 */
export const hasPending = (rows: readonly RecordRow[]): boolean => rows.some((r) => r.result === 'pending')

/** 记录轮询：发出后 1 秒查第一次，之后上一次返回后隔 2.5 秒；单次 5 秒超时；窗口 35 秒（后端 30 秒判超时，留 5 秒余量） */
export const RECORD_FIRST_MS = 1_000
export const RECORD_EVERY_MS = 2_500
export const RECORD_REQUEST_MS = 5_000
export const RECORD_WINDOW_MS = 35_000
/** 一页的条数、最多翻的页数（一批最多多少个项目文档没写，按分页取完；翻到上限就停） */
export const RECORD_PAGE_SIZE = 100
export const RECORD_MAX_PAGES = 20

export type RecordFilter = { page_options: { page: number; limit: number }; batch_id?: string; operator_id?: string }
export type RecordQuery = (filter: RecordFilter, signal: AbortSignal) => Promise<unknown>
const defaultQuery: RecordQuery = (f, s) => getUnifiedCtrlsRecords(f, s, RECORD_REQUEST_MS)

/** 一个批次的全部记录（分页取完）；只认 batch_id 对得上的 */
export async function fetchBatch(batchId: string, signal: AbortSignal, query: RecordQuery = defaultQuery): Promise<RecordRow[]> {
  const out: RecordRow[] = []
  for (let page = 1; page <= RECORD_MAX_PAGES; page++) {
    const reply = await query({ page_options: { page, limit: RECORD_PAGE_SIZE }, batch_id: batchId }, signal)
    const got = toRecordRows(reply)
    out.push(...got.filter((r) => r.batchId === batchId))
    const total = Number((reply as { total?: unknown } | null)?.total)
    if (got.length < RECORD_PAGE_SIZE || (Number.isFinite(total) && page * RECORD_PAGE_SIZE >= total)) break
  }
  return out
}

/** 当前账号最近的一批：先取最近一条记录，再按它的 batch_id 取整批；没有记录返回 null */
export async function fetchLatestBatch(operatorId: string, signal: AbortSignal, query: RecordQuery = defaultQuery): Promise<{ batchId: string; rows: RecordRow[] } | null> {
  if (!operatorId) return null
  const first = toRecordRows(await query({ page_options: { page: 1, limit: 1 }, operator_id: operatorId }, signal))[0]
  // 接口没按操作人过滤（返回了别人的记录）时不显示：宁可空着，也不把别的账号的批次当成自己的
  if (!first || !first.batchId || first.operatorId !== operatorId) return null
  return { batchId: first.batchId, rows: await fetchBatch(first.batchId, signal, query) }
}
