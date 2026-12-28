import { defineConfig, devices } from '@playwright/test';

/**
 * Tauri E2E 测试配置
 * 使用 tauri-wd 连接本地 Tauri 应用进行测试
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  timeout: 120000,
  use: {
    // 使用 tauri-wd 服务地址
    baseURL: 'http://localhost:4444',
    // 连接已启动的 Tauri 应用
    headless: false,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // tauri-wd 服务（已在运行）
  // 注意：Tauri 应用需要在测试前手动启动
});
