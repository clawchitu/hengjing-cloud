// @vitest-environment jsdom
// 两处「故障报警」页：真实数据形状，假后端驱动，不连任何真实服务。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  // 不在任何集成项目里
  { id: 'p3', code: '900003', name: '非集成项目', app_code: '1' },
]
const PATHS = ['/v1/ctrl/projects', '/v1/integrated-projects', '/v1/distributors', ALARMS_ROUTE]
type Body = { page_options: { page: number; limit: number }; only_integrated?: true; project_id?: string; only_ongoing?: true; start_time?: number; end_time?: number }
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
/** 当前页面用的查询缓存（测试里让组织范围重新读） */
let qc: ReturnType<typeof createQueryClient>
async function open(path: string) {
  await signIn('u1', 'x')
  qc = createQueryClient()
  render(createElement(QueryClientProvider, { client: qc }, createElement(AppProvider, null,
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
    expect(be.callsTo('/device-alarms').map(bodyOf)).toEqual([{ page_options: { page: 1, limit: 20 }, only_integrated: true }])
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
    expect(bodyOf(be.callsTo('/device-alarms')[0])).toEqual({ page_options: { page: 1, limit: 20 }, only_integrated: true, project_id: 'p2', only_ongoing: true })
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

// ---- 筛选（两页共用 components/AlarmFilters） ----
const NOW = Date.UTC(2026, 11, 9, 4) // 北京时间 2026-12-09 12:00
const bj = (date: string, end = false) => Date.parse(`${date}T00:00:00+08:00`) + (end ? 86_400_000 - 1 : 0)
/** 筛选条件 + 页码；only_integrated 每个请求都必须是 true，在这里一并查掉 */
const filterOf = (c: Call) => { const { page_options, only_integrated, ...rest } = bodyOf(c); expect(only_integrated).toBe(true); return { page: page_options.page, ...rest } }
/** 下拉里选一项（Radix Select：键盘打开，回车选中） */
async function pick(label: string, option: string) {
  await act(async () => { fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' }) })
  const item = await screen.findByRole('option', { name: option })
  await act(async () => { fireEvent.keyDown(item, { key: 'Enter' }) })
}
/** 项目下拉的触发器（可访问名称 = 「项目」+ 当前值） */
const projTrigger = () => screen.getByRole('button', { name: /^项目 / })
const projOptions = () => within(screen.getByRole('listbox', { name: '可选项目' })).queryAllByRole('option').map((o) => o.textContent)
async function openProjects() {
  await act(async () => { fireEvent.click(projTrigger()) })
  return screen.findByRole('combobox', { name: '查找项目' }) as Promise<HTMLInputElement>
}
/** 打开项目下拉，输入 query 过滤，回车选第一条命中 */
async function chooseProject(query: string) {
  const input = await openProjects()
  await act(async () => { fireEvent.change(input, { target: { value: query } }) })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
}
const setDate = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }) })
const emptyText = () => document.querySelector('.list-state')?.textContent ?? ''

describe('主菜单故障报警：筛选', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] }); vi.setSystemTime(NOW) })

  it('三项都在；不筛时没有「重置」', async () => {
    backend(() => reply([alarm('1', 'p1')]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(screen.getByRole('search', { name: '筛选故障报警' })).toBeTruthy()
    expect(projTrigger().textContent).toBe('全部项目')
    expect(screen.getByRole('combobox', { name: '结束状态' }).textContent).toContain('结束状态：全部')
    expect(screen.getByRole('combobox', { name: '开始时间' }).textContent).toContain('开始时间：全部')
    expect(screen.queryByRole('button', { name: '重置' })).toBeNull()
    expect(screen.queryByLabelText('开始日期')).toBeNull()
  })

  it('结束状态只有「全部 / 未结束」；选未结束带 only_ongoing，回到第 1 页，写「筛选出 N 条」', async () => {
    const be = backend((c) => reply([alarm('1', 'p1')], bodyOf(c).only_ongoing ? 7 : 45))
    await open('/alarms')
    await waitFor(() => expect(sub()).toBe('共 45 条'))
    fireEvent.click(button('2'))
    await waitFor(() => expect(document.querySelector('.pages .on')?.textContent).toBe('2'))
    await act(async () => { fireEvent.keyDown(screen.getByRole('combobox', { name: '结束状态' }), { key: 'ArrowDown' }) })
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['结束状态：全部', '结束状态：未结束'])
    await act(async () => { fireEvent.keyDown(screen.getByRole('option', { name: '结束状态：未结束' }), { key: 'Enter' }) })
    await waitFor(() => expect(sub()).toBe('筛选出 7 条'))
    expect(be.callsTo('/device-alarms').map(filterOf)).toEqual([{ page: 1 }, { page: 2 }, { page: 1, only_ongoing: true }])
  })

  it('项目：下拉里是当前账号集成项目里的项目（名称 + 编号，非集成项目不在里面）；输名称或编号的一部分过滤；选中即查，传内部 id', async () => {
    const be = backend((c) => reply(bodyOf(c).project_id === 'p2' ? [alarm('乙', 'p2')] : [alarm('甲', 'p1'), alarm('乙', 'p2')]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(2))
    const input = await openProjects()
    await waitFor(() => expect(document.activeElement).toBe(input))
    // 900003（p3）在项目列表里、但不属于任何集成项目：不在下拉里
    expect(projOptions()).toEqual(['全部项目', '在线项目900001', '离线项目900002'])
    await act(async () => { fireEvent.change(input, { target: { value: '0002' } }) })
    expect(projOptions()).toEqual(['离线项目900002'])
    await act(async () => { fireEvent.change(input, { target: { value: '离线' } }) })
    expect(projOptions()).toEqual(['离线项目900002'])
    // 打字过滤只在前端，不发请求
    expect(be.callsTo('/device-alarms')).toHaveLength(1)
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(screen.queryByRole('listbox', { name: '可选项目' })).toBeNull()
    await waitFor(() => expect(rows().map((r) => r[1])).toEqual(['900002']))
    expect(be.callsTo('/device-alarms').map(filterOf)).toEqual([{ page: 1 }, { page: 1, project_id: 'p2' }])
    expect(sub()).toBe('筛选出 1 条')
    expect(projTrigger()).toBe(screen.getByRole('button', { name: '项目 离线项目 900002' }))
  })

  it('项目：输入没有命中写明，回车不改选择；非集成项目的编号也搜不到；Esc 关闭', async () => {
    const be = backend(() => reply([alarm('1', 'p1')]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    const input = await openProjects()
    for (const q of ['900003', 'p1', 'zzz']) {
      await act(async () => { fireEvent.change(input, { target: { value: q } }) })
      expect(projOptions()).toEqual([])
      expect(screen.getByText(`没有名称或项目 ID 包含「${q}」的项目`)).toBeTruthy()
    }
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '可选项目' })).toBeNull())
    expect(projTrigger().textContent).toBe('全部项目')
    expect(be.callsTo('/device-alarms').map(filterOf)).toEqual([{ page: 1 }])
  })

  it('今天 / 近 7 天 / 近 30 天：起止一起传，北京时间含两头', async () => {
    const be = backend(() => reply([alarm('1', 'p1', { timestamp: String(NOW - 60_000) })]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    const last = () => filterOf(be.callsTo('/device-alarms').at(-1)!)
    await pick('开始时间', '开始时间：今天')
    await waitFor(() => expect(last()).toEqual({ page: 1, start_time: bj('2026-12-09'), end_time: bj('2026-12-09', true) }))
    await pick('开始时间', '开始时间：近 7 天')
    await waitFor(() => expect(last()).toEqual({ page: 1, start_time: bj('2026-12-03'), end_time: bj('2026-12-09', true) }))
    await pick('开始时间', '开始时间：近 30 天')
    await waitFor(() => expect(last()).toEqual({ page: 1, start_time: bj('2026-11-10'), end_time: bj('2026-12-09', true) }))
  })

  it('自定义：没填日期等于不限；填了按起止查；起晚于止不发请求并写明原因，改对了再查', async () => {
    const be = backend((c) => reply([alarm('1', 'p1', { timestamp: String(bodyOf(c).start_time ?? NOW) })]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    const calls = () => be.callsTo('/device-alarms').map(filterOf)
    await pick('开始时间', '开始时间：自定义')
    await setDate('开始日期', '2026-11-01')
    await setDate('结束日期', '2026-11-30')
    await waitFor(() => expect(calls().at(-1)).toEqual({ page: 1, start_time: bj('2026-11-01'), end_time: bj('2026-11-30', true) }))
    const n = calls().length
    await setDate('开始日期', '2026-12-05')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('开始日期不能晚于结束日期'))
    expect(emptyText()).toContain('日期范围有误，未查询')
    expect(rows()).toHaveLength(0)
    expect(sub()).toBe('未查询')
    await new Promise((r) => setTimeout(r, 20))
    expect(calls()).toHaveLength(n)
    await setDate('结束日期', '2026-12-05')
    await waitFor(() => expect(calls().at(-1)).toEqual({ page: 1, start_time: bj('2026-12-05'), end_time: bj('2026-12-05', true) }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('三项叠加；筛不到写「没有符合条件的故障报警」，不写「暂无故障报警」；重置回到不筛', async () => {
    const be = backend((c) => (Object.keys(filterOf(c)).length > 1 ? reply([]) : reply([alarm('1', 'p1')])))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await chooseProject('900001')
    await pick('结束状态', '结束状态：未结束')
    await pick('开始时间', '开始时间：今天')
    await waitFor(() => expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1, project_id: 'p1', only_ongoing: true, start_time: bj('2026-12-09'), end_time: bj('2026-12-09', true) }))
    await waitFor(() => expect(emptyText()).toContain('没有符合条件的故障报警'))
    expect(main()).not.toContain('暂无故障报警')
    expect(sub()).toBe('筛选出 0 条')
    fireEvent.click(button('重置'))
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(projTrigger().textContent).toBe('全部项目')
    expect(sub()).toBe('共 1 条')
    expect(screen.queryByRole('button', { name: '重置' })).toBeNull()
  })

  it('项目：× 回到全部项目，焦点回到下拉；再选同一个项目不重发；选「全部项目」也回到全部', async () => {
    const be = backend((c) => reply(bodyOf(c).project_id === 'p2' ? [alarm('乙', 'p2')] : [alarm('甲', 'p1'), alarm('乙', 'p2')]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByRole('button', { name: '清除所选项目' })).toBeNull()
    await chooseProject('900002')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await chooseProject('900002')
    await new Promise((r) => setTimeout(r, 20))
    expect(be.callsTo('/device-alarms').map(filterOf)).toEqual([{ page: 1 }, { page: 1, project_id: 'p2' }])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '清除所选项目' })) })
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(projTrigger().textContent).toBe('全部项目')
    expect(document.activeElement).toBe(projTrigger())
    expect(screen.queryByRole('button', { name: '清除所选项目' })).toBeNull()
    await chooseProject('900002')
    await waitFor(() => expect(rows()).toHaveLength(1))
    // 打开时高亮的是当前项目；没输入时第一项是「全部项目」
    const input = await openProjects()
    expect(projOptions()[0]).toBe('全部项目')
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: '全部项目' })) })
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(input.isConnected).toBe(false)
    expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1 })
  })

  it('换账号：筛选回到默认，项目回到「全部项目」', async () => {
    const be = backend(() => reply([alarm('1', 'p1')]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await chooseProject('900001')
    await pick('结束状态', '结束状态：未结束')
    await waitFor(() => expect(sub()).toBe('筛选出 1 条'))
    await act(async () => { await signIn('u2', 'x') })
    await waitFor(() => expect(sub()).toBe('共 1 条'))
    expect(projTrigger().textContent).toBe('全部项目')
    expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1 })
  })

  it('条件改回原来的：也回到第 1 页（之前翻到的页码作废）', async () => {
    const be = backend((c) => reply([alarm('1', 'p1')], bodyOf(c).only_ongoing ? 7 : 45))
    await open('/alarms')
    await waitFor(() => expect(sub()).toBe('共 45 条'))
    fireEvent.click(button('2'))
    await waitFor(() => expect(document.querySelector('.pages .on')?.textContent).toBe('2'))
    await pick('结束状态', '结束状态：未结束')
    await waitFor(() => expect(sub()).toBe('筛选出 7 条'))
    await pick('结束状态', '结束状态：全部')
    await waitFor(() => expect(sub()).toBe('共 45 条'))
    expect(be.callsTo('/device-alarms').map(filterOf)).toEqual([{ page: 1 }, { page: 2 }, { page: 1, only_ongoing: true }, { page: 1 }])
    expect(document.querySelector('.pages .on')?.textContent).toBe('1')
  })

  it('翻到第 2 页，选了项目再重置：回到第 1 页', async () => {
    const be = backend(() => reply([alarm('1', 'p1')], 45))
    await open('/alarms')
    await waitFor(() => expect(sub()).toBe('共 45 条'))
    fireEvent.click(button('2'))
    await waitFor(() => expect(document.querySelector('.pages .on')?.textContent).toBe('2'))
    await chooseProject('900001')
    await waitFor(() => expect(sub()).toBe('筛选出 45 条'))
    fireEvent.click(button('重置'))
    // 重置后先是加载中，不拿之前第 2 页的结果垫着
    expect([rows().length, sub()]).toEqual([0, '正在加载…'])
    await waitFor(() => expect(sub()).toBe('共 45 条'))
    expect(document.querySelector('.pages .on')?.textContent).toBe('1')
    expect(be.callsTo('/device-alarms').map(filterOf)).toEqual([{ page: 1 }, { page: 2 }, { page: 1, project_id: 'p1' }, { page: 1 }])
  })

  it('选了「自定义」但没填日期：等于没筛，文案和请求都按默认，不出现「重置」', async () => {
    const be = backend(() => reply([alarm('1', 'p1')]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await pick('开始时间', '开始时间：自定义')
    expect(screen.getByLabelText('开始日期')).toBeTruthy()
    await new Promise((r) => setTimeout(r, 20))
    expect(sub()).toBe('共 1 条')
    expect(screen.queryByRole('button', { name: '重置' })).toBeNull()
    expect(be.callsTo('/device-alarms').map(filterOf)).toEqual([{ page: 1 }])
  })

  it('筛了未结束，接口却返回已结束的：按读取失败显示，不当成筛选结果', async () => {
    backend(() => reply([alarm('1', 'p1', ended())]))
    await open('/alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await pick('结束状态', '结束状态：未结束')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('加载失败'))
    expect(rows()).toHaveLength(0)
  })
})

describe('项目数据故障报警：筛选', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] }); vi.setSystemTime(NOW) })

  it('没有项目 ID 这一项；默认「未结束」，请求和加筛选之前一样，没有「重置」', async () => {
    const be = backend(() => reply([alarm('1', 'p1')]))
    await open('/project-alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(screen.queryByRole('textbox', { name: '项目 ID' })).toBeNull()
    expect(screen.getByRole('combobox', { name: '结束状态' }).textContent).toContain('结束状态：未结束')
    expect(screen.queryByRole('button', { name: '重置' })).toBeNull()
    expect(be.callsTo('/device-alarms').map(bodyOf)).toEqual([{ page_options: { page: 1, limit: 20 }, only_integrated: true, project_id: 'p1', only_ongoing: true }])
    expect([...document.querySelectorAll('th')].map((x) => x.textContent)).toEqual(['设备信息', '故障详情', '开始时间'])
    expect(sub()).toMatch(/^当前项目·未结束的故障 1 条·更新于 /)
  })

  it('选「全部」：不带 only_ongoing，项目还是当前项目；多一列结束时间，未结束的标出来', async () => {
    const be = backend((c) => reply(bodyOf(c).only_ongoing ? [alarm('1', 'p1')] : [alarm('1', 'p1'), alarm('2', 'p1', { end_timestamp: String(bj('2026-12-08')) })]))
    await open('/project-alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await pick('结束状态', '结束状态：全部')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1, project_id: 'p1' })
    expect([...document.querySelectorAll('th')].map((x) => x.textContent)).toEqual(['设备信息', '故障详情', '开始时间', '结束时间'])
    expect(rows().map((r) => r[3])).toEqual(['未结束', '2026-12-08 00:00:00'])
    expect(sub()).toMatch(/^当前项目·全部故障 2 条/)
    fireEvent.click(button('重置'))
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(sub()).toMatch(/^当前项目·未结束的故障 1 条/)
  })

  it('时间范围：和未结束、当前项目一起传；筛不到不显示绿色的「当前没有未结束的故障」', async () => {
    const be = backend((c) => reply(bodyOf(c).start_time ? [] : [alarm('1', 'p1')]))
    await open('/project-alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await pick('开始时间', '开始时间：近 7 天')
    await waitFor(() => expect(emptyText()).toContain('没有符合条件的故障报警'))
    expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1, project_id: 'p1', only_ongoing: true, start_time: bj('2026-12-03'), end_time: bj('2026-12-09', true) })
    expect(document.querySelector('.list-state.good')).toBeNull()
    expect(sub()).toMatch(/^当前项目·所选时间内开始、未结束的故障 0 条/)
  })

  it('选了「全部」后返回里有别的项目的报警：按读取失败显示', async () => {
    backend((c) => reply(bodyOf(c).only_ongoing ? [alarm('1', 'p1')] : [alarm('1', 'p1'), alarm('2', 'p2', ended())]))
    await open('/project-alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await pick('结束状态', '结束状态：全部')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('加载失败'))
    expect(rows()).toHaveLength(0)
  })

  it('起晚于止：不发请求；切换项目后筛选回到默认', async () => {
    const be = backend((c) => reply([alarm('1', bodyOf(c).project_id!)]))
    await open('/project-alarms')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await pick('开始时间', '开始时间：自定义')
    await setDate('开始日期', '2026-12-05')
    await setDate('结束日期', '2026-12-01')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('开始日期不能晚于结束日期'))
    expect(emptyText()).toContain('日期范围有误，未查询')
    const n = be.callsTo('/device-alarms').length
    await new Promise((r) => setTimeout(r, 20))
    expect(be.callsTo('/device-alarms')).toHaveLength(n)
    act(() => setStoredProjectId('p2', 'user:u1'))
    await waitFor(() => expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1, project_id: 'p2', only_ongoing: true }))
    expect(screen.queryByLabelText('开始日期')).toBeNull()
  })
})

