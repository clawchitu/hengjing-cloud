// 记住密码、顶栏用户菜单、修改密码页（演示数据模式；不连真实后端，不截图。截图在 pages.spec.ts）
import { expect, expectToast, test } from './fixtures'

const PW = 'demo-pass-0001'
const dump = () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
/** 「记住密码」在 IndexedDB 里存的东西（真实浏览器的 IndexedDB 和 Web Crypto）；没有库返回 null，不会顺手建库 */
const secret = async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'hjc-remember')) return null
  // 页面刚好在这一刻删了库的话，这次打开会变成「新建」：中止它，不留下自己建的空库
  const db = await new Promise<IDBDatabase | null>((res) => { const r = indexedDB.open('hjc-remember'); r.onupgradeneeded = () => r.transaction!.abort(); r.onsuccess = () => res(r.result); r.onerror = (e) => { e.preventDefault(); res(null) } })
  if (!db) return null
  try {
    if (!db.objectStoreNames.contains('secret')) return { empty: true as const }
    const row = await new Promise<{ account: string; at: number; key: CryptoKey; iv: Uint8Array; ct: ArrayBuffer } | undefined>((res, rej) => { const r = db.transaction('secret').objectStore('secret').get('current'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
    if (!row) return { empty: true as const }
    const text = (b: ArrayBuffer) => String.fromCharCode(...new Uint8Array(b))
    const exportable = await crypto.subtle.exportKey('raw', row.key).then(() => true, () => false)
    return { empty: false as const, account: row.account, extractable: row.key.extractable, exportable, algorithm: row.key.algorithm.name, text: JSON.stringify(row) + text(row.ct) + text(row.iv.buffer as ArrayBuffer) }
  } finally { db.close() }
}

test.describe('记住密码（演示模式；页面自己加密保存）', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/login', (r) => r.fulfill({ json: { ok: true, role: 'dealer', username: 'cosyhome' } }))
  })

  test('默认不勾、没有说明文字；勾上登录 → 重开登录页账号密码都已填好、不自动登录 → 点登录能进；存储里没有明文密码', async ({ page }) => {
    await page.goto('/login')
    const box = page.getByRole('checkbox')
    await expect(box).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('#remember-hint')).toHaveText('')
    await expect(page.locator('.login-form')).not.toContainText('浏览器')
    await page.getByPlaceholder('请输入用户名').fill('cosyhome')
    await page.getByPlaceholder('请输入密码').fill(PW)
    await box.focus(); await page.keyboard.press('Space')
    await expect(box).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: '登 录' }).click()
    await expect(page).toHaveURL(/\/home$/)
    expect(await page.evaluate(() => localStorage.getItem('hjc-remember-account'))).toBe('cosyhome')
    await expect.poll(async () => (await page.evaluate(secret))?.empty).toBe(false)
    const s = await page.evaluate(secret)
    expect(s).toMatchObject({ account: 'cosyhome', extractable: false, exportable: false, algorithm: 'AES-GCM' })
    expect(s!.empty === false && s!.text).not.toContain(PW)
    expect(await page.evaluate(dump)).not.toContain(PW)
    expect(await page.evaluate(() => document.cookie)).not.toContain(PW)

    // 关掉浏览器再打开：登录态没了（sessionStorage），记住的还在
    await page.evaluate(() => sessionStorage.clear())
    await page.goto('/login')
    await expect(page.getByPlaceholder('请输入用户名')).toHaveValue('cosyhome')
    await expect(page.getByPlaceholder('请输入密码')).toHaveValue(PW)
    await expect(page.getByPlaceholder('请输入密码')).toHaveAttribute('type', 'password')
    await expect(page.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('#remember-hint')).toHaveText('')
    await expect(page).toHaveURL(/\/login$/)
    await page.getByRole('button', { name: '登 录' }).click()
    await expect(page).toHaveURL(/\/home$/)
  })

  test('记住过：去掉勾立刻清掉账号和密码，同一行提示「已不再记住」；重开都是空的', async ({ page }) => {
    await page.goto('/login')
    await page.getByPlaceholder('请输入用户名').fill('cosyhome')
    await page.getByPlaceholder('请输入密码').fill(PW)
    await page.getByRole('checkbox').click()
    await page.getByRole('button', { name: '登 录' }).click()
    await expect(page).toHaveURL(/\/home$/)
    await expect.poll(async () => (await page.evaluate(secret))?.empty).toBe(false)
    await page.evaluate(() => sessionStorage.clear())
    await page.goto('/login')
    await expect(page.getByPlaceholder('请输入密码')).toHaveValue(PW)
    const box = page.getByRole('checkbox')
    await expect(box).toHaveAttribute('aria-checked', 'true')
    await box.click()
    await expect(page.locator('#remember-hint')).toHaveText('已不再记住')
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hjc-remember')))).toEqual([])
    await expect.poll(() => page.evaluate(secret)).toBeNull()
    await page.reload()
    await expect(page.getByRole('checkbox')).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByPlaceholder('请输入用户名')).toHaveValue('')
    await expect(page.getByPlaceholder('请输入密码')).toHaveValue('')
    await expect(page.locator('#remember-hint')).toHaveText('')
  })

  test('老版本只存了账号名：账号预填、勾着、密码为空、没有报错；登录一次后就存上密码', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('hjc-remember-account', 'cosyhome'); sessionStorage.setItem('seeded', '1') } })
    await page.goto('/login')
    await expect(page.getByPlaceholder('请输入用户名')).toHaveValue('cosyhome')
    await expect(page.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByPlaceholder('请输入密码')).toHaveValue('')
    await expect(page).toHaveURL(/\/login$/)
    await page.getByPlaceholder('请输入密码').fill(PW)
    await page.getByRole('button', { name: '登 录' }).click()
    await expect(page).toHaveURL(/\/home$/)
    await expect.poll(async () => (await page.evaluate(secret))?.empty).toBe(false)
    expect(errors).toEqual([])
  })

  test('手机窄屏（360 宽）：勾选框和「已不再记住」在同一行，不超出表单', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('hjc-remember-account', 'cosyhome'); sessionStorage.setItem('seeded', '1') } })
    await page.goto('/login')
    await page.getByRole('checkbox').click()
    const hint = page.locator('#remember-hint')
    await expect(hint).toHaveText('已不再记住')
    const [row, h, label] = await Promise.all([page.locator('.login-row').boundingBox(), hint.boundingBox(), page.locator('.login-row label').boundingBox()])
    expect(h!.x).toBeGreaterThanOrEqual(label!.x + label!.width)
    expect(h!.x + h!.width).toBeLessThanOrEqual(row!.x + row!.width + 0.5)
    expect(Math.abs(h!.y + h!.height / 2 - (label!.y + label!.height / 2))).toBeLessThan(4)
  })
})

