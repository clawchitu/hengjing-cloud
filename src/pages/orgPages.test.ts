// @vitest-environment jsdom
// 页面级用例：真实数据形状（无区县名、app_code 字符串、一个项目属于两个集成项目、经销商列表晚到）
// 驱动 Groups、Control 和 OrgGate。只用假后端，不连任何真实服务。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setConfig } from '../api/config'
import { __resetHttpForTests } from '../api/http'
import { createQueryClient } from '../api/query'
import { __resetSessionForTests, signIn } from '../api/session'
import { clearTokens } from '../api/tokens'
import { fakeBackend, json, text, type Call } from '../api/__tests__/helpers'
import { AppProvider } from '../app/store'
import { OrgGate } from '../app/OrgGate'
import { __resetCurrentForTests } from '../data/org/current'
import { __resetSessionViewForTests } from '../data/session'
import Control from './Control'
import Groups from './Groups'
import Home from './Home'
import Layout from '../components/Layout'
import { MemoryRouter as Router, Route, Routes } from 'react-router-dom'

beforeAll(() => {
  // Radix 在 jsdom 里需要的几个浏览器接口
  const proto = Element.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  window.scrollTo = () => {}
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

type Route = (call: Call, n: number) => Response | Promise<Response>
// p1 同时属于 g1、g2；真实项目只有行政区划码 customer_region，名称由 src/data/region 转换
const PROJECTS = [
  { id: 'p1', code: '240829001', name: '测试项目0829', app_code: '1', app_name: '通用版', customer_region: '320000/320500/320506', online: true },
  { id: 'p2', code: '260911001', name: '独立空气系统测试', app_code: '12', app_name: '独立空气系统', online: true },
  { id: 'p3', code: '221031001', name: '科希家办公室', app_code: '1', app_name: '通用版', control_screen_id: '667b7cc60b7d46467c424d33' },
]
const GROUPS = [
  { id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ['p1', 'p3'] },
  { id: 'g2', code: '3', name: '单机版', distributor_id: 'D1', project_ids: ['p2', 'p1'] },
  { id: 'g9', code: '9', name: '空集成项目', distributor_id: 'D1', project_ids: [] },
]
function backend(routes: Record<string, Route> = {}, type?: number) {
  return fakeBackend({
    '/auth/login': () => json({ access_token: 'A1', refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: type === 1 ? 'dealer-1' : 'admin-1', name: '测试', type } }),
    '/ctrl/projects': () => json({ project_entities: PROJECTS }),
    '/integrated-projects': () => json({ entities: GROUPS }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '科希家研发苏州main' }] }),
    ...routes,
  })
}
function deferred() {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  return { gate, release }
}
function mount(node: ReactNode) {
  const client = createQueryClient()
  return render(createElement(QueryClientProvider, { client }, createElement(AppProvider, null, createElement(MemoryRouter, null, node))))
}

beforeEach(() => {
  setConfig({ apiBase: '/api', dataSource: 'real' })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setConfig(null) })

