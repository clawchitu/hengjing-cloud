// @vitest-environment jsdom
// 统一控制页面：真实数据形状 + 假后端。覆盖 app_code 12 禁用温度（8 按 1，后端 12/8）、「保持不变」时温度区真正禁用（键盘也改不了）、
// 离线不能下发、温度范围与步长、二次确认 → 一次批量下发（带全部已选项目）→ 按批次显示执行记录（等待中 / 成功 / 失败 / 超时）、不重试、
// 进页面显示当前账号最近一批、发送没有应答时的如实提示、写锁只作互斥。
// 只用假后端（fetch 被替换），不连任何真实服务，不调真实写接口。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { toast as sonner } from 'sonner'
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setConfig } from '../api/config'
import { decodeReply } from '../api/ctrl'
import * as pb from '../api/gen/ctrl200_pb.js'
import { __resetHttpForTests } from '../api/http'
import { createQueryClient } from '../api/query'
import { __resetSessionForTests, signIn, signOut } from '../api/session'
import { clearTokens, writeTokens } from '../api/tokens'
import { fakeBackend, json, type Call } from '../api/__tests__/helpers'
import { AppProvider } from '../app/store'
import { __resetCurrentForTests } from '../data/org/current'
import { __resetSessionViewForTests } from '../data/session'
import { __resetMockUnifiedForTests, mockUnifiedRecords, mockUnifiedSend } from '../api'
import Control, { recordOperator } from './Control'
import { setCurrentUserId } from '../api/auth'
import { __resetWriteLockForTests, acquire, claim, lockOf, markSent, MUTEX_PREFIX, OTHER_ACCOUNT_TEXT, STORAGE_PREFIX } from '../api/writeLock'
import { TEXT } from '../features/unified/constants'
import { RECORD_EVERY_MS, RECORD_FIRST_MS, RECORD_WINDOW_MS } from '../features/unified/records'
import { OTHER_BUSY_TEXT } from '../features/unified/lock'
import { KEEP_FRESH } from '../api/__tests__/setDataFixtures'

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  window.scrollTo = () => {}
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

/** 带 sub 的 JWT 形状令牌（写请求要求能解析出 sub） */
const J = (sub: string, n = 1) => `h.${btoa(JSON.stringify({ sub, n }))}.s`
const PROJECTS = [
  { id: 'p1', code: '240829001', name: '测试项目0829', app_code: '1', app_version: '4.3.9', online: true },
  { id: 'p3', code: '221031001', name: '科希家办公室', app_code: '1' }, // 离线（online 缺失）
  { id: 'p2', code: '260911001', name: '独立空气系统测试', app_code: '12', online: true },
  { id: 'p4', code: '230101001', name: '空气单机测试', app_code: '8', online: true },
]
const GROUPS = [
  { id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ['p1', 'p3'] },
  { id: 'g2', code: '3', name: '独立空气系统', distributor_id: 'D1', project_ids: ['p2'] },
  { id: 'g3', code: '4', name: '空气单机', distributor_id: 'D1', project_ids: ['p4'] },
]
type Handler = (c: Call, n: number) => Response | Promise<Response>

/**
 * 假后端里的执行记录（新的在前，同真实接口按创建时间倒序）。unified-ctrls-send 每个项目写一条；
 * resultOf 决定某条记录此刻的状态（默认 2 成功），用例改它来演「等待中 → 成功」「失败」「超时」
 */
