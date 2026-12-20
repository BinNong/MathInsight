import { test, expect } from '@playwright/test'

test.describe('首页', () => {
  test('显示标题和学科入口', async ({ page }) => {
    await page.goto('/mathinsight/')

    await expect(page.locator('.home-title')).toContainText('MathInsight')
    await expect(page.locator('.home-subtitle')).toContainText('高等数学智能教学助手')
  })

  test('点击微积分卡片进入学科页', async ({ page }) => {
    await page.goto('/mathinsight/')

    // 学科卡按名称定位：列表里「预备知识」排在微积分前面，且它的简介里也提到微积分，
    // 用 .first() 或整卡文本匹配都会点错卡。
    const calculusCard = page
      .locator('.subject-card')
      .filter({ has: page.getByRole('heading', { name: '微积分', exact: true }) })
    await expect(calculusCard).toHaveCount(1)
    await calculusCard.click()

    await expect(page).toHaveURL(/\/subject\/calculus$/)
    await expect(page.locator('.subject-page-title, h1')).toContainText('微积分')
  })

  test('点击预备知识卡片进入学科页', async ({ page }) => {
    await page.goto('/mathinsight/')

    const foundationCard = page
      .locator('.subject-card')
      .filter({ has: page.getByRole('heading', { name: '预备知识', exact: true }) })
    await expect(foundationCard).toHaveCount(1)
    await foundationCard.click()

    await expect(page).toHaveURL(/\/subject\/foundation$/)
    await expect(page.locator('.subject-page-title, h1')).toContainText('预备知识')
  })

  test('导航到 Manim 动画生成器', async ({ page }) => {
    await page.goto('/mathinsight/')

    const manimLink = page.locator('a[href="/mathinsight/manim"]')
    await expect(manimLink).toContainText('Manim')
    await manimLink.click()

    await expect(page).toHaveURL(/\/manim$/)
  })

  test('今日学习汇总复习、薄弱点与本周目标', async ({ page }) => {
    await page.goto('/mathinsight/')

    const today = page.locator('.today-section')
    await expect(today).toBeVisible()
    await expect(today).toContainText('今日学习')
    await expect(today).toContainText('本周目标')
    // 连续学习天数取决于账号数据：有记录时显示「连续学习」，没有时显示「开始记录」
    await expect(today.locator('.today-streak')).toContainText(/连续学习|开始记录/)
    await expect(today.locator('.today-card')).toHaveCount(3)
    await expect(today.locator('.today-card').first()).toHaveAttribute('href', /\/practice/)
  })

  test('从首页进入模块后可直接返回上一步并恢复筛选', async ({ page }) => {
    await page.goto('/mathinsight/')
    await page.getByLabel('搜索学习模块').fill('矩阵')
    const card = page.locator('[data-module-id="matrix"] .learning-module-link')
    await card.scrollIntoViewIfNeeded()
    await card.click()
    await expect(page).toHaveURL(/\/matrix$/)

    const back = page.locator('.detail-back-button')
    await expect(back).toHaveText('← 返回上一步')
    await back.click()
    await expect(page).toHaveURL(/\/mathinsight\/?(#.*)?$/)
    await expect(page.getByLabel('搜索学习模块')).toHaveValue('矩阵')
  })

  test('数说热点页顶部可直接返回学习工作台', async ({ page }) => {
    await page.goto('/mathinsight/')
    await page.locator('.home-hero-actions a[href="/mathinsight/hotspots"]').click()
    await expect(page).toHaveURL(/\/hotspots$/)
    const back = page.locator('.hotspots-page > .hotspot-back')
    await expect(back).toBeVisible()
    await back.click()
    await expect(page).toHaveURL(/\/mathinsight\/?$/)
  })
})