describe('Groups（真实数据形状）', () => {
  it('区域列：区划码转成「市 区县」，查不到显示原码（未知），空值显示「—」；筛选用同样的文字，空值叫「未设置区域」', async () => {
    const projects = [
      ...PROJECTS,
      { id: 'p4', code: '250101001', name: '北京样板间', app_code: '1', customer_region: '110000/110100/110101' },
      { id: 'p5', code: '250101002', name: '码查不到', app_code: '1', customer_region: '320000/320500/320599' },
    ]
    backend({
      '/ctrl/projects': () => json({ project_entities: projects }),
      '/integrated-projects': () => json({ entities: [{ ...GROUPS[0], project_ids: ['p1', 'p3', 'p4', 'p5'] }, ...GROUPS.slice(1)] }),
    })
    await signIn('u', 'pw', true)
    const { container } = mount(createElement(Groups))
    await screen.findByText('测试项目0829')
    const areaOfRow = (name: string) => screen.getByText(name).closest('tr')!.querySelectorAll('td')[2].textContent
    expect(areaOfRow('测试项目0829')).toBe('苏州市 吴中区')
    expect(areaOfRow('北京样板间')).toBe('北京市 东城区')
    expect(areaOfRow('码查不到')).toBe('320000/320500/320599（未知）')
    expect(areaOfRow('科希家办公室')).toBe('—')
    expect(container.textContent).not.toContain('未知区域')
    const trigger = screen.getByRole('combobox', { name: '区域' })
    await act(async () => { fireEvent.keyDown(trigger, { key: 'Enter' }) })
    const list = await screen.findByRole('listbox')
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['全部区域', '苏州市 吴中区', '北京市 东城区', '320000/320500/320599（未知）', '未设置区域'])
    await act(async () => { fireEvent.click(within(list).getByRole('option', { name: '未设置区域' })) })
    const rows = container.querySelectorAll('tbody[data-slot="table-body"] > tr')
    expect([...rows].map((r) => r.querySelector('td')!.textContent)).toEqual(['科希家办公室'])
    await act(async () => { fireEvent.keyDown(screen.getByRole('combobox', { name: '区域' }), { key: 'Enter' }) })
    await act(async () => { fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: '苏州市 吴中区' })) })
    expect([...container.querySelectorAll('tbody[data-slot="table-body"] > tr')].map((r) => r.querySelector('td')!.textContent)).toEqual(['测试项目0829'])
  })

  it('滤网寿命、离线时长两栏：取自 /ctrl/projects，≤ 0 标红，没有数据显示 --；页面开着时离线时长会更新', async () => {
    const NOW = Date.parse('2026-01-15T10:00:00+08:00')
    const ago = (h: number) => String(NOW / 1000 - h * 3600)
    const projects = [
      { id: 'a', name: '在线甲', online: true, last_offline: ago(50), filter_life: [{ life: 100 }, { life: 6 }] },
      { id: 'b', name: '离线乙', last_offline: ago(77), filter_life: [{ life: 100 }, { name: '没有 life' }] },
      { id: 'c', name: '离线丙', last_offline: ago(0.995), filter_life: [{ life: -2 }] },
      { id: 'd', name: '离线丁', last_offline: ago(48), filter_life: [{ name: '没有 life' }] },
      { id: 'e', name: '离线戊', filter_life: [] },
      { id: 'f', name: '离线己', last_offline: ago(-5), filter_life: [{ life: 0 }] },
    ]
    backend({
      '/ctrl/projects': () => json({ project_entities: projects }),
      '/integrated-projects': () => json({ entities: [{ ...GROUPS[0], project_ids: projects.map((p) => p.id) }] }),
    })
    await signIn('u', 'pw', true)
    // 固定时钟；只接管 Date 和 setInterval，其余定时器照常（等待渲染要用）
    const ticks: (() => void)[] = []
    const realInterval = globalThis.setInterval
    const date = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 60_000) ticks.push(fn)
      return realInterval(ms === 60_000 ? () => {} : fn, ms)
    }) as never)
    try {
      mount(createElement(Groups))
      await screen.findByText('在线甲')
      const cells = (name: string) => { const td = screen.getByText(name).closest('tr')!.querySelectorAll('td'); return [td[3].textContent, td[4].textContent, td[4].classList.contains('red')] }
      expect(screen.getAllByRole('columnheader').map((h) => h.textContent).slice(3, 5)).toEqual(['是否在线', '滤网寿命'])
      expect(cells('在线甲')).toEqual(['在线', '6%', false])
      expect(cells('离线乙')).toEqual(['离线 3天5小时', '100%', false])
      expect(cells('离线丙')).toEqual(['离线 不足1小时', '-2%', true])
      expect(cells('离线丁')).toEqual(['离线 2天', '--', false])
      expect(cells('离线戊')).toEqual(['离线', '--', false])
      expect(cells('离线己')).toEqual(['离线', '0%', true])
      date.mockReturnValue(NOW + 60_000)
      act(() => ticks.forEach((t) => t()))
      expect(cells('离线丙')[0]).toBe('离线 1小时')
    } finally { date.mockRestore(); interval.mockRestore() }
  })

  it('滤网到期筛选（12/14）：只在选中时请求 special_fields ["filterot"]，按后端结果筛当前集成项目；空、加载失败、重试、切回全部', async () => {
    const projects = [
      { id: 'a', code: '100001', name: '寿命正常', online: true, filter_life: [{ life: 80 }] },
      { id: 'b', code: '100002', name: '寿命到期', online: true, filter_life: [{ name: '没有 life' }] },
      { id: 'c', code: '100003', name: '另一个到期', filter_life: [{ life: -3 }] },
    ]
    let fail = true
    let gate: Promise<void> | null = null
    const be = backend({
      '/ctrl/projects': async (c) => {
        const sf = (c.body as { special_fields?: unknown }).special_fields
        if (sf === undefined) return json({ project_entities: projects })
        if (gate) await gate
        if (fail) return json({ code: 13, message: '后端出错' }, 400)
        // 后端按自己的口径筛：b 的 life 没编码（= 0）也算到期；还会返回不在这个集成项目里的项目
        return json({ project_entities: [projects[1], projects[2], { id: 'zz', code: '999', name: '别的项目' }] })
      },
      '/integrated-projects': () => json({ entities: [{ ...GROUPS[0], project_ids: projects.map((p) => p.id) }] }),
    })
    await signIn('u', 'pw', true)
    mount(createElement(Groups))
    await screen.findByText('寿命正常')
    const filtered = () => be.callsTo('/ctrl/projects').filter((c) => (c.body as { special_fields?: unknown }).special_fields !== undefined)
    // 没选时不请求
    expect(filtered()).toHaveLength(0)
    const pick = async (name: string) => {
      await act(async () => { fireEvent.click(screen.getByRole('combobox', { name: '滤网' })) })
      await act(async () => { fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name })) })
    }
    // 先失败：提示 + 重试，不把全部项目当筛选结果显示
    const d = deferred(); gate = d.gate
    await pick('滤网到期')
    expect(await screen.findByText('正在查找滤网到期的项目…')).toBeTruthy()
    expect(screen.queryByText('寿命正常')).toBeNull()
    d.release(); gate = null
    expect(await screen.findByRole('alert', {}, { timeout: 4000 })).toHaveProperty('textContent', expect.stringContaining('滤网到期的项目读取失败：后端出错'))
    expect(screen.queryByText('寿命正常')).toBeNull()
    expect(screen.queryByText(/共 \d+ 条/)).toBeNull()
    expect(filtered().at(-1)!.body).toEqual({ special_fields: ['filterot'] })
    fail = false
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    await screen.findByText('寿命到期')
    expect(screen.getByText('另一个到期')).toBeTruthy()
    expect(screen.queryByText('寿命正常')).toBeNull()
    // 不在当前集成项目里的不显示
    expect(screen.queryByText('别的项目')).toBeNull()
    expect(screen.getByText(/共 2 条/)).toBeTruthy()
    // 和在线筛选叠加：在线 + 到期 → 只剩 b
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '在线' })) })
    expect(screen.queryByText('另一个到期')).toBeNull()
    expect(screen.getByText('寿命到期')).toBeTruthy()
    // 叠加后没有结果：说明是这个集成项目里没有
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '离线' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '在线' })) })
    await act(async () => { fireEvent.change(screen.getByPlaceholderText('项目名称 / ID'), { target: { value: '100001' } }) })
    expect(screen.getByText('没有符合条件的滤网到期项目')).toBeTruthy()
    await act(async () => { fireEvent.change(screen.getByPlaceholderText('项目名称 / ID'), { target: { value: '' } }) })
    // 切回全部：三个都在
    await pick('滤网：全部')
    expect(screen.getByText('寿命正常')).toBeTruthy()
    expect(screen.queryByText('这个集成项目里没有滤网到期的项目')).toBeNull()
  })

  it('滤网到期筛选：换筛选回到第 1 页；加载中不显示分页', async () => {
    const projects = Array.from({ length: 8 }, (_, i) => ({ id: `q${i}`, code: String(200000 + i), name: `项目${i}`, online: true, filter_life: [{ life: 50 }] }))
    let rel: (() => void) | null = null
        backend({
      '/ctrl/projects': async (c) => {
        if ((c.body as { special_fields?: unknown }).special_fields === undefined) return json({ project_entities: projects })
        await new Promise<void>((r) => { rel = r })
        return json({ project_entities: [projects[7]] })
      },
      '/integrated-projects': () => json({ entities: [{ ...GROUPS[0], project_ids: projects.map((p) => p.id) }] }),
    })
    await signIn('u', 'pw', true)
    mount(createElement(Groups))
    await screen.findByText('项目0')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2' })) })
    expect(screen.getByText('项目7')).toBeTruthy()
    expect(screen.getByText(/共 8 条，显示 7-8/)).toBeTruthy()
    const pick = async (name: string) => {
      await act(async () => { fireEvent.click(screen.getByRole('combobox', { name: '滤网' })) })
      await act(async () => { fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name })) })
    }
    await pick('滤网到期')
    await screen.findByText('正在查找滤网到期的项目…')
    expect(screen.queryByText(/共 \d+ 条/)).toBeNull()
    await act(async () => { rel!() })
    await screen.findByText('项目7')
    // 只有 1 条，换了筛选回到第 1 页
    expect(screen.getByText(/共 1 条，显示 1-1/)).toBeTruthy()
  })

  it('项目显示 code 和应用名称（appName），空集成项目的在线比例不出现 NaN', async () => {
    backend()
    await signIn('u', 'pw', true)
    const { container } = mount(createElement(Groups))
    await screen.findByText('测试项目0829')
    expect(screen.getByText('240829001')).toBeTruthy()
    expect(screen.getAllByText(/通用版/).length).toBeGreaterThan(0)
    expect(container.textContent).not.toMatch(/NaN|undefined/)
    await act(async () => { fireEvent.click(screen.getByText('空集成项目')) })
    expect(container.textContent).toContain('0.0%')
    expect(container.innerHTML).not.toMatch(/NaN/)
  })

  it('一个项目属于两个集成项目：两张卡的项目数都算上它，切到第二个集成项目也能看到', async () => {
    backend()
    await signIn('u', 'pw', true)
    mount(createElement(Groups))
    await screen.findByText('测试项目0829')
    expect(screen.getAllByText('2 个项目').length).toBe(2) // g1、g2 各 2 个
    await act(async () => { fireEvent.click(screen.getByText('单机版')) })
    expect(screen.getByText('独立空气系统测试')).toBeTruthy()
    expect(screen.getByText('测试项目0829')).toBeTruthy()
  })

  it('平台账号：经销商列表晚到时自动选中第一个经销商并显示其集成项目', async () => {
    const d = deferred()
    backend({ '/distributors': async () => { await d.gate; return json({ distributor_entities: [{ id: 'D1', name: '科希家研发苏州main' }] }) } })
    await signIn('u', 'pw', true)
    mount(createElement(Groups))
    expect(await screen.findByText('正在加载经销商…', { selector: 'b' })).toBeTruthy()
    await act(async () => { d.release() })
    await screen.findByText('测试项目0829')
    expect(screen.getByText(/科希家研发苏州main/, { selector: '.sub' })).toBeTruthy()
    // S13 P14：「平台」虚拟分组不算经销商
    expect(screen.getByText(/个经销商/).textContent).toMatch(/^1 个经销商/)
  })
})

