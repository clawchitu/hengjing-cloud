// 新风页的视图模型（S10a）：ctrl 202（新风 / 除湿机状态）的一条 → UnitView；ctrl 210（运行控制参数）→ SettingsView。
// 依据：docs/api/ctrlcb.proto、docs/api/实测记录-1125-新风天气.md、docs/plan-s10-s7.md「S10a」与 2.3、后端 11/25 答复。
// - 0 是有效读数（proto3 标量为 0 时线上省略，解码为 0；后端答复第 9 条）；-100 是无效值；65536 是未初始化（无数据）；
// - 210 的 dew_point、humidity_set 是嵌套消息 SetData，取 value；整个缺失是没有这项数据（invalid，显示 --），不是 0；
//   SetData 的 min / max 是这台设备这一项的可设范围（setpointRange），没给或无效用需求文档的默认（露点 13–18，湿度 40–60）；
// - 210 读到 -1：这一项不能设置（后端答复第 5 条），前端禁用这一项；control_type = -1（露点与湿度均不可控）时，
//   控制类型、露点设定、湿度设定三项不能设置（与 src/api/writeLockVerify.ts 的 settable204 一致），风速、开关照常
//   （后端答复第 5 条、plan 2.3；S10a 时「整个写入口禁用」的临时口径已撤掉）。control_type 是无效读数（-100、65536、枚举外）时
//   同样把露点、湿度连带禁用（不知道哪一个设定在生效），风速、开关照常；
// - 滤网两个字段的口径只在 ./filter.ts 的 filterOf 里定（filter_life 天数，filter_life_p 0–100 的百分比整数）；
// - 设备 id 只从 202 取。202 里 id 不是正整数、或同一 id 出现多次的条目，deviceId 记为 null（不能拿去读 210）。
// 这一段没有写函数，也不组装 204。
import type { CtrlReply } from '@/api/ctrl'
import { setDataValue } from '@/api/setData'
import { INVALID_HOURLY, NO_DATA, setting, UNCHANGED } from '@/api/values'
import { isDeviceId, SETPOINT_RANGE_204 } from '@/api/writeLock'
import { BLOCK_204_CONTROL_TYPE, BLOCK_204_NOT_SETTABLE, FIELDS_204, type Field204 } from '@/api/writeLockVerify'
import { filterOf, type FilterView } from './filter'

export type Raw202 = Pick<CtrlReply<202>, 'data'>
export type RawUnit = CtrlReply<202>['data'][number]
export type Raw210 = Partial<CtrlReply<210>>

/** 210 的控制类型（proto 注释）：1 露点控制，0 湿度控制（-1 露点与湿度均不可控，按「不可设置」处理） */
export const CONTROL_TYPES: Readonly<Record<number, string>> = Object.freeze({ 0: '湿度控制', 1: '露点控制' })
/** 210 的设定风速（proto 注释）：0 低，1 高，2 自动。和 200 的 1–99 档 / 100 自动不是同一套（待后端第 15 条） */
export const WIND_SPEEDS_210: Readonly<Record<number, string>> = Object.freeze({ 0: '低', 1: '高', 2: '自动' })
/** 210 的开关：1 开，0 关 */
export const SWITCHES_210: Readonly<Record<number, string>> = Object.freeze({ 0: '关', 1: '开' })

export interface SetRange { min: number; max: number; step: number }
/** 露点、湿度设定的可设范围 */
export interface SetpointRange extends SetRange {
  /** true = 控制屏给的范围（210 SetData 的 min / max）；false = 没给或无效，用需求文档的默认范围 */
  reported: boolean
}
export type Setpoint = 'dewPoint' | 'humiditySet'
/**
 * 控制屏没给范围时的默认值和步长（12/8 需求文档：露点 13–18，湿度 40–60）。步长：露点 0.5、湿度 1。
 * 取代原来的 8–16 / 35–70（方案 A3 的临时值）
 */
export const DEFAULT_LIMITS: Readonly<Record<Setpoint, Readonly<SetRange>>> = Object.freeze({
  dewPoint: Object.freeze({ ...SETPOINT_RANGE_204.dewPoint, step: 0.5 }),
  humiditySet: Object.freeze({ ...SETPOINT_RANGE_204.humiditySet, step: 1 }),
})

/**
 * 210 的 dew_point / humidity_set（SetData）→ 可设范围。min、max 任一缺失或是 0（后端省略值为 0 的字段，缺失和 0 分不出来；
 * 露点、湿度的下限也不会是 0）、不是有限数、是无效读数（-1、-100、65536）、小于 0 或大于 100，或 min ≥ max → 整体用默认范围
 * （不拿半个范围拼；和写锁 validLimits 认的结构一致）。
 * min / max 不在步长上时向范围内收（13.2–17.8 → 13.5–17.5），不越界；收完不到两个可设的值时也用默认范围
 */
