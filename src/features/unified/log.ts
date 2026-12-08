// 统一控制的下发日志（脱敏）。只记：事件、固定的结果码、ApiError 的 kind、改了哪些字段（字段名）、项目编号
// （code，下发测试记录要靠它对照，经 Chitu 决定保留）。不记项目 id。不记任何错误原文、文案、下发的值、user_id、令牌、批次号、执行记录内容。
// makeEntry() 对每一项按白名单过滤，调用方传了别的东西也进不了日志。
import type { ApiErrorKind } from '@/api/errors'
import { UNIFIED_FIELDS, type IssueCode, type UnifiedField } from './rules'

/** confirm 确认下发、cancel 取消、blocked 校验不过、send 开始发送、sent 已受理（拿到批次号）、failure 未下发或被拒、no-reply 发送无应答、records 执行记录轮询结束 */
export type UnifiedLogEvent = 'confirm' | 'cancel' | 'blocked' | 'send' | 'sent' | 'failure' | 'no-reply' | 'records'

/** 流程里的固定代码 */
export type FlowCode =
  | 'NOT_SENT' | 'REJECTED' | 'NO_REPLY' | 'NO_BATCH' | 'ABORTED' | 'ACCOUNT' | 'REFRESH_FAILED' | 'PROJECT_CHANGED' | 'LOCK_BUSY'
  | 'DONE' | 'PENDING' | 'READ_FAILED' | 'MIXED_FORMS'
export type LogCode = FlowCode | IssueCode

const LOG_CODES = new Set<string>([
  'NOT_SENT', 'REJECTED', 'NO_REPLY', 'NO_BATCH', 'ABORTED', 'ACCOUNT', 'REFRESH_FAILED', 'PROJECT_CHANGED', 'LOCK_BUSY', 'DONE', 'PENDING', 'READ_FAILED', 'MIXED_FORMS',
  'NO_PROJECT', 'OFFLINE', 'BAD_SWITCH', 'BAD_MODE', 'TEMP_DISABLED', 'TEMP_INVALID', 'NO_CHANGES',
  'MODE_NOT_FOR_APP', 'ROOM_NOT_FOR_APP', 'FRESH_NOT_FOR_APP', 'BAD_CONTROL_TYPE', 'DEW_INVALID', 'HUMIDITY_INVALID', 'CONTROL_TYPE_REQUIRED', 'BAD_QUERY',
] satisfies LogCode[])
const ERROR_KINDS = new Set<string>([
  'unauthenticated', 'forbidden', 'unavailable', 'timeout', 'network', 'bad_request', 'server', 'ctrl', 'write_blocked', 'aborted',
] satisfies ApiErrorKind[])
const EVENTS = new Set<string>(['confirm', 'cancel', 'blocked', 'send', 'sent', 'failure', 'no-reply', 'records'] satisfies UnifiedLogEvent[])
const FIELDS = new Set<string>(UNIFIED_FIELDS)
/** 项目编号：只允许数字（如 240829001），其他一律不记 */
const PROJECT_CODE = /^\d{1,20}$/

export interface UnifiedLogEntry {
  event: UnifiedLogEvent
  at: string
  /** 本批的项目编号 */
  projectCodes?: string[]
  codes?: LogCode[]
  /** 出错时 ApiError 的 kind；不是 ApiError 记 'other' */
  errorKind?: ApiErrorKind | 'other'
  /** 下发了哪些字段 */
  fields?: UnifiedField[]
}

export type UnifiedLogger = (entry: UnifiedLogEntry) => void

export interface EntryInput {
  projectCodes?: readonly string[]
  codes?: readonly string[]
  error?: unknown
  fields?: readonly string[]
}

/** 错误对象 → 只取 kind（白名单），其余丢弃 */
export function errorKindOf(e: unknown): ApiErrorKind | 'other' | undefined {
  if (e === undefined || e === null) return undefined
  const k = (e as { kind?: unknown }).kind
  return typeof k === 'string' && ERROR_KINDS.has(k) ? (k as ApiErrorKind) : 'other'
}

export function makeEntry(event: UnifiedLogEvent, p: EntryInput = {}, now = new Date()): UnifiedLogEntry {
  const e: UnifiedLogEntry = { event: EVENTS.has(event) ? event : ('blocked' as UnifiedLogEvent), at: now.toISOString() }
  const pcs = [...new Set((p.projectCodes ?? []).map(String).filter((c) => PROJECT_CODE.test(c)))]
  if (pcs.length) e.projectCodes = pcs
  const codes = [...new Set((p.codes ?? []).filter((c) => LOG_CODES.has(c)))] as LogCode[]
  if (codes.length) e.codes = codes
  const kind = errorKindOf(p.error)
  if (kind) e.errorKind = kind
  const fields = [...new Set((p.fields ?? []).filter((f) => FIELDS.has(f)))] as UnifiedField[]
  if (fields.length) e.fields = fields
  return e
}

/** 默认日志：打到控制台 */
export const consoleLogger: UnifiedLogger = (entry) => { console.info('[unified-ctrl]', JSON.stringify(entry)) }
