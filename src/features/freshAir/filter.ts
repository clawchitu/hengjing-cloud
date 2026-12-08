// 202（新风 / 除湿机状态）里滤网两个字段的口径：
// - filter_life：滤网剩余寿命，单位是「天」（filter_life = 100 指 100 天；后端 11/25 答复第 10 条）；
// - filter_life_p：滤网剩余寿命的百分比，0–100 的整数（100 = 100%，97 = 97%）。后端 12/8 改：原来按 0–1 的比例传，
//   proto 里是 int32，四舍五入后始终是 1；现在直接传百分数。这里不做「1 当 100%」的兼容：新口径里 1 就是 1%。
// S10a 的视图模型（model.ts）直接用这里的函数，不另写一套。
import { reading } from '@/api/values'

/** 告警阈值（百分比）：低于 15 红色「请尽快更换」，低于 50 橙色「已使用过半」 */
export const FILTER_RED_PERCENT = 15
export const FILTER_ORANGE_PERCENT = 50

export type FilterLevel = 'red' | 'orange' | 'ok'

export interface FilterView {
  /** 剩余寿命（天）；无数据为 null */
  days: number | null
  /** 剩余百分比 0–100（取整）；无数据或不在 0–100 内为 null */
  percent: number | null
  /** 告警级别（按百分比）；无数据为 null。是否显示颜色和更换提示由 features.freshAirFilterWarn 决定 */
  level: FilterLevel | null
}

/** 202 的一条 → 滤网视图。65536、-100、非有限数、超出 0–100 按无数据；0 是有效读数（0 天 / 0%） */
export function filterOf(raw: { filterLife?: number; filterLifeP?: number }): FilterView {
  const d = reading(raw.filterLife)
  const days = d !== null && d >= 0 ? d : null
  const p = reading(raw.filterLifeP)
  const pct = p !== null && p >= 0 && p <= 100 ? p : null
  return {
    days,
    percent: pct === null ? null : Math.round(pct),
    level: pct === null ? null : pct < FILTER_RED_PERCENT ? 'red' : pct < FILTER_ORANGE_PERCENT ? 'orange' : 'ok',
  }
}

/** 运行时间、滤网运行时间：单位小时（后端 11/26 确认）。「1,234 小时」；-1、缺失、非有限数显示「—」 */
export function hoursText(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v < 0) return '—'
  return `${Math.round(v).toLocaleString('en-US')} 小时`
}