it('项目：组织范围刷新后所选项目不在了——不再按它查，下拉回到「全部项目」，没有「重置」，副标题写「共」', async () => {
  let ids = ['p1', 'p2']
  const be = fakeBackend({
    '/auth/login': () => json({ access_token: 'A-u1', refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'u1', name: '测试' }, permission_paths: PATHS }),
    '/ctrl/projects': () => json({ project_entities: PROJECTS }),
    '/integrated-projects': () => json({ entities: [{ id: 'g1', name: '集成项目', distributor_id: 'D1', project_ids: ids }] }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '经销商甲' }] }),
    '/device-alarms': (c) => reply(bodyOf(c).project_id ? [alarm('乙', 'p2')] : [alarm('甲', 'p1'), alarm('乙', 'p2')]),
  })
  await open('/alarms')
  await waitFor(() => expect(rows()).toHaveLength(2))
  await chooseProject('900002')
  await waitFor(() => expect(sub()).toBe('筛选出 1 条'))
  ids = ['p1']
  await act(async () => { await qc.invalidateQueries() })
  await waitFor(() => expect(projTrigger().textContent).toBe('全部项目'))
  await waitFor(() => expect(sub()).toBe('共 2 条'))
  expect(screen.queryByRole('button', { name: '重置' })).toBeNull()
  expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1 })
  // 之后再刷新也不会带着它查
  const n = be.callsTo('/device-alarms').length
  await act(async () => { await qc.invalidateQueries() })
  await waitFor(() => expect(be.callsTo('/device-alarms').length).toBeGreaterThan(n))
  expect(be.callsTo('/device-alarms').slice(n).every((c) => !bodyOf(c).project_id)).toBe(true)
})

