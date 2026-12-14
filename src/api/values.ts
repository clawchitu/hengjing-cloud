// 后端特殊取值的处理工具。
// - 设置接口（201、203、204、206）里不修改的数值字段一律传 -1（后端 11/24、11/25 答复）；0 是真实值，不能当「不变」
//   （proto3 里没赋值的标量编码后就是 0，所以组装一律先铺底板，见 ctrl.ts unchangedOf）。
// - 枚举字段用该枚举里定义的「不变」值：203 的 system_mode 是枚举 OperatingMode，「不变」是 0 = OPERATION_MODE_NONE，
//   枚举里没有 -1（11/25 真机：传 -1 后端报 unknown enum、网关 504、指令没执行；传 0 其余字段正常生效）。
// - 设备读数 65536 表示无数据（设备字段 2 字节最大 65535，65536 = 未初始化，后端 11/24 答复⑪）→ 隐藏该项。
// - -100 是无效数据（proto 207/208 字段注释；后端 11/25 答复第 9 条：「0 是有效数据，-100 才是无效数据」），所有读数一样处理。
//   0 是有效读数，不能当成「没有数据」。
// - 210 的露点 / 设定湿度 / 控制类型读到 -1：这一项不能设置（后端 11/25 答复第 5 条），显示 --。

import { UnifiedCtrlSetQuery_OperatingMode as Mode } from './gen/ctrl200_pb.js'

export const UNCHANGED = -1

/**
 * 203 运行模式「不变」：0 = OPERATION_MODE_NONE（docs/api/ctrlcb.proto 枚举注释「不变」；11/25 15:35 真机：回 504 但温度已生效，15:36 回 200 success）。
 * 不是 -1：-1 不在枚举里，后端 Java 报「Can't get the number of an unknown enum value」，网关 504，指令没执行（11/25 15:19、15:31）
 */
export const MODE_UNCHANGED: Mode = Mode.OPERATION_MODE_NONE

/**
 * 统一控制按应用类型（app_code）分三套表单（12/8 需求，docs/plan-v2.md 4.1；没有接口返回「这个类型有哪些模式」，写死在前端）：
 * - general：app_code 1、8，以及没列出的其他值（含缺失）
 * - nine：app_code 9
 * - air：app_code 12（独立空气系统）——没有房间开关和房间温度，多了新风机开关、控制类型、露点、湿度
 * app_code → 表单的对应只在这里（src/data/org/capabilities.ts 的 unifiedForm 读它）
 */
export type UnifiedForm = 'general' | 'nine' | 'air'
export function unifiedFormOf(appCode: unknown): UnifiedForm {
  const n = typeof appCode === 'number' ? appCode : typeof appCode === 'string' && appCode.trim() ? Number(appCode) : NaN
  return n === 12 ? 'air' : n === 9 ? 'nine' : 'general'
}

/** 每套表单可选的运行模式（不含 0「不变」），顺序就是界面上的顺序（需求文档原文的顺序） */
export const UNIFIED_FORM_MODES: Readonly<Record<UnifiedForm, readonly Mode[]>> = Object.freeze({
  general: Object.freeze([Mode.OPERATION_MODE_SUMMER, Mode.OPERATION_MODE_WINTER, Mode.OPERATION_MODE_DEHUMIDIFY, Mode.OPERATION_MODE_VENTILATION, Mode.OPERATION_MODE_HEATING_DEHUMIDIFY, Mode.OPERATION_MODE_AUTO]),
  nine: Object.freeze([Mode.OPERATION_MODE_SUMMER, Mode.OPERATION_MODE_WINTER, Mode.OPERATION_MODE_HEATING_DEHUMIDIFY, Mode.OPERATION_MODE_AUTO]),
  air: Object.freeze([Mode.OPERATION_MODE_DEHUMIDIFY, Mode.OPERATION_MODE_HEATING, Mode.OPERATION_MODE_HUMIDIFY, Mode.OPERATION_MODE_VENTILATION]),
})

/**
 * 203 / 批量统一控制的运行模式可以下发的值：三套表单的并集——夏季 2、冬季 3、通风 4、除湿 5、制热除湿 8、供热 9、加湿 11、自动 100。
 * 写入口的最后防线只认并集（guard.ts assertNoImplicitZero、assertWriteBodyEnums）；「这个应用类型能不能发这个模式」由 checkUnifiedValues 按表单查。
 * 「不变」是 0（MODE_UNCHANGED = OPERATION_MODE_NONE）；-1 和其他值一律不发
 */
export const OPERATING_MODES: ReadonlySet<number> = new Set<number>(Object.values(UNIFIED_FORM_MODES).flat())

