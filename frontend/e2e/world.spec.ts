import { test, expect } from '@playwright/test'
import './world2dTypes'

/** 3D 数学世界冒烟测试：页面加载、开场屏、进入世界后场景渲染且无致命错误 */
test.describe('3D World', () => {
  // 阴影 + 后处理在软件渲染（SwiftShader）下帧率低，加载慢，放宽超时
  test.setTimeout(90000)

  test('loads intro and renders scene without fatal errors', async ({ page }) => {
    const fatalErrors: string[] = []
    page.on('pageerror', (err) => fatalErrors.push(err.message))

    await page.goto('/mathinsight/world')

    // 开场标题屏
    await expect(page.locator('.world-intro-title')).toHaveText('数学宇宙群岛', { timeout: 15000 })

    // 进入世界
    await page.locator('.world-intro-btn').click()

    // Canvas 存在且 HUD 出现
    await expect(page.locator('.world-root canvas')).toBeVisible()
    await expect(page.locator('.world-objective')).toBeVisible()

    // 等待场景资源渲染
    await page.waitForTimeout(6000)
    await page.screenshot({ path: 'test-results/world-spawn.png' })

    expect(fatalErrors).toEqual([])
  })

  test('无鼠标锁定也能移动，并通过群岛导航进入内部实验室', async ({ page }) => {
    test.setTimeout(90000)
    await page.goto('/mathinsight/world')
    await expect(page.locator('.world-intro-title')).toHaveText('数学宇宙群岛', {
      timeout: 15000,
    })
    await page.locator('.world-intro-btn').click()
    await expect(page.locator('.world-objective')).toBeVisible()
    await page.waitForFunction(() => window.__world3d, undefined, { timeout: 20000 })

    // 按住 W 应向前移动（不依赖鼠标锁定）。
    // 软件渲染首帧可能很慢，用轮询等到确实前进 > 1 再松开按键，避免固定等待时间造成误报。
    const before = await page.evaluate(() => window.__world3d.playerPos())
    await page.keyboard.down('KeyW')
    try {
      await page.waitForFunction(
        (startZ) => {
          const pos = window.__world3d?.playerPos()
          return Boolean(pos && pos.z < startZ - 1)
        },
        before.z,
        { timeout: 8000 }
      )
    } finally {
      await page.keyboard.up('KeyW')
    }
    const after = await page.evaluate(() => window.__world3d.playerPos())
    expect(after.z).toBeLessThan(before.z - 1)

    // 群岛导航直接打开实验室浮层
    await page.locator('.world-nav-toggle').click()
    await page.locator('.world-nav-lab').first().click()
    const overlay = page.locator('.world-overlay')
    await expect(overlay).toBeVisible()
    await expect(page.locator('.world-overlay-title')).toContainText('知识星图')
    await expect(page.locator('.world-overlay-frame')).toHaveAttribute('src', /\/knowledge-map$/)

    // 浮层打开时顶部链接是「返回上一步」，点击后回到世界
    const homeLink = page.locator('.world-home-link')
    await expect(homeLink).toHaveText('← 返回上一步')
    await homeLink.click()
    await expect(overlay).toHaveCount(0)
    await expect(homeLink).toHaveText('← 返回首页')
  })

  test('开场目的地卡片可一键前往梯度山脉', async ({ page }) => {
    test.setTimeout(90000)
    await page.goto('/mathinsight/world')
    await expect(page.locator('.world-intro-level')).toHaveCount(4)
    await page.locator('.world-intro-level').first().click()
    await expect(page.locator('.world-objective')).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => window.__world3d?.playerPos().x ?? 0), { timeout: 15000 })
      .toBeGreaterThan(40)
    await expect(page.locator('.world-objective')).toContainText('函数')
  })
})
