// @vitest-environment jsdom
// 两处「故障报警」页：真实数据形状，假后端驱动，不连任何真实服务。
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setConfig } from '../api/config'
import { __resetHttpForTests } from '../api/http'
import { createQueryClient } from '../api/query'
import { __resetSessionForTests, signIn } from '../api/session'
import { clearTokens } from '../api/tokens'
import { fakeBackend, json, type Call } from '../api/__tests__/helpers'
import { OrgGate } from '../app/OrgGate'
import { Guard } from '../app/routes'
import { AppProvider } from '../app/store'
import { __resetCurrentForTests, setStoredProjectId } from '../data/org/current'
import { __resetSessionViewForTests } from '../data/session'
import { ALARMS_FORBIDDEN_TEXT, ALARMS_ROUTE, ONGOING_POLL_MS } from '../features/alarms'
import Layout from '../components/Layout'
import Alarms from './Alarms'
import ProjectAlarms from './ProjectAlarms'

// 角标有自己的请求，单独在 components/alarmBadge.test.ts 测
vi.mock('../components/AlarmBadge', () => ({ AlarmBadge: () => null }))

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  window.scrollTo = () => {}
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

const PROJECTS = [
  { id: 'p1', code: '900001', name: '在线项目', app_code: '1', online: true },
  { id: 'p2', code: '900002', name: '离线项目', app_code: '1' },
]
const PATHS = ['/v1/ctrl/projects', '/v1/integrated-projects', '/v1/distributors', ALARMS_ROUTE]
type Body = { page_options: { page: number; limit: number }; project_id?: string; only_ongoing?: true }
type Alarm = Record<string, unknown>
const bodyOf = (c: Call) => c.body as Body
const alarm = (id: string, project_id: string, x: Alarm = {}): Alarm => ({ id, project_id, timestamp: String(Date.now() - 3_600_000), created_at: '2001-01-01', status: 1, device_info: `设备${id}`, content: `故障${id}`, ...x })
const ended = () => ({ end_timestamp: String(Date.now()) })
const reply = (list: Alarm[], total = list.length) => json(list.length ? { device_alarm_entities: list, total: String(total) } : {})

function backend(alarms: (c: Call, n: number) => Response | Promise<Response>, paths = PATHS) {
  return fakeBackend({
    '/auth/login': (c) => json({ access_token: 'A-' + (c.body as { mobile?: string }).mobile, refresh_token: 'R1', expires_in: 7200 }),
    '/me': (c) => json({ user_entity: { id: JSON.stringify(c.headers).includes('A-u2') ? 'u2' : 'u1', name: '测试' }, permission_paths: paths }),
    '/ctrl/projects': () => json({ project_entities: PROJECTS }),
    '/integrated-projects': () => json({ entities: [{ id: 'g1', name: '集成项目', distributor_id: 'D1', project_ids: ['p1', 'p2'] }] }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '经销商甲' }] }),
    '/device-alarms': alarms,
  })
}
async function open(path: string) {
  await signIn('u1', 'x')
  render(createElement(QueryClientProvider, { client: createQueryClient() }, createElement(AppProvider, null,
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null,
      createElement(Route, { element: createElement(Guard, null, createElement(OrgGate, null, createElement(Layout))) },
        createElement(Route, { path: '/alarms', element: createElement(Alarms) }),
        createElement(Route, { path: '/project-alarms', element: createElement(ProjectAlarms) }),
      ))))))
}
const main = () => document.querySelector('.main .page')?.textContent ?? ''
const sub = () => document.querySelector('.page-head .sub')?.textContent ?? ''
const rows = () => [...document.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
const button = (name: string) => screen.getByRole('button', { name })
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }

beforeEach(() => {
  setConfig({ apiBase: '/api', dataSource: 'real' })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); setConfig(null) })

