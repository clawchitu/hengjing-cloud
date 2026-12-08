// 统一控制的规则与校验（纯函数，不发请求）。
// - app_code 决定温度设定是否可用（黑名单，负责人 11/26 08:47；后端 12/8：8 按 1）：12 不可用；缺失不可用；其他都可用。口径只在 src/data/org/capabilities.ts。
// - 项目离线不允许下发。
// - 组装 203 Query 一律走 ctrl.ts 的 buildUnifiedCtrlSet()：不改的开关、温度填 -1；不改的运行模式填 0（枚举 OPERATION_MODE_NONE「不变」，
//   11/25 真机确认）。运行模式 -1 不在枚举里（传 -1 后端报 unknown enum、504、没执行），传进来按无效拒绝。
import { buildUnifiedCtrlSet, MODE_UNCHANGED, type WriteQuery } from '@/api/ctrl'
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '@/api/gen/ctrl200_pb.js'
import { OPERATING_MODES, UNCHANGED } from '@/api/values'
import { capabilitiesOf } from '@/data/org/capabilities'
import {
  DEFAULT_TEMP_RANGE, MODE_OPTIONS, SWITCH_OFF, SWITCH_ON, TEXT,
  type SwitchValue, type TempRange,
} from './constants'

/** 一个目标项目的信息（由 batch.ts 的 contextOf 从项目数据得到） */
export interface UnifiedContext {
  /** 后端项目 id（ctrl 请求的 project_id） */
  projectId: string
  /** 项目编号（界面上的「项目 ID」，如 240829001） */
  projectCode: string
  projectName?: string
  /** 项目 app_code；缺失按未知处理 */
  appCode: number | null | undefined
  /** 在线状态；只有 true 才算在线（online 缺失即离线，见实测记录 Q9） */
  online: boolean | null | undefined
  /** 后端给出的设定温度范围（以后才有）；缺失回退 16/30/0.5 */
  tempRange?: Partial<TempRange> | null
}

/** 用户在界面上选的改动；没给的项就是「不变」 */
export interface UnifiedDraft {
  systemSwitch?: SwitchValue
  systemMode?: Mode
  roomSwitch?: SwitchValue
  roomTemp?: number
}

export type TempAvailability = { enabled: true } | { enabled: false; reason: string }

/** 按 app_code 判断温度设定是否可用 */
export function tempAvailability(appCode: number | null | undefined): TempAvailability {
  const caps = capabilitiesOf(appCode)
  if (caps.roomTemp) return { enabled: true }
  return { enabled: false, reason: caps.appCode === 0 ? TEXT.tempDisabledUnknownApp : TEXT.tempDisabledByApp }
}

const validNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 后端范围优先，逐项回退默认值；范围不合理（min ≥ max、step ≤ 0）整体回退默认值 */
export function resolveTempRange(r?: Partial<TempRange> | null): TempRange {
  const min = validNum(r?.min) ? r.min : DEFAULT_TEMP_RANGE.min
  const max = validNum(r?.max) ? r.max : DEFAULT_TEMP_RANGE.max
  const step = validNum(r?.step) ? r.step : DEFAULT_TEMP_RANGE.step
  if (!(min < max) || !(step > 0)) return { ...DEFAULT_TEMP_RANGE }
  return { min, max, step }
}

/** 设定温度校验；合法返回 null，否则返回文案 */
export function checkTemp(v: unknown, range: TempRange = DEFAULT_TEMP_RANGE): string | null {
  if (!validNum(v)) return TEXT.tempNotNumber
  if (v < range.min || v > range.max) return TEXT.tempOutOfRange(range)
  const k = (v - range.min) / range.step
  if (Math.abs(k - Math.round(k)) > 1e-9) return TEXT.tempBadStep(range)
  return null
}

/** 把温度收进范围并对齐步进（给 −/+ 步进器用） */
export function clampTemp(v: number, range: TempRange = DEFAULT_TEMP_RANGE): number {
  const x = Math.min(range.max, Math.max(range.min, validNum(v) ? v : range.min))
  const k = Math.round((x - range.min) / range.step)
  return Math.min(range.max, +(range.min + k * range.step).toFixed(6))
}

const isSwitch = (v: unknown): v is SwitchValue => v === SWITCH_ON || v === SWITCH_OFF
/** 可选模式集合以 src/api/values.ts 的 OPERATING_MODES 为准（写入口的最后防线用同一份）；MODE_OPTIONS 与它一致由测试钉住 */
const MODE_VALUES = OPERATING_MODES

