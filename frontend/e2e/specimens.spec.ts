import { test, expect } from '@playwright/test'

/**
 * 模块卡上的数学标本覆盖率。
 *
 * 模块卡按 `module.id` 从 `components/SpecimenFigure.tsx` 的注册表取标本；
 * 新增模块时如果忘了登记，卡片上的图框会直接留空，而不会有任何报错。
 * 这里对每个学科页做全覆盖断言，把这个静默失败变成测试失败。
 */
const SUBJECT_ROUTES = [
  '/subject/foundation',
  '/subject/calculus',
  '/subject/linear-algebra',
  '/subject/probability',
]

for (const route of SUBJECT_ROUTES) {
  test('模块卡标本图全覆盖：' + route, async ({ page }) => {
    await page.goto('/mathinsight' + route)
    await page.waitForLoadState('networkidle')

    const cards = page.locator('.module-card')
    const total = await cards.count()
    expect(total).toBeGreaterThan(0)

    const withFigure = await cards.locator('svg.specimen-svg').count()
    expect(withFigure, route + ' 有 ' + (total - withFigure) + ' 张模块卡缺标本图').toBe(total)
  })
}
