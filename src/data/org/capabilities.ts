// 按应用编码（app_code）派生的项目能力。
// 负责人 11/24 答复：主要支持 1（通用版，有房间温控）与 12（独立空气系统 = 新风单机：没有房间温控面板，
// 有新风运行设置）。
// 后端 12/8 答复（docs/plan-v2.md I10，推翻 11/26「8 按 12」的做法 #82）：8 在统一控制里按 1 处理，有房间温控面板，
// 没有新风机菜单 → 8 有房间、可设温度，但没有「新风除湿机」页（freshAirPage = false）；新风运行设置（210/204）仍只给 12。
// 负责人 11/26 08:47：水舒适（4）、两联供（7、9）等类型和 1 一样有房间、能设温度——统一控制温度是黑名单：
// 只禁 12，其他都按 1 处理；app_code 缺失（0）时温度仍禁用（后端 12/8 没答缺失，保持现状）。
// 本文件是 app_code 口径的唯一来源：温控页（thermostat）、统一控制温度（roomTemp，unified/rules.ts tempAvailability 读它）、
// 新风设置（freshAirSettings）、新风除湿机菜单和页面（freshAirPage，components/Layout.tsx 读它）。
// 演示数据的程序编码 11/21/31 都有房间，与演示版行为一致。

import { unifiedFormOf, type UnifiedForm } from '@/api/values'

export const APP_CODE = {
  /** 通用版 */
  GENERAL: 1,
  /** 空气系统单机版：有房间、按 1 处理，但没有新风除湿机菜单（后端 12/8） */
  AIR_SINGLE: 8,
  /** 独立空气系统（新风单机版） */
  STANDALONE_AIR: 12,
} as const

export interface Capabilities {
  /** 应用编码；0 表示缺失 */
  appCode: number
  /** 有房间温控面板（温控面板页、ctrl 200/201/206/209） */
  thermostat: boolean
  /** 统一控制里房间温度设定可用：有房间且 app_code 已知（12、缺失不可用，其他都可用） */
  roomTemp: boolean
  /** 新风除湿机有运行设置（ctrl 210/204）：只有 12 */
  freshAirSettings: boolean
  /** 有「新风除湿机」菜单和页面：只有 8 没有（后端 12/8）；缺失（0）照旧显示 */
  freshAirPage: boolean
  /** 统一控制用哪套表单（12/8 需求）：12 = air，9 = nine，其余（含 8、缺失）= general。对应关系在 src/api/values.ts 的 unifiedFormOf */
  unifiedForm: UnifiedForm
}

/** 没有房间的应用：只有 12（独立空气系统）。8 在 12/8 后端答复后改为有房间 */
export const NO_ROOM_APP_CODES: readonly number[] = [APP_CODE.STANDALONE_AIR]
/** 没有新风除湿机菜单的应用：8（后端 12/8） */
export const NO_FRESH_AIR_APP_CODES: readonly number[] = [APP_CODE.AIR_SINGLE]

/** app_code（字符串或数字）→ 数字；缺失或非法为 0 */
export function toAppCode(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isInteger(n) && n > 0 ? n : 0
}

export function capabilitiesOf(appCode: number | string | null | undefined): Capabilities {
  const code = toAppCode(appCode)
  const rooms = !NO_ROOM_APP_CODES.includes(code)
  return {
    appCode: code,
    thermostat: rooms,
    roomTemp: rooms && code !== 0,
    freshAirSettings: code === APP_CODE.STANDALONE_AIR,
    freshAirPage: !NO_FRESH_AIR_APP_CODES.includes(code),
    unifiedForm: unifiedFormOf(code),
  }
}

/** 新风单机版（app_code 12） */
export const isStandalone = (p: { programCode: number }) => capabilitiesOf(p.programCode).freshAirSettings
/** 有房间温控面板（app_code 不是 12） */
export const hasRooms = (p: { programCode: number }) => capabilitiesOf(p.programCode).thermostat
