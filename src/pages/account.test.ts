// @vitest-environment jsdom
// 记住密码（H1）和修改密码（H2）的页面用例：真实接口形状 + 假后端，不连真实后端。账号、口令都是测试里现编的假值。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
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
import { takeLoginHandoff } from '../features/account/handoff'
import { REMEMBER_HINT, REMEMBER_HINT_UNSUPPORTED, REMEMBER_KEY, REMEMBER_OFF_HINT } from '../features/account/remember'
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
function mount(path: string) {
  render(createElement(QueryClientProvider, { client: createQueryClient() }, createElement(AppProvider, null,
    createElement(MemoryRouter, { initialEntries: [path] },
      createElement(Where),
      createElement(Routes, null,
        createElement(Route, { path: '/login', element: createElement(LoginRoute) }),
        createElement(Route, { element: createElement(Guard, null, createElement(OrgGate, null, createElement(Layout))) },
          createElement(Route, { path: '/home', element: createElement('div', { 'data-testid': 'page' }, '首页内容') }),
          createElement(Route, { path: '/password', element: createElement(Password) }),
        ))))))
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
/** 密码不在任何页面能写到的地方：两个存储、cookie、日志 */
function expectNoPassword(logged: () => string, ...passwords: string[]) {
  for (const p of passwords) {
    expect(storageDump()).not.toContain(p)
    expect(document.cookie).not.toContain(p)
    expect(logged()).not.toContain(p)
  }
}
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

beforeEach(() => {
  setConfig({ apiBase: '/api', apiEnv: 'test', dataSource: 'real' })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
  takeLoginHandoff()
})
afterEach(() => {
  sonner.dismiss(); cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setConfig(null)
  delete (navigator as { credentials?: unknown }).credentials
})

describe('登录页：记住密码（做法 A：浏览器保存，页面只记账号名）', () => {
  it('默认不勾、账号不预填；小字说明「由浏览器保存」并和勾选框关联', async () => {
    backend(); stubCredentials()
    await openLogin()
    expect(checked()).toBe(false)
    expect(input('用户名').value).toBe('')
    expect(hint()).toBe(REMEMBER_HINT)
    expect(remember().getAttribute('aria-describedby')).toBe('remember-hint')
  })

  it('浏览器没有凭据保存接口：小字改成「只能记住账号」', async () => {
    backend()
    await openLogin()
    expect(hint()).toBe(REMEMBER_HINT_UNSUPPORTED)
  })

  it('不勾登录：不记账号、不调浏览器保存；localStorage / sessionStorage 里没有密码', async () => {
    backend(); const c = stubCredentials(); const logged = spyLogs()
    localStorage.setItem(REMEMBER_KEY, 'someone-else')
    await openLogin()
    fireEvent.click(remember()) // 之前记过 → 默认勾上，这里去掉
    await submitLogin()
    expect(where()).toBe('/home')
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(c.storeMock).not.toHaveBeenCalled()
    expectNoPassword(logged, OLD)
  })

  it('勾上登录：只记账号名，密码原样交给浏览器保存一次；存储里没有密码，令牌仍只在 sessionStorage', async () => {
    const be = backend(); const c = stubCredentials(); const logged = spyLogs()
    await openLogin()
    fireEvent.click(remember())
    expect(checked()).toBe(true)
    await submitLogin()
    expect(where()).toBe('/home')
    expect(be.callsTo('/auth/login')[0].body).toEqual({ mobile: ACCOUNT, password: OLD, isdp: true })
    expect(localStorage.getItem(REMEMBER_KEY)).toBe(ACCOUNT)
    expect(c.storeMock).toHaveBeenCalledTimes(1)
    expect(c.made).toEqual([{ id: ACCOUNT, password: OLD, name: ACCOUNT }])
    expectNoPassword(logged, OLD)
    expect(JSON.stringify({ ...localStorage })).not.toContain(jwt('u1'))
    expect(JSON.stringify({ ...localStorage })).not.toContain('R1')
  })

  it('浏览器没有凭据保存接口：勾上登录照常成功，只记账号名；密码不落存储、cookie、日志', async () => {
    backend(); const logged = spyLogs()
    expect((globalThis as { PasswordCredential?: unknown }).PasswordCredential).toBeUndefined()
    await openLogin()
    expect(hint()).toBe(REMEMBER_HINT_UNSUPPORTED)
    fireEvent.click(remember())
    await submitLogin()
    expect(where()).toBe('/home')
    expect(toastText()).toContain('登录成功')
    expect(localStorage.getItem(REMEMBER_KEY)).toBe(ACCOUNT)
    expectNoPassword(logged, OLD)
  })

  it('浏览器拒绝保存：登录照常成功，不报错；密码不落存储、cookie、日志', async () => {
    backend(); stubCredentials(async () => { throw new DOMException('no', 'NotAllowedError') }); const logged = spyLogs()
    await openLogin()
    fireEvent.click(remember())
    await submitLogin()
    expect(where()).toBe('/home')
    expect(localStorage.getItem(REMEMBER_KEY)).toBe(ACCOUNT)
    expect(toastText()).toContain('登录成功')
    expectNoPassword(logged, OLD)
  })

  it('登录失败：不记账号、不调浏览器保存', async () => {
    backend({ '/auth/login': () => json({ code: 3, message: '账号或密码错误' }, 400) }); const c = stubCredentials(); const logged = spyLogs()
    await openLogin()
    fireEvent.click(remember())
    await submitLogin()
    expect(where()).toBe('/login')
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(c.storeMock).not.toHaveBeenCalled()
    expectNoPassword(logged, OLD)
  })

  it('上次记住过：账号预填、默认勾上、密码框是空的；不自动登录', async () => {
    const be = backend(); stubCredentials()
    localStorage.setItem(REMEMBER_KEY, ACCOUNT)
    await openLogin()
    expect(input('用户名').value).toBe(ACCOUNT)
    expect(input('密码').value).toBe('')
    expect(checked()).toBe(true)
    expect(where()).toBe('/login')
    expect(be.calls).toHaveLength(0)
  })

  it('去掉勾：立刻清掉记住的账号名，并说明浏览器里已存的密码要到浏览器设置里删', async () => {
    backend(); stubCredentials()
    localStorage.setItem(REMEMBER_KEY, ACCOUNT)
    await openLogin()
    fireEvent.click(remember())
    expect(checked()).toBe(false)
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(hint()).toBe(REMEMBER_OFF_HINT)
    expect(document.getElementById('remember-hint')!.getAttribute('role')).toBe('status')
    fireEvent.click(remember()) // 再勾回去：恢复平常的说明；到登录成功才重新记
    expect(hint()).toBe(REMEMBER_HINT)
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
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
    localStorage.setItem(REMEMBER_KEY, ACCOUNT)
    const logged = spyLogs()
    await openPassword()
    await fill(OLD, NEW, NEW)
    expectNoPassword(logged, OLD, NEW)
    expect(be.callsTo('/me/change-password')).toHaveLength(1)
    expect(be.callsTo('/me/change-password')[0].body).toEqual({ old_password: OLD, new_password: NEW })
    await waitFor(() => expect(where()).toBe('/login'))
    expect(readTokens()).toBeNull()
    expect(input('用户名').value).toBe(ACCOUNT)
    expect(input('密码').value).toBe('')
    await waitFor(() => expect(toastText()).toContain('密码已修改，请用新密码登录'))
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
    expect(checked()).toBe(false)
    expect(storageDump()).not.toContain(OLD)
    expect(storageDump()).not.toContain(NEW)
    // 用新密码登录后回首页，不回修改密码页
    const n = be.callsTo('/auth/login').length
    await submitLogin(ACCOUNT, NEW)
    expect(be.callsTo('/auth/login')).toHaveLength(n + 1)
    expect(where()).toBe('/home')
    // 连退出、重新登录这一段一起查
    expectNoPassword(logged, OLD, NEW)
  })

  it('原密码错误（后端 400「输入的旧密码错误」）：原话显示在原密码框下，清空并聚焦原密码框，新密码保留，仍在登录状态', async () => {
    const be = backend({ '/me/change-password': () => json({ code: 3, message: '输入的旧密码错误' }, 400) }); const logged = spyLogs()
    await openPassword()
    await fill('wrong-old', NEW, NEW)
    expectNoPassword(logged, 'wrong-old', NEW)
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
    expectNoPassword(logged, OLD, NEW)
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