test.describe('顶栏用户菜单', () => {
  test('键盘：回车打开，焦点在第一项，上下键移动，Esc 关闭并把焦点还给按钮；回车进修改密码页', async ({ page, login }) => {
    await login('dealer')
    await page.goto('/home')
    const btn = page.locator('.topbar .user-btn')
    await btn.focus()
    await page.keyboard.press('Enter')
    const items = page.getByRole('menuitem')
    await expect(items).toHaveText(['修改密码', '退出登录'])
    await expect(items.nth(0)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(items.nth(1)).toBeFocused()
    await page.keyboard.press('Escape')
    await page.clock.runFor(300)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(btn).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(items.nth(0)).toBeFocused()
    await page.keyboard.press('Enter')
    await page.clock.runFor(500)
    await expect(page).toHaveURL(/\/password$/)
    await expect(page.locator('.main h1')).toHaveText('修改密码')
    await expect(page.locator('.crumbs .cur')).toHaveText('修改密码')
  })

  test('鼠标：点「退出登录」先确认，确认后回登录页', async ({ page, login }) => {
    await login('dealer')
    await page.goto('/home')
    await page.locator('.topbar .user-btn').click()
    await page.getByRole('menuitem', { name: '退出登录' }).click()
    await page.getByRole('button', { name: '退出', exact: true }).click()
    await page.clock.runFor(500)
    await expect(page).toHaveURL(/\/login$/)
  })
})

test.describe('修改密码页（演示模式不发请求）', () => {
  test('校验：空提交、两次不一致、新旧相同都在框下提示', async ({ page, login }) => {
    await login('dealer')
    await page.goto('/password')
    await page.getByRole('button', { name: '确认修改' }).click()
    await expect(page.getByText('请输入原密码')).toBeVisible()
    await expect(page.getByText('请输入新密码', { exact: true })).toBeVisible()
    await page.locator('input[name=oldPassword]').fill(PW)
    await page.locator('input[name=newPassword]').fill(PW)
    await page.locator('input[name=confirm]').fill(PW + 'x')
    await page.getByRole('button', { name: '确认修改' }).click()
    await expect(page.getByText('新密码不能与原密码相同')).toBeVisible()
    await expect(page.getByText('两次输入的新密码不一致')).toBeVisible()
    await expect(page).toHaveURL(/\/password$/)
  })

  test('成功：回登录页，账号预填、密码框空并聚焦、提示「密码已修改，请用新密码登录」；不发任何接口请求，存储里没有密码', async ({ page, login }) => {
    const hits: string[] = []
    page.on('request', (r) => { if (/change-password/.test(r.url())) hits.push(r.url()) })
    await login('dealer')
    await page.goto('/password')
    await page.locator('input[name=oldPassword]').fill(PW)
    await page.locator('input[name=newPassword]').fill(PW + '-new')
    await page.locator('input[name=confirm]').fill(PW + '-new')
    await page.getByRole('button', { name: '确认修改' }).click()
    await page.clock.runFor(500)
    await expect(page).toHaveURL(/\/login$/)
    await expectToast(page, '密码已修改，请用新密码登录')
    await expect(page.getByPlaceholder('请输入用户名')).toHaveValue('cosyhome')
    await expect(page.getByPlaceholder('请输入密码')).toHaveValue('')
    await expect(page.getByPlaceholder('请输入密码')).toBeFocused()
    expect(hits).toEqual([])
    expect(await page.evaluate(dump)).not.toContain(PW)
  })

  test('取消：回到来之前的页面', async ({ page, login }) => {
    await login('dealer')
    await page.goto('/groups')
    await page.locator('.topbar .user-btn').click()
    await page.getByRole('menuitem', { name: '修改密码' }).click()
    await page.clock.runFor(500)
    await expect(page).toHaveURL(/\/password$/)
    await page.getByRole('button', { name: '取消' }).click()
    await page.clock.runFor(500)
    await expect(page).toHaveURL(/\/groups$/)
  })
})
