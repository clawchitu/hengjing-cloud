// 两处「故障报警」页（演示数据模式，不连后端）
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
