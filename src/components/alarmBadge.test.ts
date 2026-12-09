// @vitest-environment jsdom
// 侧栏「故障报警」角标：假后端驱动，不连任何真实服务。
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setConfig } from '../api/config'
import { __resetHttpForTests } from '../api/http'
import { ACTIVITY_KEY, IDLE_LOGOUT_TEXT } from '../api/idle'
import { createQueryClient } from '../api/query'
import { __resetSessionForTests, getSession, signIn, signOut } from '../api/session'
import { clearTokens } from '../api/tokens'
import { fakeBackend, json, type Call } from '../api/__tests__/helpers'
import { OrgGate } from '../app/OrgGate'
import { Guard } from '../app/routes'
import { AppProvider } from '../app/store'
import { __resetCurrentForTests, setStoredProjectId } from '../data/org/current'
import { __resetSessionViewForTests } from '../data/session'
import { ALARMS_ROUTE, ONGOING_POLL_MS } from '../features/alarms'
import ProjectAlarms from '../pages/ProjectAlarms'
import Layout from './Layout'

type Body = { project_id?: string; only_integrated?: true; only_ongoing?: true; page_options: { page: number; limit: number } }
type Counts = Record<string, number>
const PATHS = ['/v1/ctrl/projects', '/v1/integrated-projects', '/v1/distributors', ALARMS_ROUTE]
const bodyOf = (c: Call) => c.body as Body
const row = (i: number, project_id = 'p1', ended = false) => ({ id: `a${i}`, project_id, timestamp: '1790000000000', ...(ended ? { end_timestamp: '1790000001000' } : {}) })
/** n 条没结束的；键 all 是所有项目 */
const ongoing = (counts: Counts) => (c: Call) => {
  const { project_id, page_options: { page, limit } } = bodyOf(c)
  const n = counts[project_id ?? 'all'] ?? 0
  return json(n ? { device_alarm_entities: Array.from({ length: n }, (_, i) => row(i, project_id)).slice((page - 1) * limit, page * limit), total: String(n) } : {})
}
type Handler = (c: Call, n: number) => Response | Promise<Response>
const backend = (alarms: Handler, paths = PATHS, more: Record<string, Handler> = {}) => fakeBackend({
  '/auth/login': (c) => json({ access_token: 'A-' + (c.body as { mobile?: string }).mobile, refresh_token: 'R1', expires_in: 7200 }),
  '/me': (c) => json({ user_entity: { id: JSON.stringify(c.headers).includes('A-u2') ? 'u2' : 'u1', name: '测试' }, permission_paths: paths }),
  '/ctrl/projects': () => json({ project_entities: [{ id: 'p1', code: '900001', name: '甲', app_code: '1', online: true }, { id: 'p2', code: '900002', name: '乙', app_code: '1', online: true }] }),
  '/integrated-projects': () => json({ entities: [{ id: 'g1', name: '组', distributor_id: 'D1', project_ids: ['p1', 'p2'] }] }),
  '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '经销商甲' }] }),
  '/device-alarms': alarms,
  ...more,
})
async function open(path = '/home') {
  await signIn('u1', 'x')
  render(createElement(QueryClientProvider, { client: createQueryClient() }, createElement(AppProvider, null,
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null,
      createElement(Route, { path: '/login', element: createElement('div', null, createElement('h1', null, '登录页'), createElement(Link, { to: '/project-alarms' }, '进入')) }),
      createElement(Route, { element: createElement(Guard, null, createElement(OrgGate, null, createElement(Layout))) },
        createElement(Route, { path: '/home', element: createElement('h1', null, '首页') }),
        createElement(Route, { path: '/project-alarms', element: createElement(ProjectAlarms) }),
      ))))))
  await screen.findByText('主菜单')
}
/** [所有项目, 当前项目]，没有角标是 '' */
const badges = () => ['/alarms', '/project-alarms'].map((to) => document.querySelector(`.sidebar a[href="${to}"] .nav-badge`)?.textContent ?? '')
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 50)) })

beforeEach(() => {
  window.scrollTo = () => {}
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  setConfig({ apiBase: '/api', dataSource: 'real' })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
})
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); setConfig(null)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

