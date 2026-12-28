import { test, expect } from '@playwright/test';

/**
 * 侧边栏导航测试
 * 验证各视图切换正常。
 */
test.describe('Sidebar Navigation', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('should navigate to Sessions', async ({ page }) => {
    await page.locator('button[title="Sessions"]').click();
    await expect(page.locator('text=会话')).toBeVisible();
  });

  test('should navigate to Settings', async ({ page }) => {
    await page.locator('button[title="设置"]').click();
    await expect(page.locator('text=设置')).toBeVisible();
  });

  test('should navigate to Video', async ({ page }) => {
    await page.locator('button[title="工具"]').click();
    await expect(page.locator('text=工具中心')).toBeVisible();
  });

  test('should navigate to Marketplace', async ({ page }) => {
    await page.locator('button[title="Agent 市场"]').click();
    await expect(page.locator('text=Agent 市场')).toBeVisible();
  });
});
