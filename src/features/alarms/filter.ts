// 两处「故障报警」页共用的筛选条件，以及它们怎么变成接口参数（POST /device-alarms，ctrl.proto GetDeviceAlarmsRequest）。
//
// 接口口径（12/9 在测试服上只读实测，后端没有书面说明）：
// - project_id（第 3 号）：项目内部 id，精确匹配。
// - only_ongoing（第 14 号）：只返回没有结束时间的。没有「只看已结束」的参数，所以结束状态只有「全部 / 未结束」两档（负责人 12/9 定）。
// - start_time / end_time（第 11、12 号）：13 位毫秒；**按故障的开始时间（timestamp）筛，两头都含**；
//   开始在范围之前、结束在范围之内的不返回。两个必须一起传：只传一个不生效（返回全部）；传 10 位的秒返回 0 条。
//   start_time 传 0 等于没传（值为 0 的字段不会发出去），所以「不限开始」用 1。
// - 三个条件可以叠加。
// - only_integrated（bool，后端 12/9 口头新增，ctrl.proto 里还没有，字段号待后端给）：只返回集成项目的报警。
//   不是筛选项：source.ts 每个请求都带 true（恒境云只管集成项目）。
//   **和 project_id 一起传时后端不做集成项目过滤**（12/9 实测，后端确认「单 id 搜索不做过滤，前端不给这个功能就好」），
//   所以由前端保证只传集成项目里的项目 id：项目只能从组织范围的下拉里选（components/ProjectPick.tsx、projectScope.ts）。
import { bjTime } from '@/lib/bjTime'

export type EndedFilter = 'all' | 'ongoing'
export type RangeKind = 'all' | 'today' | '7d' | '30d' | 'custom'

export interface AlarmFilter {
  /** 选中的项目（内部 id，从组织范围的下拉里选）；空 = 不限。只有主菜单那页用 */
  project: string
  ended: EndedFilter
  range: RangeKind
  /** 自定义起止日期，北京时间 YYYY-MM-DD，含当天；可以只填一头 */
  from: string
  to: string
}

export const ENDED_LABEL: Record<EndedFilter, string> = { all: '全部', ongoing: '未结束' }
export const RANGE_LABEL: Record<RangeKind, string> = { all: '全部', today: '今天', '7d': '近 7 天', '30d': '近 30 天', custom: '自定义' }
export const RANGE_ERROR = '开始日期不能晚于结束日期'
/** 起止日期有问题时表格区的说法；原因写在筛选条里（RANGE_ERROR），不重复 */
export const RANGE_BLOCKED = '日期范围有误，未查询'

export const DAY_MS = 86_400_000
const BJ_OFFSET = 8 * 3_600_000
/** 接口里「不限开始」的写法（0 会被当成没传） */
export const OPEN_START = 1

/** 毫秒 → 北京时间的日期 YYYY-MM-DD */
export const bjDate = (ms: number) => bjTime(ms).slice(0, 10)
/** 北京时间某天 0 点的毫秒；不是合法日期返回 null */
export function bjDayStart(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const t = Date.parse(`${date}T00:00:00.000Z`)
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== date) return null
  return t - BJ_OFFSET
}

export interface TimeWindow { start: number; end: number }

/**
 * 时间条件 → 接口的起止毫秒（故障开始时间落在 [start, end] 里，含两头）。today 是北京时间的今天。
 * - 今天：今天 0 点到今天 23:59:59.999；近 7 天 / 近 30 天：含今天往前数 7 / 30 个自然日。
 * - 自定义：起止日期都含当天；只填开始 → 到今天结束为止（开始比今天还晚就到开始那天结束）；只填结束 → 不限开始；都没填 → 不限时间。
 * 返回 null = 不限时间（不传这两个参数）；'invalid' = 起晚于止或日期不合法，这时不查询。
 */
export function timeWindow(f: Pick<AlarmFilter, 'range' | 'from' | 'to'>, today: string): TimeWindow | null | 'invalid' {
  const t0 = bjDayStart(today)
  if (t0 === null) return 'invalid'
  const endOf = (start: number) => start + DAY_MS - 1
  switch (f.range) {
    case 'all': return null
    case 'today': return { start: t0, end: endOf(t0) }
    case '7d': return { start: t0 - 6 * DAY_MS, end: endOf(t0) }
    case '30d': return { start: t0 - 29 * DAY_MS, end: endOf(t0) }
    case 'custom': {
      if (!f.from && !f.to) return null
      const from = f.from ? bjDayStart(f.from) : OPEN_START
      if (from === null) return 'invalid'
      // 1970 年以前的日期（日期框改年份时会经过 0002 这样的中间值）：不发负数，按最早算
      const a = Math.max(from, OPEN_START)
      const b = f.to ? bjDayStart(f.to) : Math.max(t0, a)
      if (b === null || a > endOf(b)) return 'invalid'
      return { start: a, end: endOf(b) }
    }
  }
}

/** 发给接口的查询条件。projectId 是内部 id（主菜单页从组织范围的下拉里选，或项目内页面固定为当前项目） */
export interface AlarmQuery {
  projectId: string | null
  ongoing: boolean
  window: TimeWindow | null
}
