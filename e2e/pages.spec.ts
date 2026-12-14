import { expect, shot, test } from './fixtures'

const PAGES = ['home', 'groups', 'control', 'sensors', 'thermostat', 'fresh-air', 'connections']

// 登录页（经销商和管理员共用同一个页面）
test('login', async ({ page }) => {
  await page.goto('/login')
  await expect(page.locator('input[autocomplete=username]')).toBeVisible()
  await shot(page, 'login', { h1: false })
})

// 操作日志（H3）：第 1 页（含失败记录、未知结果、未知项目、长内容、折叠）、展开后、最后一页
test('logs', async ({ page, login }) => {
  await login('dealer')
  await page.goto('/logs')
  await page.clock.runFor(500)
  await expect(page.locator('.logs-table tbody tr')).toHaveCount(20)
  await shot(page, 'dealer-logs')
  await page.getByRole('button', { name: /展开其余/ }).click()
  await shot(page, 'dealer-logs-expanded')
  await page.locator('.pager button', { hasText: /^3$/ }).click()
  await page.clock.runFor(500)
  await expect(page.locator('.logs-table tbody tr')).toHaveCount(7)
  await shot(page, 'dealer-logs-last-page')
})

// 集成项目的项目列表：「滤网到期」筛选（12/14 需求；演示数据里 GRP-SH-001 的 B栋 寿命 0%）
test('groups 滤网到期', async ({ page, login }) => {
  await login('dealer')
  await page.goto('/groups')
  await page.clock.runFor(500)
  await page.getByRole('combobox', { name: '滤网' }).click()
  await page.getByRole('option', { name: '滤网到期' }).click()
  await page.clock.runFor(500)
  await expect(page.getByRole('cell', { name: '朝阳壹号院 B栋' })).toBeVisible()
  await expect(page.getByRole('cell', { name: '朝阳壹号院 A栋' })).toHaveCount(0)
  await shot(page, 'dealer-groups-filter-expired')
})

// 修改密码页和顶栏用户菜单（H2）
test('password', async ({ page, login }) => {
  await login('dealer')
  await page.goto('/password')
  await shot(page, 'dealer-password')
  await page.locator('.topbar .user-btn').click()
  await expect(page.getByRole('menu')).toBeVisible()
  await shot(page, 'dealer-user-menu')
})

for (const role of ['dealer', 'admin'] as const) {
  test.describe(`${role} 主要页面`, () => {
    for (const p of PAGES) {
      test(p, async ({ page, login }) => {
        await login(role)
        await page.goto(`/${p}`)
        await shot(page, `${role}-${p}`)
      })
    }
  })
}

// 关键状态：不同能力的项目（经销商视角）
const STATES: [string, string][] = [
  ['PRJ-10242', 'mixed-sensors'],
  ['PRJ-10243', 'no-pm-co2'],
  ['PRJ-10252', 'standalone12'],
  ['PRJ-30057', 'standalone12-mode6'],
  ['PRJ-10244', 'offline'],
]
for (const [id, tag] of STATES) {
  for (const p of ['sensors', 'thermostat', 'fresh-air', 'connections']) {
    test(`state ${tag} ${p}`, async ({ page, login }) => {
      await login('dealer', id)
      await page.goto(`/${p}`)
      await shot(page, `state-${tag}-${p}`)
      if (tag === 'offline') await expect(page.locator('.offline-banner')).toBeVisible()
      if (tag === 'standalone12' && p === 'thermostat') await expect(page.getByText('该项目无房间温控面板')).toBeVisible()
    })
  }
}

test('已移除的旧路径回到首页', async ({ page, login }) => {
  await login('dealer')
  for (const dead of ['alarm-center', 'meters', 'realtime', 'params']) {
    await page.goto(`/${dead}`)
    await page.clock.runFor(500)
    await expect(page).toHaveURL(/\/home$/)
  }
})

// 系统设置没有接口支撑（Q12），入口与路由都已去掉：直接访问 /settings 回到首页，侧栏不再有该入口
for (const role of ['dealer', 'admin'] as const) {
  test(`${role} 访问 /settings 回到首页，侧栏无「系统设置」`, async ({ page, login }) => {
    await login(role)
    await page.goto('/settings')
    await page.clock.runFor(500)
    await expect(page).toHaveURL(/\/home$/)
    await expect(page.locator('.sidebar .nav-item', { hasText: '欢迎首页' })).toBeVisible()
    await expect(page.locator('.sidebar')).not.toContainText('系统设置')
    await expect(page.locator('.sidebar a[href="/settings"]')).toHaveCount(0)
  })
}

// 12/8 返工 P2：三个新菜单入口在真实路由表里可用鼠标点、也可用键盘（聚焦后回车）进入，到达各自的页面
const NEW_ENTRIES: [string, string, string][] = [
  ['.nav-main ', '故障报警', '/alarms'],
  ['.nav-main ', '操作日志', '/logs'],
  ['.sb-scroll > ', '故障报警', '/project-alarms'],
]
for (const how of ['点击', '键盘'] as const) {
  for (const [scope, label, path] of NEW_ENTRIES) {
    test(`新菜单入口 ${path}（${how}）`, async ({ page, login }) => {
      await login('dealer')
      await page.goto('/home')
      const link = page.locator(`.sidebar ${scope}a.nav-item[href="${path}"]`)
      await expect(link).toHaveText(label)
      if (how === '点击') await link.click()
      else { await link.focus(); await expect(link).toBeFocused(); await page.keyboard.press('Enter') }
      await page.clock.runFor(500)
      await expect(page).toHaveURL(new RegExp(`${path}$`))
      await expect(page.locator('.main h1')).toHaveText(label)
      await expect(page.locator('.crumbs .cur')).toHaveText(label)
      await expect(link).toHaveClass(/active/)
      if (path === '/logs') await expect(page.locator('.main .logs-table')).toBeVisible()
      else await expect(page.locator('.main .page')).toContainText(path === '/alarms' ? '暂无故障报警' : '当前没有未结束的故障')
    })
  }
}
