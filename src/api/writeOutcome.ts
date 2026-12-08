// 写请求出错后的分类（温控 201 / 206、统一控制共用；新风 204 经温控的 classify 间接使用）。
// 只有能确定的才算 not-sent / rejected，其余一律结果未知：请求可能已经到达控制屏并执行。
import { isApiError, type ApiErrorKind } from './errors'

export type FailureOutcome = 'not-sent' | 'rejected'
export type Outcome = FailureOutcome | 'unknown'

/**
 * 前端自己在发请求之前抛的（没有 HTTP 状态）：写防护拦截、写消息校验不过 → 肯定没发出。
 * aborted 不算：fetch 发出后被取消也是无状态的 aborted，可能已经到了控制屏
 */
const LOCAL_NOT_SENT = new Set<ApiErrorKind>(['write_blocked', 'bad_request'])
/** 后端或网关明确拒绝、不会转给控制屏执行的 */
const REJECTED = new Set<ApiErrorKind>(['ctrl', 'forbidden', 'unauthenticated', 'bad_request'])

export function outcomeOf(e: unknown): Outcome {
  if (!isApiError(e)) return 'unknown'
  // 未认证（401 / 网关 token err）：网关在转给控制屏之前就拒了，确定没执行。写入口不重放，按「未执行」结束
  if (e.kind === 'unauthenticated') return 'not-sent'
  // 控制屏未连接（503 + gRPC code 14）：后端没有可用的连接，没转给控制屏（第二道防线）
  if (e.kind === 'unavailable' && e.code === 14) return 'not-sent'
  if (e.status === undefined && LOCAL_NOT_SENT.has(e.kind)) return 'not-sent'
  if (e.kind === 'ctrl' || (e.status !== undefined && REJECTED.has(e.kind))) return 'rejected'
  return 'unknown'
}
