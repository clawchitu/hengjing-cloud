// 分页按钮要画哪些页码（纯函数，Pager 用；单独一个文件便于测试）。
/** 页数不超过这个数时每页一个按钮（原来的样子）；超过才省略 */
export const PAGER_FULL_MAX = 9
/**
 * 要画的页码：页数少时全部列出；多时只留首页、末页、当前页前后各 2 页，中间用 0 表示「…」。
 * 只隔一页时直接画那一页，不画省略号。
 */
export function pagerItems(pages: number, page: number): number[] {
  if (pages <= PAGER_FULL_MAX) return Array.from({ length: pages }, (_, i) => i + 1)
  const keep = new Set([1, pages])
  for (let p = page - 2; p <= page + 2; p++) if (p >= 1 && p <= pages) keep.add(p)
  const out: number[] = []
  let prev = 0
  for (const p of [...keep].sort((a, b) => a - b)) {
    if (p - prev === 2) out.push(p - 1)
    else if (p - prev > 2) out.push(0)
    out.push(p)
    prev = p
  }
  return out
}
