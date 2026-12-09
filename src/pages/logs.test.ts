// @vitest-environment jsdom
// 操作日志页（H3）：真实接口形状 + 假后端，不连真实后端。数据是测试里现编的。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setConfig } from '../api/config'
import { isWritePath } from '../api/guard'
import { __resetHttpForTests } from '../api/http'
import { createQueryClient } from '../api/query'
import { __resetSessionForTests, signIn } from '../api/session'
import { clearTokens } from '../api/tokens'
import { fakeBackend, json, text, type Call } from '../api/__tests__/helpers'
import { AppProvider } from '../app/store'
import { OrgGate } from '../app/OrgGate'
import Layout from '../components/Layout'
import { __resetCurrentForTests } from '../data/org/current'
import { __resetSessionViewForTests } from '../data/session'
import { LOGS_FORBIDDEN_TEXT } from '../features/operateLogs/hooks'
import { LOGS_TEXT } from '../features/operateLogs/model'
import { OPERATE_LOGS_PATH, OPERATE_LOGS_ROUTE } from '../features/operateLogs/source'
import Logs from './Logs'

beforeAll(() => {
  window.scrollTo = () => {}
  Element.prototype.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub, n: 1 }))}.s`
const P1 = { id: 'p1', code: '240829001', name: '测试项目0829', app_code: '1', online: true }
/** 不在任何集成项目里的项目：日志里照样要能对出名称 */
const P2 = { id: 'p2', code: '260911001', name: '独立空气系统测试', app_code: '12' }
const T0 = 1796283335 // 北京时间 2026-12-03 15:35:35

const entity = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `log-${i}`, project_id: 'p1', log_type: 1000, operate_time: String(T0 - i * 60), user_id: 'u9', user_name: '操作员甲',
  content: [{ device_id: '1', device_name: '屏', content: `操作 ${i}`, result: 1 }], ...extra,
})
/** 一页日志：第 page 页、每页 limit 条，共 total 条 */
const pageOf = (total: number) => (c: Call, _n?: number) => {
  const { page, limit } = (c.body as { page_options: { page: number; limit: number } }).page_options
  const start = (page - 1) * limit
  const n = Math.max(0, Math.min(limit, total - start))
  return json({ ...(n ? { entities: Array.from({ length: n }, (_, k) => entity(start + k + 1)) } : {}), ...(total ? { total: String(total) } : {}) })
}

type Handlers = Parameters<typeof fakeBackend>[0]
function backend(logs: Handlers[string] | null, perms: string[] = [OPERATE_LOGS_ROUTE]) {
  return fakeBackend({
    '/auth/login': () => json({ access_token: jwt('u1'), refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'u1', name: '测试', mobile: '10000000001' }, permission_paths: perms }),
    '/ctrl/projects': () => json({ project_entities: [P1, P2] }),
    '/integrated-projects': () => json({ entities: [{ id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ['p1'] }] }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '测试经销商' }] }),
    '/apps': () => json({}),
    ...(logs ? { [OPERATE_LOGS_PATH]: logs } : {}),
  })
}
const tick = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
let qc: ReturnType<typeof createQueryClient>
async function open() {
  await signIn('u', 'pw', true)
  qc = createQueryClient()
  render(createElement(QueryClientProvider, { client: qc }, createElement(AppProvider, null,
    createElement(MemoryRouter, { initialEntries: ['/logs'] },
      createElement(Routes, null,
        createElement(Route, { element: createElement(OrgGate, null, createElement(Layout)) },
          createElement(Route, { path: '/logs', element: createElement(Logs) }),
          createElement(Route, { path: '/home', element: createElement('div', null, '首页') }),
        ))))))
  await screen.findByRole('heading', { level: 1, name: '操作日志' })
  await tick()
}
const main = () => document.querySelector('.main .page') as HTMLElement
const rows = () => [...document.querySelectorAll<HTMLElement>('.logs-table tbody tr')]
const cells = (tr: HTMLElement) => [...tr.querySelectorAll<HTMLElement>(':scope > td')]
const sub = () => document.querySelector('.page-head .sub')!.textContent
const box = () => document.querySelector('.main .empty-fav') as HTMLElement | null
const logCalls = (be: ReturnType<typeof fakeBackend>) => be.callsTo(OPERATE_LOGS_PATH)
const pageBtn = (name: string | RegExp) => within(document.querySelector('.pager') as HTMLElement).getByRole('button', { name })
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el) }); await tick() }

beforeEach(() => {
  setConfig({ apiBase: '/api', apiEnv: 'test', dataSource: 'real' })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setConfig(null) })

describe('请求', () => {
  it('POST /ctrl/operate-logs，没搜项目时请求体只有 page_options { page: 1, limit: 20 }，不带任何筛选参数；带令牌；不是设备写路径', async () => {
    const be = backend(pageOf(3))
    await open()
    expect(logCalls(be)).toHaveLength(1)
    expect(logCalls(be)[0].method).toBe('POST')
    expect(logCalls(be)[0].body).toEqual({ page_options: { page: 1, limit: 20 } })
    expect(logCalls(be)[0].headers.Authorization).toBe(`Bearer ${jwt('u1')}`)
    expect(isWritePath(OPERATE_LOGS_PATH)).toBe(false)
  })
})

describe('列表', () => {
  it('五项内容：操作时间（北京时间）、操作人、对应项目（名称 + 编号）、操作内容、返回结果；筛选只有项目下拉', async () => {
    backend(() => json({ total: '2', entities: [
      entity(0, { content: [
        { content: '系统开关：开', result: 1 },
        { content: '运行模式：制热', result: 2, fail_reason: '设备离线' },
        { content: '客厅温度：22', result: 2 },
        { content: '露点温度：12', device_name: '新风机', value: '12' },
      ] }),
      // 控制屏上操作：没有 user_name；项目不在集成项目里；项目 id 对不上的在下一条用例
      entity(1, { user_name: undefined, project_id: 'p2', content: [{ content: '打开新风机', result: 1 }] }),
    ] }))
    await open()
    expect([...document.querySelectorAll('.logs-table thead th')].map((th) => th.textContent)).toEqual(['操作时间', '操作人', '对应项目', '操作内容返回结果'])
    expect(rows()).toHaveLength(2)
    const [a, b] = rows().map(cells)
    expect(a[0].textContent).toBe('2026-12-03 15:35:35')
    expect(a[1].textContent).toBe('操作员甲')
    expect(a[2].querySelector('b')!.textContent).toBe('测试项目0829')
    expect(a[2].querySelector('small')!.textContent).toBe('240829001')
    // 内容原样分行，一条一个结果；失败的下面是原因，没给原因写「未返回原因」；没有 result 的是「未知」
    expect([...a[3].querySelectorAll('.logs-items > div')].map((d) => d.textContent)).toEqual([
      '系统开关：开', '成功', '运行模式：制热设备离线', '失败', `客厅温度：22${LOGS_TEXT.noReason}`, '失败', '露点温度：12', '未知',
    ])
    expect(rows()[0].className).toContain('has-fail')
    expect(b[0].textContent).toBe('2026-12-03 15:34:35')
    expect(b[1].textContent).toBe('—')
    expect(b[2].textContent).toBe('独立空气系统测试260911001')
    expect(rows()[1].className).not.toContain('has-fail')
    expect(sub()).toBe('共 2 条')
    // 只有项目下拉（负责人 12/9）：没有输入框、别的下拉、日期
    expect(main().querySelectorAll('input, select, [role="combobox"]')).toHaveLength(0)
    expect(screen.getByRole('button', { name: '项目 全部项目' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重置' })).toBeNull()
    // 不显示内部 id
    expect(main().textContent).not.toContain('u9'); expect(main().textContent).not.toContain('p1')
  })

  it('项目对不上：显示「未知项目」，不显示内部 id；时间为 0 或缺失显示「—」；没有操作内容显示「—」', async () => {
    backend(() => json({ total: '2', entities: [
      entity(0, { project_id: 'gone-project-id', operate_time: undefined, content: [] }),
      entity(1, { project_id: undefined, operate_time: '0', content: [{ result: 1 }] }),
    ] }))
    await open()
    const [a, b] = rows().map(cells)
    expect(a.map((c) => c.textContent)).toEqual(['—', '操作员甲', LOGS_TEXT.unknownProject, '—'])
    expect(b[0].textContent).toBe('—')
    expect(b[2].textContent).toBe(LOGS_TEXT.unknownProject)
    expect([...b[3].querySelectorAll('.logs-items > div')].map((d) => d.textContent)).toEqual(['—', '成功'])
    expect(main().textContent).not.toContain('gone-project-id')
  })

  it('操作内容原样放进页面：首尾空白、连续空格、换行都在（样式 .logs-text 是 pre-wrap，浏览器用例查实际呈现）', async () => {
    const RAW = '  第一行\n   第二行  两个空格  '
    backend(() => json({ total: '1', entities: [entity(0, { content: [{ content: RAW, result: 1 }, { content: '   ', result: 1 }] })] }))
    await open()
    const texts = [...document.querySelectorAll('.logs-items .logs-text')]
    expect(texts).toHaveLength(1)
    expect(texts[0].textContent).toBe(RAW)
    // 纯空白当作没有内容
    expect([...document.querySelectorAll('.logs-items > div')].map((d) => d.textContent)).toEqual([RAW, '成功', '—', '成功'])
  })

  it('一条记录超过 8 个操作：先显示 8 个，按钮写明其余几条、含几条失败；点开全部显示', async () => {
    backend(() => json({ total: '1', entities: [entity(0, { content: Array.from({ length: 11 }, (_, k) => ({ content: `第 ${k + 1} 项`, result: k === 9 ? 2 : 1, ...(k === 9 ? { fail_reason: '超时' } : {}) })) })] }))
    await open()
    const items = () => [...document.querySelectorAll('.logs-items > div:not(.logs-more)')]
    expect(items()).toHaveLength(16)
    expect(rows()[0].className).toContain('has-fail') // 失败在折叠部分里，这一行照样有标记
    await click(screen.getByRole('button', { name: '展开其余 3 条（含 1 条失败）' }))
    expect(items()).toHaveLength(22)
    expect(screen.queryByRole('button', { name: /展开其余/ })).toBeNull()
    expect(main().textContent).toContain('超时')
  })
})

describe('分页（服务端分页，每页 20 条）', () => {
  it('翻页按页码请求；显示范围跟着变；首页上一页禁用、末页下一页禁用', async () => {
    const be = backend(pageOf(47))
    await open()
    expect(rows()).toHaveLength(20)
    expect(document.querySelector('.pager')!.textContent).toContain('共 47 条，显示 1-20')
    expect((pageBtn('上一页') as HTMLButtonElement).disabled).toBe(true)
    await click(pageBtn('下一页'))
    expect(logCalls(be).at(-1)!.body).toEqual({ page_options: { page: 2, limit: 20 } })
    expect(document.querySelector('.pager')!.textContent).toContain('显示 21-40')
    expect(cells(rows()[0])[3].textContent).toContain('操作 21')
    await click(pageBtn('3'))
    expect(logCalls(be).at(-1)!.body).toEqual({ page_options: { page: 3, limit: 20 } })
    expect(rows()).toHaveLength(7)
    expect(document.querySelector('.pager')!.textContent).toContain('显示 41-47')
    expect((pageBtn('下一页') as HTMLButtonElement).disabled).toBe(true)
    expect(pageBtn('3').getAttribute('aria-current')).toBe('page')
  })

  it('翻页加载中：保留上一页的表格并调淡，分页按钮禁用；回来后换成新的一页', async () => {
    let release: () => void = () => {}
    const base = pageOf(47)
    backend((c, n) => (n === 1 ? base(c, n) : new Promise<Response>((r) => { release = () => r(base(c, n) as Response) })))
    await open()
    await click(pageBtn('下一页'))
    const table = document.querySelector('.logs-table')!
    expect(table.className).toContain('dim')
    expect(table.getAttribute('aria-busy')).toBe('true')
    expect(cells(rows()[0])[3].textContent).toContain('操作 1')
    expect([...document.querySelectorAll<HTMLButtonElement>('.pager button')].every((b) => b.disabled)).toBe(true)
    await act(async () => { release() }); await tick()
    expect(document.querySelector('.logs-table')!.className).not.toContain('dim')
    expect(cells(rows()[0])[3].textContent).toContain('操作 21')
  })

  it('翻页还没回来时不能再点别的页（挡住乱序）；回来后显示的是点的那一页', async () => {
    const base = pageOf(100)
    const pending: Record<number, () => void> = {}
    backend((c, n) => {
      const { page } = (c.body as { page_options: { page: number } }).page_options
      if (page === 1) return base(c, n)
      return new Promise<Response>((r) => { pending[page] = () => r(base(c, n) as Response) })
    })
    await open()
    await click(pageBtn('下一页')) // 第 2 页，挂起
    // 第 2 页还没回来时按钮是禁用的，不能再点：这本身就挡住了乱序
    expect((pageBtn('下一页') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { pending[2]() }); await tick()
    expect(cells(rows()[0])[3].textContent).toContain('操作 21')
    expect(document.querySelector('.pager')!.textContent).toContain('显示 21-40')
  })

  it('这一页已经不存在（数据变少）：自动退回最后一页', async () => {
    let total = 47
    const be = backend((c, n) => pageOf(total)(c, n))
    await open()
    await click(pageBtn('3'))
    total = 25
    await click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(document.querySelector('.pager')!.textContent).toContain('显示 21-25'))
    expect(logCalls(be).at(-1)!.body).toEqual({ page_options: { page: 2, limit: 20 } })
    expect(rows()).toHaveLength(5)
  })

  it('页数很多：只画首页、末页和当前页附近，中间省略', async () => {
    backend(pageOf(2000))
    await open()
    const labels = () => [...document.querySelectorAll('.pager .pages > *')].map((e) => e.textContent || e.getAttribute('aria-label'))
    expect(labels()).toEqual(['上一页', '1', '2', '3', '…', '100', '下一页'])
    await click(pageBtn('100'))
    expect(labels()).toEqual(['上一页', '1', '…', '98', '99', '100', '下一页'])
  })

  it('刷新：重新请求当前页', async () => {
    const be = backend(pageOf(47))
    await open()
    await click(pageBtn('下一页'))
    const n = logCalls(be).length
    await click(screen.getByRole('button', { name: '刷新' }))
    expect(logCalls(be)).toHaveLength(n + 1)
    expect(logCalls(be).at(-1)!.body).toEqual({ page_options: { page: 2, limit: 20 } })
  })
})

describe('按项目筛（负责人 12/9：做成选择，和故障报警页同一个下拉）', () => {
  const trigger = () => screen.getByRole('button', { name: /^项目 / })
  const options = () => within(screen.getByRole('listbox', { name: '可选项目' })).queryAllByRole('option').map((o) => o.textContent)
  const openPick = async () => { await click(trigger()); return screen.findByRole('combobox', { name: '查找项目' }) as Promise<HTMLInputElement> }
  const choose = async (q: string) => {
    const input = await openPick()
    await act(async () => { fireEvent.change(input, { target: { value: q } }) })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) }); await tick()
  }
  const listText = () => document.querySelector('.main .list-state')?.textContent ?? ''
  /** 按 project_id 筛的假后端：p1 有 25 条 */
  const byProject = (c: Call) => {
    const b = c.body as { project_id?: string }
    if (b.project_id === undefined) return pageOf(47)(c)
    return b.project_id === 'p1' ? pageOf(25)(c) : json({})
  }
  const bodies = (be: ReturnType<typeof fakeBackend>) => logCalls(be).map((c) => c.body)

  it('下拉里只有集成项目里的项目（名称 + 编号），能按名称或编号的一部分过滤；选中即查，传内部 id，回到第 1 页；翻页带着它；「重置」回到全部', async () => {
    const be = backend(byProject)
    await open()
    await click(pageBtn('下一页'))
    const input = await openPick()
    // P2（260911001）不在集成项目里：不在下拉里
    expect(options()).toEqual(['全部项目', '测试项目0829240829001'])
    await act(async () => { fireEvent.change(input, { target: { value: '2608' } }) })
    expect(options()).toEqual([])
    await act(async () => { fireEvent.change(input, { target: { value: '0829' } }) })
    expect(options()).toEqual(['测试项目0829240829001'])
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) }); await tick()
    await waitFor(() => expect(sub()).toBe('筛选出 25 条'))
    expect(document.querySelector('.pager')!.textContent).toContain('显示 1-20')
    await click(pageBtn('下一页'))
    await waitFor(() => expect(document.querySelector('.pager')!.textContent).toContain('显示 21-25'))
    await click(screen.getByRole('button', { name: '重置' }))
    await waitFor(() => expect(sub()).toBe('共 47 条'))
    expect(trigger().textContent).toBe('全部项目')
    expect(document.querySelector('.pager')!.textContent).toContain('显示 1-20')
    expect(bodies(be)).toEqual([
      { page_options: { page: 1, limit: 20 } }, { page_options: { page: 2, limit: 20 } },
      { page_options: { page: 1, limit: 20 }, project_id: 'p1' }, { page_options: { page: 2, limit: 20 }, project_id: 'p1' },
      { page_options: { page: 1, limit: 20 } },
    ])
  })

  it('换项目时不把上一组记录留在新条件下面（先显示加载中）', async () => {
    const gate: { open: () => void } = { open: () => {} }
    backend((c) => ((c.body as { project_id?: string }).project_id ? new Promise((r) => { gate.open = () => r(byProject(c)) }) : byProject(c)))
    await open()
    expect(rows()).toHaveLength(20)
    await choose('240829001')
    expect(rows()).toHaveLength(0)
    expect(sub()).toBe(LOGS_TEXT.loading)
    // 加载中下拉还在，能改主意
    expect(trigger().textContent).toContain('测试项目0829')
    await act(async () => { gate.open() })
    await waitFor(() => expect(sub()).toBe('筛选出 25 条'))
  })

  it('这个项目没有记录：写「没有符合条件的操作日志」，不写「暂无操作日志」；× 回到全部', async () => {
    const be = backend((c) => ((c.body as { project_id?: string }).project_id ? json({}) : pageOf(3)(c)))
    await open()
    await choose('测试项目')
    await waitFor(() => expect(listText()).toContain('没有符合条件的操作日志'))
    expect(listText()).not.toContain(LOGS_TEXT.empty)
    expect(sub()).toBe('筛选出 0 条')
    await click(screen.getByRole('button', { name: '清除所选项目' }))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(sub()).toBe('共 3 条')
    expect(bodies(be).at(-1)).toEqual({ page_options: { page: 1, limit: 20 } })
  })

  it('组织范围刷新后所选项目不在了：回到全部、第 1 页，不再按它查', async () => {
    let ids = ['p1', 'p2']
    const be = fakeBackend({
      '/auth/login': () => json({ access_token: jwt('u1'), refresh_token: 'R1', expires_in: 7200 }),
      '/me': () => json({ user_entity: { id: 'u1', name: '测试', mobile: '10000000001' }, permission_paths: [OPERATE_LOGS_ROUTE] }),
      '/ctrl/projects': () => json({ project_entities: [P1, P2] }),
      '/integrated-projects': () => json({ entities: [{ id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ids }] }),
      '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '测试经销商' }] }),
      '/apps': () => json({}),
      [OPERATE_LOGS_PATH]: async (c) => {
        if ((c.body as { project_id?: string }).project_id !== 'p2') return pageOf(47)(c)
        const r = await pageOf(25)(c).json() as { entities?: Record<string, unknown>[]; total?: string }
        return json({ ...r, entities: r.entities?.map((e) => ({ ...e, project_id: 'p2' })) })
      },
    })
    await open()
    // 选的是 p2；当前项目 p1 一直在范围里（当前项目不在了会整页换项目，那是另一回事）
    await choose('260911001')
    await waitFor(() => expect(sub()).toBe('筛选出 25 条'))
    await click(pageBtn('下一页'))
    await waitFor(() => expect(document.querySelector('.pager')!.textContent).toContain('显示 21-25'))
    ids = ['p1']
    await act(async () => { await qc.invalidateQueries() })
    await waitFor(() => expect(trigger().textContent).toBe('全部项目'))
    await waitFor(() => expect(sub()).toBe('共 47 条'))
    expect(document.querySelector('.pager')!.textContent).toContain('显示 1-20')
    expect(screen.queryByRole('button', { name: '重置' })).toBeNull()
    expect(bodies(be).at(-1)).toEqual({ page_options: { page: 1, limit: 20 } })
  })

  it('后端没按项目筛（混进别的项目）：按读取失败显示，不当成筛选结果；下拉和「重置」还在', async () => {
    backend((c) => ((c.body as { project_id?: string }).project_id ? json({ total: '2', entities: [entity(1), entity(2, { project_id: 'p2' })] }) : pageOf(3)(c)))
    await open()
    await choose('240829001')
    await waitFor(() => expect(document.querySelector('.main [role=alert]')?.textContent).toContain('返回了其他项目的操作日志'))
    expect(rows()).toHaveLength(0)
    expect(trigger().textContent).toContain('测试项目0829')
    expect(screen.getByRole('button', { name: '重置' })).toBeTruthy()
  })
})

describe('换账号', () => {
  it('停在第 2 页时换了另一个账号登录：不留旧账号的记录，重新从加载开始，只显示新账号的数据', async () => {
    let who = 'u1'
    const be = fakeBackend({
      '/auth/login': () => json({ access_token: jwt(who), refresh_token: 'R-' + who, expires_in: 7200 }),
      '/me': () => json({ user_entity: { id: who, name: who, mobile: who === 'u1' ? '10000000001' : '10000000002' }, permission_paths: [OPERATE_LOGS_ROUTE] }),
      '/ctrl/projects': () => json({ project_entities: [P1, P2] }),
      '/integrated-projects': () => json({ entities: [{ id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ['p1'] }] }),
      '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '测试经销商' }] }),
      '/apps': () => json({}),
      [OPERATE_LOGS_PATH]: (c) => (who === 'u1' ? pageOf(47)(c) : json({ total: '1', entities: [entity(900, { content: [{ content: '新账号的操作', result: 1 }] })] })),
    })
    await open()
    await click(pageBtn('下一页'))
    expect(cells(rows()[0])[3].textContent).toContain('操作 21')
    who = 'u2'
    const seen: string[] = []
    const obs = new MutationObserver(() => { seen.push(main()?.textContent ?? '') })
    obs.observe(document.body, { childList: true, subtree: true, characterData: true })
    await act(async () => { await signIn('u2', 'pw', true) })
    await waitFor(() => expect(main().textContent).toContain('新账号的操作'))
    obs.disconnect()
    expect(rows()).toHaveLength(1)
    // 换账号之后发的日志请求都带新账号的令牌；过程中没有出现过「新账号 + 旧账号的行」
    const after = logCalls(be).filter((c) => c.headers.Authorization === `Bearer ${jwt('u2')}`)
    expect(after.length).toBeGreaterThan(0)
    expect(main().textContent).not.toContain('操作 21')
    expect(seen.filter((t) => t.includes('操作 21'))).toEqual([])
  })
  it('按项目筛着时换账号：回到「全部项目」，不按项目查', async () => {
    let who = 'u1'
    const be = fakeBackend({
      '/auth/login': () => json({ access_token: jwt(who), refresh_token: 'R-' + who, expires_in: 7200 }),
      '/me': () => json({ user_entity: { id: who, name: who, mobile: who === 'u1' ? '10000000001' : '10000000002' }, permission_paths: [OPERATE_LOGS_ROUTE] }),
      '/ctrl/projects': () => json({ project_entities: [P1, P2] }),
      '/integrated-projects': () => json({ entities: [{ id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ['p1'] }] }),
      '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '测试经销商' }] }),
      '/apps': () => json({}),
      [OPERATE_LOGS_PATH]: pageOf(3),
    })
    await open()
    await click(screen.getByRole('button', { name: /^项目 / }))
    const input = await screen.findByRole('combobox', { name: '查找项目' })
    await act(async () => { fireEvent.keyDown(input, { key: 'ArrowDown' }) })
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: '测试项目0829240829001' })) }); await tick()
    await waitFor(() => expect(sub()).toBe('筛选出 3 条'))
    who = 'u2'
    await act(async () => { await signIn('u2', 'pw', true) })
    await waitFor(() => expect(sub()).toBe('共 3 条'))
    expect(screen.getByRole('button', { name: '项目 全部项目' })).toBeTruthy()
    expect(logCalls(be).at(-1)!.body).toEqual({ page_options: { page: 1, limit: 20 } })
    expect(logCalls(be).at(-1)!.headers.Authorization).toBe(`Bearer ${jwt('u2')}`)
  })
})

describe('四种状态', () => {
  it('加载中：转圈和「正在加载…」，副标题同', async () => {
    let release: () => void = () => {}
    backend(() => new Promise<Response>((r) => { release = () => r(json({})) }))
    await open()
    expect(box()!.textContent).toBe(LOGS_TEXT.loading)
    expect(box()!.getAttribute('role')).toBe('status')
    expect(sub()).toBe(LOGS_TEXT.loading)
    await act(async () => { release() }); await tick()
  })

  it('空：后端两个字段都省略 → 「暂无操作日志」，不显示表格', async () => {
    backend(() => json({}))
    await open()
    expect(box()!.textContent).toBe(LOGS_TEXT.empty + LOGS_TEXT.emptyNote)
    expect(box()!.getAttribute('role')).toBe('status')
    expect(document.querySelector('.logs-table')).toBeNull()
    expect(sub()).toBe('共 0 条')
  })

  it('失败：显示后端原因和「重试」（role=alert）；点重试再请求，成功后显示列表', async () => {
    let ok = false
    const be = backend((c, n) => (ok ? pageOf(2)(c, n) : json({ code: 3, message: '查询参数不正确' }, 400)))
    await open()
    expect(box()!.getAttribute('role')).toBe('alert')
    expect(box()!.textContent).toContain(LOGS_TEXT.failed)
    expect(box()!.textContent).toContain('查询参数不正确')
    expect(sub()).toBe(LOGS_TEXT.failed)
    ok = true
    const n = logCalls(be).length
    await click(within(box()!).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(logCalls(be).length).toBeGreaterThan(n)
  })

  it('服务器错误：自动重试 1 次后显示失败，不白屏', async () => {
    const be = backend(() => json({ code: 13, message: 'internal' }, 500))
    await open()
    await waitFor(() => expect(box()?.getAttribute('role')).toBe('alert'), { timeout: 5000 })
    expect(logCalls(be).length).toBe(2)
  })

  it('没有权限（permission_paths 里没有这条路由）：显示「未开通」，不发请求，不显示表格和刷新按钮；菜单入口照常在', async () => {
    const be = backend(pageOf(3), [])
    await open()
    expect(box()!.textContent).toContain(LOGS_FORBIDDEN_TEXT)
    expect(box()!.getAttribute('role')).toBe('status')
    expect(logCalls(be)).toHaveLength(0)
    expect(document.querySelector('.logs-table')).toBeNull()
    expect(screen.queryByRole('button', { name: '刷新' })).toBeNull()
    expect(within(document.querySelector('.sidebar') as HTMLElement).getByRole('link', { name: '操作日志' })).toBeTruthy()
  })

  it('权限表里有、但后端回 403 no permission：同样显示「未开通」，不当成登录失效', async () => {
    backend(() => text('no permission', 403))
    await open()
    await waitFor(() => expect(box()!.textContent).toContain(LOGS_FORBIDDEN_TEXT))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('操作日志')
  })

  it('总数不为 0 但这一页没给记录：不说「暂无操作日志」，表格和分页照样在，可以翻去别的页', async () => {
    const be = backend((c) => ((c.body as { page_options: { page: number } }).page_options.page === 2 ? json({ total: '47' }) : pageOf(47)(c)))
    await open()
    await click(pageBtn('下一页'))
    expect(box()).toBeNull()
    expect(rows().map((r) => r.textContent)).toEqual([LOGS_TEXT.emptyPage])
    expect(document.querySelector('.pager')!.textContent).toContain('共 47 条，显示 0')
    await click(pageBtn('3'))
    expect(logCalls(be).at(-1)!.body).toEqual({ page_options: { page: 3, limit: 20 } })
    expect(rows()).toHaveLength(7)
  })

  it('回包形状不对（entities 不是数组）：按空处理，不白屏', async () => {
    backend(() => json({ entities: 'oops', total: 'x' }))
    await open()
    expect(box()!.textContent).toContain(LOGS_TEXT.empty)
  })
})