it('所有项目和当前项目各自的条数；超过 99 显示 99+；有可读名称；两个请求都带 only_ongoing 和 only_integrated', async () => {
  const be = backend(ongoing({ all: 120, p1: 3 }))
  await open()
  await waitFor(() => expect(badges()).toEqual(['99+', '3']))
  expect(screen.getByRole('link', { name: /^故障报警\s*当前超过 99 条故障$/ }).getAttribute('href')).toBe('/alarms')
  expect(screen.getByRole('link', { name: /^故障报警\s*当前 3 条故障$/ }).getAttribute('href')).toBe('/project-alarms')
  expect(be.callsTo('/device-alarms').every((c) => bodyOf(c).only_ongoing && bodyOf(c).only_integrated === true)).toBe(true)
})

it('正好 99 显示 99；0 不显示', async () => {
  backend(ongoing({ all: 99 }))
  await open()
  await waitFor(() => expect(badges()).toEqual(['99', '']))
  expect(screen.getByRole('link', { name: '故障报警' }).getAttribute('href')).toBe('/project-alarms')
})

it('返回里混进已结束的：不显示', async () => {
  const be = backend((c) => json({ device_alarm_entities: [row(1, bodyOf(c).project_id), row(2, bodyOf(c).project_id, true)], total: '896' }))
  await open()
  await settled()
  expect(badges()).toEqual(['', ''])
  expect(be.callsTo('/device-alarms')).toHaveLength(2)
})

it('读取失败：不显示、不提示；没有权限：不请求', async () => {
  backend(() => json({ code: 3, message: '坏了' }, 400))
  await open()
  await settled()
  expect(badges()).toEqual(['', ''])
  expect(document.body.textContent).not.toContain('坏了')
  cleanup()
  const be = backend(ongoing({ all: 5, p1: 5 }), PATHS.filter((p) => p !== ALARMS_ROUTE))
  await open()
  await settled()
  expect(badges()).toEqual(['', ''])
  expect(be.callsTo('/device-alarms')).toHaveLength(0)
})

it('切换项目：旧数字立刻去掉，等新项目的', async () => {
  let release!: (r: Response) => void
  const p2 = new Promise<Response>((r) => { release = r })
  const counts = ongoing({ all: 7, p1: 3 })
  backend((c) => (bodyOf(c).project_id === 'p2' ? p2 : counts(c)))
  await open()
  await waitFor(() => expect(badges()).toEqual(['7', '3']))
  act(() => { setStoredProjectId('p2', 'user:u1') })
  expect(badges()).toEqual(['7', ''])
  await act(async () => { release(json({ device_alarm_entities: [row(1, 'p2')], total: '1' })) })
  await waitFor(() => expect(badges()).toEqual(['7', '1']))
})

it('换账号：旧数字不留', async () => {
  const counts = ongoing({ all: 7, p1: 3 })
  const be = backend((c) => (JSON.stringify(c.headers).includes('A-u2') ? new Promise<Response>(() => {}) : counts(c)))
  await open()
  await waitFor(() => expect(badges()).toEqual(['7', '3']))
  const before = be.callsTo('/device-alarms').length
  await act(async () => { await signIn('u2', 'x') })
  await waitFor(() => expect(be.callsTo('/device-alarms').length).toBeGreaterThan(before))
  expect(badges()).toEqual(['', ''])
})

it('60 秒更新；刷新失败去掉旧数字；标签页不可见时停；不算用户操作', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let counts: Counts | null = { all: 2, p1: 1 }
  const be = backend((c) => (counts ? ongoing(counts)(c) : json({ code: 3, message: '坏了' }, 400)))
  await open()
  await waitFor(() => expect(badges()).toEqual(['2', '1']))
  const activity = localStorage.getItem(ACTIVITY_KEY)
  expect(activity).toBeTruthy()
  counts = { all: 5, p1: 4 }
  await act(async () => { await vi.advanceTimersByTimeAsync(ONGOING_POLL_MS + 100) })
  await waitFor(() => expect(badges()).toEqual(['5', '4']))
  counts = null
  await act(async () => { await vi.advanceTimersByTimeAsync(ONGOING_POLL_MS + 100) })
  await waitFor(() => expect(badges()).toEqual(['', '']))
  expect(localStorage.getItem(ACTIVITY_KEY)).toBe(activity)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  const n = be.callsTo('/device-alarms').length
  await act(async () => { await vi.advanceTimersByTimeAsync(ONGOING_POLL_MS * 3) })
  expect(be.callsTo('/device-alarms')).toHaveLength(n)
})

