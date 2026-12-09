// @vitest-environment jsdom
// 记住密码（H1）和修改密码（H2）的页面用例：真实接口形状 + 假后端，不连真实后端。账号、口令都是测试里现编的假值。
import 'fake-indexeddb/auto'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement, StrictMode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { toast as sonner } from 'sonner'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setConfig } from '../api/config'
import { __resetHttpForTests } from '../api/http'
import { createQueryClient } from '../api/query'
import { __resetSessionForTests, signIn } from '../api/session'
import { clearTokens, readTokens } from '../api/tokens'
import { fakeBackend, json } from '../api/__tests__/helpers'
import { AppProvider } from '../app/store'
import { OrgGate } from '../app/OrgGate'
import { Guard, LoginRoute } from '../app/routes'
import Layout from '../components/Layout'
import { __resetCurrentForTests } from '../data/org/current'
import { __resetSessionViewForTests } from '../data/session'
import { PASSWORD_CHANGED_NOTICE, setLoginHandoff, takeLoginHandoff } from '../features/account/handoff'
import { __settleRememberForTests, clearRemembered, loadRememberedPassword, readRemembered, rememberLogin, REMEMBER_AT_KEY, REMEMBER_KEY, REMEMBER_OFF_HINT, REMEMBER_TTL_MS } from '../features/account/remember'
import { hasRememberDb, rawRow, rawText } from '../features/account/idbTestHelpers'
import Password from './Password'
import { PASSWORD_TEXT } from './passwordSchema'

