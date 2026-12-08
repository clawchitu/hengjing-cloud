// 记住密码（plan-v2 4.4 做法 A，负责人 12/8 定）：密码交给浏览器的密码管理器保存，页面自己不存密码。
// 页面只在 localStorage 里记住账号名（存在 = 上次勾了「记住密码」，下次默认勾上并预填账号）。
// 这里不接触令牌；密码只在 offerCredential() 里原样交给浏览器，不写任何存储、不进日志。

/** 只存账号名，不含密码、不含令牌 */
export const REMEMBER_KEY = 'hjc-remember-account'

export function readRemembered(): string {
  try { return localStorage.getItem(REMEMBER_KEY) ?? '' } catch { return '' }
}
export function writeRemembered(account: string): void {
  try { if (account) localStorage.setItem(REMEMBER_KEY, account) } catch { /* 存储不可用：这次不记 */ }
}
export function clearRemembered(): void {
  try { localStorage.removeItem(REMEMBER_KEY) } catch { /* 存储不可用 */ }
}

interface PasswordCredentialCtor { new (init: { id: string; password: string; name?: string }): Credential }
const ctor = (): PasswordCredentialCtor | undefined => (globalThis as { PasswordCredential?: PasswordCredentialCtor }).PasswordCredential

/** 浏览器有没有凭据保存接口（Chrome、Edge 等有；Safari、Firefox 没有）。按特性检测，不看浏览器名字 */
export function canOfferCredential(): boolean {
  return typeof ctor() === 'function' && typeof globalThis.navigator?.credentials?.store === 'function'
}

/**
 * 主动请浏览器保存账号和密码。存不存由浏览器和用户决定；不支持、被拒绝或出错都不提示、不影响登录，返回 false。
 * 只在登录成功、且用户勾了「记住密码」后调用。
 */
export async function offerCredential(account: string, password: string): Promise<boolean> {
  const C = ctor()
  if (!C || !canOfferCredential() || !account || !password) return false
  try {
    await navigator.credentials.store(new C({ id: account, password, name: account }))
    return true
  } catch { return false }
}

export const REMEMBER_HINT = '由浏览器保存，本页面不保存密码'
export const REMEMBER_HINT_UNSUPPORTED = '本浏览器只能记住账号；密码能否保存取决于浏览器自身设置'
export const REMEMBER_OFF_HINT = '已不再记住。浏览器里已保存的密码需在浏览器设置中删除。'
