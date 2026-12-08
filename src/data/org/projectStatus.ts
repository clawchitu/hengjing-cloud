// 项目列表「滤网寿命」「离线时长」两栏的口径（C3，docs/plan-v2.md 4.6 的 M7、M8）。纯函数，单测直接覆盖。
import { NO_DATA, PLACEHOLDER } from '../../api/values'

/**
 * 一条 filter_life 的寿命（百分比）；这一条不能用时为 null，取最小值时跳过。
 * 没有 life 的跳过（后端 12/8 答复）。已知情况：后端 JSON 会省略值为 0 的字段，恰好 0% 时可能没有 life，
 * 短暂显示 --；超期后是负数，照常标红（负责人 12/8 认可）。
 * 负数是有效值（需求：≤ 0 标红）；65536 是未初始化，不是数字的值也不用。
 */
function lifeOf(item: unknown): number | null {
  if (typeof item !== 'object' || item === null) return null
  const raw = (item as { life?: unknown }).life
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN
  return Number.isFinite(n) && n !== NO_DATA ? n : null
}

/** 项目的滤网寿命：各条 life 的最小值；没有 filter_life、数组为空、没有一条可用时为 null */
export function minFilterLife(list: unknown): number | null {
  if (!Array.isArray(list)) return null
  const lives = list.map(lifeOf).filter((n): n is number => n !== null)
  return lives.length ? Math.min(...lives) : null
}

/** 滤网寿命的显示：≤ 0 标红（expired）。life 是百分比（后端 12/8 答复） */
export function filterLifeView(life: number | null | undefined): { text: string; expired: boolean } {
  if (life === null || life === undefined) return { text: PLACEHOLDER, expired: false }
  return { text: `${life}%`, expired: life <= 0 }
}

/** last_offline：10 位秒，int64 在 JSON 里是字符串。单位写死为秒，不猜毫秒；缺失、0、非法为 undefined */
export function lastOfflineSec(v: unknown): number | undefined {
  const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

const HOUR = 3600

/**
 * 离线时长：向下取整到小时，「3天5小时」「3天」「5小时」「不足1小时」。
 * 在线、没有 lastOffline、lastOffline 比现在还晚（时钟不准）时为空串，页面只显示「在线」/「离线」。
 */
export function offlineDuration(p: { online: boolean; lastOffline?: number }, nowMs: number): string {
  // 在线项目也可能带着上一次的 last_offline
  if (p.online || !p.lastOffline) return ''
  const sec = nowMs / 1000 - p.lastOffline
  if (sec < 0) return ''
  const hours = Math.floor(sec / HOUR)
  if (hours < 1) return '不足1小时'
  const d = Math.floor(hours / 24), h = hours % 24
  return (d ? `${d}天` : '') + (h ? `${h}小时` : '')
}
