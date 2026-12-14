// 统一控制（批量下发 unified-ctrls-send，Query 同 ctrl 203 UnifiedCtrlSet）的常量与文案。依据 docs/plan-v2.md 4.1–4.3、
// docs/api/ctrl同步消息200-210.md 4.4。
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '@/api/gen/ctrl200_pb.js'
import { CONTROL_TYPE_DEW, CONTROL_TYPE_HUMIDITY, UNIFIED_FORM_MODES, type SetRange, type UnifiedForm } from '@/api/values'

/**
 * 设定温度范围（°C）。后端以后会在接口里给设定范围字段，缺失时回退到这里（负责人 11/24 09:49）。
 * 见 resolveTempRange()。
 */
export const TEMP_MIN = 16
export const TEMP_MAX = 30
export const TEMP_STEP = 0.5

export interface TempRange { min: number; max: number; step: number }
export const DEFAULT_TEMP_RANGE: Readonly<TempRange> = Object.freeze({ min: TEMP_MIN, max: TEMP_MAX, step: TEMP_STEP })

/** 开关取值（203 的 system_switch / room_switch）：-1 不变由组装函数填，这里只给可选值 */
export const SWITCH_ON = 1
export const SWITCH_OFF = 0
export type SwitchValue = typeof SWITCH_ON | typeof SWITCH_OFF

/** 运行模式的名称（12/8 需求原文的叫法）。按钮里不换行（S13 走查 C）。哪套表单有哪些模式、什么顺序，在 src/api/values.ts 的 UNIFIED_FORM_MODES */
export const MODE_LABEL: Readonly<Partial<Record<Mode, string>>> = Object.freeze({
  [Mode.OPERATION_MODE_SUMMER]: '夏季',
  [Mode.OPERATION_MODE_WINTER]: '冬季',
  [Mode.OPERATION_MODE_DEHUMIDIFY]: '除湿',
  [Mode.OPERATION_MODE_VENTILATION]: '通风',
  [Mode.OPERATION_MODE_HEATING_DEHUMIDIFY]: '制热除湿',
  [Mode.OPERATION_MODE_HEATING]: '供热',
  [Mode.OPERATION_MODE_HUMIDIFY]: '加湿',
  [Mode.OPERATION_MODE_AUTO]: '自动',
})
/** 一套表单的运行模式选项（不含 0「不变」），顺序同 UNIFIED_FORM_MODES */
export const modeOptionsOf = (form: UnifiedForm): Array<{ value: Mode; label: string }> => UNIFIED_FORM_MODES[form].map((value) => ({ value, label: MODE_LABEL[value] ?? String(value) }))

/** 风速（203 #9）的名称，同新风页运行设置：0 低，1 高，2 自动 */
export const WIND_LABEL: Readonly<Record<number, string>> = Object.freeze({ 0: '低', 1: '高', 2: '自动' })

/** 控制类型取值（203 #6，同新风运行设置 204）：1 露点控制，0 湿度控制 */
export type ControlTypeValue = typeof CONTROL_TYPE_DEW | typeof CONTROL_TYPE_HUMIDITY

/** 页面文案。12/8 起结果只显示后端的执行记录（records.ts），这里不放任何回读、核对类的文案 */
export const TEXT = {
  title: '统一控制',
  systemSwitch: '系统开关',
  systemMode: '运行模式',
  roomSwitch: '房间开关',
  roomTemp: '房间温度',
  freshSwitch: '新风机开关',
  controlType: '控制类型',
  dewPoint: '露点设定',
  humiditySet: '湿度设定',
  windSpeed: '风速',
  controlDew: '露点控制',
  controlHumidity: '湿度控制',
  dewUnit: ' °C',
  humidityUnit: ' %RH',
  on: '开启',
  off: '关闭',
  unchanged: '不变',
  tempUnit: '°C',
  confirmOk: '确认下发',
  sending: '正在下发…',
  /** 已受理（拿到批次号）：之后按批次查执行记录 */
  waiting: '已下发，正在等待执行结果…',
  failure: '下发失败',
  notSent: '未下发',
  /** 发送请求本身没有应答（超时、断网、5xx）：不知道后端收没收到，如实说明并刷新记录（docs/plan-v2.md 4.2） */
  /** 没有批次号，认不出哪一批是这一次的：写明下面是「当前账号最近一批」，不说成是这一次的结果 */
  noReply: '下发请求没有得到应答。下面是当前账号最近一批的执行记录，请按操作时间查看有没有这一次',
  recordsFailed: '执行记录查询失败，请稍后刷新页面查看',
  // 校验
  noProject: '未选择项目',
  offline: '项目离线，不能下发',
  noChanges: '没有要下发的设置',
  tempDisabledByApp: '该应用类型不支持温度设定',
  tempDisabledUnknownApp: '应用类型未知，温度设定不可用',
  tempNotNumber: '设定温度无效',
  tempOutOfRange: (r: TempRange) => `设定温度须在 ${r.min}–${r.max}°C 之间`,
  tempBadStep: (r: TempRange) => `设定温度须按 ${r.step}°C 步进`,
  /** 后端 11/25 答复第 16 条：统一控制下发温度时房间关着温度也会生效，不会把房间打开，开启后按此温度运行 */
  tempWhenRoomOn: '房间开启后生效',
  tempOffNote: '设置温度不会开启房间，房间开启后按此温度运行',
  badSwitch: (label: string) => `${label}取值无效`,
  badMode: '运行模式无效',
  modeNotForApp: '该应用类型没有这个运行模式',
  roomNotForApp: '该应用类型没有房间开关和房间温度设定',
  freshNotForApp: '该应用类型没有新风机开关、控制类型、露点、湿度、风速设置',
  badWindSpeed: '风速取值无效',
  controlTypeNotForMode: (mode: string) => `${mode}模式下不能选这个控制类型`,
  /** 运行模式「不变」时选了控制类型：提示它只在哪些模式下生效（12/14 需求原文的例子：露点控制） */
  controlTypeDewOnly: '该控制类型仅在除湿模式下生效',
  controlTypeHumidityOnly: '该控制类型仅在除湿、供热、加湿模式下生效',
  ventNoControlType: '通风模式不能选控制类型',
  humidityOnlyInMode: (mode: string) => `${mode}模式只能选湿度控制`,
  badControlType: '控制类型取值无效',
  dewRange: (r: SetRange) => `露点设定须在 ${r.min}–${r.max} °C 之间、按 ${r.step} 步进`,
  humidityRange: (r: SetRange) => `湿度设定须在 ${r.min}–${r.max} %RH 之间、按 ${r.step} 步进`,
  controlTypeNone: '控制类型选「不变」时不下发露点和湿度；要改露点或湿度，请先选控制类型',
  controlTypeDew: '将切到露点控制；露点设定选「保持不变」时只切换控制类型',
  controlTypeHumidity: '将切到湿度控制；湿度设定选「保持不变」时只切换控制类型',
  dewNeedsControl: '设置露点时，控制类型须选「露点控制」',
  humidityNeedsControl: '设置湿度时，控制类型须选「湿度控制」',
  /** 批量下发是一份指令发给全部项目：已选项目必须属于同一套表单（同一个集成项目里应用类型相同，这里只是兜底） */
  mixedForms: '所选项目的应用类型不同，不能一起下发，请分开选择',
  projectChanged: '项目信息已变化，请重新确认',
  aborted: '已离开页面，未下发',
} as const
