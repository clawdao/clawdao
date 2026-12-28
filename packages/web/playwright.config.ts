import { defineConfig, devices } from '@playwright/test';

/**
 * VideoPanel E2E 测试配置
 * 使用 Tauri 桌面应用 + tauri-wd WebDriver
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 120000,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:6001', // Tauri dev server
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // 使用已有的 Tauri 服务器，不需要启动新的 webServer
  webServer: undefined,
});
