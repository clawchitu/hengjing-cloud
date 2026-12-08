// 登录、当前用户、退出的接口函数。登录态（状态机、can()、主动续期）见 session.ts。
import { ApiError, registerSecrets } from './errors'
import { request } from './http'
import { clearTokens, readTokens, tokensFromResponse, writeTokens } from './tokens'

export interface MeUser {
  id: string
  name?: string
  mobile?: string
  parent_id?: string
  role_id?: string
  /** 1 经销商；0 平台用户（0 可能不传，缺失按平台用户处理） */
  type?: number
}
export interface MeResponse { user_entity?: MeUser; permission_paths?: string[] }

/** /me 的 type 判断身份：只有 1 是经销商，缺失或 0 都是平台用户 */
export const isDealer = (u: Pick<MeUser, 'type'> | null | undefined) => u?.type === 1

let currentUserId = ''
/** ctrl 同步消息要带 user_id（服务端目前不校验），取 /me 的 user_entity.id */
export const getCurrentUserId = () => currentUserId
export const setCurrentUserId = (id: string) => { currentUserId = id }

/**
 * POST /auth/login。恒境云一律传 isdp=true（负责人答复；没有集成功能的账号在登录时就被拒，
 * 后端返回 500 code 13，文案原样提示）。
 */
export async function login(mobile: string, password: string, opts: { store?: boolean } = {}) {
  const r = await request<{ access_token?: string; refresh_token?: string; expires_in?: number }>('/auth/login', {
    auth: false,
    body: { mobile, password, isdp: true },
  })
  const t = { ...tokensFromResponse(r), loginAt: Date.now() }
  // store=false：由调用方确认本次登录仍然有效后再写（session.ts）
  if (opts.store !== false) writeTokens(t)
  return t
}

/**
 * GET /me。结果只放内存。
 * accessToken：用指定令牌查（不读存储、不续期）；track=false：不更新 getCurrentUserId()，由调用方决定。
 */
export async function me(opts: { signal?: AbortSignal; accessToken?: string; track?: boolean } = {}) {
  const r = await request<MeResponse>('/me', { method: 'GET', signal: opts.signal, accessToken: opts.accessToken })
  if (opts.track !== false && r.user_entity?.id) setCurrentUserId(r.user_entity.id)
  return r
}

/** 网关按 permission_paths（/v1/... 路由模板，含 {id}）拦截；这里做同样的匹配，只用于显示 */
export function can(paths: readonly string[], route: string): boolean {
  const norm = (p: string) => (p.startsWith('/v1/') ? p : '/v1' + (p.startsWith('/') ? p : '/' + p))
  const target = norm(route).split('/')
  return paths.some((p) => {
    const segs = norm(p).split('/')
    return segs.length === target.length && segs.every((s, i) => s === target[i] || /^\{.+\}$/.test(s))
  })
}

/**
 * POST /auth/invalidate；不论成败本地登录态都已清掉。
 * 先取出令牌并立即清本地，再用取出的令牌调 invalidate：退出途中重新登录的新会话不受影响。
 */
export async function logout(opts: { skipInvalidate?: () => boolean } = {}) {
  const t = readTokens()
  const uid = currentUserId
  clearTokens()
  currentUserId = ''
  if (!t) return
  // skipInvalidate：调用前最后一次确认（无操作超时退出时，别的标签页可能刚登录，见 session.ts expireIdle）
  if (opts.skipInvalidate?.()) return
  try {
    await request('/auth/invalidate', { body: { user_id: uid }, accessToken: t.accessToken })
  } catch { /* 退出时忽略 */ }
}

// ---------------------------------------------------------------------------
// 修改自己的密码（接口文档 v2 第 13 节）

/** 正在提交的密码：登记到脱敏名单，报错文案、日志里出现原文会被换成 ***（errors.ts redact，8 位以上才替换） */
let pendingPasswords: string[] = []
registerSecrets(() => pendingPasswords)

/**
 * POST /me/change-password { old_password, new_password }。成功返回 200 {}。
 * 12/8 实测（专用测试账号）：原密码不对 → 400 code 3「输入的旧密码错误」；新旧相同 → 400 code 3「新旧密码不可以相同」。
 * **后端不拒绝空的新密码**（实测会把密码改成空，而登录不接受空密码，账号就登不上了），所以这里在发请求前拦住空值，
 * 页面的表单校验之外再守一道。输入什么发什么，不去首尾空格。
 * 不是设备下发，不经 guard.ts；e2e-live 的只读闸门按白名单放行，这条路由不在白名单里、会被拦（policy.test.ts 有用例）。
 */
export async function changeMyPassword(oldPassword: string, newPassword: string): Promise<void> {
  if (typeof oldPassword !== 'string' || typeof newPassword !== 'string' || !oldPassword || !newPassword) throw new ApiError('bad_request', '密码不能为空')
  if (oldPassword === newPassword) throw new ApiError('bad_request', '新密码不能与原密码相同')
  const mine = [oldPassword, newPassword]
  pendingPasswords = [...pendingPasswords, ...mine]
  try {
    await request('/me/change-password', { body: { old_password: oldPassword, new_password: newPassword } })
  } finally {
    pendingPasswords = pendingPasswords.filter((s) => !mine.includes(s))
  }
}
