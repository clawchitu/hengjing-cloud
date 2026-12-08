import { describe, expect, it } from 'vitest'
import { isWrongOldPassword, passwordDefaults, passwordSchema } from './passwordSchema'

const msgs = (v: unknown) => {
  const r = passwordSchema.safeParse(v)
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}:${i.message}`)
}

describe('修改密码表单校验', () => {
  it('三项必填', () => {
    expect(msgs(passwordDefaults)).toEqual(['oldPassword:请输入原密码', 'newPassword:请输入新密码', 'confirm:请再次输入新密码'])
  })
  it('空的新密码不通过（后端不拒绝空密码，必须前端拦）', () => {
    expect(msgs({ oldPassword: 'old', newPassword: '', confirm: '' })).toEqual(['newPassword:请输入新密码', 'confirm:请再次输入新密码'])
  })
  it('新密码和原密码相同', () => {
    expect(msgs({ oldPassword: 'same', newPassword: 'same', confirm: 'same' })).toEqual(['newPassword:新密码不能与原密码相同'])
  })
  it('两次输入不一致', () => {
    expect(msgs({ oldPassword: 'old', newPassword: 'new-1', confirm: 'new-2' })).toEqual(['confirm:两次输入的新密码不一致'])
  })
  it('两次一致且不同于原密码才通过；不去首尾空格', () => {
    const v = { oldPassword: ' old ', newPassword: ' new ', confirm: ' new ' }
    expect(passwordSchema.parse(v)).toEqual(v)
    expect(msgs({ oldPassword: 'old', newPassword: 'new', confirm: 'new ' })).toEqual(['confirm:两次输入的新密码不一致'])
    expect(msgs({ oldPassword: 'a', newPassword: ' ', confirm: ' ' })).toEqual([])
  })
  it('超长拒绝', () => {
    expect(msgs({ oldPassword: 'o', newPassword: 'x'.repeat(129), confirm: 'x'.repeat(129) })).toEqual(['newPassword:密码过长'])
  })
  it('识别后端「原密码不对」的原话（12/8 实测），其他原因不误判', () => {
    expect(isWrongOldPassword('输入的旧密码错误')).toBe(true)
    expect(isWrongOldPassword('新旧密码不可以相同')).toBe(false)
    expect(isWrongOldPassword('密码长度不足')).toBe(false)
    expect(isWrongOldPassword('')).toBe(false)
  })
})