describe('Control（真实数据形状）', () => {
  it('经销商账号：没有选择器，直接看到账号范围内第一个集成项目的项目（列表晚到也行）', async () => {
    const d = deferred()
    backend({ '/integrated-projects': async () => { await d.gate; return json({ entities: GROUPS }) } }, 1)
    await signIn('d', 'pw', true)
    mount(createElement(Control))
    await act(async () => { d.release() })
    await screen.findByText('测试项目0829')
    expect(screen.getByText('科希家办公室')).toBeTruthy()
  })

  it('平台账号：经销商列表晚到时取到默认经销商；一个项目属于两个集成项目时两组都能看到它', async () => {
    const d = deferred()
    backend({ '/distributors': async () => { await d.gate; return json({ distributor_entities: [{ id: 'D1', name: '科希家研发苏州main' }] }) } })
    await signIn('u', 'pw', true)
    mount(createElement(Control))
    await act(async () => { d.release() })
    await screen.findByText('测试项目0829') // g1
    const groupSel = screen.getAllByRole('combobox').find((el) => el.textContent?.includes('五恒集成项目'))!
    await act(async () => { fireEvent.keyDown(groupSel, { key: 'Enter' }) })
    await act(async () => { fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: '单机版' })) })
    await screen.findByText('独立空气系统测试')
    expect(screen.getByText('测试项目0829')).toBeTruthy() // 也在 g2 里
  })
})

