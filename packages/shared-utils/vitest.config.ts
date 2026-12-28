import { defineConfig } from 'vitest/config';

/**
 * ⚠️ plan 065 Δ107：这里**刻意不**复用前端的 `packages/web/vitest.config.ts`。
 *
 * 原来 `packages/shared-utils` 的 test 脚本是
 *   `vitest run --config ../../packages/web/vitest.config.ts`
 * 实测下来这条命令有**两个各自独立的失败原因**：
 *
 *  1. **复用别人的配置会把 desktop 的 setupFiles 带过来。**
 *     desktop 配置里是 `setupFiles: ['./src/test-setup.ts']`，
 *     而该路径按 **cwd** 解析 ⇒ 从本包跑就指向
 *     `packages/shared-utils/src/test-setup.ts`（不存在）⇒
 *     `Error: Failed to load url .../shared-utils/src/test-setup.ts`
 *     ⇒ `Test Files 1 failed / Tests no tests`。
 *     即：把树修好之后，**这条命令依然跑不起来**（已实测）。
 *
 *  2. **本来也完全不需要。** 本包唯一的测试
 *     （`src/__tests__/providerCatalog.test.ts`）是**纯逻辑测试**：
 *     只 import `vitest` 与相对路径 `../providerCatalog`，
 *     不用 React、不用 jsdom、不用任何 alias、不需要 setup 文件。
 *     复用 desktop 那份等于白扛上 react 插件 + jsdom + desktop 的
 *     `test-setup.ts` + 三个 `@` alias，**全是负担**。
 *
 * 顺带说明**为什么不需要 alias**：desktop 的配置里有
 *   '@clawdao/shared-utils': ../../packages/shared-utils/src/index.ts
 * 那是给 **desktop 的测试**用的（它们 import 本包源码）。
 * 本包的测试 import 的是**自己包内**的相对路径，压根不走 alias。
 *
 * ─────────────────────────────────────────────────────────────────────
 * ⚠️ 另一重、与本文件无关的损坏（plan 065 Δ107 定位，修树后才暴露）
 *
 * 报 `Test Files no tests / Tests no tests / Errors 1` 时还有一个**独立**成因：
 * 本包没有自己的 vitest，借用根 `node_modules/vitest`（2.1.9）；
 * 而那个目录里**嵌着一份 4.1.9 的 `@vitest/spy`**（agent-sdk 升到 vitest 4 时
 * 被 yarn v1 覆盖安装留下的孤儿副本，精确 pin `2.1.9` 被违反）。
 * vitest 4 不再导出 `mocks` ⇒ ESM 导入期 SyntaxError ⇒ worker 在收集测试前就死。
 *
 * **关键：`yarn install` 不会自愈**——它直接报 `Already up-to-date`，
 * 从不校验嵌套副本的版本是否满足宿主包的 pin。
 * 遇到 `does not provide an export named 'mocks'` 且报 0 tests 时，
 * 先查 `node_modules/vitest/node_modules/@vitest/spy` 的版本，别误判成测试本身坏了。
 * 长期修法见 plan 065 Δ107（涉及三个 vitest 大版本并存，属独立决策）。
 * ─────────────────────────────────────────────────────────────────────
 */
export default defineConfig({
  test: {
    globals: true,
    // 纯逻辑：不需要浏览器环境（desktop 用 jsdom 是因为有组件测试）
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: [],
  },
});
