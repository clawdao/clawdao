import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@clawdao/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
      '@clawdao/shared-utils': path.resolve(__dirname, '../../packages/shared-utils/src/index.ts'),
      // ⭐ plan 076 W6：与 vite.config.ts 保持同一条 alias（dev 种子清单的单一来源）。
      '@clawdao/clawdao': path.resolve(__dirname, '../../packages/clawdao/src'),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test-setup.ts'],
  },
});