export function setpointRange(f: Setpoint, d: unknown): SetpointRange {
  const def = DEFAULT_LIMITS[f]
  if (!d || typeof d !== 'object') return { ...def, reported: false }
  const { min: lo = 0, max: hi = 0 } = d as { min?: unknown; max?: unknown }
  const bad = (v: unknown) => typeof v !== 'number' || !Number.isFinite(v) || v === UNCHANGED || v === NO_DATA || v === INVALID_HOURLY || v <= 0 || v > 100
  if (bad(lo) || bad(hi) || (lo as number) >= (hi as number)) return { ...def, reported: false }
  const { step } = def
  const snap = (v: number, up: boolean) => { const k = v / step; const r = Math.round(k); return (Math.abs(k - r) < 1e-6 ? r : up ? Math.ceil(k) : Math.floor(k)) * step }
  const min = snap(lo as number, true), max = snap(hi as number, false)
  return min < max ? { min, max, step, reported: true } : { ...def, reported: false }
}
/** 「13.0–18.0 °C」「40–60 %RH」 */
export function rangeText(f: Setpoint, r: SetRange): string {
  const d = f === 'dewPoint' ? 1 : 0
  return `${r.min.toFixed(d)}–${r.max.toFixed(d)} ${f === 'dewPoint' ? '°C' : '%RH'}`
}

// ---------------------------------------------------------------------------
// 202 → UnitView

export interface UnitView {
  /** React 用的键：deviceId 的字符串；deviceId 为 null 时用条目序号（`#0`） */
  key: string
  /** 202 的设备 id（读 210、S10c 下发 204 用）；不是正整数或在回包里重复出现为 null */
  deviceId: number | null
  name: string
  /** 送风 / 回风温度；无数据为 null */
  supplyTemp: number | null
  returnTemp: number | null
  /** 风速档位（取值含义待后端，A6，显示原数字） */
  windLevel: number | null
  /** 风机转速 */
  fanSpeed: number | null
  /** 压缩机状态：0 停止、1 运行、其他原数字（A6） */
  compressorStatus: number | null
  /** 压缩机频率 */
  compressorFreq: number | null
  filter: FilterView
  /** 滤网运行时间、运行时间（单位小时，后端 11/26 确认） */
  filterRunning: number | null
  runningTime: number | null
  /** 运行模式文案；没有为空串 */
  runningMode: string
  /** 开关：1 开，0（proto3 缺省）关；其他值（-100 等无效读数）为 null，界面显示 -- */
  on: boolean | null
  /** 202 的 is_connected；缺省 false */
  connected: boolean
}

/** 202 的读数：65536、-100、-1、非有限数 → null（plan S10a「无效值（65536、-1）在这里统一成 null」）；0 有效 */
const num = (v: unknown): number | null => (typeof v === 'number' ? setting(v) : null)

/** 202 回包 → 设备列表（保持回包顺序） */
export function toUnitViews(raw: Partial<Raw202> | null | undefined): UnitView[] {
  const list = raw?.data ?? []
  const count = new Map<number, number>()
  for (const u of list) if (isDeviceId(u.id)) count.set(u.id, (count.get(u.id) ?? 0) + 1)
  return list.map((u, i) => {
    const deviceId = isDeviceId(u.id) && count.get(u.id) === 1 ? u.id : null
    return {
      key: deviceId === null ? `#${i}` : String(deviceId),
      deviceId,
      name: u.name ?? '',
      supplyTemp: num(u.supplyTemp),
      returnTemp: num(u.returnTemp),
      windLevel: num(u.windLevel),
      fanSpeed: num(u.windSpeed),
      compressorStatus: num(u.dehumidifierStatus),
      compressorFreq: num(u.dehumidifierFreq),
      filter: filterOf(u),
      filterRunning: num(u.filterRunning),
      runningTime: num(u.runningTime),
      runningMode: u.runningMode ?? '',
      on: u.switch === 1 ? true : u.switch === undefined || u.switch === 0 ? false : null,
      connected: u.isConnected === true,
    }
  })
}

// ---------------------------------------------------------------------------
// 210 → SettingsView

/**
 * 210 每个可设置字段的标注（给 S10b 界面用）：
 * - settable：可以设置，value 是读数（0 有效）；
 * - unsettable：读到 -1（或因 control_type 为 -1 或无效读数而连带不能设置，只涉及露点、湿度），value 为 null，界面禁用这一项、显示 --；
 * - invalid：露点、湿度的 SetData 整个缺失，或 -100、65536、非有限数、枚举外的值，value 为 null，显示 --。
 */
