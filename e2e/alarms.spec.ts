// 两处「故障报警」页（演示数据模式，不连后端）
import type { Page } from '@playwright/test'
import { expect, settle, shot, test } from './fixtures'

// fixtures 默认是 empty；空串是正常的演示报警
const scene = (s: string) => `window.__HJC_MOCK_ALARMS__ = ${JSON.stringify(s)}`

test('所有项目：有数据（含未结束、未知项目）', async ({ page, login }) => {
  await page.addInitScript(scene(''))
  await login('admin')
  await page.goto('/alarms')
  await shot(page, 'alarms')
  await expect(page.locator('tbody tr')).toHaveCount(20)
  await expect(page.getByText('未知项目')).toBeVisible()
})

test('所有项目：1280 宽时不横向溢出', async ({ page, login }) => {
  await page.addInitScript(scene(''))
  await page.setViewportSize({ width: 1280, height: 900 })
  await login('admin')
  await page.goto('/alarms')
  await shot(page, 'alarms-1280')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1280)
})

for (const [s, text] of [['empty', '暂无故障报警'], ['error', '加载失败']]) {
  test(`所有项目：${text}`, async ({ page, login }) => {
    await page.addInitScript(scene(s))
    await login('admin')
    await page.goto('/alarms')
    await shot(page, `alarms-${s}`)
    await expect(page.locator('.list-state')).toContainText(text)
  })
}

const PROJECT: [name: string, project: string, s: string, text: string][] = [
  ['data', 'PRJ-10241', '', '面板通讯中断'],
  ['offline', 'PRJ-10244', '', '网关'],
  ['empty', 'PRJ-10242', '', '当前没有未结束的故障'],
  ['error', 'PRJ-10241', 'error', '加载失败'],
]
for (const [name, project, s, text] of PROJECT) {
  test(`项目内：${name}`, async ({ page, login }) => {
    await page.addInitScript(scene(s))
    await login('dealer', project)
    await page.goto('/project-alarms')
    await shot(page, `project-alarms-${name}`)
    await expect(page.locator('.main .page')).toContainText(text)
  })
}

test('菜单角标：所有项目和当前项目各自的条数', async ({ page, login }) => {
  await page.addInitScript(scene(''))
  await login('dealer', 'PRJ-10241')
  await page.goto('/home')
  await settle(page)
  const links = page.locator('.sidebar').getByRole('link', { name: /故障报警/ })
  await expect(links.nth(0)).toHaveAccessibleName('故障报警 当前 4 条故障')
  await expect(links.nth(1)).toHaveAccessibleName('故障报警 当前 3 条故障')
  await expect.soft(page.locator('.sidebar')).toHaveScreenshot('alarm-badges.png')
})

// ---- 筛选（演示数据的接口按和测试服一样的口径筛，见 src/mock/alarms.ts）。时钟是停住的，每一步操作后用 settle 推进 ----
/** 打开项目下拉，输入 query 过滤，回车选第一条命中 */
const chooseProject = async (page: Page, query: string) => {
  await page.getByRole('button', { name: /^项目 / }).click()
  await settle(page)
  await page.getByRole('combobox', { name: '查找项目' }).fill(query)
  await settle(page)
  await page.getByRole('combobox', { name: '查找项目' }).press('Enter')
  await settle(page)
}
const pick = async (page: Page, label: string, option: string) => {
  await page.getByRole('combobox', { name: label }).click()
  await settle(page)
  await page.getByRole('option', { name: option }).click()
  await settle(page)
}
const sub = (page: Page) => page.locator('.page-head .sub')

test('所有项目：三项筛选叠加，条数和分页跟着变；重置回到全部', async ({ page, login }) => {
  await page.addInitScript(scene(''))
  await login('admin')
  await page.goto('/alarms')
  await settle(page)
  await expect(sub(page)).toHaveText('共 35 条')
  await page.getByRole('button', { name: '2', exact: true }).click()
  await settle(page)
  await expect(page.locator('.pages .on')).toHaveText('2')
  await pick(page, '结束状态', '结束状态：未结束')
  await expect(sub(page)).toHaveText('筛选出 5 条')
  await expect(page.locator('tbody tr')).toHaveCount(5)
  await expect(page.locator('tbody tr.row-alert')).toHaveCount(5)
  await chooseProject(page, 'PRJ-10241')
  await expect(sub(page)).toHaveText('筛选出 3 条')
  await pick(page, '开始时间', '开始时间：近 7 天')
  await expect(sub(page)).toHaveText('筛选出 2 条')
  await shot(page, 'alarms-filtered')
  await pick(page, '开始时间', '开始时间：今天')
  await page.getByRole('button', { name: '重置' }).click()
  await settle(page)
  await expect(sub(page)).toHaveText('共 35 条')
  await expect(page.locator('.pages .on')).toHaveText('1')
  await expect(page.getByRole('button', { name: /^项目 / })).toHaveText('全部项目')
  await expect(page.getByRole('button', { name: '重置' })).toHaveCount(0)
})