interface Rec { id: string; batch_id: string; project_id: string; project_name: string; project_code: string; operate_time: string; operator_id: string; operator_name: string; result?: unknown; message?: string }
let db: Rec[] = []
let resultOf: (r: Rec, nthQuery: number) => { result: unknown; message?: string } = () => ({ result: 2 })
let batchQueries = 0
/** 假后端当前的项目表（记录里的项目名称、编号从这里取） */
let catalog: Array<{ id: string; code: string; name: string }> = []
const seedRec = (batch: string, pid: string, extra: Partial<Rec> = {}): Rec => {
  const p = catalog.find((x) => x.id === pid)
  return { id: `${batch}-${pid}`, batch_id: batch, project_id: pid, project_name: p?.name ?? pid, project_code: p?.code ?? '', operate_time: '2026-12-08 01:09:00', operator_id: 'dealer-1', operator_name: '测试', ...extra }
}
const recordRoutes: Record<string, Handler> = {
  '/ctrl/unified-ctrls-send': (c) => {
    const ids = (c.body as { project_ids: string[] }).project_ids
    const batch = `B${new Set(db.map((r) => r.batch_id)).size + 1}`
    db.unshift(...ids.map((pid) => seedRec(batch, pid)))
    return json({ batch_id: batch, total: ids.length })
  },
  '/ctrl/unified-ctrls-records': (c) => {
    const f = c.body as { page_options?: { page: number; limit: number }; batch_id?: string; operator_id?: string }
    if (f.batch_id) batchQueries++
    const all = db.filter((r) => (!f.batch_id || r.batch_id === f.batch_id) && (!f.operator_id || r.operator_id === f.operator_id))
    const { page = 1, limit = 20 } = f.page_options ?? {}
    return json({ records: all.slice((page - 1) * limit, page * limit).map((r) => ({ ...r, ...(r.result === undefined ? resultOf(r, batchQueries) : {}) })), total: String(all.length) })
  },
}
function backend(routes: Record<string, Handler> = {}) {
  return fakeBackend({
    '/auth/login': () => json({ access_token: J('dealer-1'), refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'dealer-1', name: '测试', type: 1 }, permission_paths: [] }),
    '/ctrl/projects': () => json({ project_entities: PROJECTS }),
    '/integrated-projects': () => json({ entities: GROUPS }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '科希家研发苏州main' }] }),
    ...recordRoutes,
    ...routes,
  })
}
let navigate: NavigateFunction
function Nav() { navigate = useNavigate(); return null }
async function mount(signin = true) {
  if (signin) await signIn('d', 'pw', true)
  const client = createQueryClient()
  const routes = createElement(Routes, null,
    createElement(Route, { path: '/control', element: createElement(Control) }),
    createElement(Route, { path: '/other', element: createElement('div', null, '别的页面') }))
  const r = render(createElement(QueryClientProvider, { client }, createElement(AppProvider, null,
    createElement(MemoryRouter, { initialEntries: ['/control'] }, createElement(Nav), routes))))
  await screen.findAllByText('测试项目0829')
  return r
}
const tick = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)))
/** 假时钟（跟着真实时间走，waitFor、假后端照常用），需要时快进：执行记录 1 秒后查第一次、之后每 2.5 秒 */
const fakeClock = () => vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const card = () => screen.getByRole('region', { name: '最近一次执行结果' })
/** 结果表：每行 [项目, 状态格全文, 操作时间] */
const resultRows = () => within(card()).queryAllByRole('row').slice(1).map((tr) => within(tr).getAllByRole('cell').map((c) => c.textContent))
const sendBtn = () => screen.getAllByRole('button', { name: /确认下发|下发中/ }).find((b) => b.classList.contains('btn-send'))!
/** 页面上不能出现的词（12/8 需求：不再自己核对，不出现「无法验证 / 无法核对 / 结果未知」一类提示） */
const BANNED = /核对|验证|结果未知|无法确认|回读|已生效|未变化/
const slider = () => screen.getByRole('slider', { name: '房间温度设定' })
const shown = () => screen.getByTestId('temp-box').querySelector('.tv b')!.textContent
const keep = () => screen.getByRole('checkbox', { name: '保持不变' })
const press = async (key: string, extra: Record<string, unknown> = {}) => { await act(async () => { fireEvent.keyDown(slider(), { key, ...extra }) }) }
const click = async (el: Element) => { await act(async () => { fireEvent.click(el) }) }
async function pickGroup(name: string) {
  const sel = screen.getByRole('combobox', { name: '集成项目' })
  await act(async () => { fireEvent.keyDown(sel, { key: 'Enter' }) })
  await click(within(await screen.findByRole('listbox')).getByRole('option', { name }))
}
/** 温度区所有控件都被 disabled 属性禁用，键盘的每种按键都改不了值 */
async function expectTempLocked() {
  expect(screen.getByTestId('temp-box').hasAttribute('disabled')).toBe(true)
  expect(slider().hasAttribute('data-disabled')).toBe(true)
  expect(slider().hasAttribute('tabindex')).toBe(false) // 不能 Tab 进去
  expect(screen.getByRole('button', { name: '降低温度' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: '升高温度' }).hasAttribute('disabled')).toBe(true)
  const before = slider().getAttribute('aria-valuenow')
  for (const k of ['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'End', 'Home', 'PageUp', 'PageDown']) await press(k)
  await press('ArrowRight', { shiftKey: true })
  expect(slider().getAttribute('aria-valuenow')).toBe(before)
  expect(shown()).toBe('26.0°C')
  // 点 ± 也没用（禁用的按钮不派发点击）
  await click(screen.getByRole('button', { name: '升高温度' }))
  expect(shown()).toBe('26.0°C')
}

beforeEach(() => {
  db = []; resultOf = () => ({ result: 2 }); batchQueries = 0; catalog = PROJECTS
  __resetWriteLockForTests()
  setConfig({ apiBase: '/api', dataSource: 'real', apiEnv: 'test', features: { roomSwitchReported: true } })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
// Sonner 的 toast 队列是模块级的：上一条用例没消失的 toast 会在下一条挂载 Toaster 时又显示出来
afterEach(() => { cleanup(); sonner.dismiss(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setConfig(null) })

describe('温度区', () => {
  it('默认「保持不变」：温度区真正禁用，键盘和 ± 都改不了', async () => {
    backend()
    await mount()
    expect(keep().getAttribute('aria-checked')).toBe('true')
    await expectTempLocked()
  })

  it('取消「保持不变」后可调：范围 16–30、步长 0.5（键盘与 ± 都按步长、到边界停住）', async () => {
    backend()
    await mount()
    await click(keep())
    expect(slider().getAttribute('aria-valuemin')).toBe('16')
    expect(slider().getAttribute('aria-valuemax')).toBe('30')
    await press('ArrowRight'); expect(shown()).toBe('26.5°C')
    await press('End'); expect(shown()).toBe('30.0°C')
    await press('ArrowRight'); expect(shown()).toBe('30.0°C')
    expect(screen.getByRole('button', { name: '升高温度' }).hasAttribute('disabled')).toBe(true)
    await press('Home'); expect(shown()).toBe('16.0°C')
    await press('ArrowLeft'); expect(shown()).toBe('16.0°C')
    await click(screen.getByRole('button', { name: '升高温度' })); expect(shown()).toBe('16.5°C')
    // 再勾回「保持不变」又禁用
    await click(keep())
    expect(screen.getByTestId('temp-box').hasAttribute('disabled')).toBe(true)
    await press('ArrowRight'); expect(shown()).toBe('16.5°C')
  })

  it('选「全部关闭」房间时温度照常可设，提示「房间开启后生效」（后端 11/25 答复第 16 条）', async () => {
    backend()
    await mount()
    await click(keep())
    await click(screen.getByRole('button', { name: '全部关闭' }))
    expect(screen.getByText('房间将被关闭，设定的温度房间开启后生效')).toBeTruthy()
    expect(keep().hasAttribute('disabled')).toBe(false)
    expect(screen.getByTestId('temp-box').hasAttribute('disabled')).toBe(false)
  })

  it('app_code 8（空气单机）按 1 处理（后端 12/8）：温度设定可用，没有「不支持温度设定」提示', async () => {
    backend()
    await mount()
    await click(keep())
    await pickGroup('空气单机')
    expect(screen.queryByText(/该应用类型不支持温度设定/)).toBeNull()
    expect(keep().hasAttribute('disabled')).toBe(false)
    expect(screen.getByTestId('temp-box').hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('button', { name: '全部开启' }).hasAttribute('disabled')).toBe(false)
  })

  it.each([['独立空气系统', '12']])('app_code（%s，%s）：温度设定禁用，键盘也改不了；房间开关仍可用', async (group) => {
    backend()
    await mount()
    await click(keep()) // 先在通用版里打开，再切组：组的 app_code 决定
    await pickGroup(group)
    expect(screen.getByText(/该应用类型不支持温度设定/)).toBeTruthy()
    expect(keep().hasAttribute('disabled')).toBe(true)
    await expectTempLocked()
    expect(screen.getByRole('button', { name: '全部开启' }).hasAttribute('disabled')).toBe(false)
  })
})

describe('S13 走查', () => {
  it('运行模式按钮去掉末尾「模式」、不换行；没有写死的「推荐夏季 26°C」；项目列表不显示项目 ID 和版本号', async () => {
    backend()
    await mount()
    const modes = [...within(screen.getByRole('group', { name: '运行模式' })).getAllByRole('button')].map((b) => b.textContent)
    expect(modes.every((m) => m!.length <= 4)).toBe(true)
    expect(document.body.textContent).not.toMatch(/推荐夏季|冷热过度/)
    const list = screen.getByText('测试项目0829').closest('.pick')!.textContent!
    expect(list).not.toMatch(/240829001|4\.3\.9/)
  })
})

describe('运行模式只有 5 种（后端 11/26 08:34）', () => {
  const RETIRED = ['免费制冷', '制热除湿', '供热', '供热加湿', '加湿', '供冷', '供冷加湿', '供冷除湿', '冷热过渡']
  it('按钮依次是 夏季、冬季、除湿、通风、自动，加「不变」；其余 9 种不再显示', async () => {
    backend()
    await mount()
    await click(screen.getByText('测试项目0829'))
    const modes = [...within(screen.getByRole('group', { name: '运行模式' })).getAllByRole('button')].map((b) => b.textContent)
    expect(modes).toEqual(['夏季', '冬季', '除湿', '通风', '自动', '不变'])
    for (const m of RETIRED) expect(document.body.textContent).not.toContain(m)
  })

  it.each([['夏季', 2], ['冬季', 3], ['除湿', 5], ['通风', 4], ['自动', 100]] as const)('勾选项目 → 点「%s」→ 指令预览、确认框、请求体（system_mode=%i）一致，结果照执行记录显示', async (label, value) => {
    fakeClock()
    const be = backend()
    await mount()
    await click(screen.getByText('测试项目0829'))
    await click(within(screen.getByRole('group', { name: '运行模式' })).getByRole('button', { name: label }))
    const pv = [...document.querySelectorAll('.pv-row')].find((r) => r.textContent!.startsWith('运行模式'))!
    expect(pv.textContent).toBe('运行模式' + label)
    await click(screen.getByRole('button', { name: '确认下发' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg.textContent).toContain('运行模式' + label)
    await click(within(dlg).getByRole('button', { name: '确认下发' }))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    const body = be.callsTo('/ctrl/unified-ctrls-send')[0].body as { body: string }
    expect(decodeReply(pb.UnifiedCtrlSetQuerySchema, body.body)).toEqual({ systemSwitch: -1, systemMode: value, roomSwitch: -1, roomTemp: -1, ...KEEP_FRESH })
    await advance(RECORD_FIRST_MS + 50)
    await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00']]))
    for (const m of RETIRED) expect(document.body.textContent).not.toContain(m)
    expect(document.body.textContent).not.toMatch(BANNED)
  })
})

describe('温度黑名单：只禁 12 和缺失，其他类型按 1 处理（负责人 11/26 08:47）', () => {
  const as = (app_code: string | undefined, extra: Record<string, Handler> = {}) => backend({
    ...extra,
    '/ctrl/projects': () => json({ project_entities: PROJECTS.map((p) => (p.id === 'p1' ? { ...p, app_code } : p)) }),
    ...extra,
  })
  const pickAndRaise = async () => {
    await mount()
    await click(screen.getByText('测试项目0829'))
    expect(keep().hasAttribute('disabled')).toBe(false)
    expect(screen.queryByText(/该应用类型不支持温度设定|应用类型未知/)).toBeNull()
    await click(keep())
    await click(screen.getByRole('button', { name: '升高温度' }))
    expect(shown()).toBe('26.5°C')
    await click(screen.getByRole('button', { name: '确认下发' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg.textContent).toContain('房间温度26.5°C')
    return dlg
  }
  it.each(['4', '7', '9', '11', '1000', '6'])('app_code %s：勾选项目后温度可设，照常下发温度', async (code) => {
    const be = as(code)
    const dlg = await pickAndRaise()
    await click(within(dlg).getByRole('button', { name: '确认下发' }))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    const body = be.callsTo('/ctrl/unified-ctrls-send')[0].body as { body: string }
    expect(decodeReply(pb.UnifiedCtrlSetQuerySchema, body.body)).toEqual({ systemSwitch: -1, systemMode: 0, roomSwitch: -1, roomTemp: 26.5, ...KEEP_FRESH })
  })
  it.each([[undefined], [''], ['abc'], ['0']])('app_code 缺失或无法解析（%s）：温度仍禁用，提示「应用类型未知」', async (code) => {
    as(code)
    await mount()
    await click(screen.getByText('测试项目0829'))
    expect(screen.getByText(/应用类型未知，温度设定不可用/)).toBeTruthy()
    await expectTempLocked()
  })
})

describe('app_code 12 禁用温度；8 按 1 处理（后端 12/8，推翻 11/26「8 按 12」）', () => {
  it('组「空气单机」：勾选项目「空气单机测试」后温度可设，没有「不支持温度设定」提示', async () => {
    backend({ '/ctrl/room-temperature-data-get': () => json({ body: '' }) })
    await mount()
    await pickGroup('空气单机')
    await click(screen.getByText('空气单机测试'))
    expect(screen.getByText('空气单机测试').closest('.pick')!.className).toContain('on')
    expect(screen.queryByText(/该应用类型不支持温度设定/)).toBeNull()
    expect(keep().hasAttribute('disabled')).toBe(false)
  })

  it.each([['独立空气系统', '独立空气系统测试']])('组「%s」：勾选项目「%s」后温度禁用、提示「该应用类型不支持温度设定」；房间开关、运行模式仍可用', async (group, name) => {
    backend({ '/ctrl/room-temperature-data-get': () => json({ body: '' }) })
    await mount()
    await pickGroup(group)
    await click(screen.getByText(name))
    expect(screen.getByText(name).closest('.pick')!.className).toContain('on')
    expect(screen.getByText(/该应用类型不支持温度设定/)).toBeTruthy()
    expect(keep().hasAttribute('disabled')).toBe(true)
    await expectTempLocked()
    expect(screen.getByRole('button', { name: '全部开启' }).hasAttribute('disabled')).toBe(false)
    expect(within(screen.getByRole('group', { name: '运行模式' })).getByRole('button', { name: '自动' }).hasAttribute('disabled')).toBe(false)
  })
})

describe('S13 同名序号（第 2 轮评审）', () => {
  // 同一集成项目里两个同名项目（q1、q2），另有一个原始名称本身带「 (2)」的项目；另有一个同名的集成项目
  const DUP_PROJECTS = [
    ...PROJECTS,
    { id: 'q1', code: '111', name: '同名项目', app_code: '1', online: true },
    { id: 'q2', code: '222', name: '同名项目', app_code: '1', online: true },
    { id: 'q3', code: '333', name: '改名 (2)', app_code: '1', online: true },
  ]
  const DUP_GROUPS = [
    { ...GROUPS[0], project_ids: ['p1', 'p3', 'q1', 'q2', 'q3'] },
    ...GROUPS.slice(1),
    { id: 'g4', code: '5', name: '五恒集成项目', distributor_id: 'D1', project_ids: ['p2'] },
  ]
  const dupBackend = (routes: Record<string, Handler> = {}) => { catalog = DUP_PROJECTS; return dupRoutes(routes) }
  const dupRoutes = (routes: Record<string, Handler> = {}) => backend({
    '/ctrl/projects': () => json({ project_entities: DUP_PROJECTS }),
    '/integrated-projects': () => json({ entities: DUP_GROUPS }),
    ...routes,
  })
  const resultNames = () => within(screen.getByRole('region', { name: '最近一次执行结果' })).getAllByRole('row').slice(1)
    .map((tr) => within(tr).getAllByRole('cell')[0].textContent)

  it('集成项目下拉：同名集成项目第 2 个写「五恒集成项目 (2)」', async () => {
    dupBackend()
    await mount()
    const sel = screen.getByRole('combobox', { name: '集成项目' })
    await act(async () => { fireEvent.keyDown(sel, { key: 'Enter' }) })
    const opts = within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent)
    expect(opts).toEqual(['五恒集成项目', '独立空气系统', '空气单机', '五恒集成项目 (2)'])
  })

  it('只勾同名项目里的第 2 个：项目列表、确认框、结果表都写「同名项目 (2)」', async () => {
    fakeClock()
    setConfig({ apiBase: '/api', dataSource: 'real', apiEnv: 'test', writeProjectCodes: ['240829001', '260911001', '222'] })
    const be = dupBackend()
    await mount()
    expect(screen.getAllByText(/^同名项目/).map((e) => e.textContent)).toEqual(['同名项目', '同名项目 (2)'])
    await click(screen.getByText('同名项目 (2)'))
    await click(screen.getByRole('button', { name: '全部开启' }))
    await click(screen.getByRole('button', { name: '确认下发' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg.textContent).toContain('同名项目 (2)')
    expect(dlg.textContent).not.toContain('222')
    await click(within(dlg).getByRole('button', { name: '确认下发' }))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    expect((be.callsTo('/ctrl/unified-ctrls-send')[0].body as { project_ids: string[] }).project_ids).toEqual(['q2'])
    await advance(RECORD_FIRST_MS + 50)
    await waitFor(() => expect(resultNames()).toEqual(['同名项目 (2)']))
  })

  it('不在下发名单里的项目：写防护整批拦下（未下发），结果表不变', async () => {
    const be = dupBackend()
    await mount()
    await click(screen.getByText('同名项目 (2)'))
    await click(screen.getByRole('button', { name: '全部开启' }))
    await click(screen.getByRole('button', { name: '确认下发' }))
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '确认下发' }))
    expect(await screen.findByText(/未下发：项目不在下发名单内：222/)).toBeTruthy()
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(0)
    expect(within(card()).getByText('暂无执行记录')).toBeTruthy()
    expect(lockOf('project:q2')).toBeNull()
  })

  it('结果表：记录名和项目当前原始名称一致才用序号名；改过名的照记录显示（原始名称本身带「 (2)」也不误认）', async () => {
    dupBackend()
    db = [seedRec('B9', 'q2'), seedRec('B9', 'q1', { project_name: '旧名字' }), seedRec('B9', 'q3', { project_name: '改名' })]
    await mount()
    await screen.findByText('旧名字')
    expect(resultNames()).toEqual(['同名项目 (2)', '旧名字', '改名'])
  })

  it('结果表：记录里的同名项目在当前集成项目里找不到（切换过集成项目）→ 在结果内部按名称加序号', async () => {
    dupBackend()
    db = [seedRec('B9', 'x901', { project_name: '别处同名' }), seedRec('B9', 'x902', { project_name: '别处同名' }), seedRec('B9', 'q2')]
    await mount()
    await screen.findByText('别处同名 (2)')
    expect(resultNames()).toEqual(['别处同名', '别处同名 (2)', '同名项目 (2)'])
  })

  it('结果表：一行按当前列表取名、另一行照记录显示且同名 → 照记录的那行接着编号，不和列表里的显示名撞（第 3 轮评审）', async () => {
    dupBackend()
    db = [seedRec('B9', 'x901', { project_name: '同名项目' }), seedRec('B9', 'q2')]
    await mount()
    await screen.findByText('同名项目 (3)')
    expect(resultNames()).toEqual(['同名项目 (3)', '同名项目 (2)'])
  })

  it('记录里没有项目名称：用项目列表里的名称；列表里也没有 → 「未知项目」；界面不显示项目 id 和编号', async () => {
    dupBackend()
    db = [seedRec('B9', 'q3', { project_name: '' }), seedRec('B9', 'gone', { project_name: '', project_code: '999888' })]
    await mount()
    await screen.findByText('未知项目')
    expect(resultNames()).toEqual(['改名 (2)', '未知项目'])
    expect(card().textContent).not.toMatch(/999888|gone|q3/)
  })
})

describe('离线', () => {
  it('离线项目不能选，也不在「全选在线项目」里', async () => {
    backend()
    await mount()
    const off = screen.getByRole('checkbox', { name: '科希家办公室' })
    expect(off.hasAttribute('disabled')).toBe(true)
    await click(screen.getByText('科希家办公室'))
    expect(off.getAttribute('aria-checked')).toBe('false')
    await click(screen.getByRole('checkbox', { name: '全选在线项目' }))
    expect(screen.getByRole('checkbox', { name: '测试项目0829' }).getAttribute('aria-checked')).toBe('true')
    expect(off.getAttribute('aria-checked')).toBe('false')
  })
})

describe('下发：一次请求带全部已选项目，结果照执行记录显示', () => {
  /** p1、p2 都在线、都是 app_code 1、同一个集成项目（两个测试项目共用一块屏） */
  const TWO = PROJECTS.map((p) => (p.id === 'p2' ? { ...p, app_code: '1', control_screen_id: 'SCR-1' } : p.id === 'p1' ? { ...p, control_screen_id: 'SCR-1' } : p))
  const twoBackend = (routes: Record<string, Handler> = {}) => {
    catalog = TWO
    return backend({ '/ctrl/projects': () => json({ project_entities: TWO }), '/integrated-projects': () => json({ entities: [{ ...GROUPS[0], project_ids: ['p1', 'p2', 'p3'] }] }), ...routes })
  }
  async function prepare(names = ['测试项目0829']) {
    await mount()
    for (const n of names) await click(screen.getByText(n))
    await click(screen.getByRole('button', { name: '全部开启' }))
    await click(keep())
    await click(screen.getByRole('button', { name: '升高温度' }))
    await click(sendBtn())
    return screen.findByRole('alertdialog')
  }
  const okIn = (dlg: HTMLElement) => within(dlg).getByRole('button', { name: '确认下发' })

  it('两个项目：只发一次 unified-ctrls-send，带两个项目；不读 200、不查 205、不调 203；结果是这一批的记录', async () => {
    fakeClock()
    const be = twoBackend()
    const dlg = await prepare(['测试项目0829', '独立空气系统测试'])
    expect(dlg.textContent).toContain('将向以下 2 个项目下发')
    expect(dlg.textContent).toContain('测试项目0829、独立空气系统测试')
    expect(dlg.textContent).not.toMatch(/240829001|260911001/) // S13：界面不显示项目编号
    expect(dlg.textContent).toContain('房间开关开启')
    expect(dlg.textContent).toContain('房间温度26.5°C')
    expect(dlg.textContent).toContain('设置温度不会开启房间，房间开启后按此温度运行')
    expect(dlg.textContent).toContain('失败不会自动重试')
    expect(dlg.textContent).not.toMatch(BANNED)
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(0) // 确认前不发
    await click(okIn(dlg))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    const body = be.callsTo('/ctrl/unified-ctrls-send')[0].body as { project_ids: string[]; body: string }
    expect(body.project_ids).toEqual(['p1', 'p2'])
    expect(Object.keys(body).sort()).toEqual(['body', 'project_ids']) // 不传 user_id（操作人由后端取登录用户）
    expect(decodeReply(pb.UnifiedCtrlSetQuerySchema, body.body)).toEqual({ systemSwitch: -1, systemMode: 0, roomSwitch: 1, roomTemp: 26.5, ...KEEP_FRESH })
    // 同一块屏在这一批里出现两次：不自己锁自己；等结果期间锁着
    expect(lockOf('screen:SCR-1')).toMatchObject({ phase: 'sent', mine: true })
    expect(sendBtn().hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('status').textContent).toContain(TEXT.waiting)
    await advance(RECORD_FIRST_MS + 50)
    await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00'], ['独立空气系统测试', '成功', '2026-12-08 09:09:00']]))
    expect(await screen.findByText('成功（2 个项目）')).toBeTruthy()
    // 按这次的批次号查
    expect(be.callsTo('/ctrl/unified-ctrls-records').map((c) => (c.body as { batch_id?: string }).batch_id)).toContain('B1')
    for (const path of ['/ctrl/room-temperature-data-get', '/ctrl/device-summary-get', '/ctrl/unified-ctrl-set']) expect(be.calls.filter((c) => c.url.endsWith(path)), path).toHaveLength(0)
    // 这一批结束：锁放开，可以再发
    await waitFor(() => expect(lockOf('screen:SCR-1')).toBeNull())
    expect(sendBtn().hasAttribute('disabled')).toBe(false)
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
    // 卡片里只有标题和三列表格
    expect(within(card()).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['项目', '状态', '操作时间'])
    expect(card().textContent).toBe('最近一次执行结果' + within(card()).getByRole('table').textContent)
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  it('确认框点取消：不发，不占锁', async () => {
    const be = backend()
    const dlg = await prepare()
    await click(within(dlg).getByRole('button', { name: '取消' }))
    await tick(50)
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(0)
    expect(lockOf('project:p1')).toBeNull()
    expect(sendBtn().hasAttribute('disabled')).toBe(false)
  })

  it('等待中 → 成功：每 2.5 秒查一次，查到没有「等待中」就停；期间按钮置灰', async () => {
    fakeClock()
    resultOf = (_r, n) => ({ result: n < 3 ? 1 : 2 })
    const be = backend()
    await click(okIn(await prepare()))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    await advance(RECORD_FIRST_MS + 50)
    await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '等待中', '2026-12-08 09:09:00']]))
    expect(sendBtn().hasAttribute('disabled')).toBe(true)
    await advance(RECORD_EVERY_MS + 50)
    await advance(RECORD_EVERY_MS + 50)
    await waitFor(() => expect(resultRows()[0][1]).toBe('成功'))
    await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
    const n = batchQueries
    await advance(RECORD_EVERY_MS * 3)
    // 进页面查最近一批、结束后再查一次都不算在这一批的轮询里：轮询停了以后不再按 2.5 秒查
    expect(batchQueries - n).toBeLessThanOrEqual(1)
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
  })

  it.each([
    ['失败', 3, '控制屏未连接', '失败 1 个。未自动重试'],
    ['超时', 4, '控制屏 30 秒内未回调', '超时 1 个。未自动重试'],
  ])('记录是「%s」：状态下面显示记录里的原因，不重试', async (label, result, message, toast) => {
    fakeClock()
    resultOf = () => ({ result, message })
    const be = backend()
    await click(okIn(await prepare()))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    await advance(RECORD_FIRST_MS + 50)
    await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', label + message, '2026-12-08 09:09:00']]))
    expect(await screen.findByText(toast)).toBeTruthy()
    await advance(RECORD_WINDOW_MS)
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  it('一直等待中：35 秒到了停止轮询，状态照记录还是「等待中」，按钮恢复', async () => {
    fakeClock()
    resultOf = () => ({ result: 1 })
    const be = backend()
    await click(okIn(await prepare()))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    await advance(RECORD_FIRST_MS + 50)
    await waitFor(() => expect(resultRows()[0][1]).toBe('等待中'))
    for (let t = 0; t < RECORD_WINDOW_MS; t += RECORD_EVERY_MS) await advance(RECORD_EVERY_MS)
    await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
    expect(resultRows()[0][1]).toBe('等待中')
    expect(await screen.findByText('等待中 1 个。未自动重试')).toBeTruthy()
    expect(lockOf('project:p1')).toBeNull()
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  it('认不出的状态：照原值显示，不加自己的说法', async () => {
    backend()
    db = [seedRec('B9', 'p1', { result: 7 }), seedRec('B9', 'p2', { result: 'RESULT_X' })]
    await mount()
    await waitFor(() => expect(resultRows().map((r) => r[1])).toEqual(['7', 'RESULT_X']))
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  it.each([
    ['断网', () => { throw new TypeError('Failed to fetch') }],
    ['500', () => json({ code: 13, message: 'internal' }, 500)],
    ['503', () => json({ code: 14, message: 'unavailable' }, 503)],
    ['200 但没有批次号', () => json({})],
  ])('发送请求%s → 没有应答：提示「下发请求没有得到应答，请看下面的执行记录」，不重发，刷新记录；35 秒内不能再发', async (_n, handler) => {
    fakeClock()
    const be = backend({ '/ctrl/unified-ctrls-send': handler })
    await click(okIn(await prepare()))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
    expect(sendBtn().hasAttribute('disabled')).toBe(true)
    expect(lockOf('project:p1')).not.toBeNull()
    // 这期间后端其实收到了：记录出现在下面的表里
    db = [seedRec('B7', 'p1')]
    await advance(RECORD_WINDOW_MS)
    await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
    await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00']]))
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
    expect(lockOf('project:p1')).toBeNull()
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  describe('已有上一批记录时再下发：表里不能把上一批显示成这一次的（第 1 轮评审）', () => {
    /** 本账号更早的一批：另一个项目、失败 */
    const OLD = () => seedRec('B0', 'p3', { project_name: '上一批项目', operate_time: '2026-12-01 01:00:00', result: 3, message: '上一批的失败原因' })
    /** 下发前表里是上一批（确认框开着时页面其余部分对无障碍树隐藏，直接看 DOM） */
    const oldShown = () => waitFor(() => expect(document.querySelector('[aria-label="最近一次执行结果"]')!.textContent).toContain('上一批项目失败上一批的失败原因2026-12-01 09:00:00'))

    it('发送没有应答、后端其实没收到：表里不显示上一批，写「暂无这次下发的执行记录」；窗口结束后也一样', async () => {
      fakeClock()
      const be = backend({ '/ctrl/unified-ctrls-send': () => json({ code: 13, message: 'internal' }, 500) })
      db = [OLD()]
      const dlg = await prepare()
      await oldShown()
      await click(okIn(dlg))
      await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
      expect(resultRows()).toEqual([])
      expect(within(card()).getByText('暂无这次下发的执行记录')).toBeTruthy()
      await advance(RECORD_WINDOW_MS)
      await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
      expect(resultRows()).toEqual([])
      expect(card().textContent).not.toContain('上一批')
      expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
      expect(document.body.textContent).not.toMatch(BANNED)
    })

    it('发送没有应答、后端其实收到了：新批次出现后才显示，显示的是新批次', async () => {
      fakeClock()
      backend({ '/ctrl/unified-ctrls-send': () => json({ code: 14, message: 'unavailable' }, 503) })
      db = [OLD()]
      const dlg = await prepare()
      await oldShown()
      await click(okIn(dlg))
      await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
      expect(resultRows()).toEqual([])
      db = [seedRec('B7', 'p1'), OLD()]
      await advance(RECORD_EVERY_MS + 100)
      await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00']]))
    })

    it('进页面后同账号在别处发了一批、本页再下发没有应答且后端没收到：不把别处那一批显示成这一次的（第 2 轮评审）', async () => {
      fakeClock()
      const be = backend({ '/ctrl/unified-ctrls-send': () => json({ code: 13, message: 'internal' }, 500) })
      db = [OLD()]
      const dlg = await prepare()
      await oldShown()
      // 别处发的一批：连项目都和这次一样（只靠项目分辨不出来），靠确认后现查的那一次分辨
      db = [seedRec('B1', 'p1', { project_name: '别处发的一批', result: 2 }), OLD()]
      await click(okIn(dlg))
      await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
      await advance(RECORD_EVERY_MS + 100)
      await advance(RECORD_EVERY_MS + 100)
      expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
      expect(card().textContent).not.toContain('别处发的一批')
      expect(within(card()).getByText('暂无这次下发的执行记录')).toBeTruthy()
    })

    it('没有应答的等待期间同账号在别处给别的项目发了一批：项目对不上，不显示', async () => {
      fakeClock()
      backend({ '/ctrl/unified-ctrls-send': () => json({ code: 13, message: 'internal' }, 500) })
      db = [OLD()]
      const dlg = await prepare()
      await oldShown()
      await click(okIn(dlg))
      await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
      db = [seedRec('B2', 'p3', { project_name: '别处给别的项目发的' }), OLD()]
      await advance(RECORD_EVERY_MS + 100)
      await advance(RECORD_EVERY_MS + 100)
      expect(card().textContent).not.toContain('别处给别的项目发的')
      expect(within(card()).getByText('暂无这次下发的执行记录')).toBeTruthy()
    })

    it('连续两次没有应答，第一次的记录在第二次发出前才出现：第二次不把它当成自己的', async () => {
      fakeClock()
      const be = backend({ '/ctrl/unified-ctrls-send': () => json({ code: 14, message: 'unavailable' }, 503) })
      await click(okIn(await prepare()))
      await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
      await advance(RECORD_WINDOW_MS)
      await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
      // 第一次的记录这时才出现
      db = [seedRec('B5', 'p1', { project_name: '第一次的记录' })]
      await click(sendBtn())
      await click(okIn(await screen.findByRole('alertdialog')))
      await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(2))
      await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
      await advance(RECORD_EVERY_MS + 100)
      expect(card().textContent).not.toContain('第一次的记录')
    })

    it('确认后现查最近一批失败（不知道之前有哪些）、发送又没有应答：之后出现什么批次都不显示', async () => {
      fakeClock()
      let fail = false
      backend({
        '/ctrl/unified-ctrls-send': () => json({ code: 13, message: 'internal' }, 500),
        '/ctrl/unified-ctrls-records': (c, n) => (fail ? json({ code: 13, message: 'internal' }, 500) : recordRoutes['/ctrl/unified-ctrls-records'](c, n)),
      })
      db = [OLD()]
      const dlg = await prepare()
      await oldShown()
      fail = true
      await click(okIn(dlg))
      await waitFor(() => expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.noReply))
      fail = false
      db = [seedRec('B8', 'p1', { project_name: '说不清是哪次的' }), OLD()]
      await advance(RECORD_EVERY_MS + 100)
      await advance(RECORD_EVERY_MS + 100)
      expect(card().textContent).not.toContain('说不清是哪次的')
      expect(card().textContent).not.toContain('上一批')
    })

    it('上一次已受理并有结果，这一次被后端拒绝：表里是当前账号最近的一批，不写「暂无这次下发的执行记录」', async () => {
      let reject = false
      const be = backend({ '/ctrl/unified-ctrls-send': (c, n) => (reject ? json({ code: 7, message: 'no permission' }, 403) : recordRoutes['/ctrl/unified-ctrls-send'](c, n)) })
      await click(okIn(await prepare()))
      await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00']]), { timeout: 4000 })
      await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
      reject = true
      // 这期间同账号在别处又发了一批：被拒之后表里应是它（最近一批），不是本页控制器里留着的上一批
      db.unshift(seedRec('B9', 'p1', { operate_time: '2026-12-08 02:00:00' }))
      await click(sendBtn())
      await click(okIn(await screen.findByRole('alertdialog')))
      expect(await screen.findByText(/^下发失败：/)).toBeTruthy()
      await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 10:00:00']]))
      expect(card().textContent).not.toContain('暂无这次下发的执行记录')
      expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(2)
    })

    it('已受理、还没查到这一批的记录：表里是「加载中…」，不是上一批；查到后显示这一批', async () => {
      fakeClock()
      backend()
      db = [OLD()]
      const dlg = await prepare()
      await oldShown()
      await click(okIn(dlg))
      await waitFor(() => expect(screen.getByRole('status').textContent).toContain(TEXT.waiting))
      expect(resultRows()).toEqual([])
      expect(within(card()).getByText('加载中…')).toBeTruthy()
      expect(card().textContent).not.toContain('上一批')
      await advance(RECORD_FIRST_MS + 100)
      await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00']]))
    })

    it('已受理、按批次查记录一直失败：35 秒后提示查询失败，表里仍不显示上一批', async () => {
      fakeClock()
      let old = true
      backend({
        '/ctrl/unified-ctrls-records': (c, n) => (old ? recordRoutes['/ctrl/unified-ctrls-records'](c, n) : json({ code: 13, message: 'internal' }, 500)),
      })
      db = [OLD()]
      const dlg = await prepare()
      await oldShown()
      old = false
      await click(okIn(dlg))
      await advance(RECORD_WINDOW_MS + 1000)
      await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
      expect(screen.getByTestId('unified-notice').textContent).toBe(TEXT.recordsFailed)
      expect(resultRows()).toEqual([])
      expect(card().textContent).not.toContain('上一批')
      expect(within(card()).getByText('暂无这次下发的执行记录')).toBeTruthy()
    })
  })

  it('后端明确拒绝（403）：提示「下发失败」，立刻可以再操作，不查这一批的记录', async () => {
    const be = backend({ '/ctrl/unified-ctrls-send': () => json({ code: 7, message: 'no permission' }, 403) })
    await click(okIn(await prepare()))
    expect(await screen.findByText(/^下发失败：/)).toBeTruthy()
    await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
    expect(screen.queryByTestId('unified-notice')).toBeNull()
    expect(lockOf('project:p1')).toBeNull()
  })

  it('确认后刷新项目列表发现项目离线了：整批不发', async () => {
    let n = 0
    const be = backend({ '/ctrl/projects': () => json({ project_entities: n++ ? PROJECTS.map((p) => (p.id === 'p1' ? { ...p, online: false } : p)) : PROJECTS }) })
    await click(okIn(await prepare()))
    expect(await screen.findByText(`未下发：测试项目0829：${TEXT.offline}`)).toBeTruthy()
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(0)
  })

  it('没选项目、没有改动：提示，不弹确认框', async () => {
    const be = backend()
    await mount()
    await click(sendBtn())
    expect(await screen.findByText('请至少选择一个项目')).toBeTruthy()
    await click(screen.getByText('测试项目0829'))
    await click(sendBtn())
    expect(await screen.findByText(TEXT.noChanges)).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(0)
  })

  it('发出后离开页面再回来：显示服务器上这个账号最近的一批（不靠本标签页的存储）', async () => {
    fakeClock()
    const be = backend()
    await click(okIn(await prepare()))
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1))
    await act(async () => { navigate('/other') })
    expect(screen.getByText('别的页面')).toBeTruthy()
    // 已发出的锁不因为离开页面提前放
    expect(lockOf('project:p1')).not.toBeNull()
    await act(async () => { navigate('/control') })
    await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00']]))
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('hjc-unified'))).toEqual([])
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(1)
    await advance(RECORD_WINDOW_MS)
    expect(lockOf('project:p1')).toBeNull()
  })
})

describe('进页面：当前账号最近一次执行结果', () => {
  it('没有记录：显示「暂无执行记录」', async () => {
    const be = backend()
    await mount()
    await waitFor(() => expect(be.callsTo('/ctrl/unified-ctrls-records').length).toBeGreaterThan(0))
    await tick(100)
    // 只按当前账号查最近一条；没有记录就不再查批次
    for (const c of be.callsTo('/ctrl/unified-ctrls-records')) expect(c.body).toEqual({ page_options: { page: 1, limit: 1 }, operator_id: 'dealer-1' })
    expect(within(card()).getByText('暂无执行记录')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/朝阳壹号院|PRJ-/)
  })

  it('先按操作人取最近一条，再取它那一整批；更早的批次不显示', async () => {
    backend()
    db = [seedRec('B5', 'p1', { result: 2 }), seedRec('B5', 'p2', { result: 3, message: '控制屏未连接' }), seedRec('B4', 'p1', { result: 4, operate_time: '2026-12-07 01:00:00' })]
    await mount()
    await waitFor(() => expect(resultRows()).toEqual([['测试项目0829', '成功', '2026-12-08 09:09:00'], ['独立空气系统测试', '失败控制屏未连接', '2026-12-08 09:09:00']]))
  })

  it('别的账号的记录不显示（按操作人查；接口万一没过滤也不显示）', async () => {
    backend({ '/ctrl/unified-ctrls-records': () => json({ records: [seedRec('B5', 'p1', { result: 2, operator_id: 'someone-else' })], total: '1' }) })
    await mount()
    await tick(200)
    expect(within(card()).getByText('暂无执行记录')).toBeTruthy()
  })

  it('旧版本存在本标签页里的结果（前端自己核对的结论）不再读取，进页面就清掉', async () => {
    sessionStorage.setItem('hjc-unified-last:real:dealer-1', JSON.stringify([{ name: '本账号存的', code: '240829001', status: 'unknown', at: '2026-11-24 10:00:00' }]))
    sessionStorage.setItem('hjc-unified-last:mock:d', '[]')
    sessionStorage.setItem('other-key', 'x')
    backend()
    await mount()
    await tick(100)
    expect(screen.queryByText('本账号存的')).toBeNull()
    expect(Object.keys(sessionStorage).filter((k) => k !== 'hjc-session')).toEqual(['other-key'])
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  it('记录加载失败：显示原因和「重试」，重试成功后显示记录', async () => {
    let fail = true
    backend({ '/ctrl/unified-ctrls-records': (c, n) => (fail ? json({ code: 13, message: 'internal' }, 500) : recordRoutes['/ctrl/unified-ctrls-records'](c, n)) })
    db = [seedRec('B5', 'p1', { result: 2 })]
    await mount()
    const alert = await within(card()).findByRole('alert')
    expect(alert.textContent).toContain('执行记录加载失败')
    fail = false
    await click(within(alert).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(resultRows()).toHaveLength(1))
  })

  it('查记录用的操作人：/me 的 user id，没有就用令牌的 sub；演示模式按演示账号名；都没有就不查', () => {
    const tok = (sub: string) => `x.${btoa(JSON.stringify({ sub, exp: 9e9 })).replace(/=+$/, '')}.y`
    setCurrentUserId('')
    writeTokens({ accessToken: tok('sub-1'), refreshToken: 'R1', expiresAt: Date.now() + 3600_000 })
    expect(recordOperator(false, 'd')).toBe('sub-1')
    setCurrentUserId('u-9')
    expect(recordOperator(false, 'd')).toBe('u-9')
    expect(recordOperator(true, 'cosyhome')).toBe('cosyhome')
    setCurrentUserId(''); clearTokens()
    expect(recordOperator(false, 'd')).toBe('')
  })

  it('换账号：只看到新账号自己的最近一批', async () => {
    backend()
    db = [seedRec('B5', 'p1', { result: 2 }), seedRec('B3', 'p2', { result: 4, operator_id: 'dealer-2' })]
    await mount()
    await waitFor(() => expect(resultRows()).toHaveLength(1))
    cleanup()
    await act(async () => { await signOut() })
    backend({
      '/auth/login': () => json({ access_token: J('dealer-2'), refresh_token: 'R2', expires_in: 7200 }),
      '/me': () => json({ user_entity: { id: 'dealer-2', name: '另一个', type: 1 }, permission_paths: [] }),
    })
    await mount()
    await waitFor(() => expect(resultRows()).toEqual([['独立空气系统测试', '超时', '2026-12-08 09:09:00']]))
  })
})

describe('写锁（页面）：只作互斥', () => {
  /** 别的页面（温控 201）在同一块屏上的下发还没结束 */
  const hold = () => { const g = acquire({ id: 'p1' }, '客厅'); if (!g.ok) throw new Error('busy'); claim(g.token); markSent(g.token, new Promise(() => {}), { msg: 201, deviceId: 1, target: { temperature: 24 } }); return g.token }
  const syncLock = (v: object | null) => act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_PREFIX + 'project:p1', newValue: v ? JSON.stringify(v) : null }))
  })

  it('同屏被占（同一账号）：提示「上一条下发还在处理中」，下发按钮置灰，不发', async () => {
    const be = backend()
    await mount()
    await click(screen.getByText('测试项目0829'))
    await act(async () => { hold() })
    expect(await screen.findByText(/上一条下发还在处理中（测试项目0829），请稍后再下发/)).toBeTruthy()
    expect(sendBtn().hasAttribute('disabled')).toBe(true)
    await click(sendBtn())
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(0)
  })

  it('被别的账号占着：只显示 OTHER_ACCOUNT_TEXT（不带项目名），按钮置灰', async () => {
    backend()
    await mount()
    await click(screen.getByText('测试项目0829'))
    await syncLock({ v: 1, op: 'x1', keys: ['project:p1'], projectId: 'p1', userId: 'someone-else', sentAt: Date.now() - 1000, msg: 201, deviceId: 1, target: { temperature: 24 } })
    const note = await screen.findByText(OTHER_ACCOUNT_TEXT)
    expect(note.textContent).not.toContain('测试项目0829')
    expect(sendBtn().hasAttribute('disabled')).toBe(true)
  })

  it('批量下发等结果期间：别的标签页（或刷新后的页面）看到这把锁，按钮置灰；对方结束后恢复（第 1 轮评审）', async () => {
    const be = backend()
    await mount()
    await click(screen.getByText('测试项目0829'))
    const key = MUTEX_PREFIX + 'project:p1'
    const m = { v: 1, op: 'tab-2', keys: ['project:p1'], projectId: 'p1', userId: 'dealer-1', sentAt: Date.now() - 1000, until: Date.now() + 30_000 }
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: JSON.stringify(m) })) })
    expect(await screen.findByText(/上一条下发还在处理中（测试项目0829），请稍后再下发/)).toBeTruthy()
    expect(sendBtn().hasAttribute('disabled')).toBe(true)
    await click(sendBtn())
    expect(be.callsTo('/ctrl/unified-ctrls-send')).toHaveLength(0)
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: null })) })
    await waitFor(() => expect(sendBtn().hasAttribute('disabled')).toBe(false))
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  it('别的账号留下的批量下发互斥锁：只说「有一条下发正在进行」，不带项目名，没有「结果未知」的说法（第 2 轮评审）', async () => {
    backend()
    await mount()
    await click(screen.getByText('测试项目0829'))
    const m = { v: 1, op: 'tab-2', keys: ['project:p1'], projectId: 'p1', userId: 'someone-else', sentAt: Date.now() - 1000, until: Date.now() + 30_000 }
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: MUTEX_PREFIX + 'project:p1', newValue: JSON.stringify(m) })) })
    const note = await screen.findByText(OTHER_BUSY_TEXT)
    expect(note.textContent).not.toContain('测试项目0829')
    expect(sendBtn().hasAttribute('disabled')).toBe(true)
    expect(document.body.textContent).not.toMatch(BANNED)
  })

  it('本页面下发后等结果期间：localStorage 里有这把互斥锁的记录，结束后删掉', async () => {
    fakeClock()
    backend()
    resultOf = (_r, n) => ({ result: n < 2 ? 1 : 2 })
    await mount()
    await click(screen.getByText('测试项目0829'))
    await click(screen.getByRole('button', { name: '全部开启' }))
    await click(sendBtn())
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '确认下发' }))
    await advance(RECORD_FIRST_MS + 100)
    await waitFor(() => expect(resultRows().map((r) => r[1])).toEqual(['等待中']))
    expect(Object.keys(localStorage).filter((k) => k.startsWith(MUTEX_PREFIX))).toEqual([MUTEX_PREFIX + 'project:p1'])
    await advance(RECORD_EVERY_MS + 100)
    await waitFor(() => expect(resultRows().map((r) => r[1])).toEqual(['成功']))
    await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith(MUTEX_PREFIX))).toEqual([]))
  })

  it('失败原因很长、带换行：完整显示，不截断', async () => {
    backend()
    const long = '控制屏返回错误'.repeat(20)
    db = [seedRec('B9', 'p1', { result: 3, message: `${long}\n第二行` })]
    await mount()
    await waitFor(() => expect(resultRows()).toHaveLength(1))
    expect(card().textContent).toContain(`${long}\n第二行`)
  })

  it('旧版本留下的 203 锁记录：不再同步进来，不挡下发', async () => {
    backend()
    await mount()
    await click(screen.getByText('测试项目0829'))
    await syncLock({ v: 1, op: 'x1', keys: ['project:p1'], projectId: 'p1', userId: 'dealer-1', sentAt: Date.now() - 1000, msg: 203, deviceId: null, target: { systemSwitch: -1, systemMode: 0, roomSwitch: 1, roomTemp: -1 } })
    await tick(50)
    expect(lockOf('project:p1')).toBeNull()
    expect(sendBtn().hasAttribute('disabled')).toBe(false)
  })
})

