// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canOfferCredential, clearRemembered, offerCredential, readRemembered, REMEMBER_KEY, writeRemembered } from './remember'
import { PASSWORD_CHANGED_NOTICE, setLoginHandoff, takeLoginHandoff } from './handoff'

beforeEach(() => { localStorage.clear(); sessionStorage.clear() })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** 装一个假的浏览器凭据接口，返回 store 的 mock */
function fakeCredentials(store = vi.fn(async (c: unknown) => c)) {
  class PasswordCredential { id: string; password: string; name?: string; constructor(i: { id: string; password: string; name?: string }) { this.id = i.id; this.password = i.password; this.name = i.name } }
  vi.stubGlobal('PasswordCredential', PasswordCredential)
  vi.stubGlobal('navigator', { ...navigator, credentials: { store } })
  return store
}

describe('记住的账号名', () => {
  it('只写一个键，值就是账号名；清除后读到空', () => {
    expect(readRemembered()).toBe('')
    writeRemembered('acct-1')
    expect(localStorage.getItem(REMEMBER_KEY)).toBe('acct-1')
    expect(Object.keys(localStorage)).toEqual([REMEMBER_KEY])
    expect(sessionStorage.length).toBe(0)
    expect(readRemembered()).toBe('acct-1')
    clearRemembered()
    expect(readRemembered()).toBe('')
    expect(localStorage.length).toBe(0)
  })
  it('空账号不写；存储不可用时不抛错', () => {
    writeRemembered('')
    expect(localStorage.length).toBe(0)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied') })
    expect(() => writeRemembered('a')).not.toThrow()
    expect(readRemembered()).toBe('')
    expect(() => clearRemembered()).not.toThrow()
  })
})

describe('请浏览器保存密码（特性检测）', () => {
  it('没有凭据接口（Safari、Firefox、jsdom）：不支持，offerCredential 返回 false、不抛错', async () => {
    expect(canOfferCredential()).toBe(false)
    expect(await offerCredential('acct-1', 'pw-12345678')).toBe(false)
  })
  it('有接口：把账号和密码原样交给浏览器；页面的存储里没有密码', async () => {
    const store = fakeCredentials()
    expect(canOfferCredential()).toBe(true)
    expect(await offerCredential('acct-1', 'pw-12345678')).toBe(true)
    expect(store).toHaveBeenCalledTimes(1)
    expect(store.mock.calls[0][0]).toMatchObject({ id: 'acct-1', password: 'pw-12345678' })
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain('pw-12345678')
  })
  it('浏览器拒绝或出错：返回 false，不抛错', async () => {
    fakeCredentials(vi.fn(async () => { throw new Error('NotAllowedError') }))
    expect(await offerCredential('acct-1', 'pw-12345678')).toBe(false)
  })
  it('账号或密码为空不调用', async () => {
    const store = fakeCredentials()
    expect(await offerCredential('', 'x')).toBe(false)
    expect(await offerCredential('a', '')).toBe(false)
    expect(store).not.toHaveBeenCalled()
  })
  it('只有构造器、没有 store 方法：按不支持', () => {
    vi.stubGlobal('PasswordCredential', class {})
    expect(canOfferCredential()).toBe(false)
  })
})

describe('修改密码后带给登录页的信息', () => {
  it('只在内存里，取一次就清', () => {
    expect(takeLoginHandoff()).toBeNull()
    setLoginHandoff({ account: 'acct-1', notice: PASSWORD_CHANGED_NOTICE })
    expect(localStorage.length + sessionStorage.length).toBe(0)
    expect(takeLoginHandoff()).toEqual({ account: 'acct-1', notice: '密码已修改，请用新密码登录' })
    expect(takeLoginHandoff()).toBeNull()
  })
})