/** 校验问题的固定代码（日志只记代码，不记文案） */
export type IssueCode =
  | 'NO_PROJECT' | 'OFFLINE' | 'BAD_SWITCH' | 'BAD_MODE' | 'TEMP_DISABLED' | 'TEMP_INVALID' | 'NO_CHANGES'
export interface Issue { code: IssueCode; message: string }

export type Validation = { ok: true; query: WriteQuery<203> } | { ok: false; errors: string[]; issues: Issue[] }

/** 下发前的完整校验，通过时给出组装好的 203 Query（不改的开关、温度为 -1，运行模式为 0） */
export function validateUnified(draft: UnifiedDraft, ctx: UnifiedContext | null | undefined): Validation {
  const issues: Issue[] = []
  const add = (code: IssueCode, message: string) => { issues.push({ code, message }) }
  const fail = (): Validation => ({ ok: false, errors: issues.map((i) => i.message), issues })
  if (!ctx || !ctx.projectId) { add('NO_PROJECT', TEXT.noProject); return fail() }
  if (ctx.online !== true) add('OFFLINE', TEXT.offline)

  const d = draft ?? {}
  if (d.systemSwitch !== undefined && !isSwitch(d.systemSwitch)) add('BAD_SWITCH', TEXT.badSwitch(TEXT.systemSwitch))
  if (d.roomSwitch !== undefined && !isSwitch(d.roomSwitch)) add('BAD_SWITCH', TEXT.badSwitch(TEXT.roomSwitch))
  // 不改运行模式就不给这一项（或给 0 = MODE_UNCHANGED）；-1 和其他枚举外的值按无效拒绝
  if (d.systemMode !== undefined && d.systemMode !== MODE_UNCHANGED && !MODE_VALUES.has(d.systemMode)) add('BAD_MODE', TEXT.badMode)
  if (d.roomTemp !== undefined) {
    const avail = tempAvailability(ctx.appCode)
    if (!avail.enabled) add('TEMP_DISABLED', avail.reason)
    else {
      const e = checkTemp(d.roomTemp, resolveTempRange(ctx.tempRange))
      if (e) add('TEMP_INVALID', e)
    }
    // 后端 11/25 答复第 16 条：统一控制下发温度时，房间关着温度也会生效（不会把房间打开，开启后按此温度运行）。
    // 所以房间关着、或这次同时关房间，都可以设温度，不拦
  }

  const query = buildUnifiedCtrlSet({
    systemSwitch: d.systemSwitch,
    systemMode: d.systemMode === MODE_UNCHANGED ? undefined : d.systemMode,
    roomSwitch: d.roomSwitch,
    roomTemp: d.roomTemp,
  })
  if (!changedFields(query).length) add('NO_CHANGES', TEXT.noChanges)

  return issues.length ? fail() : { ok: true, query }
}

/** 确认弹窗里逐项列出将下发的值（只列有改动的项） */
export function describeQuery(q: WriteQuery<203>): Array<{ label: string; value: string }> {
  const sw = (v: number) => (v === SWITCH_ON ? TEXT.on : TEXT.off)
  const out: Array<{ label: string; value: string }> = []
  if (q.systemSwitch !== UNCHANGED) out.push({ label: TEXT.systemSwitch, value: sw(q.systemSwitch) })
  if (q.systemMode !== MODE_UNCHANGED) out.push({ label: TEXT.systemMode, value: MODE_OPTIONS.find((o) => o.value === q.systemMode)?.label ?? String(q.systemMode) })
  if (q.roomSwitch !== UNCHANGED) out.push({ label: TEXT.roomSwitch, value: sw(q.roomSwitch) })
  if (q.roomTemp !== UNCHANGED) out.push({ label: TEXT.roomTemp, value: `${q.roomTemp}${TEXT.tempUnit}` })
  return out
}

/** 203 / 批量下发里页面会改的字段（日志、改动判定用） */
export type UnifiedField = 'systemSwitch' | 'systemMode' | 'roomSwitch' | 'roomTemp'
export const UNIFIED_FIELDS: readonly UnifiedField[] = ['systemSwitch', 'systemMode', 'roomSwitch', 'roomTemp']

/** 203 某个字段是不是「不变」：运行模式是枚举，不变是 0（MODE_UNCHANGED）；开关、温度不变是 -1 */
export const isUnchanged203 = (k: UnifiedField, v: number): boolean => v === (k === 'systemMode' ? MODE_UNCHANGED : UNCHANGED)

/** 本次下发改了哪些字段（不变的不算：运行模式 0，其余 -1） */
export function changedFields(q: WriteQuery<203>): UnifiedField[] {
  return UNIFIED_FIELDS.filter((k) => !isUnchanged203(k, q[k]))
}
