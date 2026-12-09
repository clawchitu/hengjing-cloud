// @vitest-environment jsdom
// 记住密码（做法 B：页面自己加密保存）。账号、口令都是测试里现编的假值。
import 'fake-indexeddb/auto'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { redact } from '../../api/errors'
import {
  __settleRememberForTests, clearRemembered, forgetRememberedSecret, loadRememberedPassword, readRemembered, rememberLogin,
  REMEMBER_AT_KEY, REMEMBER_DB, REMEMBER_KEY, REMEMBER_OFF_HINT, REMEMBER_TTL_MS,
} from './remember'
import { hasRememberDb, putRawRow, rawRow, rawText } from './idbTestHelpers'
import { PASSWORD_CHANGED_NOTICE, setLoginHandoff, takeLoginHandoff } from './handoff'

const ACCOUNT = 'acct-1'
const PW = 'pw-12345678'
const T0 = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000
const webStorage = () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })

beforeEach(async () => {
  await clearRemembered()
  vi.stubGlobal('indexedDB', new FakeIDBFactory())
  localStorage.clear(); sessionStorage.clear()
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('存和读', () => {
  it('没记过：读到空账号、空密码，不建库', async () => {
    expect(readRemembered(T0)).toBe('')
    expect(await loadRememberedPassword('', T0)).toBe('')
    expect(await hasRememberDb()).toBe(false)
  })

  it('存：localStorage 只有账号名和时间；密码加密后在 IndexedDB，任何存储里都没有明文', async () => {
    expect(await rememberLogin(ACCOUNT, PW, T0)).toBe(true)
    expect({ ...localStorage }).toEqual({ [REMEMBER_KEY]: ACCOUNT, [REMEMBER_AT_KEY]: String(T0) })
    expect(sessionStorage.length).toBe(0)
    const row = (await rawRow())!
    expect(Object.keys(row).sort()).toEqual(['account', 'at', 'ct', 'iv', 'key', 'v'])
    expect(row).toMatchObject({ v: 1, account: ACCOUNT, at: T0 })
    expect(row.iv.byteLength).toBe(12)
    // AES-GCM：密文 = 明文长度 + 16 字节校验
    expect(row.ct.byteLength).toBe(new TextEncoder().encode(PW).length + 16)
    expect(webStorage() + (await rawText()) + document.cookie).not.toContain(PW)
  })

  it('密钥不可导出，只能用来加解密', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    const { key } = (await rawRow())!
    expect(key.extractable).toBe(false)
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
    expect([...key.usages].sort()).toEqual(['decrypt', 'encrypt'])
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow()
    await expect(crypto.subtle.exportKey('jwk', key)).rejects.toThrow()
  })

  it('读：账号同步读到，密码解出来和存进去的一样（含中文、空格、符号）', async () => {
    const odd = ' 密码 pä$$ "引号" \\ 🙂 '
    await rememberLogin(ACCOUNT, odd, T0)
    expect(readRemembered(T0 + DAY)).toBe(ACCOUNT)
    expect(await loadRememberedPassword(ACCOUNT, T0 + DAY)).toBe(odd)
  })

  it('每次保存都换新密钥和新 IV；只保留最后一次', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    const a = (await rawRow())!
    await rememberLogin('acct-2', 'pw-another-0002', T0 + 1)
    const b = (await rawRow())!
    expect([...b.iv]).not.toEqual([...a.iv])
    expect(readRemembered(T0 + 2)).toBe('acct-2')
    expect(await loadRememberedPassword('acct-2', T0 + 2)).toBe('pw-another-0002')
    // 旧账号名读不到任何密码，库里那条也随之删掉
    await rememberLogin(ACCOUNT, PW, T0)
    localStorage.setItem(REMEMBER_KEY, 'acct-2')
    expect(await loadRememberedPassword('acct-2', T0)).toBe('')
    expect(await hasRememberDb()).toBe(false)
  })

  it('空账号不存；空密码只记账号、库里不留旧密码', async () => {
    expect(await rememberLogin('', PW, T0)).toBe(false)
    expect(localStorage.length).toBe(0)
    await rememberLogin(ACCOUNT, PW, T0)
    expect(await rememberLogin(ACCOUNT, '', T0 + 1)).toBe(false)
    expect(readRemembered(T0 + 2)).toBe(ACCOUNT)
    expect(await loadRememberedPassword(ACCOUNT, T0 + 2)).toBe('')
    expect(await hasRememberDb()).toBe(false)
  })

  it('密文被换到别的账号名下、或被改过：解不开，返回空并删掉', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    const row = (await rawRow())!
    await putRawRow({ ...row, account: 'acct-2' })
    expect(await loadRememberedPassword('acct-2', T0)).toBe('')
    expect(await hasRememberDb()).toBe(false)

    await rememberLogin(ACCOUNT, PW, T0)
    const again = (await rawRow())!
    const ct = new Uint8Array(again.ct.slice(0)); ct[0] ^= 1
    await putRawRow({ ...again, ct: ct.buffer })
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe('')
    expect(await hasRememberDb()).toBe(false)
  })

  it('库里的东西不是预期的形状：按没记住处理并删掉', async () => {
    for (const bad of [{ v: 2, account: ACCOUNT }, 'text', { v: 1, account: ACCOUNT, at: T0, key: {}, iv: 'x', ct: 'y' }]) {
      await putRawRow(bad)
      expect(await loadRememberedPassword(ACCOUNT, T0)).toBe('')
      expect(await hasRememberDb()).toBe(false)
    }
  })
})

