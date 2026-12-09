// 操作日志页（演示数据模式；不连真实后端，不截图。截图在 pages.spec.ts）
import { expect, test } from './fixtures'

const tick = (page: import('@playwright/test').Page) => page.clock.runFor(500)

test.describe('操作日志', () => {
  test.beforeEach(async ({ page, login }) => {
    await login('dealer')
    await page.goto('/logs')
    await page.clock.runFor(500)
    await expect(page.locator('.logs-table tbody tr')).toHaveCount(20)
  })

  test('表头五列；筛选控件只有项目 ID 搜索；副标题和分页写明总数', async ({ page }) => {
    await expect(page.locator('.logs-table thead')).toContainText('操作时间')
    for (const h of ['操作人', '对应项目', '操作内容', '返回结果']) await expect(page.locator('.logs-table thead')).toContainText(h)
    await expect(page.locator('.main .page').getByRole('combobox')).toHaveCount(0)
    await expect(page.locator('.main .page input')).toHaveCount(1)
    await expect(page.getByRole('textbox', { name: '项目 ID' })).toBeVisible()
    await expect(page.locator('.page-head .sub')).toHaveText('共 47 条')
    await expect(page.locator('.pager')).toContainText('共 47 条，显示 1-20')
  })

  test('一条记录多个操作分行显示，各有结果；失败显示原因，这一行有红色竖线', async ({ page }) => {
    const row = page.locator('.logs-table tbody tr').first()
    await expect(row).toHaveClass(/has-fail/)
    await expect(row.locator('td').nth(0)).toHaveText('2026-01-15 09:40:00')
    await expect(row.locator('td').nth(1)).toHaveText('张建国')
    await expect(row.locator('td').nth(2)).toContainText('朝阳壹号院 A栋')
    const items = row.locator('.logs-items > div')
    await expect(items).toHaveText(['系统开关：开', '成功', '运行模式：制热', '成功', '客厅温度：22设备离线', '失败'])
    await expect(row.locator('.reason')).toHaveText('设备离线')
  })

  test('操作人为空显示「—」；没有结果的操作显示「未知」；对不上的项目显示「未知项目」；失败没给原因显示「未返回原因」', async ({ page }) => {
    const rows = page.locator('.logs-table tbody tr')
    await expect(rows.nth(1).locator('td').nth(1)).toHaveText('—')
    await expect(rows.nth(1).locator('.logs-items > div').nth(3)).toHaveText('未知')
    await expect(rows.nth(3).locator('td').nth(2)).toHaveText('未知项目')
    await expect(rows.nth(3).locator('.reason')).toHaveText('未返回原因')
    // 没有任何操作内容的记录
    await expect(rows.nth(5).locator('td').nth(3)).toHaveText('—')
  })

  test('操作内容里的换行和连续空格照原样呈现，不折叠', async ({ page }) => {
    const text = page.locator('.logs-table tbody tr').nth(6).locator('.logs-text')
    expect(await text.evaluate((n) => n.textContent)).toBe('定时任务：\n  工作日 08:00 开\n  工作日 18:00 关')
    expect(await text.evaluate((n) => getComputedStyle(n).whiteSpace)).toBe('pre-wrap')
    // 三行文字占三行（没有被并成一行）
    const h = (i: number) => page.locator('.logs-table tbody tr').nth(i).locator('.logs-text').first().evaluate((n) => n.getBoundingClientRect().height)
    expect(await h(6)).toBeGreaterThan((await h(7)) * 2.5)
  })

  test('超过 8 条操作先折叠，按钮写明还有几条、含几条失败；点开后全部显示', async ({ page }) => {
    const row = page.locator('.logs-table tbody tr').nth(4)
    await expect(row.locator('.logs-items .inline-flex')).toHaveCount(8)
    const more = row.getByRole('button', { name: '展开其余 3 条（含 1 条失败）' })
    await more.focus(); await page.keyboard.press('Enter')
    await expect(row.locator('.logs-items .inline-flex')).toHaveCount(11)
    await expect(row.getByRole('button', { name: /展开其余/ })).toHaveCount(0)
    await expect(row.locator('.reason')).toHaveText('控制屏未应答')
  })

  test('翻页：下一页、点页码、上一页；首页上一页禁用、末页下一页禁用', async ({ page }) => {
    const prev = page.getByRole('button', { name: '上一页' }), next = page.getByRole('button', { name: '下一页' })
    await expect(prev).toBeDisabled()
    await next.click(); await tick(page)
    await expect(page.locator('.pager')).toContainText('显示 21-40')
    await expect(page.locator('.pager button[aria-current=page]')).toHaveText('2')
    await page.locator('.pager button', { hasText: /^3$/ }).click(); await tick(page)
    await expect(page.locator('.pager')).toContainText('显示 41-47')
    await expect(page.locator('.logs-table tbody tr')).toHaveCount(7)
    await expect(next).toBeDisabled()
    await prev.click(); await tick(page)
    await expect(page.locator('.pager')).toContainText('显示 21-40')
  })

  test('项目 ID：点「搜索」只看这个项目，回到第 1 页；别家的项目 ID 不查；「重置」回到全部', async ({ page }) => {
    await page.getByRole('button', { name: '下一页' }).click(); await tick(page)
    await page.getByRole('textbox', { name: '项目 ID' }).fill('PRJ-10241')
    await page.getByRole('button', { name: '搜索' }).click(); await tick(page)
    await expect(page.locator('.page-head .sub')).toHaveText('筛选出 7 条')
    await expect(page.locator('.logs-table tbody tr')).toHaveCount(7)
    await expect(page.locator('.logs-table tbody tr td:nth-child(3)')).toHaveText(Array(7).fill(/朝阳壹号院 A栋/))
    // 别家经销商的项目（这个演示经销商账号看不到）
    await page.getByRole('textbox', { name: '项目 ID' }).fill('PRJ-50103')
    await page.getByRole('textbox', { name: '项目 ID' }).press('Enter'); await tick(page)
    await expect(page.locator('.list-state')).toContainText('没有项目 ID 为「PRJ-50103」的项目')
    await expect(page.locator('.page-head .sub')).toHaveText('未查询')
    await page.getByRole('button', { name: '重置' }).click(); await tick(page)
    await expect(page.locator('.page-head .sub')).toHaveText('共 47 条')
    await expect(page.locator('.pager')).toContainText('显示 1-20')
  })

  test('刷新按钮：重新请求当前页，停在这一页', async ({ page }) => {
    await page.getByRole('button', { name: '下一页' }).click(); await tick(page)
    await page.getByRole('button', { name: '刷新' }).click()
    await page.clock.runFor(500)
    await expect(page.locator('.pager')).toContainText('显示 21-40')
    await expect(page.locator('.logs-table tbody tr')).toHaveCount(20)
  })
})