/** 统一控制里露点、湿度的设定范围（需求文档写死：露点 13–18，湿度 40–60；步长沿用新风页：0.5、1） */
export interface SetRange { min: number; max: number; step: number }
export const UNIFIED_DEW_RANGE: Readonly<SetRange> = Object.freeze({ min: 13, max: 18, step: 0.5 })
export const UNIFIED_HUMIDITY_RANGE: Readonly<SetRange> = Object.freeze({ min: 40, max: 60, step: 1 })
/** 控制类型（203 #6，同 204）：1 露点控制，0 湿度控制，-1 不变 */
export const CONTROL_TYPE_DEW = 1
export const CONTROL_TYPE_HUMIDITY = 0
/** 风速（203 #9，12/14 新增，取值同新风页运行设置 204 / 210）：0 低，1 高，2 自动；不变传 -1（数值字段的规则） */
export const WIND_SPEEDS: readonly number[] = Object.freeze([0, 1, 2])

/**
 * 独立空气系统各运行模式能选的控制类型（12/14 需求）：除湿 → 露点控制、湿度控制；供热、加湿 → 只有湿度控制；通风 → 不能选。
 * 运行模式「不变」时不限制（不知道设备现在是什么模式），页面给提示，见 controlTypeHint
 */
export const AIR_MODE_CONTROL_TYPES: Readonly<Partial<Record<Mode, readonly number[]>>> = Object.freeze({
  [Mode.OPERATION_MODE_DEHUMIDIFY]: Object.freeze([CONTROL_TYPE_DEW, CONTROL_TYPE_HUMIDITY]),
  [Mode.OPERATION_MODE_HEATING]: Object.freeze([CONTROL_TYPE_HUMIDITY]),
  [Mode.OPERATION_MODE_HUMIDIFY]: Object.freeze([CONTROL_TYPE_HUMIDITY]),
  [Mode.OPERATION_MODE_VENTILATION]: Object.freeze([]),
})
/** 运行模式选了 mode 时，控制类型能选哪些；「不变」（0）和 air 表单以外的模式不限制，返回 null */
export function controlTypesForMode(mode: number): readonly number[] | null {
  return mode === MODE_UNCHANGED ? null : AIR_MODE_CONTROL_TYPES[mode as Mode] ?? null
}

const inRange = (v: number, r: SetRange) => v >= r.min && v <= r.max && Math.abs((v - r.min) / r.step - Math.round((v - r.min) / r.step)) < 1e-6

/** 203 / 批量统一控制的 8 个字段（解码后或组装好的 Query） */
export interface UnifiedValues {
  systemSwitch: number; systemMode: number; roomSwitch: number; roomTemp: number
  freshDehumidifierSwitch: number; controlType: number; dewPoint: number; humiditySet: number
  windSpeed: number
}

/**
 * 统一控制一份指令的取值规则（纯函数；规则层 rules.ts、发送前 ctrl.ts、发送边界 guard.ts 共用同一份）。合规返回 null，否则返回原因。
 * - 新风 5 个字段：开关只能 -1 / 0 / 1；控制类型只能 -1 / 0 / 1；露点 -1 或 13–18 按 0.5；湿度 -1 或 40–60 按 1；风速只能 -1 / 0 / 1 / 2
 * - 设了露点，控制类型必须是 1（露点控制）；设了湿度，控制类型必须是 0（湿度控制）（后端 12/8：设了露点或湿度，控制类型必传）
 * - 运行模式和控制类型（12/14 需求，AIR_MODE_CONTROL_TYPES）：供热、加湿只能湿度控制，通风不能带控制类型；模式不变不限制
 * - 没有哪套表单同时有「房间开关 / 房间温度」和「新风 5 项」：两边都有改动的不发
 * - 改了新风 5 项的，运行模式只能是 air 表单的模式（或不变）；改了房间开关 / 温度的，只能是 general 表单的模式（nine 是它的子集）
 * - 给了 form（知道目标项目的应用类型）时再按这套表单查：air 不能带房间开关 / 温度，其他表单不能带新风 5 项，模式必须在这套表单里
 */
