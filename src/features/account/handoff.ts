// 修改密码成功后带给登录页的一次性信息：预填的账号和一条成功提示。只放内存（不写 localStorage / sessionStorage），
// 登录页取走即清；刷新页面就没有了。
export interface LoginHandoff { account: string; notice: string }
let pending: LoginHandoff | null = null
export function setLoginHandoff(h: LoginHandoff): void { pending = h }
export function takeLoginHandoff(): LoginHandoff | null { const h = pending; pending = null; return h }
export const PASSWORD_CHANGED_NOTICE = '密码已修改，请用新密码登录'