describe('30 天过期', () => {
  it('刚好 30 天还在；过了 30 天账号和密码都按没记住处理，并清掉', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    expect(readRemembered(T0 + REMEMBER_TTL_MS)).toBe(ACCOUNT)
    expect(await loadRememberedPassword(ACCOUNT, T0 + REMEMBER_TTL_MS)).toBe(PW)
    expect(REMEMBER_TTL_MS).toBe(30 * DAY)

    expect(readRemembered(T0 + REMEMBER_TTL_MS + 1)).toBe('')
    expect(localStorage.length).toBe(0)
    await clearRemembered() // 等排队的删除做完
    expect(await hasRememberDb()).toBe(false)
  })

  it('只有密码那一行过期（账号时间被人改新）：密码不给，并删掉', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    const later = T0 + REMEMBER_TTL_MS + DAY
    localStorage.setItem(REMEMBER_AT_KEY, String(later))
    expect(readRemembered(later)).toBe(ACCOUNT)
    expect(await loadRememberedPassword(ACCOUNT, later)).toBe('')
    expect(await hasRememberDb()).toBe(false)
  })

  it('保存时间无效（不是数字、比现在晚一天以上）：按没记住处理并清掉', async () => {
    for (const at of ['abc', '', '-1', '1e30', String(T0 + 2 * DAY)]) {
      await rememberLogin(ACCOUNT, PW, T0)
      localStorage.setItem(REMEMBER_AT_KEY, at)
      expect(readRemembered(T0)).toBe('')
      expect(localStorage.length).toBe(0)
      await clearRemembered()
      expect(await hasRememberDb()).toBe(false)
    }
  })

  it('账号名那个键没了、时间和库还在（老版本页面去掉勾只删账号名）：打开登录页时一起清掉', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    localStorage.removeItem(REMEMBER_KEY)
    expect(readRemembered(T0 + 1)).toBe('')
    await __settleRememberForTests()
    expect(localStorage.length).toBe(0)
    expect(await hasRememberDb()).toBe(false)
  })

  it('重新登录一次就重新算 30 天', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    await rememberLogin(ACCOUNT, PW, T0 + 20 * DAY)
    expect(readRemembered(T0 + 45 * DAY)).toBe(ACCOUNT)
    expect(await loadRememberedPassword(ACCOUNT, T0 + 45 * DAY)).toBe(PW)
  })
})