describe('主菜单故障报警', () => {
  it('只有需求的六列；项目 ID 显示编号，对不上写未知项目；服务端分页', async () => {
    // 写死的毫秒和北京时间：跨日、跨年（UTC 都还在前一天）
    const be = backend(() => reply([
      alarm('1', 'p1', { timestamp: '1798732801000', error_code: 'E1', equipment_type_name: '面板', model: 'M1' }),
      alarm('2', 'secret-id', { timestamp: '1796659199000', end_timestamp: '1796659200000', content: undefined }),
    ], 45))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect([...document.querySelectorAll('th')].map((x) => x.textContent)).toEqual(['项目名称', '项目ID', '设备信息', '故障详情', '开始时间', '结束时间'])
    expect(rows()).toEqual([
      ['在线项目', '900001', '设备1', '故障1', '2027-01-01 00:00:01', '未结束'],
      ['未知项目', '—', '设备2', '—', '2026-12-07 23:59:59', '2026-12-08 00:00:00'],
    ])
    expect([...document.querySelectorAll('tbody tr')].map((r) => r.classList.contains('row-alert'))).toEqual([true, false])
    expect(sub()).toBe('共 45 条')
    expect(be.callsTo('/device-alarms').map(bodyOf)).toEqual([{ page_options: { page: 1, limit: 20 } }])
  })

  it('翻页：旧表格保留、按钮禁用，新一页到了再换', async () => {
    const p2 = deferred<Response>()
    const be = backend((c) => (bodyOf(c).page_options.page === 2 ? p2.promise : reply([alarm('1', 'p1')], 45)))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    fireEvent.click(button('下一页'))
    await waitFor(() => expect(document.querySelector('.list-table.dim')).toBeTruthy())
    expect(main()).toContain('故障1')
    expect((button('下一页') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { p2.resolve(reply([alarm('2', 'p2')], 45)) })
    await waitFor(() => expect(rows().map((r) => r[3])).toEqual(['故障2']))
    expect(be.callsTo('/device-alarms')).toHaveLength(2)
  })

  it('失败显示「加载失败」，不显示没有报警；重试后恢复', async () => {
    let ok = false
    backend(() => (ok ? reply([alarm('1', 'p1')]) : json({ code: 3, message: '参数不对' }, 400)))
    await open('/alarms')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('加载失败'))
    expect(main()).not.toContain('暂无故障报警')
    ok = true
    fireEvent.click(button('重试'))
    await waitFor(() => expect(rows()).toHaveLength(1))
  })

  it('没有报警', async () => {
    backend(() => reply([]))
    await open('/alarms')
    await waitFor(() => expect(main()).toContain('暂无故障报警'))
  })

  it('没有权限：不请求', async () => {
    const be = backend(() => reply([]), PATHS.filter((p) => p !== ALARMS_ROUTE))
    await open('/alarms')
    await waitFor(() => expect(main()).toContain(ALARMS_FORBIDDEN_TEXT))
    expect(be.callsTo('/device-alarms')).toHaveLength(0)
  })
})