it('项目：组织范围后台刷新失败——列表沿用上一份，下拉里提示并能重试', async () => {
  let fail = false
  fakeBackend({
    '/auth/login': () => json({ access_token: 'A-u1', refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'u1', name: '测试' }, permission_paths: PATHS }),
    '/ctrl/projects': () => json({ project_entities: PROJECTS }),
    '/integrated-projects': () => (fail ? json({ code: 13, message: '后端出错' }, 400) : json({ entities: [{ id: 'g1', name: '集成项目', distributor_id: 'D1', project_ids: ['p1', 'p2'] }] })),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '经销商甲' }] }),
    '/device-alarms': () => reply([alarm('1', 'p1')]),
  })
  await open('/alarms')
  await waitFor(() => expect(rows()).toHaveLength(1))
  fail = true
  await act(async () => { await qc.invalidateQueries() })
  await openProjects()
  await waitFor(() => expect(screen.getByText('项目列表刷新失败，显示的是上次读到的')).toBeTruthy())
  expect(projOptions()).toEqual(['全部项目', '在线项目900001', '离线项目900002'])
  // 键盘：从搜索框按 Tab 先到「重试」，回车不会去选列表里的项目
  const input = screen.getByRole('combobox', { name: '查找项目' })
  await waitFor(() => expect(document.activeElement).toBe(input))
  await act(async () => { fireEvent.keyDown(input, { key: 'Tab' }) })
  const retry = screen.getByRole('button', { name: '重试' })
  expect(document.activeElement).toBe(retry)
  await act(async () => { fireEvent.keyDown(retry, { key: 'Enter' }) })
  expect(screen.getByRole('listbox', { name: '可选项目' })).toBeTruthy()
  expect(projTrigger().textContent).toBe('全部项目')
  // 「重试」上再按 Tab 才关闭，焦点回下拉
  await act(async () => { fireEvent.keyDown(retry, { key: 'Tab' }) })
  await waitFor(() => expect(screen.queryByRole('listbox', { name: '可选项目' })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(projTrigger()))
  // 搜索框上按 Shift+Tab 直接关闭
  await openProjects()
  const input2 = screen.getByRole('combobox', { name: '查找项目' })
  await waitFor(() => expect(document.activeElement).toBe(input2))
  await act(async () => { fireEvent.keyDown(input2, { key: 'Tab', shiftKey: true }) })
  await waitFor(() => expect(screen.queryByRole('listbox', { name: '可选项目' })).toBeNull())
  // 键盘到「重试」并重试成功：提示消失，焦点回到搜索框（不掉到页面上），接着还能打字筛选
  await openProjects()
  const input3 = screen.getByRole('combobox', { name: '查找项目' })
  await waitFor(() => expect(document.activeElement).toBe(input3))
  await act(async () => { fireEvent.keyDown(input3, { key: 'Tab' }) })
  const retry3 = screen.getByRole('button', { name: '重试' })
  expect(document.activeElement).toBe(retry3)
  fail = false
  // 回车在按钮上触发的是 click（浏览器行为，jsdom 不模拟，这里直接点）
  await act(async () => { fireEvent.click(retry3) })
  await waitFor(() => expect(screen.queryByText('项目列表刷新失败，显示的是上次读到的')).toBeNull())
  expect(screen.getByRole('listbox', { name: '可选项目' })).toBeTruthy()
  expect(document.activeElement).toBe(input3)
  // 没有「重试」时 Tab 照常关闭
  await act(async () => { fireEvent.keyDown(input3, { key: 'Tab' }) })
  await waitFor(() => expect(screen.queryByRole('listbox', { name: '可选项目' })).toBeNull())
})

