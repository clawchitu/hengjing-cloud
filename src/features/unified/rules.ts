// 统一控制的规则与校验（纯函数，不发请求）。
// - app_code 决定用哪套表单（12/8 需求，docs/plan-v2.md 4.1；口径只在 src/data/org/capabilities.ts 的 unifiedForm）：
//   general（1、8、其他、缺失）、nine（9）有房间开关和房间温度；air（12）没有，多了新风机开关、控制类型、露点、湿度。
//   每套表单的运行模式不同（src/api/values.ts 的 UNIFIED_FORM_MODES）。不在这套表单里的设置、模式一律拒绝。
// - 温度设定：缺失 app_code 时仍不可用（后端没答缺失怎么处理，保持现状）。
// - 新风 5 项（只有 air）：设了露点，控制类型须是露点控制；设了湿度，控制类型须是湿度控制（后端 12/8：设了露点或湿度，控制类型必传）。
//   控制类型按运行模式限制（12/14 需求）：除湿两种都行，供热、加湿只有湿度控制，通风不能选；模式不变不限制，页面提示只在除湿等模式下生效。
//   风速（12/14 新增）：低 / 高 / 自动，同新风页运行设置。
// - 项目离线不允许下发。
// - 组装 203 Query 一律走 ctrl.ts 的 buildUnifiedCtrlSet()：不改的开关、温度填 -1；不改的运行模式填 0（枚举 OPERATION_MODE_NONE「不变」，
//   11/25 真机确认）。运行模式 -1 不在枚举里（传 -1 后端报 unknown enum、504、没执行），传进来按无效拒绝。
import { buildUnifiedCtrlSet, MODE_UNCHANGED, type WriteQuery } from '@/api/ctrl'
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '@/api/gen/ctrl200_pb.js'
import { CONTROL_TYPE_DEW, CONTROL_TYPE_HUMIDITY, UNCHANGED, UNIFIED_DEW_RANGE, UNIFIED_FORM_MODES, UNIFIED_HUMIDITY_RANGE, WIND_SPEEDS, checkUnifiedValues, controlTypesForMode, type SetRange, type UnifiedForm } from '@/api/values'
import { capabilitiesOf } from '@/data/org/capabilities'
import {
  DEFAULT_TEMP_RANGE, MODE_LABEL, SWITCH_OFF, SWITCH_ON, TEXT, WIND_LABEL,
  type ControlTypeValue, type SwitchValue, type TempRange,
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
  /** 以下 5 项只有独立空气系统（app_code 12）的表单有 */
  freshSwitch?: SwitchValue
  controlType?: ControlTypeValue
  dewPoint?: number
  humiditySet?: number
  /** 风速：0 低，1 高，2 自动（12/14 新增） */
  windSpeed?: number
}

/** 一个项目用哪套表单 */
export const formOf = (appCode: number | string | null | undefined): UnifiedForm => capabilitiesOf(appCode).unifiedForm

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

/** 露点、湿度设定值校验（范围和步进）；合法返回 null */
export function checkSetValue(v: unknown, r: SetRange): boolean {
  if (!validNum(v) || v < r.min || v > r.max) return false
  const k = (v - r.min) / r.step
  return Math.abs(k - Math.round(k)) <= 1e-9
}
/** 把露点、湿度收进范围并对齐步进（给 −/+ 步进器用） */
export function clampSetValue(v: number, r: SetRange): number {
  const x = Math.min(r.max, Math.max(r.min, validNum(v) ? v : r.min))
  return Math.min(r.max, +(r.min + Math.round((x - r.min) / r.step) * r.step).toFixed(6))
}

/** 校验问题的固定代码（日志只记代码，不记文案） */
export type IssueCode =
  | 'NO_PROJECT' | 'OFFLINE' | 'BAD_SWITCH' | 'BAD_MODE' | 'TEMP_DISABLED' | 'TEMP_INVALID' | 'NO_CHANGES'
  | 'MODE_NOT_FOR_APP' | 'ROOM_NOT_FOR_APP' | 'FRESH_NOT_FOR_APP' | 'BAD_CONTROL_TYPE' | 'DEW_INVALID' | 'HUMIDITY_INVALID' | 'CONTROL_TYPE_REQUIRED'
  | 'CONTROL_TYPE_NOT_FOR_MODE' | 'BAD_WIND_SPEED' | 'BAD_QUERY'
export interface Issue { code: IssueCode; message: string }