describe('OrgGate', () => {
  const child = createElement('div', null, '设备页内容')
  it('加载中不渲染里面的页面（不会把占位项目显示成离线）', async () => {
    const d = deferred()
    backend({ '/ctrl/projects': async () => { await d.gate; return json({ project_entities: PROJECTS }) } })
    await signIn('u', 'pw', true)
    mount(createElement(OrgGate, null, child))
    expect(screen.getByText('正在加载')).toBeTruthy()
    expect(screen.queryByText('设备页内容')).toBeNull()
    await act(async () => { d.release() })
    await screen.findByText('设备页内容')
  })

  it('失败显示错误和重试，重试成功后渲染', async () => {
    let fail = true
    backend({ '/ctrl/projects': () => (fail ? text('no permission', 403) : json({ project_entities: PROJECTS })) })
    await signIn('u', 'pw', true)
    mount(createElement(OrgGate, null, child))
    await screen.findByText('加载失败')
    expect(screen.getByText('无权限')).toBeTruthy()
    expect(screen.queryByText('设备页内容')).toBeNull()
    fail = false
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    await screen.findByText('设备页内容')
  })

  it('加载中和失败页都有「退出登录」', async () => {
    const d = deferred()
    backend({ '/ctrl/projects': async () => { await d.gate; return text('no permission', 403) } })
    await signIn('u', 'pw', true)
    mount(createElement(OrgGate, null, child))
    expect(screen.getByRole('button', { name: '退出登录' })).toBeTruthy()
    await act(async () => { d.release() })
    await screen.findByText('加载失败')
    expect(screen.getByRole('button', { name: '退出登录' })).toBeTruthy()
  })

  it('没有可见项目不拦整页（首页等照常渲染）', async () => {
    backend({ '/integrated-projects': () => json({}) })
    await signIn('u', 'pw', true)
    mount(createElement(OrgGate, null, child))
    await screen.findByText('设备页内容')
  })

  it('mock 模式首屏同步渲染（截图不变的前提）', () => {
    setConfig({ dataSource: 'mock' })
    localStorage.setItem('hjc-auth', JSON.stringify({ username: 'cosyhome', role: 'dealer' }))
    mount(createElement(OrgGate, null, child))
    expect(screen.getByText('设备页内容')).toBeTruthy()
  })
})

