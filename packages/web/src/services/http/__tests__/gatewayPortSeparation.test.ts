/**
 * 「dev / prod 端口分离」的前端侧单测（2026-10-23）。
 *
 * 背景：用户实测本机跑着**生产版**（sidecar 在 5291）时开 `yarn dev:desktop`
 * ⇒ **生产版被杀**。根因是两侧共用同一个端口 ⇒ dev 启动时走「端口被占 ⇒
 * 清掉占用者」⇒ 生产实例也是「自家进程」⇒ 归属判定放行 ⇒ 被杀。
 *
 * ⇒ 生产 5291（**冻结**：已发布产物 / 安装器 / ACL 都指着它）/ 开发 5292。
 *
 * ⭐ 这里**只测「接线」**，不测具体数值 ——
 *   端口的**数值**由 `manifest.json` 钉死（仓库级守卫盯住），
 *   而**用户覆盖层**（`.env*`）是机器相关的 ⇒ 断言具体数值会变成
 *   「取决于本机 .env.local」⇒ 在别人机器上随机红。
 *   ⇒ 端口**解析规则**（优先级）的测试放在纯函数上：
 *   `packages/clawdao/src/shared/__tests__/gateway-ports.test.ts`。
 *
 * 仓库级守卫在
 *   `apps/desktop/scripts/__tests__/dev-prod-port-separation.test.mjs`
 *   （它同时盯 Rust / vite.config / ACL / dev 脚本 / .env 变量名）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_GATEWAY_PORT } from '@/services/http/gatewayBase';
import {
  PROD_GATEWAY_PORT,
  DEV_GATEWAY_PORT,
} from '@clawdao/clawdao/shared/gateway-ports';

const __dirname = dirname(fileURLToPath(import.meta.url));
// packages/web/src/services/http/__tests__ → ../../../../../ = packages/
const MANIFEST_PATH = resolve(__dirname, '../../../../../clawdao/manifest.json');

describe('dev / prod 端口分离（前端侧）', () => {
  it('生产端口是冻结值 5291', () => {
    expect(PROD_GATEWAY_PORT).toBe(5291);
  });

  it('开发端口与生产端口不同', () => {
    expect(DEV_GATEWAY_PORT).not.toBe(PROD_GATEWAY_PORT);
    expect(DEV_GATEWAY_PORT).toBe(5292);
  });

  it('前端的兜底默认值与 manifest 一致', () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf-8'));
    expect(manifest.ports.default).toBe(PROD_GATEWAY_PORT);
    expect(manifest.ports.dev).toBe(DEV_GATEWAY_PORT);
  });

  it('默认端口是合法端口（构建期注入值优先，否则落回常量）', () => {
    // ⚠️ 只断言「合法」——具体值取决于本机 `.env*` 覆盖（机器相关）。
    expect(Number.isInteger(DEFAULT_GATEWAY_PORT)).toBe(true);
    expect(DEFAULT_GATEWAY_PORT).toBeGreaterThan(0);
    expect(DEFAULT_GATEWAY_PORT).toBeLessThanOrEqual(65535);
  });

  it('测试环境（MODE=test ⇒ 非 development）⇒ 判据本身成立', () => {
    // ⭐ 判据用 MODE 而不是 DEV —— DEV 在 vitest 里也是 true，
    //   用它会让「生产形态的契约」在测试里根本测不到。
    expect(import.meta.env.MODE).toBe('test');
  });
});