describe('项目内故障报警', () => {
  it('离线项目也能看；三列；带 project_id + only_ongoing', async () => {
    setStoredProjectId('p2', 'user:u1')
    const be = backend(() => reply([alarm('1', 'p2', { status: 3, timestamp: '1796659200000' })]))
    await open('/project-alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect([...document.querySelectorAll('th')].map((x) => x.textContent)).toEqual(['设备信息', '故障详情', '开始时间'])
    expect(rows()[0]).toEqual(['设备1', '故障1', '2026-12-08 00:00:00'])
    expect(sub()).toContain('未结束的故障 1 条')
    expect(bodyOf(be.callsTo('/device-alarms')[0])).toEqual({ page_options: { page: 1, limit: 20 }, project_id: 'p2', only_ongoing: true })
  })

  it('返回里混进已结束的：按读取失败显示，不列出来，也不说没有故障', async () => {
    backend(() => reply([alarm('1', 'p1'), alarm('2', 'p1', ended())]))
    await open('/project-alarms')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('加载失败'))
    expect(rows()).toHaveLength(0)
    expect(main()).not.toContain('当前没有未结束的故障')
  })

  it('加载中、失败、没有故障三种状态分开', async () => {
    const first = deferred<Response>()
    backend((_c, n) => (n === 1 ? first.promise : reply([])))
    await open('/project-alarms')
    await waitFor(() => expect(main()).toContain('正在加载…'))
    expect(main()).not.toContain('当前没有未结束的故障')
    await act(async () => { first.resolve(json({ code: 3, message: '坏了' }, 400)) })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('加载失败'))
    expect(main()).not.toContain('当前没有未结束的故障')
    fireEvent.click(button('重试'))
    await waitFor(() => expect(main()).toContain('当前没有未结束的故障'))
  })

  it('离线项目没有故障记录：补一句可能还没上报', async () => {
    setStoredProjectId('p2', 'user:u1')
    backend(() => reply([]))
    await open('/project-alarms')
    await waitFor(() => expect(main()).toContain('当前没有未结束的故障'))
    expect(main()).toContain('项目离线，离线期间的新故障可能还没上报')
  })

  it('切换项目：立刻清掉旧结果，晚到的旧项目结果不显示', async () => {
    const p1 = deferred<Response>(), p2 = deferred<Response>()
    let n1 = 0
    backend((c) => (bodyOf(c).project_id === 'p2' ? p2.promise : n1++ ? p1.promise : reply([alarm('甲', 'p1')])))
    await open('/project-alarms')
    await waitFor(() => expect(main()).toContain('故障甲'))
    act(() => { window.dispatchEvent(new Event('visibilitychange')) }) // 切回标签页：重新取
    await waitFor(() => expect(n1).toBe(2))
    act(() => setStoredProjectId('p2', 'user:u1'))
    expect(main()).not.toContain('故障甲')
    expect(main()).toContain('正在加载…')
    await act(async () => { p1.resolve(reply([alarm('旧', 'p1')])); await new Promise((r) => setTimeout(r, 20)) })
    expect(main()).not.toContain('故障旧')
    await act(async () => { p2.resolve(reply([alarm('乙', 'p2')])) })
    await waitFor(() => expect(main()).toContain('故障乙'))
  })

  it('换账号：上一个账号的结果不留', async () => {
    const second = deferred<Response>()
    const be = backend((c) => (JSON.stringify(c.headers).includes('A-u2') ? second.promise : reply([alarm('甲', 'p1')])))
    await open('/project-alarms')
    await waitFor(() => expect(main()).toContain('故障甲'))
    await act(async () => { await signIn('u2', 'x') })
    await waitFor(() => expect(be.callsTo('/device-alarms').length).toBeGreaterThan(1))
    expect(main()).not.toContain('故障甲')
    await act(async () => { second.resolve(reply([])) })
    await waitFor(() => expect(main()).toContain('当前没有未结束的故障'))
  })

  it('60 秒自动刷新；刷新失败保留旧数据并写明更新失败', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const be = backend((_c, n) => (n === 1 ? reply([alarm('甲', 'p1')]) : json({ code: 3, message: '坏了' }, 400)))
    await open('/project-alarms')
    await waitFor(() => expect(main()).toContain('故障甲'))
    await act(async () => { await vi.advanceTimersByTimeAsync(ONGOING_POLL_MS + 100) })
    await waitFor(() => expect(sub()).toMatch(/更新失败，显示的是 \d\d:\d\d:\d\d 的数据/))
    expect(be.callsTo('/device-alarms')).toHaveLength(2)
    expect(main()).toContain('故障甲')
  })

  it('刷新失败而旧结果是空的：不显示绿色的没有故障', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(1_796_659_200_000) // 北京时间 2026-12-08 00:00:00
    backend((_c, n) => (n === 1 ? reply([]) : json({ code: 3, message: '坏了' }, 400)))
    await open('/project-alarms')
    await waitFor(() => expect(document.querySelector('.list-state.good')?.textContent).toBe('当前没有未结束的故障'))
    await act(async () => { await vi.advanceTimersByTimeAsync(ONGOING_POLL_MS + 100) })
    await waitFor(() => expect(document.querySelector('.list-state')?.textContent).toMatch(/^更新失败，00:00:0\d 时没有未结束的故障$/))
    expect(document.querySelector('.list-state.good')).toBeNull()
  })
})

it.each(['/alarms', '/project-alarms'])('%s：停在的那页没了就退一页，数据又变多也不跳回去，不多发请求、不闪加载；还能再翻到第 3 页', async (path) => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let total = 41
  const be = backend((c) => {
    const { page, limit } = bodyOf(c).page_options
    return json({ device_alarm_entities: Array.from({ length: total }, (_, i) => alarm(String(i), 'p1')).slice((page - 1) * limit, page * limit), total: String(total) })
  })
  const pages = () => be.callsTo('/device-alarms').map((c) => bodyOf(c).page_options.page)
  const on = () => document.querySelector('.pages .on')?.textContent
  // 主菜单页不轮询：断网恢复时 TanStack 会重新取
  const refresh = () => act(async () => {
    if (path === '/alarms') { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) }
    await vi.advanceTimersByTimeAsync(path === '/alarms' ? 100 : ONGOING_POLL_MS + 100)
  })
  let flashed = false
  await open(path)
  await waitFor(() => expect(on()).toBe('1'))
  const watch = new MutationObserver(() => { flashed ||= main().includes('正在加载') || !!document.querySelector('.list-table.dim') })
  fireEvent.click(button('3'))
  await waitFor(() => expect([on(), rows().length, !!document.querySelector('.list-table.dim')]).toEqual(['3', 1, false]))
  watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
  total = 25
  await refresh()
  await waitFor(() => expect([on(), rows().length]).toEqual(['2', 5]))
  expect(pages()).toEqual([1, 3, 3, 2])
  total = 41
  await refresh()
  await waitFor(() => expect([on(), rows().length]).toEqual(['2', 20]))
  expect(pages()).toEqual([1, 3, 3, 2, 2])
  watch.disconnect()
  expect(flashed).toBe(false)
  fireEvent.click(button('3'))
  await waitFor(() => expect([on(), rows().length]).toEqual(['3', 1]))
})
