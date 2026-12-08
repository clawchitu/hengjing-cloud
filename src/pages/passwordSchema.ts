// 修改密码表单的校验规则（zod）。长度、复杂度规则后端没给，这一轮前端不自己加（docs/plan-v2-界面设计.md 第 2 节）；
// 不去首尾空格，输入什么发什么。必填是硬规则：后端不拒绝空的新密码（12/8 实测），空值必须在前端拦住。
import { z } from 'zod'

export const PASSWORD_TEXT = {
  oldRequired: '请输入原密码',
  newRequired: '请输入新密码',
  confirmRequired: '请再次输入新密码',
  sameAsOld: '新密码不能与原密码相同',
  mismatch: '两次输入的新密码不一致',
  tooLong: '密码过长',
  failed: '修改失败，请稍后重试',
  // 请求发出后断网或超时：后端可能已经改了，不能说「没改成」
  network: '网络异常，无法确认是否修改成功。请稍后重试；如果提示原密码错误，说明已修改成功，请用新密码登录',
} as const

export const passwordSchema = z.object({
  oldPassword: z.string().min(1, PASSWORD_TEXT.oldRequired).max(128, PASSWORD_TEXT.tooLong),
  newPassword: z.string().min(1, PASSWORD_TEXT.newRequired).max(128, PASSWORD_TEXT.tooLong),
  confirm: z.string().min(1, PASSWORD_TEXT.confirmRequired),
}).superRefine((v, ctx) => {
  if (v.newPassword && v.oldPassword && v.newPassword === v.oldPassword) ctx.addIssue({ code: 'custom', path: ['newPassword'], message: PASSWORD_TEXT.sameAsOld })
  if (v.confirm && v.newPassword !== v.confirm) ctx.addIssue({ code: 'custom', path: ['confirm'], message: PASSWORD_TEXT.mismatch })
})

export type PasswordValues = z.infer<typeof passwordSchema>
export const passwordDefaults: PasswordValues = { oldPassword: '', newPassword: '', confirm: '' }

/**
 * 后端「原密码不对」的原话（12/8 实测：HTTP 400 code 3）。只用来决定提示显示在哪（原密码框下，并清空、聚焦）；
 * 显示的文字仍是后端返回的原话。后端换了说法就落到按钮上方的通用提示，不会丢。
 */
export const isWrongOldPassword = (message: string) => /旧密码错误|原密码(错误|不正确)/.test(message)