export type Validation = { ok: true; query: WriteQuery<203> } | { ok: false; errors: string[]; issues: Issue[] }

/** 下发前的完整校验，通过时给出组装好的 203 Query（不改的开关、温度、新风 5 项为 -1，运行模式为 0） */
export function validateUnified(draft: UnifiedDraft, ctx: UnifiedContext | null | undefined): Validation {
  const issues: Issue[] = []
  const add = (code: IssueCode, message: string) => { issues.push({ code, message }) }
  const fail = (): Validation => ({ ok: false, errors: issues.map((i) => i.message), issues })
  if (!ctx || !ctx.projectId) { add('NO_PROJECT', TEXT.noProject); return fail() }
  if (ctx.online !== true) add('OFFLINE', TEXT.offline)

  const d = draft ?? {}
  if (d.systemSwitch !== undefined && !isSwitch(d.systemSwitch)) add('BAD_SWITCH', TEXT.badSwitch(TEXT.systemSwitch))
  if (d.roomSwitch !== undefined && !isSwitch(d.roomSwitch)) add('BAD_SWITCH', TEXT.badSwitch(TEXT.roomSwitch))
  const form = formOf(ctx.appCode)
  const air = form === 'air'
  // 不改运行模式就不给这一项（或给 0 = MODE_UNCHANGED）；-1 和其他枚举外的值按无效拒绝；枚举里有、但这套表单没有的模式也拒绝
  if (d.systemMode !== undefined && d.systemMode !== MODE_UNCHANGED) {
    if (MODE_LABEL[d.systemMode] === undefined) add('BAD_MODE', TEXT.badMode)
    else if (!UNIFIED_FORM_MODES[form].includes(d.systemMode)) add('MODE_NOT_FOR_APP', TEXT.modeNotForApp)
  }
  // 这套表单里没有的设置项：给了就拒绝（不悄悄丢掉）
  if (air && (d.roomSwitch !== undefined || d.roomTemp !== undefined)) add('ROOM_NOT_FOR_APP', TEXT.roomNotForApp)
  const freshGiven = d.freshSwitch !== undefined || d.controlType !== undefined || d.dewPoint !== undefined || d.humiditySet !== undefined || d.windSpeed !== undefined
  if (!air && freshGiven) add('FRESH_NOT_FOR_APP', TEXT.freshNotForApp)
  if (air) {
    if (d.freshSwitch !== undefined && !isSwitch(d.freshSwitch)) add('BAD_SWITCH', TEXT.badSwitch(TEXT.freshSwitch))
    if (d.controlType !== undefined && d.controlType !== CONTROL_TYPE_DEW && d.controlType !== CONTROL_TYPE_HUMIDITY) add('BAD_CONTROL_TYPE', TEXT.badControlType)
    else if (d.controlType !== undefined && d.systemMode !== undefined) {
      // 12/14 需求：供热、加湿只能湿度控制，通风不能选控制类型（模式不变不限制，页面另给提示）
      const allowed = controlTypesForMode(d.systemMode)
      if (allowed && !allowed.includes(d.controlType)) add('CONTROL_TYPE_NOT_FOR_MODE', TEXT.controlTypeNotForMode(MODE_LABEL[d.systemMode] ?? String(d.systemMode)))
    }
    if (d.windSpeed !== undefined && !WIND_SPEEDS.includes(d.windSpeed)) add('BAD_WIND_SPEED', TEXT.badWindSpeed)
    if (d.dewPoint !== undefined) {
      if (!checkSetValue(d.dewPoint, UNIFIED_DEW_RANGE)) add('DEW_INVALID', TEXT.dewRange(UNIFIED_DEW_RANGE))
      if (d.controlType !== CONTROL_TYPE_DEW) add('CONTROL_TYPE_REQUIRED', TEXT.dewNeedsControl)
    }
    if (d.humiditySet !== undefined) {
      if (!checkSetValue(d.humiditySet, UNIFIED_HUMIDITY_RANGE)) add('HUMIDITY_INVALID', TEXT.humidityRange(UNIFIED_HUMIDITY_RANGE))
      if (d.controlType !== CONTROL_TYPE_HUMIDITY) add('CONTROL_TYPE_REQUIRED', TEXT.humidityNeedsControl)
    }
  }
  if (!air && d.roomTemp !== undefined) {
    const avail = tempAvailability(ctx.appCode)
    if (!avail.enabled) add('TEMP_DISABLED', avail.reason)
    else {
      const e = checkTemp(d.roomTemp, resolveTempRange(ctx.tempRange))
      if (e) add('TEMP_INVALID', e)
    }
    // 后端 11/25 答复第 16 条：统一控制下发温度时，房间关着温度也会生效（不会把房间打开，开启后按此温度运行）。
    // 所以房间关着、或这次同时关房间，都可以设温度，不拦
  }

  // 已经有问题就不组装（不合规的值不进 Query）
  if (issues.length) return fail()
  const query = buildUnifiedCtrlSet({
    systemSwitch: d.systemSwitch,
    systemMode: d.systemMode === MODE_UNCHANGED ? undefined : d.systemMode,
    roomSwitch: d.roomSwitch,
    roomTemp: d.roomTemp,
    freshDehumidifierSwitch: d.freshSwitch,
    controlType: d.controlType,
    dewPoint: d.dewPoint,
    humiditySet: d.humiditySet,
    windSpeed: d.windSpeed,
  })
  if (!changedFields(query).length) add('NO_CHANGES', TEXT.noChanges)
  // 和写入口同一份取值规则再对一遍（上面逐项查过，这里不该再出问题；出了就是两处口径不一致，不发）
  const bad = checkUnifiedValues(query, form)
  if (bad) add('BAD_QUERY', bad)

  return issues.length ? fail() : { ok: true, query }
}