it('项目很多：一次最多列 200 个并提示继续输入，输入缩小后提示消失；当前项目排在后面也列在最前；Tab 关闭、焦点回下拉', async () => {
  const many = Array.from({ length: 230 }, (_, i) => ({ id: `m${i}`, code: String(700000 + i), name: `批量项目${i}`, app_code: '1' }))
  fakeBackend({
    '/auth/login': () => json({ access_token: 'A-u1', refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'u1', name: '测试' }, permission_paths: PATHS }),
    '/ctrl/projects': () => json({ project_entities: [...PROJECTS, ...many] }),
    '/integrated-projects': () => json({ entities: [{ id: 'g1', name: '集成项目', distributor_id: 'D1', project_ids: ['p1', 'p2', ...many.map((p) => p.id)] }] }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '经销商甲' }] }),
    '/device-alarms': () => reply([alarm('1', 'p1')]),
  })
  await open('/alarms')
  await waitFor(() => expect(rows()).toHaveLength(1))
  let input = await openProjects()
  expect(projOptions()).toHaveLength(201) // 「全部项目」+ 200
  expect(screen.getByText('还有 32 个项目没列出，请输入更多文字缩小范围')).toBeTruthy()
  await act(async () => { fireEvent.change(input, { target: { value: '7002' } }) })
  expect(projOptions()).toHaveLength(30)
  expect(screen.queryByText(/个项目没列出/)).toBeNull()
  await act(async () => { fireEvent.change(input, { target: { value: '700229' } }) })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  await waitFor(() => expect(projTrigger().textContent).toContain('批量项目229'))
  // 再打开：排在第 200 个之后的当前项目也列出来，高亮在它身上
  input = await openProjects()
  expect(projOptions()[1]).toBe('批量项目229700229')
  await waitFor(() => expect(input.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: '批量项目229700229' }).id))
  await act(async () => { fireEvent.keyDown(input, { key: 'Tab' }) })
  await waitFor(() => expect(screen.queryByRole('listbox', { name: '可选项目' })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(projTrigger()))
})

