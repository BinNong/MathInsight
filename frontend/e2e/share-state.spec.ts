import { test, expect, type Page } from '@playwright/test'

/**
 * 实验状态分享：页面参数编码进 URL，复制链接即可复现同一张图。
 * 样板页是数列极限（/sequence-limit），其余实验页按同一套契约接线。
 */

const seqInput = (page: Page) => page.locator('input[placeholder^="例如: 1/n"]')
const epsSlider = (page: Page) =>
  page.locator('.form-group', { hasText: 'ε 值' }).locator('input[type="range"]')
const termsSlider = (page: Page) =>
  page.locator('.form-group', { hasText: '显示项数' }).locator('input[type="range"]')
const shareButton = (page: Page) => page.getByRole('button', { name: /复制链接/ })

test.describe('实验状态分享', () => {
  test('默认状态：URL 不带参数，工具栏出现复制链接', async ({ page }) => {
    await page.goto('/mathinsight/sequence-limit')
    await page.waitForSelector('.detail-page', { timeout: 10000 })

    await expect(shareButton(page)).toBeVisible()
    await expect(page).toHaveURL(/\/mathinsight\/sequence-limit$/)
    await expect(seqInput(page)).toHaveValue('1/n')
  })

  test('带参数打开链接：控件状态被复现', async ({ page }) => {
    await page.goto('/mathinsight/sequence-limit?seq=n%2F(n%2B1)&eps=0.35&n=80')
    await page.waitForSelector('.detail-page', { timeout: 10000 })

    await expect(seqInput(page)).toHaveValue('n/(n+1)')
    await expect(epsSlider(page)).toHaveValue('0.35')
    await expect(termsSlider(page)).toHaveValue('80')
  })

  test('改参数同步进 URL，回到默认值时该键被删除', async ({ page }) => {
    await page.goto('/mathinsight/sequence-limit')
    await page.waitForSelector('.detail-page', { timeout: 10000 })

    await seqInput(page).fill('1/n**2')
    await expect(page).toHaveURL(/seq=1%2Fn\*\*2/)

    await seqInput(page).fill('1/n')
    await expect(page).not.toHaveURL(/seq=/)
  })

  test('复制链接：剪贴板拿到当前状态的完整链接，按钮给出反馈', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/mathinsight/sequence-limit?seq=sin(n)%2Fn&eps=0.25&n=100')
    await page.waitForSelector('.detail-page', { timeout: 10000 })

    await shareButton(page).click()
    await expect(page.getByRole('button', { name: /链接已复制/ })).toBeVisible()

    const copied = await page.evaluate(() => navigator.clipboard.readText())
    const url = new URL(copied)
    expect(url.pathname).toBe('/mathinsight/sequence-limit')
    expect(url.searchParams.get('seq')).toBe('sin(n)/n')
    expect(url.searchParams.get('eps')).toBe('0.25')
    expect(url.searchParams.get('n')).toBe('100')
  })

  test('坏链接：非法表达式回退默认，越界数值被钳制到控件范围', async ({ page }) => {
    await page.goto('/mathinsight/sequence-limit?seq=abc!!&eps=999&n=1')
    await page.waitForSelector('.detail-page', { timeout: 10000 })

    await expect(seqInput(page)).toHaveValue('1/n')
    await expect(epsSlider(page)).toHaveValue('1')
    await expect(termsSlider(page)).toHaveValue('10')
  })

  test('矩阵变换页：矩阵元素与显示开关进链接', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/mathinsight/matrix?a=2&b=1&c=0&d=1&ev=0')
    await page.waitForSelector('.workspace-shell', { timeout: 10000 })

    const numbers = page.locator('input[type="number"]')
    await expect(numbers.nth(0)).toHaveValue('2')
    await expect(numbers.nth(1)).toHaveValue('1')
    await expect(numbers.nth(2)).toHaveValue('0')
    await expect(numbers.nth(3)).toHaveValue('1')

    await shareButton(page).click()
    const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()))
    expect(copied.searchParams.get('a')).toBe('2')
    expect(copied.searchParams.get('b')).toBe('1')
    // c = 0、d = 1 等于默认值，按契约不写进链接
    expect(copied.searchParams.has('c')).toBe(false)
    expect(copied.searchParams.has('d')).toBe(false)
    expect(copied.searchParams.get('ev')).toBe('0')
  })

  test('没接分享状态的页面不显示按钮', async ({ page }) => {
    await page.goto('/mathinsight/manim')
    await page.waitForSelector('.detail-page', { timeout: 10000 })

    await expect(shareButton(page)).toHaveCount(0)
  })
})