/** Layout + 一个子路由（不截图，只断言结构） */
function mountLayout(path: string) {
  const client = createQueryClient()
  const page = (name: string) => createElement('div', null, name + '页内容')
  return Object.assign(render(createElement(QueryClientProvider, { client }, createElement(AppProvider, null,
    createElement(Router, { initialEntries: [path] }, createElement(Routes, null,
      createElement(Route, { element: createElement(Layout) },
        createElement(Route, { path: '/home', element: page('首页') }),
        createElement(Route, { path: '/sensors', element: page('传感器') }),
      )))))), { client })
}

describe('Layout（真实数据形状）', () => {
  it('侧栏项目切换：一个项目属于两个集成项目时只出现一次，不显示 code，但能按 code 搜到', async () => {
    backend()
    await signIn('u', 'pw', true)
    mountLayout('/home')
    await screen.findByText('首页页内容')
    await act(async () => { fireEvent.click(screen.getByText('当前项目').closest('[role="button"]')!) })
    const input = await screen.findByRole('combobox', { name: '搜索要切换的项目' })
    expect(document.activeElement).toBe(input) // 打开即聚焦搜索框
    await act(async () => { fireEvent.change(input, { target: { value: '科希家' } }) }) // 按经销商名搜
    const list = screen.getByRole('listbox', { name: '切换当前项目' })
    expect(within(list).getAllByText('测试项目0829')).toHaveLength(1) // p1 在 g1、g2 里，只列一次
    expect(list.textContent).not.toContain('240829001') // S13：不显示项目 code / id
    await act(async () => { fireEvent.change(input, { target: { value: '240829001' } }) })
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('测试项目0829')])
    // 侧栏「当前项目」卡片只有名称和在线状态
    expect(screen.getByText('当前项目').closest('[role="button"]')!.textContent).not.toContain('240829001')
    expect(screen.queryByText('p1')).toBeNull()
  })

  it('顶栏搜索：按 code 搜得到，组名列出全部所属集成项目', async () => {
    backend()
    await signIn('u', 'pw', true)
    mountLayout('/home')
    await screen.findByText('首页页内容')
    await act(async () => { fireEvent.change(screen.getByPlaceholderText('搜索项目名称 / 项目ID'), { target: { value: '240829' } }) })
    expect(await screen.findByText(/五恒集成项目、单机版/)).toBeTruthy()
  })

  it('没有可见项目：首页照常渲染；设备页显示空态、不挂载页面，也不显示离线', async () => {
    backend({ '/integrated-projects': () => json({}) })
    await signIn('u', 'pw', true)
    const r = mountLayout('/home')
    await screen.findByText('首页页内容')
    expect(screen.getByText('暂无可用项目')).toBeTruthy() // 侧栏
    expect(screen.queryByText('离线')).toBeNull()
    r.unmount()
    mountLayout('/sensors')
    await screen.findAllByText('暂无可用项目')
    expect(screen.queryByText('传感器页内容')).toBeNull()
    // 面包屑不渲染空的项目名链接：只剩「集成项目」一个链接
    expect([...document.querySelectorAll('.crumbs a')].map((a) => a.textContent)).toEqual(['集成项目'])
    expect(screen.queryByRole('alert')).toBeNull() // 离线横幅是 role=alert
    expect(screen.queryByText('离线')).toBeNull()
  })

  it('有项目且离线时照常显示离线横幅（门控不影响真实离线）；设备页显示空态，不挂载页面（S11）', async () => {
    localStorage.setItem('hjc-project', 'p3')
    backend()
    await signIn('u', 'pw', true)
    mountLayout('/sensors')
    expect(await screen.findByText('项目离线，暂无数据')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('项目离线')
    // S13 走查 P6：不显示 control_screen_id（型号 id，不是屏号），只写「控制屏未连接」
    expect(screen.getByRole('alert').textContent).toContain('控制屏未连接，暂时读不到设备数据，也无法下发控制。')
    expect(screen.getByRole('alert').textContent).not.toContain('667b7cc6')
    expect(screen.queryByText('传感器页内容')).toBeNull()
  })
})