it('两个项目的项目 ID 一样：下拉里各占一项（名称分得清），选哪个传哪个的内部 id', async () => {
  const be = fakeBackend({
    '/auth/login': () => json({ access_token: 'A-u1', refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'u1', name: '测试' }, permission_paths: PATHS }),
    '/ctrl/projects': () => json({ project_entities: [...PROJECTS, { id: 'p4', code: '900001', name: '撞号项目', app_code: '1' }] }),
    '/integrated-projects': () => json({ entities: [{ id: 'g1', name: '集成项目', distributor_id: 'D1', project_ids: ['p1', 'p2', 'p4'] }] }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '经销商甲' }] }),
    '/device-alarms': () => reply([alarm('1', 'p1')]),
  })
  await open('/alarms')
  await waitFor(() => expect(rows()).toHaveLength(1))
  const input = await openProjects()
  await act(async () => { fireEvent.change(input, { target: { value: '900001' } }) })
  expect(projOptions()).toEqual(['在线项目900001', '撞号项目900001'])
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: '撞号项目900001' })) })
  await waitFor(() => expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 1, project_id: 'p4' }))
})

it('项目内：页面开着过零点，「今天」跟着换到新的一天', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(Date.UTC(2026, 11, 9, 15, 59, 30)) // 北京时间 12/9 23:59:30
  const be = backend(() => reply([]))
  await open('/project-alarms')
  await waitFor(() => expect(main()).toContain('当前没有未结束的故障'))
  await pick('开始时间', '开始时间：今天')
  const last = () => filterOf(be.callsTo('/device-alarms').at(-1)!)
  await waitFor(() => expect(last()).toEqual({ page: 1, project_id: 'p1', only_ongoing: true, start_time: bj('2026-12-09'), end_time: bj('2026-12-09', true) }))
  await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
  await waitFor(() => expect(last()).toEqual({ page: 1, project_id: 'p1', only_ongoing: true, start_time: bj('2026-12-10'), end_time: bj('2026-12-10', true) }))
})

it('项目内：改了筛选、翻了页之后，60 秒自动刷新带的还是同一组条件和页码', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
  const be = backend((c) => {
    const { page, limit } = bodyOf(c).page_options
    return json({ device_alarm_entities: Array.from({ length: 25 }, (_, i) => alarm(String(i), 'p1')).slice((page - 1) * limit, page * limit), total: '25' })
  })
  await open('/project-alarms')
  await waitFor(() => expect(rows()).toHaveLength(20))
  await pick('结束状态', '结束状态：全部')
  await waitFor(() => expect(sub()).toMatch(/全部故障 25 条/))
  fireEvent.click(button('2'))
  await waitFor(() => expect(rows()).toHaveLength(5))
  const n = be.callsTo('/device-alarms').length
  await act(async () => { await vi.advanceTimersByTimeAsync(ONGOING_POLL_MS + 100) })
  await waitFor(() => expect(be.callsTo('/device-alarms').length).toBe(n + 1))
  expect(filterOf(be.callsTo('/device-alarms').at(-1)!)).toEqual({ page: 2, project_id: 'p1' })
  expect(rows()).toHaveLength(5)
})