export type FieldState = 'settable' | 'unsettable' | 'invalid'
export interface SettingField { state: FieldState; value: number | null }

export interface SettingsView {
  deviceId: number
  name: string
  fields: Record<Field204, SettingField>
  /** 是否可以更改控制类型（can_change，缺省 false） */
  canChange: boolean
  /** 露点、湿度设定的可设范围（控制屏给的，没给用默认） */
  limits: Record<Setpoint, SetpointRange>
}

/** 210 里是 SetData 的两项 */
const isSetpoint = (f: Field204) => f === 'dewPoint' || f === 'humiditySet'
const ENUMS: Partial<Record<Field204, Readonly<Record<number, string>>>> = { controlType: CONTROL_TYPES, windSpeed: WIND_SPEEDS_210, switch: SWITCHES_210 }

/** 单个字段（露点、湿度传 SetData 的 value）：-1 → unsettable；-100、65536、非有限数、枚举外 → invalid；其余 settable */
export function fieldOf(f: Field204, v: unknown): SettingField {
  // 普通标量缺省 = 0（真实读数）；露点、湿度没有值 = SetData 整个缺失，没有这项数据
  const n = typeof v === 'number' ? v : isSetpoint(f) ? Number.NaN : 0
  if (n === UNCHANGED) return { state: 'unsettable', value: null }
  if (!Number.isFinite(n) || n === NO_DATA || n === INVALID_HOURLY) return { state: 'invalid', value: null }
  const e = ENUMS[f]
  if (e && !(n in e)) return { state: 'invalid', value: null }
  return { state: 'settable', value: n }
}

/**
 * 字段因读数被禁用的原因（null = 读数上可设置）：只管 -1（含 control_type 连带）和无效值。
 * 不看 can_change、露点 / 湿度二选一、设备开关等规则，那些在 S10c 的 editBlock 里，S10c 不能直接拿它当 editBlock。-1 的文案沿用 writeLockVerify.ts
 */
export function fieldBlock(s: SettingsView, f: Field204): string | null {
  const x = s.fields[f]
  if (x.state === 'settable') return null
  if (f === 'dewPoint' || f === 'humiditySet') {
    const ct = s.fields.controlType.state
    if (ct === 'unsettable') return BLOCK_204_CONTROL_TYPE
    if (ct === 'invalid' && x.state === 'unsettable') return TEXT_CT_INVALID
  }
  return x.state === 'unsettable' ? BLOCK_204_NOT_SETTABLE : TEXT_FIELD_INVALID
}
export const TEXT_FIELD_INVALID = '该设备的这一项没有有效读数，不能设置'
export const TEXT_CT_INVALID = '该设备的控制类型读数无效，露点、湿度设定暂不能设置'

/**
 * 210 回包 → 运行设置。回包的 id 必须等于请求的 deviceId（空回包、只有错误文案的回包解码后 id 为 0），
 * 不符抛 SettingsMismatch，由 hooks 归为错误，不当成读数。
 */
export class SettingsMismatch extends Error {
  readonly expected: number
  readonly got: number | undefined
  constructor(expected: number, got: number | undefined) {
    super('读到的运行设置不属于这台新风设备')
    this.name = 'SettingsMismatch'
    this.expected = expected
    this.got = got
  }
}

export function toSettingsView(raw: Raw210 | null | undefined, deviceId: number): SettingsView {
  if (!raw || !isDeviceId(deviceId) || raw.id !== deviceId) throw new SettingsMismatch(deviceId, raw?.id)
  const fields = Object.fromEntries(FIELDS_204.map((f) => [f, fieldOf(f, isSetpoint(f) ? setDataValue(raw[f]) : raw[f])])) as Record<Field204, SettingField>
  const ct = fields.controlType
  // control_type = -1：控制类型、露点、湿度连带不能设置（同 settable204）；control_type 无效时露点、湿度也连带禁用（界面更严）。
  // 风速、开关不受 control_type 影响。本身是无效读数的保留 invalid，只把可设置的改成不可设置
  if (ct.state !== 'settable') {
    for (const f of ['dewPoint', 'humiditySet'] as const) if (fields[f].state === 'settable') fields[f] = { state: 'unsettable', value: null }
  }
  const limits = { dewPoint: setpointRange('dewPoint', raw.dewPoint), humiditySet: setpointRange('humiditySet', raw.humiditySet) }
  return { deviceId, name: raw.name ?? '', fields, canChange: raw.canChange === true, limits }
}

// ---------------------------------------------------------------------------
// 210 的业务错误

/** 210 的「不支持」文案（11/25 实测 240829001，app_code 1）：该软件类型不支持此控制 */
export const UNSUPPORTED_210 = /不支持此控制/
export const TEXT_UNSUPPORTED = '该项目不支持新风控制'
