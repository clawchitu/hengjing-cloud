// @vitest-environment jsdom
// 菜单入口（12/8 返工 P2）和按应用类型隐藏菜单（H7，后端 12/8：app_code 8 没有新风机菜单、有房间温控面板）。
// 真实接口形状 + 假后端，不连真实后端。
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setConfig } from '../api/config'
import { __resetHttpForTests } from '../api/http'
import { createQueryClient } from '../api/query'
import { __resetSessionForTests, signIn } from '../api/session'
import { clearTokens } from '../api/tokens'
import { fakeBackend, json } from '../api/__tests__/helpers'
import { AppProvider } from '../app/store'
import { OrgGate } from '../app/OrgGate'
import { capabilitiesOf } from '../data/org/capabilities'
import { __resetCurrentForTests } from '../data/org/current'
import { __resetSessionViewForTests } from '../data/session'
import Alarms from '../pages/Alarms'
import Logs from '../pages/Logs'
import ProjectAlarms from '../pages/ProjectAlarms'
import Layout, { NAV_MAIN, NAV_PROJECT, projectNavFor } from './Layout'

beforeAll(() => {
  window.scrollTo = () => {}
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub, n: 1 }))}.s`
const P1 = { id: 'p1', code: '240829001', name: '测试项目0829', app_code: '1', online: true }
const P12 = { id: 'p12', code: '260911001', name: '独立空气系统测试', app_code: '12', online: true }
const P8 = { id: 'p8', code: '230101001', name: '空气单机测试', app_code: '8', online: true }
const P8OFF = { id: 'p8off', code: '230101002', name: '空气单机离线', app_code: '8' }
const POFF = { id: 'poff', code: '221031001', name: '科希家办公室', app_code: '1' }
const PNONE = { id: 'pnone', code: '221031009', name: '类型缺失', online: true }
const ALL = [P1, P12, P8, P8OFF, POFF, PNONE]

function backend() {
  return fakeBackend({
    '/auth/login': () => json({ access_token: jwt('admin-1'), refresh_token: 'R1', expires_in: 7200 }),
    '/me': () => json({ user_entity: { id: 'admin-1', name: '测试' }, permission_paths: [] }),
    '/ctrl/projects': () => json({ project_entities: ALL }),
    '/integrated-projects': () => json({ entities: [{ id: 'g1', code: '2', name: '五恒集成项目', distributor_id: 'D1', project_ids: ALL.map((p) => p.id) }] }),
    '/distributors': () => json({ distributor_entities: [{ id: 'D1', name: '测试经销商' }] }),
    '/apps': () => json({}),
  })
}
const page = (text: string) => createElement('div', { 'data-testid': 'page' }, text)
async function open(project: { id: string }, path: string) {
  localStorage.setItem('hjc-project', project.id)
  await signIn('u', 'pw', true)
  render(createElement(QueryClientProvider, { client: createQueryClient() }, createElement(AppProvider, null,
    createElement(MemoryRouter, { initialEntries: [path] },
      createElement(Routes, null,
        createElement(Route, { element: createElement(OrgGate, null, createElement(Layout)) },
          createElement(Route, { path: '/home', element: page('首页内容') }),
          createElement(Route, { path: '/alarms', element: createElement(Alarms) }),
          createElement(Route, { path: '/logs', element: createElement(Logs) }),
          createElement(Route, { path: '/project-alarms', element: createElement(ProjectAlarms) }),
          createElement(Route, { path: '/sensors', element: page('传感器内容') }),
          createElement(Route, { path: '/thermostat', element: page('温控内容') }),
          createElement(Route, { path: '/fresh-air', element: page('新风内容') }),
          createElement(Route, { path: '/connections', element: page('连接内容') }),
        ))))))
  await screen.findByText('主菜单')
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
}
const sidebar = () => document.querySelector('.sidebar') as HTMLElement
const navLabels = () => [...sidebar().querySelectorAll('.sb-scroll a.nav-item')].map((a) => [a.textContent, a.getAttribute('href')])

beforeEach(() => {
  setConfig({ apiBase: '/api', apiEnv: 'test', dataSource: 'real' })
  localStorage.clear(); sessionStorage.clear()
  __resetHttpForTests(); __resetSessionForTests(); __resetSessionViewForTests(); __resetCurrentForTests(); clearTokens()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setConfig(null) })

describe('菜单表', () => {
  it('主菜单 5 项：新增「故障报警」「操作日志」；项目数据 5 项：新增「故障报警」', () => {
    expect(NAV_MAIN.map((n) => [n.label, n.to])).toEqual([['欢迎首页', '/home'], ['集成项目', '/groups'], ['统一控制', '/control'], ['故障报警', '/alarms'], ['操作日志', '/logs']])
    expect(NAV_PROJECT.map((n) => [n.label, n.to])).toEqual([['室内空气传感器', '/sensors'], ['房间温控面板', '/thermostat'], ['新风除湿机', '/fresh-air'], ['故障报警', '/project-alarms'], ['设备连接状态', '/connections']])
  })
  it('路由前缀互不包含（面包屑按 startsWith 找当前页）', () => {
    const tos = [...NAV_MAIN, ...NAV_PROJECT].map((n) => n.to)
    for (const a of tos) for (const b of tos) if (a !== b) expect(a.startsWith(b), `${a} vs ${b}`).toBe(false)
  })
  it('按应用类型隐藏：只有 8 没有「新风除湿机」；1、9、12、缺失都有；「房间温控面板」菜单一直在', () => {
    for (const c of [1, 4, 9, 12, 0, undefined]) expect(projectNavFor(capabilitiesOf(c)).map((n) => n.to), String(c)).toEqual(NAV_PROJECT.map((n) => n.to))
    expect(projectNavFor(capabilitiesOf(8)).map((n) => n.to)).toEqual(['/sensors', '/thermostat', '/project-alarms', '/connections'])
    expect(projectNavFor(capabilitiesOf('8')).map((n) => n.to)).not.toContain('/fresh-air')
  })
  it('只有项目内「故障报警」标了离线可看', () => {
    expect(NAV_PROJECT.filter((n) => n.offlineOk).map((n) => n.to)).toEqual(['/project-alarms'])
  })
})

describe('侧栏渲染', () => {
  it('app_code 1：主菜单和项目数据各 5 个链接，都是可聚焦的 <a href>', async () => {
    backend()
    await open(P1, '/home')
    expect(navLabels()).toEqual([
      ['欢迎首页', '/home'], ['集成项目', '/groups'], ['统一控制', '/control'], ['故障报警', '/alarms'], ['操作日志', '/logs'],
      ['室内空气传感器', '/sensors'], ['房间温控面板', '/thermostat'], ['新风除湿机', '/fresh-air'], ['故障报警', '/project-alarms'], ['设备连接状态', '/connections'],
    ])
  })
  it.each([['12', P12], ['缺失', PNONE]])('app_code %s：「新风除湿机」照常显示', async (_n, p) => {
    backend()
    await open(p, '/home')
    expect(within(sidebar()).getByRole('link', { name: '新风除湿机' })).toBeTruthy()
  })
  it('app_code 8：没有「新风除湿机」，有「房间温控面板」', async () => {
    backend()
    await open(P8, '/home')
    expect(within(sidebar()).queryByRole('link', { name: '新风除湿机' })).toBeNull()
    expect(within(sidebar()).getByRole('link', { name: '房间温控面板' })).toBeTruthy()
    expect(navLabels()).toHaveLength(9)
  })
})

describe('app_code 8 直接打开 /fresh-air', () => {
  it('在线：显示「该项目没有新风除湿机」，页面不挂载', async () => {
    backend()
    await open(P8, '/fresh-air')
    expect(screen.getByText('该项目没有新风除湿机')).toBeTruthy()
    expect(screen.queryByTestId('page')).toBeNull()
  })
  it('离线：同样显示没有这一页，而不是「项目离线」', async () => {
    backend()
    await open(P8OFF, '/fresh-air')
    expect(screen.getByText('该项目没有新风除湿机')).toBeTruthy()
    expect(screen.queryByText('项目离线，暂无数据')).toBeNull()
  })
  it('8 的温控页照常挂载（有房间温控面板）', async () => {
    backend()
    await open(P8, '/thermostat')
    expect(screen.getByTestId('page').textContent).toBe('温控内容')
  })
  it.each([['1', P1], ['12', P12]])('app_code %s 的 /fresh-air 照常挂载', async (_n, p) => {
    backend()
    await open(p, '/fresh-air')
    expect(screen.getByTestId('page').textContent).toBe('新风内容')
  })
})

describe('占位页', () => {
  it.each([['/alarms', '故障报警'], ['/project-alarms', '故障报警']])('%s：标题「%s」、面包屑当前页一致，除组织数据外不发任何请求', async (path, title) => {
    const be = backend()
    await open(P1, path)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title)
    expect(document.querySelector('.crumbs .cur')!.textContent).toBe(title)
    expect(document.querySelector('.placeholder')!.textContent).toBe(`${title}功能开发中`)
    const paths = [...new Set(be.calls.map((c) => new URL(c.url, 'http://x').pathname.replace(/^\/api/, '')))]
    expect(paths.filter((p) => !['/auth/login', '/me', '/ctrl/projects', '/integrated-projects', '/distributors', '/apps', '/integrated-projects/stat', '/projects/frequent'].includes(p))).toEqual([])
  })
  it('主菜单的两页不带项目面包屑；项目内故障报警带项目名', async () => {
    backend()
    await open(P1, '/project-alarms')
    expect(document.querySelector('.crumbs')!.textContent).toContain('测试项目0829')
    expect(document.querySelector('.page-head .sub')!.textContent).toBe('测试项目0829 · 当前项目未结束的故障')
  })
})

describe('项目离线', () => {
  it('项目内「故障报警」离线时照常显示（例外）', async () => {
    backend()
    await open(POFF, '/project-alarms')
    expect(document.querySelector('.placeholder')!.textContent).toBe('故障报警功能开发中')
    expect(screen.queryByText('项目离线，暂无数据')).toBeNull()
  })
  it.each(['/sensors', '/thermostat', '/fresh-air', '/connections'])('%s 离线时仍是离线空态，页面不挂载', async (path) => {
    backend()
    await open(POFF, path)
    expect(screen.getByText('项目离线，暂无数据')).toBeTruthy()
    expect(screen.queryByTestId('page')).toBeNull()
  })
  it('主菜单的故障报警、操作日志不受当前项目离线影响', async () => {
    backend()
    await open(POFF, '/alarms')
    expect(document.querySelector('.placeholder')!.textContent).toBe('故障报警功能开发中')
    cleanup()
    await open(POFF, '/logs')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('操作日志')
    expect(screen.queryByText('项目离线，暂无数据')).toBeNull()
  })
})