describe('清除（去掉勾、不勾登录、修改密码成功都走这里）', () => {
  it('账号名、时间、密钥和密文一起清掉', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    await clearRemembered()
    expect(localStorage.length).toBe(0)
    expect(await hasRememberDb()).toBe(false)
    expect(readRemembered(T0)).toBe('')
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe('')
  })

  it('保存还没做完就清除：最后一定是清掉的', async () => {
    const saving = rememberLogin(ACCOUNT, PW, T0)
    const clearing = clearRemembered()
    expect(localStorage.length).toBe(0) // localStorage 当场清
    expect(await saving).toBe(false)
    await clearing
    expect(await hasRememberDb()).toBe(false)
  })

  it('读取还没做完就清除：读不到密码（去掉勾以后不能再把密码填回去）', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    const loading = loadRememberedPassword(ACCOUNT, T0)
    const clearing = clearRemembered()
    expect(await loading).toBe('')
    await clearing
    expect(await hasRememberDb()).toBe(false)
  })

  it('清除之后再保存：存的是新的', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    void clearRemembered()
    expect(await rememberLogin('acct-2', 'pw-another-0002', T0)).toBe(true)
    expect(await loadRememberedPassword('acct-2', T0)).toBe('pw-another-0002')
  })
})

describe('两个标签页（各自一份内存状态，共用同一份存储）', () => {
  /** 卡住加密：返回放行函数 */
  function gateEncrypt() {
    let release = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
    const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => { await gate; return encrypt(...a) })
    return { release: () => release(), spy }
  }
  it('A 保存途中 B 去掉勾：A 不再写库，最后是清掉的', async () => {
    const g = gateEncrypt()
    const saving = rememberLogin(ACCOUNT, PW, T0)
    await vi.waitFor(() => expect(g.spy).toHaveBeenCalledTimes(1))
    vi.resetModules()
    const tabB = await import('./remember')
    await tabB.clearRemembered()
    g.release()
    expect(await saving).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(await hasRememberDb()).toBe(false)
  })
  it('A 核对完、正在写库时 B 去掉勾（B 的删库先做完）：A 写完自己把库删掉', async () => {
    const get = Storage.prototype.getItem
    let n = 0
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      const v = get.call(this, k)
      // 「写库前核对」读完第二个键之后，别的标签页清掉了 localStorage
      if (k === REMEMBER_AT_KEY && ++n === 1) { localStorage.removeItem(REMEMBER_KEY); localStorage.removeItem(REMEMBER_AT_KEY) }
      return v
    })
    expect(await rememberLogin(ACCOUNT, PW, T0)).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(await hasRememberDb()).toBe(false)
  })
  it('A 读取途中 B 去掉勾：A 不再拿到旧密码', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    let release = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle)
    const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...a) => { await gate; return decrypt(...a) })
    const loading = loadRememberedPassword(ACCOUNT, T0)
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    vi.resetModules()
    const tabB = await import('./remember')
    await tabB.clearRemembered()
    release()
    expect(await loading).toBe('')
    expect(redact(`bad ${PW}`)).toBe(`bad ${PW}`) // 也没有留在内存名单里
  })
  it.each([
    ['清除后又用同一账号存了新密码', ACCOUNT],
    ['换了账号保存', 'acct-2'],
  ])('A 读取途中 B %s：A 不拿到旧密码', async (_n, accountB) => {
    await rememberLogin(ACCOUNT, PW, T0)
    let release = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle)
    const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...a) => { await gate; return decrypt(...a) })
    const loading = loadRememberedPassword(ACCOUNT, T0)
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    vi.resetModules()
    const tabB = await import('./remember')
    await tabB.clearRemembered()
    expect(await tabB.rememberLogin(accountB, 'pw-new-00000002', T0 + 1)).toBe(true)
    release()
    expect(await loading).toBe('')
    // B 存的不受影响
    spy.mockRestore()
    expect(await tabB.loadRememberedPassword(accountB, T0 + 2)).toBe('pw-new-00000002')
  })
  it('A 保存途中 B 换了账号保存：A 不覆盖 B 存的', async () => {
    const g = gateEncrypt()
    const saving = rememberLogin(ACCOUNT, PW, T0)
    await vi.waitFor(() => expect(g.spy).toHaveBeenCalledTimes(1))
    vi.resetModules()
    const tabB = await import('./remember')
    localStorage.setItem(REMEMBER_KEY, 'acct-2'); localStorage.setItem(REMEMBER_AT_KEY, String(T0 + 5))
    g.release()
    expect(await saving).toBe(false)
    expect(tabB.readRemembered(T0 + 6)).toBe('acct-2')
    expect(await rawRow()).toBeUndefined()
  })
})

