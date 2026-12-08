// 统计值保留一位小数（传感器统计、温控统计图）。实时读数、设定值不走这里。

/**
 * 进位前加的极小量。小时数据是 float32：22.15 解码后是 22.1499996，100 以内误差不到 4e-6；
 * 0.1 精度的读数做 30 日（720 小时）平均，离 0.05 最近也差 1e-4，不会被它误进位。
 */
const EPS = 1e-5

/** 四舍五入到 0.1，正好一半时向远离 0 的方向进；结果不会是 -0。先用原始读数算完再调用 */
export function round1(v: number): number {
  const r = Math.round((Math.abs(v) + EPS) * 10) / 10
  return v < 0 && r !== 0 ? -r : r
}

/** 统计值文字：固定一位小数，带千分位（1,234.5） */
export const fmtStat = (v: number) => round1(v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** ECharts 提示框的 valueFormatter：一位小数；断点（null / undefined / NaN）显示「-」，与 ECharts 默认一致 */
export const statTooltipValue = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? fmtStat(v) : '-')