describe('演示数据模式的下发与执行记录', () => {
  it('只改内存里的演示记录：先「等待中」，约 2 秒后在线的「成功」、离线的「失败」；按批次、按操作人查', async () => {
    vi.useFakeTimers()
    __resetMockUnifiedForTests()
    const wait = async <T,>(p: Promise<T>) => { await vi.advanceTimersByTimeAsync(400); return p }
    const sent = await wait(mockUnifiedSend([{ id: 'PRJ-10241', code: 'PRJ-10241', name: 'A栋', online: true }, { id: 'PRJ-10244', code: 'PRJ-10244', name: 'D栋', online: false }], 'cosyhome'))
    expect(sent).toEqual({ batch_id: 'demo-batch-1', total: 2 })
    const first = await wait(mockUnifiedRecords({ batch_id: 'demo-batch-1' }))
    expect(first.records.map((r) => r.result)).toEqual([1, 1])
    await vi.advanceTimersByTimeAsync(2000)
    const later = await wait(mockUnifiedRecords({ page_options: { page: 1, limit: 100 }, batch_id: 'demo-batch-1' }))
    expect(later.records.map((r) => [r.project_name, r.result, r.message])).toEqual([['A栋', 2, undefined], ['D栋', 3, '控制屏未连接']])
    expect(later.total).toBe('2')
    expect((await wait(mockUnifiedRecords({ page_options: { page: 1, limit: 1 }, operator_id: 'cosyhome' }))).records).toHaveLength(1)
    expect((await wait(mockUnifiedRecords({ operator_id: 'someone-else' }))).records).toEqual([])
    expect(String(later.records[0].operate_time)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })
})
