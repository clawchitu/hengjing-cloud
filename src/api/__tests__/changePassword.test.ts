// @vitest-environment jsdom
// 修改密码接口函数（接口文档 v2 第 13 节）。只用假后端。口令都是测试里现编的假值。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeMyPassword } from '../auth'
import { setConfig } from '../config'
import { ApiError, redact } from '../errors'
import { isWritePath } from '../guard'
import { __resetHttpForTests } from '../http'
import { clearTokens, writeTokens } from '../tokens'
import { fakeBackend, json, text } from './helpers'

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub, n: 1 }))}.s`
const OLD = 'old-pass-0001'
const NEW = 'new-pass-0002'

beforeEach(() => {
  setConfig({ apiBase: '/api', apiEnv: 'test', dataSource: 'real' })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); clearTokens()
  writeTokens({ accessToken: jwt('u1'), refreshToken: 'R1', expiresAt: Date.now() + 3600_000, loginAt: Date.now() })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); setConfig(null) })

describe('changeMyPassword', () => {
  it('POST /me/change-password，请求体只有 old_password、new_password，带当前令牌；成功返回 200 {}', async () => {
    const be = fakeBackend({ '/me/change-password': () => json({}) })
    await expect(changeMyPassword(OLD, NEW)).resolves.toBeUndefined()
    expect(be.calls).toHaveLength(1)
    expect(be.calls[0].method).toBe('POST')
    expect(be.calls[0].url).toBe('/api/me/change-password')
    expect(be.calls[0].body).toEqual({ old_password: OLD, new_password: NEW })
    expect(be.calls[0].headers.Authorization).toBe(`Bearer ${jwt('u1')}`)
  })

  it('输入什么发什么，不去首尾空格', async () => {
    const be = fakeBackend({ '/me/change-password': () => json({}) })
    await changeMyPassword(' a b ', ' c d ')
    expect(be.calls[0].body).toEqual({ old_password: ' a b ', new_password: ' c d ' })
  })

  it.each([
    ['新密码为空', OLD, ''],
    ['原密码为空', '', NEW],
    ['都为空', '', ''],
    ['新密码不是字符串', OLD, undefined],
    ['新密码是 null', OLD, null],
  ])('%s：不发请求（后端不拒绝空的新密码，12/8 实测会把账号改成登不上）', async (_n, o, n) => {
    const be = fakeBackend({ '/me/change-password': () => json({}) })
    await expect(changeMyPassword(o as string, n as string)).rejects.toMatchObject({ kind: 'bad_request', message: '密码不能为空' })
    expect(be.calls).toHaveLength(0)
  })

  it('新旧相同：不发请求', async () => {
    const be = fakeBackend({ '/me/change-password': () => json({}) })
    await expect(changeMyPassword(OLD, OLD)).rejects.toMatchObject({ kind: 'bad_request', message: '新密码不能与原密码相同' })
    expect(be.calls).toHaveLength(0)
  })

  it.each([
    ['输入的旧密码错误'],
    ['新旧密码不可以相同'],
  ])('后端拒绝（400 code 3「%s」）：原话作为错误文案抛出，不重发', async (message) => {
    const be = fakeBackend({ '/me/change-password': () => json({ code: 3, message }, 400) })
    const e = await changeMyPassword(OLD, NEW).catch((x) => x)
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({ kind: 'bad_request', status: 400, code: 3, message })
    expect(be.calls).toHaveLength(1)
  })

  it('断网：抛 network，只发一次（不自动重试，结果未知）', async () => {
    const fetchMock = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    vi.stubGlobal('fetch', fetchMock)
    await expect(changeMyPassword(OLD, NEW)).rejects.toMatchObject({ kind: 'network' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('首次被令牌校验拒绝（401 code 16）：续期后重发一次，请求体相同；第一次没有执行，所以密码只改一次', async () => {
    localStorage.setItem('hjc-last-activity', String(Date.now())) // 续期前会查 8 小时无操作
    let n = 0
    const be = fakeBackend({
      '/me/change-password': () => (++n === 1 ? json({ code: 16, message: 'token expired' }, 401) : json({})),
      '/auth/refresh': () => json({ access_token: jwt('u1') + 'x', refresh_token: 'R2', expires_in: 7200 }),
    })
    await expect(changeMyPassword(OLD, NEW)).resolves.toBeUndefined()
    const calls = be.callsTo('/me/change-password')
    expect(calls).toHaveLength(2)
    expect(calls[0].body).toEqual(calls[1].body)
    expect(be.callsTo('/auth/refresh')).toHaveLength(1)
  })

  it('没有权限（网关 403 no permission）：抛 forbidden，不当成登录失效', async () => {
    fakeBackend({ '/me/change-password': () => text('no permission', 403) })
    await expect(changeMyPassword(OLD, NEW)).rejects.toMatchObject({ kind: 'forbidden' })
  })

  it('脱敏：后端把密码原文带回错误文案时换成 ***；请求结束后不再登记', async () => {
    fakeBackend({ '/me/change-password': () => json({ code: 3, message: `bad old ${OLD} new ${NEW}` }, 400) })
    const e = await changeMyPassword(OLD, NEW).catch((x) => x) as ApiError
    expect(e.message).toBe('bad old *** new ***')
    expect(e.message).not.toContain(OLD)
    // 结束后名单里不留密码（不把密码长期留在内存的名单里）
    expect(redact(`x ${OLD} y`)).toBe(`x ${OLD} y`)
  })

  it('不写任何存储：调用前后 localStorage / sessionStorage 里都没有密码', async () => {
    fakeBackend({ '/me/change-password': () => json({}) })
    await changeMyPassword(OLD, NEW)
    const dump = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
    expect(dump).not.toContain(OLD)
    expect(dump).not.toContain(NEW)
  })

  it('不是设备写路径（不经 guard.ts 的写入口）', () => {
    expect(isWritePath('/me/change-password')).toBe(false)
  })
})