describe('/distributors 失败但其他成功', () => {
  it('Groups：经销商选择处显示错误和重试，「平台」分组仍可选并显示其集成项目；重试成功后出现真实经销商', async () => {
    let fail = true
    backend({
      '/distributors': () => (fail ? text('no permission', 403) : json({ distributor_entities: [{ id: 'D1', name: '科希家研发苏州main' }] })),
      '/integrated-projects': () => json({ entities: [...GROUPS, { id: 'g0', code: '1', name: '平台建的集成项目', project_ids: ['p3'] }] }),
    })
    await signIn('u', 'pw', true)
    mount(createElement(Groups))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('经销商列表加载失败')
    expect((await screen.findAllByText('平台建的集成项目')).length).toBeGreaterThan(0)
    fail = false
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: '重试' })) })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(await screen.findByText(/科希家研发苏州main/, { selector: '.sub' })).toBeTruthy()
  })

  it('Control：经销商选择处显示错误和重试', async () => {
    backend({ '/distributors': () => text('no permission', 403) })
    await signIn('u', 'pw', true)
    mount(createElement(Control))
    // 这个假后端没有执行记录接口（403）：页面另有一条「执行记录加载失败」，这里只看经销商那条
    const alert = (await screen.findAllByRole('alert')).find((a) => a.textContent!.includes('经销商列表加载失败'))!
    expect(alert).toBeTruthy()
    expect(within(alert).getByRole('button', { name: '重试' })).toBeTruthy()
  })
})

