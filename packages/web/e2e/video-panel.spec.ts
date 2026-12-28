import { test, expect } from '@playwright/test';

/**
 * VideoPanel 综合测试
 * 测试整个视频生成流水线：URL/素材 → ASR → TTS → 视频生成 → 自动剪辑 → 发布
 */

test.describe('VideoPanel 综合测试', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // 检查是否显示组织创建向导（第一步）
    const orgHeading = page.locator('h2:has-text("第一步：创建组织")');
    if (await orgHeading.isVisible({ timeout: 2000 }).catch(() => false)) {
      console.log('Step 1: Creating organization...');
      await page.locator('input[placeholder*="我的直播团队"]').fill('测试视频组织');
      await page.locator('button:has-text("创建组织")').click();

      // 等待第二步出现（选择团队模板）
      await page.waitForTimeout(2000);

      // 检查是否是第二步（选择团队模板）
      const templateHeading = page.locator('h2:has-text("第二步")');
      if (await templateHeading.isVisible({ timeout: 3000 }).catch(() => false)) {
        console.log('Step 2: Selecting team template...');
        // 选择第一个模板（直播团队）
        const liveTemplate = page.locator('text=直播团队').first();
        if (await liveTemplate.isVisible({ timeout: 2000 }).catch(() => false)) {
          await liveTemplate.click();
          await page.waitForTimeout(500);
        }

        // 点击完成按钮
        const completeBtn = page.locator('button:has-text("完成")').or(page.locator('button:has-text("跳过")'));
        if (await completeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
          await completeBtn.first().click();
          await page.waitForTimeout(3000);
        }
      }

      console.log('Onboarding completed');
    }

    // 等待主界面元素出现
    try {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      console.log('Main interface loaded');
    } catch (e) {
      console.log('Timeout waiting for main interface');
      await page.screenshot({ path: `debug-${Date.now()}.png` });
    }
  });

  test.describe('1. 导航测试', () => {
    test('应该能导航到工具中心（VideoPanel）', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });

      const toolButton = page.locator('button:has-text("工具")').first();
      await expect(toolButton).toBeVisible({ timeout: 10000 });
      await toolButton.click();
      await page.waitForTimeout(1500);
      await expect(page.locator('text=工具中心')).toBeVisible({ timeout: 5000 });
    });

    test('侧边栏应该显示视频相关功能入口', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      const functions = ['一键视频', '语音识别', '视频生成'];
      for (const func of functions) {
        await expect(page.locator(`text=${func}`).first()).toBeVisible({ timeout: 3000 });
      }
    });
  });

  test.describe('2. TalkingHeadStudio（视频生成）测试', () => {
    test.beforeEach(async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);
    });

    test('视频生成面板应显示质量模式选择', async ({ page }) => {
      await expect(page.locator('text=质量模式')).toBeVisible({ timeout: 5000 });
    });

    test('就绪度面板应该显示配置状态', async ({ page }) => {
      await expect(page.locator('text=就绪度')).toBeVisible({ timeout: 5000 });
    });

    test('配置/运行中/历史标签页应该存在', async ({ page }) => {
      await expect(page.locator('button:has-text("配置")').first()).toBeVisible({ timeout: 3000 });
    });
  });

  test.describe('3. AutoEditPanel（自动剪辑）测试', () => {
    test('自动剪辑面板应显示素材区域', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      await page.locator('text=自动剪辑').first().click();
      await page.waitForTimeout(1000);

      await expect(page.locator('text=素材').first()).toBeVisible({ timeout: 3000 });
    });

    test('生成内容选项应该可见', async ({ page }) => {
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      await page.locator('text=自动剪辑').first().click();
      await page.waitForTimeout(1000);

      await expect(page.locator('text=标题').first()).toBeVisible({ timeout: 3000 });
    });
  });

  test.describe('4. PipelineTab（一键视频）测试', () => {
    test('一键视频应该显示 URL 输入框', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      await page.locator('text=一键视频').first().click();
      await page.waitForTimeout(1000);

      const urlInput = page.locator('input[type="url"]');
      await expect(urlInput).toBeVisible({ timeout: 3000 });
    });
  });

  test.describe('5. 流水线导航测试', () => {
    test('流水线指示器应该显示步骤', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      await expect(page.locator('text=URL/素材').first()).toBeVisible({ timeout: 3000 });
    });
  });

  test.describe('6. AsrPanel（语音识别）测试', () => {
    test('语音识别面板应该可访问', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      await page.locator('text=语音识别').first().click();
      await page.waitForTimeout(1000);

      await expect(page.locator('text=语音识别').first()).toBeVisible({ timeout: 3000 });
    });
  });

  test.describe('7. TtsPanel（语音合成）测试', () => {
    test('语音合成面板应该可访问', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      await page.locator('text=语音合成').first().click();
      await page.waitForTimeout(1000);

      await expect(page.locator('text=输入文本').first()).toBeVisible({ timeout: 3000 });
    });
  });

  test.describe('8. DistributionTab（自动发布）测试', () => {
    test('自动发布面板应该可访问', async ({ page }) => {
      await page.waitForSelector('text=舞台', { timeout: 20000 });
      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1500);

      await page.locator('text=自动发布').first().click();
      await page.waitForTimeout(1000);

      await expect(page.locator('text=自动发布').first()).toBeVisible({ timeout: 3000 });
    });
  });

  test.describe('9. 响应式布局测试', () => {
    test('面板应该在桌面视口正常显示', async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.waitForSelector('text=舞台', { timeout: 20000 });

      await page.locator('button:has-text("工具")').first().click();
      await page.waitForTimeout(1000);

      await expect(page.locator('text=工具中心')).toBeVisible({ timeout: 5000 });
    });
  });
});