describe('老版本的数据（做法 A 只存了账号名）', () => {
  it('按「记了账号、没有密码」处理：账号读得到，密码为空，不报错；从这次打开起算 30 天', async () => {
    localStorage.setItem(REMEMBER_KEY, ACCOUNT)
    expect(readRemembered(T0)).toBe(ACCOUNT)
    expect(localStorage.getItem(REMEMBER_AT_KEY)).toBe(String(T0))
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe('')
    expect(await hasRememberDb()).toBe(false)
    expect(readRemembered(T0 + 29 * DAY)).toBe(ACCOUNT)
    expect(readRemembered(T0 + 31 * DAY)).toBe('')
  })

  it('登录一次后就存上密码', async () => {
    localStorage.setItem(REMEMBER_KEY, ACCOUNT)
    readRemembered(T0)
    expect(await rememberLogin(ACCOUNT, PW, T0 + 1)).toBe(true)
    expect(await loadRememberedPassword(ACCOUNT, T0 + 2)).toBe(PW)
  })
})

describe('存储或加密接口不可用：不报错，退回只记账号', () => {
  const expectAccountOnly = async () => {
    expect(await rememberLogin(ACCOUNT, PW, T0)).toBe(false)
    expect(readRemembered(T0)).toBe(ACCOUNT)
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe('')
    expect(webStorage()).not.toContain(PW)
    await expect(clearRemembered()).resolves.toBeUndefined()
    expect(readRemembered(T0)).toBe('')
  }
  it('没有 IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined)
    await expectAccountOnly()
  })
  it('没有加密接口（非 https 页面没有 crypto.subtle）', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    await expectAccountOnly()
    expect(await hasRememberDb()).toBe(false)
  })
  it('IndexedDB 一打开就抛错（部分浏览器的无痕模式）', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new DOMException('denied', 'SecurityError') }, deleteDatabase: () => { throw new DOMException('denied', 'SecurityError') } })
    await expectAccountOnly()
  })
  it('IndexedDB 打开后一直不应答：等 15 秒放弃，不卡住后面的操作', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const never = () => ({})
    vi.stubGlobal('indexedDB', { open: never, deleteDatabase: never })
    let saved: boolean | undefined
    void rememberLogin(ACCOUNT, PW, T0).then((ok) => { saved = ok })
    // 加密是真异步（不走假时钟），所以一小步一小步推进，直到保存给出结果
    for (let i = 0; i < 400 && saved === undefined; i++) { await vi.advanceTimersByTimeAsync(100); await crypto.subtle.digest('SHA-256', new Uint8Array(1)) }
    expect(saved).toBe(false)
    expect(readRemembered(T0)).toBe(ACCOUNT)
    // 后面的清除也能排上、做完
    let cleared = false
    void clearRemembered().then(() => { cleared = true })
    for (let i = 0; i < 400 && !cleared; i++) await vi.advanceTimersByTimeAsync(100)
    expect(cleared).toBe(true)
  })
  it('读取时 IndexedDB 临时打不开一次：这次读到空，存着的密码不删，下次照常读到', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    const real = globalThis.indexedDB
    let n = 0
    vi.stubGlobal('indexedDB', {
      open: (...a: [string, number]) => { if (n++ === 0) throw new DOMException('transient', 'UnknownError'); return real.open(...a) },
      deleteDatabase: (name: string) => real.deleteDatabase(name), databases: () => real.databases(),
    })
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe('')
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe(PW)
  })
  it('读取时 IndexedDB 这一次一直不应答：等到点放弃，存着的密码不删', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    const real = globalThis.indexedDB
    let n = 0
    vi.stubGlobal('indexedDB', {
      open: (...a: [string, number]) => (n++ === 0 ? {} : real.open(...a)),
      deleteDatabase: (name: string) => real.deleteDatabase(name), databases: () => real.databases(),
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let first: string | undefined
    void loadRememberedPassword(ACCOUNT, T0).then((v) => { first = v })
    for (let i = 0; i < 400 && first === undefined; i++) await vi.advanceTimersByTimeAsync(100)
    expect(first).toBe('')
    vi.useRealTimers()
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe(PW)
  })
  it('解密这一次一直不返回：到点放弃，存着的密码不删', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    vi.spyOn(crypto.subtle, 'decrypt').mockReturnValueOnce(new Promise(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let first: string | undefined
    void loadRememberedPassword(ACCOUNT, T0).then((v) => { first = v })
    for (let i = 0; i < 400 && first === undefined; i++) await vi.advanceTimersByTimeAsync(100)
    expect(first).toBe('')
    vi.useRealTimers()
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe(PW)
  })
  it('加密调用一直不返回：到点按没存上处理，后面的清除照样做完', async () => {
    vi.spyOn(crypto.subtle, 'encrypt').mockReturnValueOnce(new Promise(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let saved: boolean | undefined
    let cleared = false
    void rememberLogin(ACCOUNT, PW, T0).then((ok) => { saved = ok })
    void clearRemembered().then(() => { cleared = true })
    for (let i = 0; i < 400 && !cleared; i++) { await vi.advanceTimersByTimeAsync(100); await crypto.subtle.digest('SHA-256', new Uint8Array(1)) }
    expect(saved).toBe(false)
    expect(cleared).toBe(true)
    vi.useRealTimers()
    expect(await hasRememberDb()).toBe(false)
  })
  it('加密失败、写库失败：不留旧密码', async () => {
    await rememberLogin('acct-0', 'pw-old-00000000', T0)
    vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValueOnce(new Error('boom'))
    expect(await rememberLogin(ACCOUNT, PW, T0)).toBe(false)
    expect(await hasRememberDb()).toBe(false)
    expect(readRemembered(T0)).toBe(ACCOUNT)
  })
  it('localStorage 不可用：什么都不记，也不抛错', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(await rememberLogin('acct-2', 'pw-another-0002', T0)).toBe(false)
    expect(await hasRememberDb()).toBe(false)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied') })
    expect(readRemembered(T0)).toBe('')
    await expect(clearRemembered()).resolves.toBeUndefined()
  })
})

describe('脱敏名单', () => {
  it('解出来的密码在内存期间，报错文案里出现原文会被换成 ***；登录页离开后不再登记', async () => {
    await rememberLogin(ACCOUNT, PW, T0)
    expect(redact(`bad ${PW}`)).toBe(`bad ${PW}`) // 保存做完就不留在内存名单里
    expect(await loadRememberedPassword(ACCOUNT, T0)).toBe(PW)
    expect(redact(`bad ${PW}`)).toBe('bad ***')
    forgetRememberedSecret()
    expect(redact(`bad ${PW}`)).toBe(`bad ${PW}`)
  })
  it('保存过程中也在名单里；登录页这时离开（forgetRememberedSecret）不会把它提前撤掉', async () => {
    const saving = rememberLogin(ACCOUNT, PW, T0)
    expect(redact(`bad ${PW}`)).toBe('bad ***')
    forgetRememberedSecret()
    expect(redact(`bad ${PW}`)).toBe('bad ***')
    await saving
    expect(redact(`bad ${PW}`)).toBe(`bad ${PW}`)
  })
})

describe('文案和键名', () => {
  it('取消勾选的提示不再提浏览器；键都用 hjc- 前缀', () => {
    expect(REMEMBER_OFF_HINT).toBe('已不再记住')
    for (const k of [REMEMBER_KEY, REMEMBER_AT_KEY, REMEMBER_DB]) expect(k.startsWith('hjc-')).toBe(true)
    expect(REMEMBER_KEY).toBe('hjc-remember-account') // 老版本的键，不能改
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
