// 统一控制（批量下发 unified-ctrls-send，Query 同 ctrl 203 UnifiedCtrlSet）的常量与文案。依据 docs/plan-v2.md 4.1–4.3、
// docs/api/ctrl同步消息200-210.md 4.4。
import { UnifiedCtrlSetQuery_OperatingMode as Mode } from '@/api/gen/ctrl200_pb.js'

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

/** 运行模式选项（不含 0「不变」）：固定 5 种，顺序和名称按后端 11/26 08:34 答复「夏季、冬季、除湿、通风、自动」；其余 9 种不再显示。
 * 按钮里不换行（S13 走查 C）；可下发集合以 src/api/values.ts 的 OPERATING_MODES 为准，两者一致由测试钉住 */
export const MODE_OPTIONS: ReadonlyArray<{ value: Mode; label: string }> = [
  { value: Mode.OPERATION_MODE_SUMMER, label: '夏季' },
  { value: Mode.OPERATION_MODE_WINTER, label: '冬季' },
  { value: Mode.OPERATION_MODE_DEHUMIDIFY, label: '除湿' },
  { value: Mode.OPERATION_MODE_VENTILATION, label: '通风' },
  { value: Mode.OPERATION_MODE_AUTO, label: '自动' },
]

/** 页面文案。12/8 起结果只显示后端的执行记录（records.ts），这里不放任何回读、核对类的文案 */
export const TEXT = {
  title: '统一控制',
  systemSwitch: '系统开关',
  systemMode: '运行模式',
  roomSwitch: '房间开关',
  roomTemp: '房间温度',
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
  projectChanged: '项目信息已变化，请重新确认',
  aborted: '已离开页面，未下发',
} as const
