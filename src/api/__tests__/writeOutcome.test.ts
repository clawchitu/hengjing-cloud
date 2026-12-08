// 写请求出错后的分类（温控、新风、统一控制共用）：只有确定的才算未下发 / 被拒，其余一律结果未知。
import { describe, expect, it } from 'vitest'
import { ApiError } from '../errors'
import { outcomeOf } from '../writeOutcome'

describe('outcomeOf', () => {
  it.each([
    ['控制屏明确拒绝', new ApiError('ctrl', '控制屏忙'), 'rejected'],
    ['网关无权限（403）', new ApiError('forbidden', '没有权限', { status: 403 }), 'rejected'],
    ['后端参数错误（400）', new ApiError('bad_request', '参数错误', { status: 400 }), 'rejected'],
    ['未登录（401）：网关在转发前就拒了', new ApiError('unauthenticated', '请重新登录', { status: 401 }), 'not-sent'],
    ['控制屏未连接（503 + code 14）', new ApiError('unavailable', '控制屏未连接', { status: 503, code: 14 }), 'not-sent'],
    ['前端写防护（无状态）', new ApiError('write_blocked', '下发已关闭'), 'not-sent'],
    ['写消息校验不过（无状态）', new ApiError('bad_request', '写消息缺少字段'), 'not-sent'],
    ['503 不带 code 14（网关纯文本）', new ApiError('unavailable', 'x', { status: 503 }), 'unknown'],
    ['超时', new ApiError('timeout', '请求超时'), 'unknown'],
    ['断网', new ApiError('network', '网络错误'), 'unknown'],
    ['500', new ApiError('server', 'x', { status: 500 }), 'unknown'],
    ['中止（可能已到控制屏）', new ApiError('aborted', '已取消'), 'unknown'],
    ['不是 ApiError', new Error('boom'), 'unknown'],
    ['不是错误对象', 'x', 'unknown'],
  ] as const)('%s → %s', (_n, err, want) => expect(outcomeOf(err)).toBe(want))
})