describe('Home（真实平台账号、组织范围为空）', () => {
  it('不显示演示数据的常用项目卡片，也不会把演示 id 写进当前项目存储', async () => {
    backend({ '/integrated-projects': () => json({}), '/ctrl/projects': () => json({}), '/projects/frequent': () => json({}), '/me': () => json({ user_entity: { id: 'admin-1', name: '测试' }, permission_paths: ['/v1/projects/frequent'] }) })
    await signIn('u', 'pw', true)
    const { container } = mount(createElement(Home))
    await screen.findByText('暂无常用项目', {}, { timeout: 3000 })
    // 演示数据里管理员的常用项目（西溪蝶园 3号、河西府 会所新风等）一个都不出现
    expect(container.textContent).not.toMatch(/西溪蝶园|河西府|朝阳壹号院|PRJ-/)
    expect(container.querySelectorAll('.proj-card').length).toBe(0)
    expect(localStorage.getItem('hjc-project')).toBeNull()
  })
})

describe('侧栏菜单键盘导航（重复项去重）', () => {
  const highlighted = () => document.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')
  const key = async (k: string) => { await act(async () => { fireEvent.keyDown(document.activeElement!, { key: k }) }) }

  it('键盘打开 → 搜索 → 方向键 → 回车：高亮与 aria-activedescendant 一致，重复项只经过一次', async () => {
    localStorage.setItem('hjc-project', 'p3')
    backend()
    await signIn('u', 'pw', true)
    const { client } = mountLayout('/home')
    await screen.findByText('首页页内容')
    await waitFor(() => expect(client.getQueryState(['org', 'user:admin-1', 'dealers'])?.status).toBe('success'))
    const trigger = screen.getByText('当前项目').closest<HTMLElement>('[role="button"]')!
    trigger.focus()
    await act(async () => { fireEvent.keyDown(trigger, { key: 'Enter' }) })
    const input = await screen.findByRole('combobox', { name: '搜索要切换的项目' })
    expect(document.activeElement).toBe(input)
    await act(async () => { fireEvent.change(input, { target: { value: '科希家' } }) })
    // 项目列表顺序 p1, p2, p3，每个只一次；输入时高亮第一条命中
    await waitFor(() => expect(highlighted()?.textContent).toContain('测试项目0829'))
    expect(screen.getAllByRole('option')).toHaveLength(3)
    expect(input.getAttribute('aria-activedescendant')).toBe(highlighted()!.id)
    await key('ArrowDown')
    expect(highlighted()?.textContent).toContain('独立空气系统测试')
    await key('ArrowDown')
    expect(highlighted()?.textContent).toContain('科希家办公室')
    await key('ArrowUp')
    expect(highlighted()?.textContent).toContain('独立空气系统测试')
    expect(input.getAttribute('aria-activedescendant')).toBe(highlighted()!.id)
    await key('Enter')
    expect(localStorage.getItem('hjc-project')).toBe('p2')
  })
})

