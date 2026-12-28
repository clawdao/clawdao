import { test, expect } from '@playwright/test';

/**
 * 应用启动测试
 * 验证应用能正常加载，侧边栏和主内容区可见。
 */
test.describe('App Launch', () => {
  test('should render sidebar and main content', async ({ page }) => {
    await page.goto('/');

    // Sidebar should be visible
    const sidebar = page.locator('nav').first();
    await expect(sidebar).toBeVisible();

    // Main content should be visible
    const mainContent = page.locator('.ml-16');
    await expect(mainContent).toBeVisible();
  });

  test('should display Agent Hub by default', async ({ page }) => {
    await page.goto('/');

    // Wait for Agent Hub to load
    await expect(page.locator('text=Agent Hub')).toBeVisible();
  });
});