export function checkUnifiedValues(q: Readonly<UnifiedValues>, form?: UnifiedForm): string | null {
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  for (const k of ['systemSwitch', 'roomSwitch', 'roomTemp', 'freshDehumidifierSwitch', 'controlType', 'dewPoint', 'humiditySet', 'windSpeed'] as const) {
    if (!num(q[k])) return `统一控制字段 ${k} 不是数字`
  }
  const sw = (v: number) => v === UNCHANGED || v === 0 || v === 1
  if (!sw(q.freshDehumidifierSwitch)) return `新风机开关取值无效：${q.freshDehumidifierSwitch}`
  if (!sw(q.controlType)) return `控制类型取值无效：${q.controlType}`
  if (q.windSpeed !== UNCHANGED && !WIND_SPEEDS.includes(q.windSpeed)) return `风速取值无效：${q.windSpeed}`
  if (q.dewPoint !== UNCHANGED && !inRange(q.dewPoint, UNIFIED_DEW_RANGE)) return `露点设定须在 ${UNIFIED_DEW_RANGE.min}–${UNIFIED_DEW_RANGE.max} °C 之间、按 ${UNIFIED_DEW_RANGE.step} 步进：${q.dewPoint}`
  if (q.humiditySet !== UNCHANGED && !inRange(q.humiditySet, UNIFIED_HUMIDITY_RANGE)) return `湿度设定须在 ${UNIFIED_HUMIDITY_RANGE.min}–${UNIFIED_HUMIDITY_RANGE.max} %RH 之间、按 ${UNIFIED_HUMIDITY_RANGE.step} 步进：${q.humiditySet}`
  if (q.dewPoint !== UNCHANGED && q.controlType !== CONTROL_TYPE_DEW) return '设了露点，控制类型必须是露点控制'
  if (q.humiditySet !== UNCHANGED && q.controlType !== CONTROL_TYPE_HUMIDITY) return '设了湿度，控制类型必须是湿度控制'
  const allowed = q.controlType === UNCHANGED ? null : controlTypesForMode(q.systemMode)
  if (allowed && !allowed.includes(q.controlType)) return `运行模式 ${q.systemMode} 下不能选控制类型 ${q.controlType}`
  const fresh = q.freshDehumidifierSwitch !== UNCHANGED || q.controlType !== UNCHANGED || q.dewPoint !== UNCHANGED || q.humiditySet !== UNCHANGED || q.windSpeed !== UNCHANGED
  const room = q.roomSwitch !== UNCHANGED || q.roomTemp !== UNCHANGED
  if (fresh && room) return '房间开关、房间温度和新风设置不能在同一份指令里'
  const modeIn = (f: UnifiedForm) => q.systemMode === MODE_UNCHANGED || UNIFIED_FORM_MODES[f].includes(q.systemMode as Mode)
  if (fresh && !modeIn('air')) return `运行模式 ${q.systemMode} 不是独立空气系统的模式`
  if (room && !modeIn('general')) return `运行模式 ${q.systemMode} 不是有房间的应用类型的模式`
  if (form) {
    if (form === 'air' && room) return '独立空气系统没有房间开关和房间温度设定'
    if (form !== 'air' && fresh) return '该应用类型没有新风机开关、控制类型、露点、湿度、风速设置'
    if (!modeIn(form)) return `运行模式 ${q.systemMode} 不是该应用类型的模式`
  }
  return null
}
/** 203 运行模式能不能下发：0（不变，OPERATION_MODE_NONE）或 OPERATING_MODES 里的模式；-1 不行 */
export const isSendableMode = (v: unknown): boolean => v === MODE_UNCHANGED || (typeof v === 'number' && OPERATING_MODES.has(v))
export const NO_DATA = 65536
export const INVALID_HOURLY = -100
export const PLACEHOLDER = '--'

/** 设备读数：65536（未初始化）、-100（无效数据）、NaN、缺失 → null（页面据此隐藏该项）；0 是有效读数 */
export function reading(v: number | null | undefined): number | null {
  if (v === null || v === undefined || !Number.isFinite(v) || v === NO_DATA || v === INVALID_HOURLY) return null
  return v
}

/** 小时统计值：与 reading 同一口径（-100 现在对所有读数都是无效），保留这个名字给统计代码用 */
export const hourlyReading = reading

/** 设定值：-1 表示不可用/未设置 → null */
export function setting(v: number | null | undefined): number | null {
  const r = reading(v)
  return r === UNCHANGED ? null : r
}

/** 显示用：null 显示 -- */
export const display = (v: number | null, digits = 1) => (v === null ? PLACEHOLDER : v.toFixed(digits))

/**
 * 组装设置请求：fields 里每一项默认 -1（不变），只有 changes 里给了的才下发真实值。
 * changes 里显式传 undefined 也视为不变。
 */
export function withUnchanged<K extends string>(fields: readonly K[], changes: Partial<Record<K, number>>): Record<K, number> {
  const out = {} as Record<K, number>
  for (const f of fields) {
    const v = changes[f]
    out[f] = v === undefined ? UNCHANGED : v
  }
  return out
}

/** fields 里是否有不是 -1 的项（全是 -1 的请求不应发出）。只看给出的可改字段，不看设备 ID 等。只适用于数值字段：枚举字段（203 运行模式不变是 0）不能用它判断，见 unified/rules.ts isUnchanged203 */
export const hasChanges = <K extends string>(q: Record<K, number>, fields: readonly K[]) => fields.some((f) => q[f] !== UNCHANGED)