it('报警页取到新数据时角标一起更新', async () => {
  let n = 1
  let pageFails = true
  backend((c) => {
    // 页面的第一次请求失败，点重试后成功；角标在这之间没到刷新时间
    if (bodyOf(c).project_id && pageFails) return json({ code: 3, message: '坏了' }, 400)
    return ongoing({ all: n, p1: n })(c)
  })
  await open('/project-alarms')
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('加载失败'))
  expect(badges()).toEqual(['1', ''])
  n = 6; pageFails = false
  act(() => { screen.getByRole('button', { name: '重试' }).click() })
  await waitFor(() => expect(badges()).toEqual(['6', '6']))
})

const expired = () => json({ code: 16, message: 'token expired' }, 401)
it('角标请求 401：续期一次后重放，角标照常出现', async () => {
  const counts = ongoing({ all: 7, p1: 3 })
  const be = backend((c) => (c.headers.Authorization === 'Bearer A2' ? counts(c) : expired()), PATHS, {
    '/auth/refresh': () => json({ access_token: 'A2', refresh_token: 'R2', expires_in: 7200 }),
  })
  await open()
  await waitFor(() => expect(badges()).toEqual(['7', '3']))
  expect(be.callsTo('/auth/refresh')).toHaveLength(1)
  expect(getSession().status).toBe('authed')
})

it('角标请求 401 且续期失败：正常退出到登录页', async () => {
  let dead = false
  const counts = ongoing({ all: 7, p1: 3 })
  vi.useFakeTimers({ shouldAdvanceTime: true })
  backend((c) => (dead ? expired() : counts(c)), PATHS, { '/auth/refresh': () => json({ code: 16, message: 'invalid refresh_token' }, 401) })
  await open()
  await waitFor(() => expect(badges()).toEqual(['7', '3']))
  dead = true
  await act(async () => { await vi.advanceTimersByTimeAsync(ONGOING_POLL_MS + 100) })
  await screen.findByText('登录页')
  expect(getSession().status).toBe('anon')
  expect(document.querySelector('.nav-badge')).toBeNull()
})

it('退出后晚到的旧响应：不出现在下一个账号的角标和列表里', async () => {
  const old: (() => void)[] = []
  const be = backend((c) => {
    if (c.headers.Authorization === 'Bearer A-u2') return json({})
    const { project_id } = bodyOf(c)
    return new Promise<Response>((r) => { old.push(() => r(json({ device_alarm_entities: [{ ...row(1, project_id), content: '旧账号的故障' }], total: '1' }))) })
  }, PATHS, { '/auth/invalidate': () => json({}) })
  await open('/project-alarms')
  await waitFor(() => expect(old).toHaveLength(3)) // 两个角标 + 列表
  await act(async () => { await signOut() })
  await screen.findByText('登录页')
  await act(async () => { await signIn('u2', 'x') })
  act(() => { screen.getByText('进入').click() })
  await screen.findByText('当前没有未结束的故障')
  await act(async () => { old.forEach((f) => f()); await new Promise((r) => setTimeout(r, 50)) })
  expect(badges()).toEqual(['', ''])
  expect(document.body.textContent).not.toContain('旧账号的故障')
  expect(be.callsTo('/device-alarms').length).toBeGreaterThan(3)
})

it('一直在轮询、没有用户操作：到空闲时限照样退出', async () => {
  setConfig({ apiBase: '/api', dataSource: 'real', idleTimeoutHours: 0.1 })
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const be = backend(ongoing({ all: 7, p1: 3 }))
  await open()
  await waitFor(() => expect(badges()).toEqual(['7', '3']))
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })
  expect(getSession().status).toBe('authed')
  expect(be.callsTo('/device-alarms').length).toBeGreaterThanOrEqual(10)
  await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000) })
  await screen.findByText('登录页')
  expect(getSession().reason?.message).toBe(IDLE_LOGOUT_TEXT)
  const n = be.callsTo('/device-alarms').length
  await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000) })
  expect(be.callsTo('/device-alarms')).toHaveLength(n)
})