describe('Groups「查看数据」：按经销商取的集成项目比全量缓存新', () => {
  const P4 = { id: 'p4', code: '261124001', name: '新加的项目', app_code: '1', online: true }
  const NEW_G1 = { ...GROUPS[0], project_ids: ['p1', 'p3', 'p4'] }
  /** 全量集成项目（不带 distributor_id）：第一次返回旧版本（g1 里还没有 p4），之后返回新版本；可以挂起后面的返回 */
  function setup() {
    let full = 0
    let gate: Promise<void> = Promise.resolve()
    let release = () => {}
    backend({
      '/ctrl/projects': () => json({ project_entities: [...PROJECTS, P4] }),
      '/integrated-projects': async (c) => {
        const body = (c.body ?? {}) as Record<string, unknown>
        if (body.distributor_id) return json({ entities: [NEW_G1, ...GROUPS.slice(1)] })
        full += 1
        if (full === 1) return json({ entities: GROUPS })
        await gate
        return json({ entities: [NEW_G1, ...GROUPS.slice(1)] })
      },
    })
    return {
      fullCalls: () => full,
      hold: () => { gate = new Promise((r) => { release = r }) },
      release: () => release(),
    }
  }
  function mountGroups() {
    const client = createQueryClient()
    return render(createElement(QueryClientProvider, { client }, createElement(AppProvider, null,
      createElement(Router, { initialEntries: ['/groups'] }, createElement(Routes, null,
        createElement(Route, { path: '/groups', element: createElement(Groups) }),
        createElement(Route, { path: '/sensors', element: createElement('div', null, '传感器页内容') }),
      )))))
  }
  const clickView = async (name: string) => {
    const row = (await screen.findByText(name)).closest('tr')!
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: /查看数据/ })) })
  }
  // Sonner 在下一个宏任务里才把 toast 放进列表，断言出现要等一下
  const toasts = () => document.querySelector('[data-sonner-toaster]')?.textContent ?? ''

  it('范围外：同步失败、提示稍后重试、不跳转、不写存储，并在后台刷新一次；刷新到达后再点一次成功', async () => {
    const be = setup()
    await signIn('u', 'pw', true)
    mountGroups()
    await screen.findByText('新加的项目')
    expect(be.fullCalls()).toBe(1)
    be.hold() // 让后台刷新先挂着：失败提示必须是同步给出的，不等刷新
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await clickView('新加的项目')
    await waitFor(() => expect(toasts()).toContain('项目列表正在刷新，请稍后重试'))
    expect(toasts()).not.toContain('已进入')
    expect(screen.queryByText('传感器页内容')).toBeNull()
    expect(localStorage.getItem('hjc-project')).toBeNull()
    expect(be.fullCalls()).toBe(2) // 触发了一次后台刷新
    // 刷新结果到达：只更新数据，不提交选择
    await act(async () => { be.release(); await new Promise((r) => setTimeout(r, 20)) })
    expect(localStorage.getItem('hjc-project')).toBeNull()
    expect(screen.queryByText('传感器页内容')).toBeNull()
    warn.mockRestore()
    // 用户再点一次：按新数据判断，成功
    await clickView('新加的项目')
    await screen.findByText('传感器页内容')
    expect(localStorage.getItem('hjc-project')).toBe('p4')
    await waitFor(() => expect(toasts()).toContain('已进入「新加的项目」'))
  })
})