test('所有项目：筛不到、项目下拉里没有命中、起晚于止，说法各不相同', async ({ page, login }) => {
  await page.addInitScript(scene(''))
  await login('admin')
  await page.goto('/alarms')
  await settle(page)
  await chooseProject(page, 'PRJ-10242')
  await pick(page, '结束状态', '结束状态：未结束')
  await expect(page.locator('.list-state')).toContainText('没有符合条件的故障报警')
  await shot(page, 'alarms-filter-empty')
  // 下拉里输入只在已有项目里过滤：输一半能列出几个，输一个没有的写明，不发查询
  await page.getByRole('button', { name: /^项目 / }).click()
  await settle(page)
  await page.getByRole('combobox', { name: '查找项目' }).fill('PRJ-1024')
  await settle(page)
  await expect(page.getByRole('listbox', { name: '可选项目' }).getByRole('option')).not.toHaveCount(0)
  await shot(page, 'alarms-project-pick')
  await page.getByRole('combobox', { name: '查找项目' }).fill('PRJ-9')
  await settle(page)
  await expect(page.getByText('没有名称或项目 ID 包含「PRJ-9」的项目')).toBeVisible()
  await page.keyboard.press('Escape')
  await settle(page)
  await page.getByRole('button', { name: '重置' }).click()
  await settle(page)
  await pick(page, '开始时间', '开始时间：自定义')
  await page.getByLabel('开始日期').fill('2026-12-05')
  await settle(page)
  await page.getByLabel('结束日期').fill('2026-12-01')
  await settle(page)
  await expect(page.getByRole('alert')).toHaveText('开始日期不能晚于结束日期')
  await expect(page.locator('tbody tr')).toHaveCount(0)
  await shot(page, 'alarms-filter-invalid')
})

test('所有项目：最窄的 1280 宽，筛选项全开也不把页面撑宽', async ({ page, login }) => {
  // 整站最窄 1280（body 的 min-width），更窄的屏幕是横向滚动，不是另一套排版
  await page.addInitScript(scene(''))
  await page.setViewportSize({ width: 1280, height: 900 })
  await login('admin')
  await page.goto('/alarms')
  await settle(page)
  await chooseProject(page, 'PRJ-10241')
  await pick(page, '结束状态', '结束状态：未结束')
  await pick(page, '开始时间', '开始时间：自定义')
  await page.getByLabel('开始日期').fill('2026-12-05')
  await page.getByLabel('结束日期').fill('2026-12-01')
  await settle(page)
  const bar = page.getByRole('search', { name: '筛选故障报警' })
  await expect(bar.getByRole('alert')).toBeVisible()
  const box = (await bar.boundingBox())!
  for (const el of await bar.locator('input, [role=combobox], button, [role=alert]').all()) {
    const b = (await el.boundingBox())!
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1280)
  await shot(page, 'alarms-filters-1280')
})

test('经销商账号：项目下拉里只有自己的项目，别家的搜不到', async ({ page, login }) => {
  await page.addInitScript(scene(''))
  await login('dealer')
  await page.goto('/alarms')
  await settle(page)
  await expect(page.locator('tbody tr').first()).toBeVisible()
  const total = await sub(page).textContent()
  await page.getByRole('button', { name: /^项目 / }).click()
  await settle(page)
  await page.getByRole('combobox', { name: '查找项目' }).fill('PRJ-50103') // 别的经销商的项目，平台账号的下拉里有
  await settle(page)
  await expect(page.getByText('没有名称或项目 ID 包含「PRJ-50103」的项目')).toBeVisible()
  await page.keyboard.press('Escape')
  await settle(page)
  await expect(sub(page)).toHaveText(total!)
})

test('项目内：默认未结束；选「全部」多一列结束时间；角标不跟着筛选变', async ({ page, login }) => {
  await page.addInitScript(scene(''))
  await login('dealer', 'PRJ-10241')
  await page.goto('/project-alarms')
  await settle(page)
  await expect(page.getByRole('button', { name: /^项目 / })).toHaveCount(0)
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await expect(page.locator('th')).toHaveText(['设备信息', '故障详情', '开始时间'])
  await pick(page, '结束状态', '结束状态：全部')
  await expect(page.locator('tbody tr')).toHaveCount(5)
  await expect(page.locator('th')).toHaveText(['设备信息', '故障详情', '开始时间', '结束时间'])
  await expect(page.locator('tbody tr.row-alert')).toHaveCount(3)
  await shot(page, 'project-alarms-all')
  await expect(page.locator('.sidebar').getByRole('link', { name: /故障报警/ }).nth(1)).toHaveAccessibleName('故障报警 当前 3 条故障')
  await pick(page, '开始时间', '开始时间：今天')
  await expect(sub(page)).toContainText('所选时间内开始的故障 1 条')
  await page.getByRole('button', { name: '重置' }).click()
  await settle(page)
  await expect(page.locator('tbody tr')).toHaveCount(3)
})
