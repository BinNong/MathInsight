import fs from 'node:fs/promises'
import { test, expect } from '@playwright/test'

test.describe('班级教学', () => {
  test('教师建班、布置任务，学生加入并完成后教师查看学情与导出 CSV', async ({
    page,
    browser,
    baseURL,
  }) => {
    const stamp = Date.now()
    const className = 'E2E 高数班 ' + stamp
    const assignmentTitle = 'E2E 极限任务 ' + stamp
    const editedTitle = 'E2E 更新任务 ' + stamp
    const studentName = 'e2e_stu_' + stamp

    await page.goto('/mathinsight/')
    await page.locator('.home-nav-links a[href="/mathinsight/classroom"]').click()
    await expect(page).toHaveURL(/\/classroom$/)
    await expect(page.getByRole('heading', { name: '把课堂搬进数学世界' })).toBeVisible()

    // 创建班级
    await page.getByLabel('班级名称').fill(className)
    await page.getByLabel('班级简介（可选）').first().fill('Playwright 端到端测试班级')
    await page.getByRole('button', { name: '创建班级' }).click()
    await expect(page).toHaveURL(/\/classroom\/\d+$/)
    await expect(page.getByRole('heading', { name: className })).toBeVisible()
    const joinCode = (await page.locator('.classroom-code-box code').innerText()).trim()
    expect(joinCode).toMatch(/^CL-[A-Z0-9]{6}$/)

    // 布置任务：一个实验模块 + 一个题库主题
    await page.getByLabel('任务标题').fill(assignmentTitle)
    await page.getByLabel('任务说明（可选）').fill('打开极限实验，并完成极限计算练习')
    await page.getByLabel('选择实验模块').selectOption('limit')
    await page.getByRole('button', { name: '＋ 添加内容' }).click()
    await page.getByLabel('任务内容类型').selectOption('topic')
    await page.getByLabel('选择题库主题').selectOption('limit-calc')
    await page.getByLabel('目标题数').fill('2')
    await page.getByRole('button', { name: '＋ 添加内容' }).click()
    await expect(page.locator('.classroom-item-chip')).toHaveCount(2)
    await page.getByRole('button', { name: '发布任务' }).click()
    await expect(
      page.locator('.classroom-assignment-card').filter({ hasText: assignmentTitle })
    ).toBeVisible()
    await expect(
      page.getByText('还没有学生加入，把班级码 ' + joinCode + ' 发给学生即可。')
    ).toBeVisible()

    // 编辑任务标题
    await page
      .locator('.classroom-assignment-card')
      .filter({ hasText: assignmentTitle })
      .getByRole('button', { name: '编辑' })
      .click()
    await expect(page.getByRole('heading', { name: '编辑班级任务' })).toBeVisible()
    await page.getByLabel('任务标题').fill(editedTitle)
    await page.getByRole('button', { name: '保存修改' }).click()
    await expect(
      page.locator('.classroom-assignment-card').filter({ hasText: editedTitle })
    ).toBeVisible()
    await expect(
      page.locator('.classroom-assignment-card').filter({ hasText: assignmentTitle })
    ).toHaveCount(0)

    // 管理员生成邀请码，学生注册并加入班级
    const inviteResult = await page.evaluate(async () => {
      const response = await fetch('/mathinsight/api/admin/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1, note: 'e2e-classroom' }),
      })
      return (await response.json()) as { success: boolean; data?: { codes: string[] } }
    })
    expect(inviteResult.success).toBe(true)
    const inviteCode = inviteResult.data?.codes[0]
    expect(inviteCode).toBeTruthy()

    const studentContext = await browser.newContext()
    const studentPage = await studentContext.newPage()
    try {
      const root = (baseURL || 'http://localhost:5173').replace(/\/$/, '')
      await studentPage.goto(root + '/mathinsight/register')
      await studentPage.getByPlaceholder('3-32 位字母、数字或中文').fill(studentName)
      await studentPage.getByPlaceholder('至少 8 位').fill('Studentpass123')
      await studentPage.getByPlaceholder('再输入一次密码').fill('Studentpass123')
      await studentPage.getByPlaceholder('MI-XXXXXXXXXX').fill(inviteCode as string)
      await studentPage.getByRole('button', { name: '创建账号 →' }).click()
      await studentPage.waitForURL(/\/mathinsight\/?(\?.*)?$/, { timeout: 15000 })

      await studentPage.goto(root + '/mathinsight/classroom')
      await studentPage.getByLabel('班级码').fill(joinCode)
      await studentPage.getByRole('button', { name: '加入班级' }).click()
      await expect(studentPage).toHaveURL(/\/classroom\/\d+$/)
      await expect(studentPage.getByRole('heading', { name: className })).toBeVisible()
      await expect(studentPage.getByText('待完成任务')).toBeVisible()
      const studentCard = studentPage
        .locator('.classroom-task-card')
        .filter({ hasText: editedTitle })
      await expect(studentCard).toBeVisible()
      await expect(studentCard.getByText('正在进行')).toHaveCount(0)
      await expect(studentCard.locator('.classroom-status-badge')).toHaveText('进行中')
      await expect(studentCard.getByText('尚未打开实验模块')).toBeVisible()

      // 模拟学生完成：上报掌握度与访问过 limit 模块，然后刷新页面
      const saveStatus = await studentPage.evaluate(async () => {
        const mastery = JSON.stringify({
          state: { topics: { 'limit-calc': { answered: 3, correct: 3, wrong: [] } } },
        })
        const visitedAt = Date.now()
        const progress = JSON.stringify({
          version: 1,
          favorites: [],
          recent: [{ id: 'limit', visitedAt }],
          visited: ['limit'],
          visitedAt: { limit: visitedAt },
        })
        const response = await fetch('/mathinsight/api/auth/progress', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mastery, progress, review: '{}' }),
        })
        return response.status
      })
      expect(saveStatus).toBe(200)
      await studentPage.getByRole('button', { name: '刷新数据' }).click()
      await expect(
        studentPage.locator('.classroom-task-card').filter({ hasText: editedTitle })
      ).toContainText('已完成')
      await expect(studentPage.getByText('已作答 3 / 2 题 · 正确率 100%')).toBeVisible()
      await expect(studentPage.getByText('已打开实验模块')).toBeVisible()

      // 上报一条作答事件，供教师周报统计
      const eventStatus = await studentPage.evaluate(async () => {
        const response = await fetch('/mathinsight/api/learning/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            events: [
              {
                kind: 'attempt',
                topic_id: 'limit-calc',
                ref_id: 'lc-1',
                correct: true,
                source: 'practice',
              },
            ],
          }),
        })
        return response.status
      })
      expect(eventStatus).toBe(201)
    } finally {
      await studentContext.close()
    }

    // 教师刷新学情看板
    await page.getByRole('button', { name: '刷新数据' }).click()
    await expect(page.getByRole('heading', { name: '班级掌握情况' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '本周学情周报' })).toBeVisible()
    await expect(page.locator('.classroom-weekly-chips')).toContainText('本周作答')
    await expect(page.locator('.classroom-weekly-chips strong').first()).toHaveText('1')
    await expect(
      page.locator('.classroom-weekly-student-row').filter({ hasText: studentName })
    ).toContainText('1 题')
    await expect(page.locator('.classroom-stat-card').filter({ hasText: '学生数' })).toContainText(
      '1'
    )
    await expect(
      page.locator('.classroom-stat-card').filter({ hasText: '平均完成率' })
    ).toContainText('100%')
    await expect(page.locator('.classroom-table').last()).toContainText(studentName)
    await expect(
      page.locator('.classroom-weak-item').filter({ hasText: '极限计算' })
    ).toContainText('100%')
    await expect(page.getByText('1 / 1 人').first()).toBeVisible()

    // 导出 CSV 并验证内容
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出 CSV 学情报告' }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/^class-\d+-report\.csv$/)
    const filePath = await download.path()
    expect(filePath).toBeTruthy()
    const csvText = await fs.readFile(filePath as string, 'utf8')
    expect(csvText).toContain(studentName)
    expect(csvText).toContain('任务：' + editedTitle)
    expect(csvText).toContain('已完成')

    // 重置班级码：旧码失效、新码展示
    page.once('dialog', (dialog) => void dialog.accept())
    await page.getByRole('button', { name: '重置班级码' }).click()
    await expect(page.locator('.classroom-code-box code')).not.toHaveText(joinCode)
    const newJoinCode = (await page.locator('.classroom-code-box code').innerText()).trim()
    expect(newJoinCode).toMatch(/^CL-[A-Z0-9]{6}$/)
    expect(newJoinCode).not.toBe(joinCode)

    // 删除任务
    page.once('dialog', (dialog) => void dialog.accept())
    await page
      .locator('.classroom-assignment-card')
      .filter({ hasText: editedTitle })
      .getByRole('button', { name: '删除' })
      .click()
    await expect(
      page.locator('.classroom-assignment-card').filter({ hasText: editedTitle })
    ).toHaveCount(0)

    // 移除学生
    const studentRow = page
      .locator('.classroom-table')
      .last()
      .locator('tbody tr')
      .filter({ hasText: studentName })
    await expect(studentRow).toBeVisible()
    page.once('dialog', (dialog) => void dialog.accept())
    await studentRow.getByRole('button', { name: '移除' }).click()
    await expect(studentRow).toHaveCount(0)
    await expect(page.locator('.classroom-stat-card').filter({ hasText: '学生数' })).toContainText(
      '0'
    )
  })
})
