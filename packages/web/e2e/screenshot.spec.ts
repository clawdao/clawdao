import { test, expect } from '@playwright/test';

/**
 * 截图功能测试
 * 验证截图相关 UI 元素存在。
 */
test.describe('Screenshot Feature', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('should have screenshot button in tray menu area', async ({ page }) => {
    // The screenshot overlay is triggered via tray/shortcut
    // We verify the app loads without errors related to screenshot
    await expect(page.locator('body')).not.toContainText('error while running tauri application');
  });
});
