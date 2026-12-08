// 控制屏报警（POST /device-alarms，docs/requirements-1208 接口文档 v2 第 14 节、ctrl.proto）的字段映射。
// 12/7 实测：timestamp、end_timestamp 是 13 位毫秒的字符串；值为 0 的字段后端会省略；content 可能缺失。
// 只取需求文档要的几项。status 是「处理状态」，和故障结没结束无关，不用。
import { ApiError } from '@/api/errors'

export interface RawAlarm {
  id?: string
  project_id?: string
  timestamp?: string | number
  end_timestamp?: string | number
  device_info?: string
  content?: string
}
export interface RawAlarms { device_alarm_entities?: RawAlarm[]; total?: string | number }

export interface Alarm {
  key: string
  projectId: string
  device: string
  content: string
  /** 毫秒；缺失或 0 为 null */
  start: number | null
  /** 毫秒；null = 还没结束 */
  end: number | null
}

const DASH = '—'
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
/** 缺失、0 → null；写了值但不是正整数的是坏数据，报错，免得把坏的结束时间当成「没结束」 */
function ms(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < 0 || n > 8.64e15 - 8 * 3_600_000) throw new ApiError('server', '报警时间格式不对')
  return n || null
}

export function toAlarm(e: RawAlarm, i: number): Alarm {
  return {
    key: str(e.id) || `#${i}`,
    projectId: str(e.project_id),
    device: str(e.device_info) || DASH,
    content: str(e.content) || DASH,
    start: ms(e.timestamp),
    end: ms(e.end_timestamp),
  }
}

export interface AlarmPage { rows: Alarm[]; total: number }

/** 空列表时后端省略两个字段（{}）。条数和列表对不上一律报错，不能当成「没有报警」 */
export function toAlarmPage(r: RawAlarms | null | undefined): AlarmPage {
  if (!r || typeof r !== 'object') throw new ApiError('server', '报警数据格式不对')
  const list = r.device_alarm_entities ?? []
  const total = Number(r.total ?? 0)
  if (!Array.isArray(list) || !Number.isSafeInteger(total) || total < list.length) throw new ApiError('server', '报警数据格式不对')
  return { rows: list.map(toAlarm), total }
}

export const isOngoing = (a: Alarm) => a.end === null