/** 确认弹窗里逐项列出将下发的值（只列有改动的项） */
export function describeQuery(q: WriteQuery<203>): Array<{ label: string; value: string }> {
  const sw = (v: number) => (v === SWITCH_ON ? TEXT.on : TEXT.off)
  const out: Array<{ label: string; value: string }> = []
  if (q.systemSwitch !== UNCHANGED) out.push({ label: TEXT.systemSwitch, value: sw(q.systemSwitch) })
  if (q.systemMode !== MODE_UNCHANGED) out.push({ label: TEXT.systemMode, value: MODE_LABEL[q.systemMode] ?? String(q.systemMode) })
  if (q.roomSwitch !== UNCHANGED) out.push({ label: TEXT.roomSwitch, value: sw(q.roomSwitch) })
  if (q.roomTemp !== UNCHANGED) out.push({ label: TEXT.roomTemp, value: `${q.roomTemp}${TEXT.tempUnit}` })
  if (q.freshDehumidifierSwitch !== UNCHANGED) out.push({ label: TEXT.freshSwitch, value: sw(q.freshDehumidifierSwitch) })
  if (q.controlType !== UNCHANGED) out.push({ label: TEXT.controlType, value: q.controlType === CONTROL_TYPE_DEW ? TEXT.controlDew : TEXT.controlHumidity })
  if (q.dewPoint !== UNCHANGED) out.push({ label: TEXT.dewPoint, value: `${q.dewPoint.toFixed(1)}${TEXT.dewUnit}` })
  if (q.humiditySet !== UNCHANGED) out.push({ label: TEXT.humiditySet, value: `${q.humiditySet}${TEXT.humidityUnit}` })
  if (q.windSpeed !== UNCHANGED) out.push({ label: TEXT.windSpeed, value: WIND_LABEL[q.windSpeed] ?? String(q.windSpeed) })
  return out
}

/** 203 / 批量下发里页面会改的字段（日志、改动判定用） */
export type UnifiedField = 'systemSwitch' | 'systemMode' | 'roomSwitch' | 'roomTemp' | 'freshDehumidifierSwitch' | 'controlType' | 'dewPoint' | 'humiditySet' | 'windSpeed'
export const UNIFIED_FIELDS: readonly UnifiedField[] = ['systemSwitch', 'systemMode', 'roomSwitch', 'roomTemp', 'freshDehumidifierSwitch', 'controlType', 'dewPoint', 'humiditySet', 'windSpeed']

/** 203 某个字段是不是「不变」：运行模式是枚举，不变是 0（MODE_UNCHANGED）；开关、温度不变是 -1 */
export const isUnchanged203 = (k: UnifiedField, v: number): boolean => v === (k === 'systemMode' ? MODE_UNCHANGED : UNCHANGED)

/** 本次下发改了哪些字段（不变的不算：运行模式 0，其余 -1） */
export function changedFields(q: WriteQuery<203>): UnifiedField[] {
  return UNIFIED_FIELDS.filter((k) => !isUnchanged203(k, q[k]))
}