beforeAll(() => {
  window.scrollTo = () => {}
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub, n: 1 }))}.s`
const ACCOUNT = '10000000001'
const OLD = 'old-pass-0001'
const NEW = 'new-pass-0002'
const P1 = { id: 'p1', code: '240829001', name: '测试项目0829', app_code: '1', online: true }

type Routes_ = Parameters<typeof fakeBackend>[0]
function backend(extra: Routes_ = {}) {
  return fakeBackend({
    '/auth/login': () => json({ access_token: jwt('u1'), refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'u1', name: '测试', mobile: ACCOUNT }, permission_paths: [] }),
    '/ctrl/projects': () => json({ project_entities: [P1] }),
    '/integrated-projects': () => json({ entities: [{ id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ['p1'] }] }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '测试经销商' }] }),
    '/apps': () => json({}),
    ...extra,
  })
}
function Where() { return createElement('div', { 'data-testid': 'where' }, useLocation().pathname) }
function mount(path: string, strict = false) {
  const wrap = (el: ReturnType<typeof createElement>) => (strict ? createElement(StrictMode, null, el) : el)
  render(wrap(createElement(QueryClientProvider, { client: createQueryClient() }, createElement(AppProvider, null,
    createElement(MemoryRouter, { initialEntries: [path] },
      createElement(Where),
      createElement(Routes, null,
        createElement(Route, { path: '/login', element: createElement(LoginRoute) }),
        createElement(Route, { element: createElement(Guard, null, createElement(OrgGate, null, createElement(Layout))) },
          createElement(Route, { path: '/home', element: createElement('div', { 'data-testid': 'page' }, '首页内容') }),
          createElement(Route, { path: '/password', element: createElement(Password) }),
        )))))))
}
/** 把解密卡住（模拟密码还没读出来），返回放行函数 */
function gateDecrypt() {
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle)
  const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...a) => { await gate; return decrypt(...a) })
  return { release: () => release(), spy }
}
/** 打开登录页并等会话恢复判定完（没有已存令牌 → 显示登录表单） */
async function openLogin() { mount('/login'); await screen.findByRole('checkbox'); await tick() }
const tick = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const where = () => screen.getByTestId('where').textContent
const toastText = () => document.querySelector('[data-sonner-toaster]')?.textContent ?? ''
/** 记下所有 console 输出；返回的函数给出到目前为止打印过的全部文字 */
function spyLogs() {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}))
  return () => JSON.stringify(spies.flatMap((l) => l.mock.calls).map((a) => a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x)))))
}
/** 明文密码不在任何页面能写到的地方：两个存储、IndexedDB、cookie、日志 */
async function expectNoPassword(logged: () => string, ...passwords: string[]) {
  const idbText = globalThis.indexedDB ? await rawText() : ''
  for (const p of passwords) {
    expect(storageDump()).not.toContain(p)
    expect(idbText).not.toContain(p)
    expect(document.cookie).not.toContain(p)
    expect(logged()).not.toContain(p)
  }
}
/** 等「记住密码」排队中的保存 / 清除做完（页面不等它们，测试要等） */
const settleRemember = () => act(async () => { await __settleRememberForTests(); await tick(0) })
const storageDump = () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const remember = () => screen.getByRole('checkbox') as HTMLElement
const checked = () => remember().getAttribute('aria-checked') === 'true'
const hint = () => document.getElementById('remember-hint')!.textContent
async function submitLogin(account = ACCOUNT, password = OLD) {
  type(input('用户名'), account); type(input('密码'), password)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登 录' })) })
  await tick()
}
/** 装一个假的浏览器凭据接口，记下页面交给它的内容 */
function stubCredentials(store: (c: unknown) => Promise<unknown> = async () => undefined) {
  const made: { id: string; password: string }[] = []
  class FakePasswordCredential { id: string; password: string; constructor(i: { id: string; password: string }) { this.id = i.id; this.password = i.password; made.push(i) } }
  vi.stubGlobal('PasswordCredential', FakePasswordCredential)
  const storeMock = vi.fn(store)
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { store: storeMock } })
  return { made, storeMock }
}

beforeEach(async () => {
  setConfig({ apiBase: '/api', apiEnv: 'test', dataSource: 'real' })
  await clearRemembered()
  vi.stubGlobal('indexedDB', new FakeIDBFactory())
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
  takeLoginHandoff()
})
afterEach(() => {
  sonner.dismiss(); cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setConfig(null)
  delete (navigator as { credentials?: unknown }).credentials
})

describe('登录页：记住密码（做法 B：页面自己加密保存）', () => {
  it('默认不勾、账号和密码不预填；勾选框旁边、下面平时没有说明文字', async () => {
    backend()
    await openLogin()
    expect(checked()).toBe(false)
    expect(input('用户名').value).toBe('')
    expect(input('密码').value).toBe('')
    expect(hint()).toBe('')
    expect(document.body.textContent).not.toMatch(/浏览器|只能记住账号/)
    expect(document.querySelector('.login-form')!.textContent).toBe('欢迎登录请输入您的账号信息以访问管理平台用户名密码记住密码登 录')
  })

  it('不勾登录：之前记的账号和密码都清掉；明文密码不落存储、cookie、日志', async () => {
    backend(); const c = stubCredentials(); const logged = spyLogs()
    await rememberLogin('someone-else', 'pw-someone-0009')
    await openLogin()
    fireEvent.click(remember()) // 之前记过 → 默认勾上，这里去掉
    await submitLogin()
    expect(where()).toBe('/home')
    await settleRemember()
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(localStorage.getItem(REMEMBER_AT_KEY)).toBeNull()
    expect(await hasRememberDb()).toBe(false)
    expect(c.storeMock).not.toHaveBeenCalled()
    await expectNoPassword(logged, OLD, 'pw-someone-0009')
  })

  it('勾上登录：记账号名，密码加密后存本机；不调浏览器的凭据保存接口；令牌仍只在 sessionStorage', async () => {
    const be = backend(); const c = stubCredentials(); const logged = spyLogs()
    await openLogin()
    fireEvent.click(remember())
    expect(checked()).toBe(true)
    await submitLogin()
    expect(where()).toBe('/home')
    await settleRemember()
    expect(be.callsTo('/auth/login')[0].body).toEqual({ mobile: ACCOUNT, password: OLD, isdp: true })
    expect(localStorage.getItem(REMEMBER_KEY)).toBe(ACCOUNT)
    expect(Number(localStorage.getItem(REMEMBER_AT_KEY))).toBeGreaterThan(Date.now() - 60_000)
    expect((await rawRow())!.account).toBe(ACCOUNT)
    expect((await rawRow())!.key.extractable).toBe(false)
    expect(await loadRememberedPassword(ACCOUNT)).toBe(OLD)
    expect(c.storeMock).not.toHaveBeenCalled()
    expect(c.made).toEqual([])
    await expectNoPassword(logged, OLD)
    expect(JSON.stringify({ ...localStorage })).not.toContain(jwt('u1'))
    expect(JSON.stringify({ ...localStorage })).not.toContain('R1')
  })

  it('上次记住过：账号、密码都已填好，勾选框勾着；不自动登录；点「登录」用记住的密码登进去', async () => {
    const be = backend(); const logged = spyLogs()
    await rememberLogin(ACCOUNT, OLD)
    await openLogin()
    expect(input('用户名').value).toBe(ACCOUNT)
    await waitFor(() => expect(input('密码').value).toBe(OLD))
    expect(input('密码').type).toBe('password')
    expect(checked()).toBe(true)
    expect(hint()).toBe('')
    expect(where()).toBe('/login')
    expect(be.calls).toHaveLength(0)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登 录' })) })
    await tick()
    expect(be.callsTo('/auth/login')).toHaveLength(1)
    expect(be.callsTo('/auth/login')[0].body).toEqual({ mobile: ACCOUNT, password: OLD, isdp: true })
    expect(where()).toBe('/home')
    await settleRemember()
    // 登录后还记着（重新算 30 天）
    expect(await loadRememberedPassword(ACCOUNT)).toBe(OLD)
    await expectNoPassword(logged, OLD)
  })

  it('登录失败：什么都不存', async () => {
    backend({ '/auth/login': () => json({ code: 3, message: '账号或密码错误' }, 400) }); const c = stubCredentials(); const logged = spyLogs()
    await openLogin()
    fireEvent.click(remember())
    await submitLogin()
    expect(where()).toBe('/login')
    await settleRemember()
    expect(localStorage.length).toBe(0)
    expect(await hasRememberDb()).toBe(false)
    expect(c.storeMock).not.toHaveBeenCalled()
    await expectNoPassword(logged, OLD)
  })

  it('登录失败：之前记住的不动，也不会被这次输错的密码覆盖', async () => {
    backend({ '/auth/login': () => json({ code: 3, message: '账号或密码错误' }, 400) })
    await rememberLogin(ACCOUNT, OLD)
    await openLogin()
    await waitFor(() => expect(input('密码').value).toBe(OLD))
    await submitLogin(ACCOUNT, 'wrong-pass-0003')
    expect(where()).toBe('/login')
    await settleRemember()
    expect(readRemembered()).toBe(ACCOUNT)
    expect(await loadRememberedPassword(ACCOUNT)).toBe(OLD)
  })

  it('登录途中把勾去掉：按登录成功那一刻的勾选，不记', async () => {
    backend()
    await openLogin()
    fireEvent.click(remember())
    type(input('用户名'), ACCOUNT); type(input('密码'), OLD)
    fireEvent.click(screen.getByRole('button', { name: '登 录' }))
    fireEvent.click(remember())
    await tick()
    expect(where()).toBe('/home')
    await settleRemember()
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(localStorage.getItem(REMEMBER_AT_KEY)).toBeNull()
    expect(await hasRememberDb()).toBe(false)
  })

  it('去掉勾：立刻清掉记住的账号和密码，同一行提示一次「已不再记住」；重开登录页都是空的', async () => {
    backend()
    await rememberLogin(ACCOUNT, OLD)
    await openLogin()
    await waitFor(() => expect(input('密码').value).toBe(OLD))
    fireEvent.click(remember())
    expect(checked()).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(hint()).toBe(REMEMBER_OFF_HINT)
    expect(hint()).toBe('已不再记住')
    expect(document.getElementById('remember-hint')!.getAttribute('role')).toBe('status')
    expect(document.getElementById('remember-hint')!.closest('.login-row')).not.toBeNull()
    await settleRemember()
    expect(await hasRememberDb()).toBe(false)
    fireEvent.click(remember()) // 再勾回去：提示消失；到登录成功才重新记
    expect(hint()).toBe('')
    expect(localStorage.length).toBe(0)
    cleanup()
    await openLogin()
    expect(input('用户名').value).toBe('')
    expect(input('密码').value).toBe('')
    expect(checked()).toBe(false)
  })

  it('密码还没读出来就去掉勾：不会再把密码填回去', async () => {
    backend()
    await rememberLogin(ACCOUNT, OLD)
    const { release, spy } = gateDecrypt()
    await openLogin()
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    expect(input('密码').value).toBe('')
    fireEvent.click(remember())
    release()
    await tick(); await settleRemember()
    expect(checked()).toBe(false)
    expect(input('密码').value).toBe('')
    expect(await hasRememberDb()).toBe(false)
  })

  it('密码还没读出来用户已自己输了密码：不覆盖', async () => {
    backend(); await rememberLogin(ACCOUNT, OLD)
    const g = gateDecrypt()
    await openLogin()
    await waitFor(() => expect(g.spy).toHaveBeenCalledTimes(1))
    type(input('密码'), 'typed-by-user-01')
    g.release(); await tick(); await settleRemember()
    expect(input('密码').value).toBe('typed-by-user-01')
  })

  it('密码还没读出来用户已改了账号：不填', async () => {
    backend(); await rememberLogin(ACCOUNT, OLD)
    const g = gateDecrypt()
    await openLogin()
    await waitFor(() => expect(g.spy).toHaveBeenCalledTimes(1))
    type(input('用户名'), 'someone-else')
    g.release(); await tick(); await settleRemember()
    expect(input('密码').value).toBe('')
  })

  it('修改密码后带着账号回到登录页：不读、不填记住的密码', async () => {
    backend(); await rememberLogin(ACCOUNT, OLD)
    const spy = vi.spyOn(crypto.subtle, 'decrypt')
    setLoginHandoff({ account: ACCOUNT, notice: PASSWORD_CHANGED_NOTICE })
    await openLogin(); await settleRemember()
    expect(input('用户名').value).toBe(ACCOUNT)
    expect(input('密码').value).toBe('')
    expect(spy).not.toHaveBeenCalled()
  })

  it('React 严格模式（开发环境组件挂两次）：照常预填；去掉勾照常清掉', async () => {
    backend(); await rememberLogin(ACCOUNT, OLD)
    mount('/login', true); await screen.findByRole('checkbox'); await tick()
    expect(input('用户名').value).toBe(ACCOUNT)
    await waitFor(() => expect(input('密码').value).toBe(OLD))
    fireEvent.click(remember())
    await settleRemember()
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(await hasRememberDb()).toBe(false)
  })

  it('过了 30 天：打开登录页是空的、不勾，本机记的已清掉', async () => {
    backend()
    await rememberLogin(ACCOUNT, OLD, Date.now() - REMEMBER_TTL_MS - 60_000)
    await openLogin()
    expect(input('用户名').value).toBe('')
    expect(input('密码').value).toBe('')
    expect(checked()).toBe(false)
    await settleRemember()
    expect(localStorage.length).toBe(0)
    expect(await hasRememberDb()).toBe(false)
  })

  it('老版本的数据（只存了账号名）：账号预填、勾着、密码为空、不报错；登录一次后就存上密码', async () => {
    backend(); const logged = spyLogs()
    localStorage.setItem(REMEMBER_KEY, ACCOUNT)
    await openLogin()
    expect(input('用户名').value).toBe(ACCOUNT)
    expect(checked()).toBe(true)
    await settleRemember()
    expect(input('密码').value).toBe('')
    expect(toastText()).toBe('')
    expect(hint()).toBe('')
    type(input('密码'), OLD)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登 录' })) })
    await tick(); await settleRemember()
    expect(where()).toBe('/home')
    expect(await loadRememberedPassword(ACCOUNT)).toBe(OLD)
    expect(logged()).not.toMatch(/"(error|warn)"/)
    await expectNoPassword(logged, OLD)
  })

  it.each([
    ['没有 IndexedDB', () => vi.stubGlobal('indexedDB', undefined)],
    ['IndexedDB 打开就抛错', () => vi.stubGlobal('indexedDB', { open: () => { throw new DOMException('denied', 'SecurityError') }, deleteDatabase: () => { throw new DOMException('denied', 'SecurityError') } })],
    ['没有加密接口', () => vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto), randomUUID: crypto.randomUUID.bind(crypto) })],
  ])('%s：勾上登录照常成功、不报错，退回只记账号；下次账号预填、密码为空', async (_n, breakIt) => {
    backend(); const logged = spyLogs()
    breakIt()
    await openLogin()
    fireEvent.click(remember())
    await submitLogin()
    expect(where()).toBe('/home')
    expect(toastText()).toContain('登录成功')
    await settleRemember()
    expect(localStorage.getItem(REMEMBER_KEY)).toBe(ACCOUNT)
    expect(storageDump()).not.toContain(OLD)
    expect(document.cookie).not.toContain(OLD)
    expect(logged()).not.toContain(OLD)
    cleanup(); clearTokens(); __resetSessionForTests(); __resetSessionViewForTests()
    await openLogin()
    await settleRemember()
    expect(input('用户名').value).toBe(ACCOUNT)
    expect(input('密码').value).toBe('')
    expect(checked()).toBe(true)
    expect(document.body.textContent).not.toMatch(/浏览器|只能记住账号/)
  })

  it('账号、密码框带浏览器密码管理器要的 autocomplete', async () => {
    backend()
    await openLogin()
    expect(input('用户名').getAttribute('autocomplete')).toBe('username')
    expect(input('密码').getAttribute('autocomplete')).toBe('current-password')
  })
})

async function openPassword() {
  await signIn(ACCOUNT, OLD, true)
  mount('/password')
  await screen.findByRole('heading', { level: 1, name: '修改密码' })
  await tick()
}
async function fill(o: string, n: string, c: string) {
  type(input('原密码'), o); type(input('新密码'), n); type(input('确认新密码'), c)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认修改' })) })
  await tick()
}

describe('顶栏用户菜单', () => {
  it('点开有「修改密码」「退出登录」两项；点「修改密码」进 /password，面包屑当前页一致', async () => {
    backend()
    await signIn(ACCOUNT, OLD, true)
    mount('/home')
    await screen.findByText('主菜单'); await tick()
    const btn = screen.getByRole('button', { name: /用户菜单/ })
    expect(btn.getAttribute('aria-haspopup')).toBe('menu')
    expect(btn.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fireEvent.click(btn) })
    const menu = await screen.findByRole('menu', { name: '用户菜单' })
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['修改密码', '退出登录'])
    await waitFor(() => expect(document.activeElement?.textContent).toBe('修改密码'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toBe('退出登录')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toBe('修改密码')
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement?.textContent).toBe('退出登录')
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    await act(async () => { fireEvent.click(document.activeElement!) })
    await tick()
    expect(where()).toBe('/password')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.querySelector('.crumbs .cur')!.textContent).toBe('修改密码')
  })

  it('点「退出登录」：清令牌，回登录页', async () => {
    backend()
    await signIn(ACCOUNT, OLD, true)
    mount('/home')
    await screen.findByText('主菜单'); await tick()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /用户菜单/ })) })
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: '退出登录' })) })
    // 和侧栏底部的「退出登录」一样先确认
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '退出' })) })
    await waitFor(() => expect(where()).toBe('/login'))
    expect(where()).toBe('/login')
    expect(readTokens()).toBeNull()
  })

  it('退出登录不清「记住密码」：回到登录页，账号和密码还是填好的', async () => {
    backend()
    await rememberLogin(ACCOUNT, OLD)
    await signIn(ACCOUNT, OLD, true)
    mount('/home')
    await screen.findByText('主菜单'); await tick()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /用户菜单/ })) })
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: '退出登录' })) })
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '退出' })) })
    await waitFor(() => expect(where()).toBe('/login'))
    expect(input('用户名').value).toBe(ACCOUNT)
    await waitFor(() => expect(input('密码').value).toBe(OLD))
    expect(checked()).toBe(true)
  })
})

describe('修改密码页', () => {
  it('三个密码框：类型 password、autocomplete 正确、带当前账号的隐藏 username；副标题写明当前账号', async () => {
    backend()
    await openPassword()
    for (const l of ['原密码', '新密码', '确认新密码']) expect(input(l).type).toBe('password')
    expect(input('原密码').getAttribute('autocomplete')).toBe('current-password')
    expect(input('新密码').getAttribute('autocomplete')).toBe('new-password')
    expect(input('确认新密码').getAttribute('autocomplete')).toBe('new-password')
    expect((document.querySelector('input[name="username"]') as HTMLInputElement).value).toBe(ACCOUNT)
    expect(document.querySelector('.page-head .sub')!.textContent).toContain(ACCOUNT)
    fireEvent.click(screen.getByRole('button', { name: '显示新密码' }))
    expect(input('新密码').type).toBe('text')
    expect(input('原密码').type).toBe('password')
  })

  it.each([
    ['全空', '', '', '', [PASSWORD_TEXT.oldRequired, PASSWORD_TEXT.newRequired, PASSWORD_TEXT.confirmRequired]],
    ['新密码空', OLD, '', '', [PASSWORD_TEXT.newRequired, PASSWORD_TEXT.confirmRequired]],
    ['新旧相同', OLD, OLD, OLD, [PASSWORD_TEXT.sameAsOld]],
    ['两次不一致', OLD, NEW, NEW + 'x', [PASSWORD_TEXT.mismatch]],
  ])('校验不通过（%s）：框下提示，不发请求', async (_n, o, n, c, texts) => {
    const be = backend()
    await openPassword()
    await fill(o, n, c)
    for (const t of texts) expect(screen.getByText(t)).toBeTruthy()
    expect(be.callsTo('/me/change-password')).toHaveLength(0)
    expect(where()).toBe('/password')
  })

  it('成功：只发一次请求；退出登录回登录页，账号预填、提示「密码已修改，请用新密码登录」；不自动登录；存储里没有密码', async () => {
    const be = backend({ '/me/change-password': () => json({}) })
    // 之前勾过「记住密码」：本机存着账号和旧密码
    await rememberLogin(ACCOUNT, OLD)
    expect(await hasRememberDb()).toBe(true)
    const logged = spyLogs()
    await openPassword()
    await fill(OLD, NEW, NEW)
    await settleRemember()
    await expectNoPassword(logged, OLD, NEW)
    expect(be.callsTo('/me/change-password')).toHaveLength(1)
    expect(be.callsTo('/me/change-password')[0].body).toEqual({ old_password: OLD, new_password: NEW })
    await waitFor(() => expect(where()).toBe('/login'))
    expect(readTokens()).toBeNull()
    expect(input('用户名').value).toBe(ACCOUNT)
    expect(input('密码').value).toBe('')
    await waitFor(() => expect(toastText()).toContain('密码已修改，请用新密码登录'))
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(localStorage.getItem(REMEMBER_AT_KEY)).toBeNull()
    expect(await hasRememberDb()).toBe(false)
    expect(checked()).toBe(false)
    expect(storageDump()).not.toContain(OLD)
    expect(storageDump()).not.toContain(NEW)
    // 用新密码登录后回首页，不回修改密码页
    const n = be.callsTo('/auth/login').length
    await submitLogin(ACCOUNT, NEW)
    expect(be.callsTo('/auth/login')).toHaveLength(n + 1)
    expect(where()).toBe('/home')
    // 连退出、重新登录这一段一起查
    await expectNoPassword(logged, OLD, NEW)
  })

  it('原密码错误（后端 400「输入的旧密码错误」）：原话显示在原密码框下，清空并聚焦原密码框，新密码保留，仍在登录状态', async () => {
    const be = backend({ '/me/change-password': () => json({ code: 3, message: '输入的旧密码错误' }, 400) }); const logged = spyLogs()
    await openPassword()
    await fill('wrong-old', NEW, NEW)
    await expectNoPassword(logged, 'wrong-old', NEW)
    expect(be.callsTo('/me/change-password')).toHaveLength(1)
    expect(screen.getByText('输入的旧密码错误')).toBeTruthy()
    expect(input('原密码').value).toBe('')
    expect(document.activeElement).toBe(input('原密码'))
    expect(input('新密码').value).toBe(NEW)
    expect(document.querySelector('.password-error')).toBeNull()
    expect(where()).toBe('/password')
    expect(readTokens()).not.toBeNull()
  })

  it('后端其它拒绝：原话显示在按钮上方，输入保留，可以再提交', async () => {
    let n = 0
    const be = backend({ '/me/change-password': () => (++n === 1 ? json({ code: 3, message: '新旧密码不可以相同' }, 400) : json({})) })
    await openPassword()
    await fill(OLD, NEW, NEW)
    expect(document.querySelector('.password-error[role="alert"]')!.textContent).toBe('新旧密码不可以相同')
    expect(input('原密码').value).toBe(OLD)
    expect(where()).toBe('/password')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认修改' })) })
    await waitFor(() => expect(where()).toBe('/login'))
    expect(be.callsTo('/me/change-password')).toHaveLength(2)
  })

  it('断网：提示「无法确认是否修改成功」，不自动重发，不退出登录', async () => {
    const be = backend({ '/me/change-password': () => { throw new TypeError('Failed to fetch') } }); const logged = spyLogs()
    await openPassword()
    await fill(OLD, NEW, NEW)
    await expectNoPassword(logged, OLD, NEW)
    expect(document.querySelector('.password-error[role="alert"]')!.textContent).toBe(PASSWORD_TEXT.network)
    expect(be.callsTo('/me/change-password')).toHaveLength(1)
    expect(where()).toBe('/password')
    expect(readTokens()).not.toBeNull()
  })

  it.each([
    ['网关 502', 502],
    ['网关 504（超时）', 504],
    ['408（超时）', 408],
  ])('%s：同样提示「无法确认是否修改成功」，不说没改成；只发一次，不退出登录', async (_n, status) => {
    const be = backend({ '/me/change-password': () => json({ code: 4, message: 'x' }, status) })
    await openPassword()
    await fill(OLD, NEW, NEW)
    expect(document.querySelector('.password-error[role="alert"]')!.textContent).toBe(PASSWORD_TEXT.network)
    expect(be.callsTo('/me/change-password')).toHaveLength(1)
    expect(where()).toBe('/password')
    expect(readTokens()).not.toBeNull()
  })

  it('没有权限（网关 403）：提示留在页面上，不退出登录', async () => {
    backend() // 没配 /me/change-password → 假后端回 403 no permission
    await openPassword()
    await fill(OLD, NEW, NEW)
    expect(document.querySelector('.password-error[role="alert"]')!.textContent).not.toBe('')
    expect(where()).toBe('/password')
    expect(readTokens()).not.toBeNull()
  })

  it('取消：不发请求，离开修改密码页', async () => {
    const be = backend()
    await openPassword()
    type(input('原密码'), OLD)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消' })) })
    await tick()
    expect(where()).toBe('/home')
    expect(be.callsTo('/me/change-password')).toHaveLength(0)
  })

  it('未登录直接打开 /password：去登录页；登录后回首页而不是修改密码页', async () => {
    backend()
    mount('/password')
    await screen.findByRole('checkbox')
    expect(where()).toBe('/login')
    await submitLogin()
    expect(where()).toBe('/home')
  })
})
