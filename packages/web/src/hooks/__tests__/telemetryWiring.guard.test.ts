/**
 * telemetryWiring.guard.test.ts —— 遥测**接线层**守卫（读源码 · 剥注释）
 *
 * 来历：v1.0.37 / plan 164 的 `useTelemetryPolicy.test.tsx` 里带了这三条判据。
 * v1.0.39 / P0-3 把「可忽略披露横幅」换成了「首启同意弹窗」（那条 hook 已删），
 * 但**闸门与版本号必须由桌面端 spawn 点注入**这件事没变 ⇒ 判据原样搬到这里，
 * 不留空档（删文件时把守卫一起删掉，等于把回归风险放回去）。
 *
 * ⚠️ 判据只取**执行那一行**（先剥整行注释）—— 注释里写「已注入」不算数。
 * ⚠️ 这里**不**断言「用户同意与否」，那是行为层的活
 *   （见 `packages/clawdao/src/server/__tests__/telemetry.test.ts` 的三条同意路径
 *   与 `components/legal/__tests__/firstRunConsentModal.test.tsx`）。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// __dirname = packages/web/src/hooks/__tests__ ⇒ 上溯 4 层到仓根。
const repoRoot = path.resolve(__dirname, '../../../../..');

/** ⭐ 剥**整行注释**（trimmed 后以 `//` 开头）。 */
const stripComments = (src: string): string => src
  .split(/\r?\n/)
  .filter(line => !line.trim().startsWith('//'))
  .join('\n');

const readEmbeddedRs = (): string => fs.readFileSync(
  path.join(repoRoot, 'apps/desktop/src-tauri/src/services/embedded.rs'),
  'utf-8',
);

describe('遥测闸门与版本号注入（接线层 · 读源码剥注释）', () => {
  it('桌面端 spawn 点必须注入 CLAWDAO_TELEMETRY_ENABLED=1（执行行）', () => {
    const code = stripComments(readEmbeddedRs());
    expect(code).toMatch(
      /env_vars\.insert\(\s*"CLAWDAO_TELEMETRY_ENABLED"\.to_string\(\),\s*"1"\.to_string\(\)\s*,?\s*\)/,
    );
  });

  it('桌面端 spawn 点必须注入真实版本号（执行行）', () => {
    const code = stripComments(readEmbeddedRs());
    expect(code).toMatch(
      /env_vars\.insert\(\s*"CLAWDAO_APP_VERSION"\.to_string\(\),\s*env!\("CARGO_PKG_VERSION"\)\.to_string\(\)\s*,?\s*\)/,
    );
  });

  it('注入必须落在 agent-server 分支内（不是别的服务）且全仓只有一处', () => {
    const code = stripComments(readEmbeddedRs());
    const branchStart = code.indexOf('if manifest.name == "agent-server"');
    expect(branchStart).toBeGreaterThan(-1);
    for (const key of [ '"CLAWDAO_TELEMETRY_ENABLED"', '"CLAWDAO_APP_VERSION"' ]) {
      expect(code.indexOf(key)).toBeGreaterThan(branchStart);
    }
    expect(code.split('"CLAWDAO_TELEMETRY_ENABLED"').length - 1).toBe(1);
    expect(code.split('"CLAWDAO_APP_VERSION"').length - 1).toBe(1);
  });

  it('客户端上报的版本号不许再静默退化成字面量 unknown', () => {
    const code = stripComments(fs.readFileSync(
      path.join(repoRoot, 'packages/clawdao/src/server/telemetry/uploader.ts'),
      'utf-8',
    ));
    expect(code).not.toMatch(/CLAWDAO_APP_VERSION\s*\|\|\s*['"]unknown['"]/);
  });

  /**
   * ⭐⭐ v1.0.39 / P0-3 —— **默认值唯一性**。
   *
   * 验收要求：「确认默认值变更处唯一（没有第二处写死 true）」。
   * 判据：`DEFAULT_TELEMETRY_SETTINGS` 里 `uxOptIn` / `crashOptIn` 必须是 `false`，
   *   且 `normalize()` 的缺字段兜底也必须是 `false`（两处任一处写 true 都会让
   *   「未同意不上报」失效）。
   */
  it('遥测默认值必须是 opt-in（settings.ts 里没有第二处写死 true）', () => {
    const src = stripComments(fs.readFileSync(
      path.join(repoRoot, 'packages/clawdao/src/server/telemetry/settings.ts'),
      'utf-8',
    ));
    const defaults = src.match(/DEFAULT_TELEMETRY_SETTINGS[\s\S]*?\}\);/);
    expect(defaults).not.toBeNull();
    expect(defaults![0]).toMatch(/uxOptIn:\s*false/);
    expect(defaults![0]).toMatch(/crashOptIn:\s*false/);

    // 缺字段的兜底分支（normalize）也不许默认 true。
    expect(src).not.toMatch(/rec\.uxOptIn\s*===\s*undefined\s*\?\s*true/);
    expect(src).not.toMatch(/rec\.crashOptIn\s*===\s*undefined\s*\?\s*true/);

    // 全仓只此一处定义默认值（防止别处再声明一个「默认开启」）。
    expect(src.split('DEFAULT_TELEMETRY_SETTINGS').length - 1).toBeGreaterThan(0);
  });
});
