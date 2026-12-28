/**
 * `services/__tests__/updatePolicyFlow.test.ts` —— **发布门 / 灰度**的接线守卫
 * （v1.0.37 / plan 161 §9.1）。
 *
 * ## 钉的是「链路接对了」，不是「函数写对了」
 *
 * · `planUpdateCheck`（纯函数）的三档行为 ⇒ 行为级断言；
 * · `App.tsx` 的 `runCheck` **必须**按那份计划走 ⇒ 源码级断言
 *   （与既有 `appUpdateState.test.ts` 同一套手法：剥注释后再匹配）。
 *
 * ⭐ **变异验证**（每条都验过「改坏就红」）：
 * · 去掉控制面查询 ⇒ ① 红；
 * · 不把 `manifestUrl` 传给插件 ⇒ ② 红；
 * · 把 `action=none` 也去查清单 ⇒ ③ 红（行为级）。
 *
 * @module services/__tests__/updatePolicyFlow
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../test-utils/stripSourceComments';
import { planUpdateCheck, type UpdatePolicy } from '../updatePolicy';

const WEB_SRC = join(__dirname, '..', '..');

function readAppSrc(): string {
  return stripSourceComments(readFileSync(join(WEB_SRC, 'App.tsx'), 'utf8'));
}

/** 抠出一个 `const X = useCallback(...)` 的顶层片段。 */
function extractHook(src: string, name: string): string {
  const start = src.indexOf(`const ${name} = useCallback`);
  expect(start, `App.tsx 里找不到 ${name}`).toBeGreaterThanOrEqual(0);
  const rest = src.slice(start);
  const end = rest.indexOf('\n  const ');
  return end === -1 ? rest : rest.slice(0, end);
}

const policy = (over: Partial<UpdatePolicy> = {}): UpdatePolicy => ({
  action: 'update',
  reason: 'canary_hit',
  channel: 'stable',
  ...over,
});

describe('planUpdateCheck —— 三档（纯函数）', () => {
  it('⭐ 拿不到策略（控制面不可达）⇒ 查根清单（回落）', () => {
    const plan = planUpdateCheck(null);
    expect(plan.kind).toBe('check');
    expect(plan.manifestUrl).toBeUndefined();
  });

  it('⭐ action=none ⇒ **不查清单**（门：官网没发版 / 灰度未命中）', () => {
    const plan = planUpdateCheck(policy({ action: 'none', reason: 'not_in_canary' }));
    expect(plan.kind).toBe('gated');
  });

  it('⭐ action=update ⇒ 查**控制面给的**那份清单', () => {
    const plan = planUpdateCheck(
      policy({ manifestUrl: 'https://s3.limschain.com/clawdao/1.0.38/latest-darwin-aarch64.json' }),
    );
    expect(plan.kind).toBe('check');
    expect(plan.manifestUrl).toContain('1.0.38/latest-darwin-aarch64.json');
  });
});

describe('App.tsx 的更新流程 —— 接线守卫', () => {
  it('① ⭐ runCheck 必须**先问控制面**', () => {
    const fn = extractHook(readAppSrc(), 'runCheck');
    // 破坏：把控制面查询删掉 ⇒ 本条红（那就退回「只看根清单」的老行为 ⇒
    // 官网还没发版客户端就升级）。
    expect(fn).toMatch(/resolveUpdatePolicy\(\)/);
    expect(fn).toMatch(/planUpdateCheck\(/);
  });

  it('② ⭐ 插件检查必须拿到控制面给的清单 URL', () => {
    const fn = extractHook(readAppSrc(), 'runCheck');
    // 破坏：写成 `checkForAppUpdateSafe()`（不传 URL）⇒ 本条红
    // ⇒ 灰度永远查的是根清单。
    expect(fn).toMatch(/checkForAppUpdateSafe\(plan\.manifestUrl\)/);
    expect(fn).not.toMatch(/checkForAppUpdateSafe\(\)/);
  });

  it('③ ⭐ 「不用更新」这一档**不许**触发插件检查', () => {
    const fn = extractHook(readAppSrc(), 'runCheck');
    // 门这一档必须是「不查清单」⇒ 源码里 gated 分支先于插件调用收口。
    const gatedAt = fn.indexOf("plan.kind === 'gated'");
    const checkAt = fn.indexOf('checkForAppUpdateSafe(');
    expect(gatedAt).toBeGreaterThanOrEqual(0);
    expect(checkAt).toBeGreaterThanOrEqual(0);
    expect(gatedAt, '门这一档必须先判出来').toBeLessThan(checkAt);
  });

  it('④ ⭐ 状态写入仍然全部走 applyUpdateCheckOutcome（既有守卫不许破）', () => {
    const fn = extractHook(readAppSrc(), 'runCheck');
    expect(fn).not.toMatch(
      /setUpdateStatus\(\s*\{\s*state:\s*'(checking|upToDate|gated|available|unavailable|skipped|error)'/,
    );
    const writes = (fn.match(/setUpdateStatus\(/g) ?? []).length;
    const viaOutcome = (fn.match(/applyUpdateCheckOutcome\(/g) ?? []).length;
    const viaBegin = (fn.match(/\bbeginDownload\b/g) ?? []).length;
    expect(viaOutcome).toBe(6);
    expect(viaBegin).toBe(1);
    expect(writes).toBe(viaOutcome + viaBegin);
  });

  it('⑤ ⭐ 下载必须带**同一份**清单 URL（灰度命中的设备要能从那份清单下载）', () => {
    // ── 真机事故（2026-12-14，v1.0.39）─────────────────────────────────
    //   弹窗显示「版本更新 v1.0.39 / 下载中 0%」，控制台：
    //     [Update] download request failed: - "no update available"
    //   根因：检查用的是控制面给的 per-version 清单（1.0.39 ✅），
    //   下载命令却自己重查**配置里的根清单**（还是 1.0.38）⇒ Ok(None)
    //   ⇒ 灰度设备「查得到、下不来」。S3 侧完全正常（清单 + tar.gz + 签名都验过）。
    const app = readAppSrc();
    const runCheck = extractHook(app, 'runCheck');
    // ① 检查出「有更新」时，记住这次用的清单 URL
    expect(runCheck).toMatch(/updateManifestUrlRef\.current\s*=\s*plan\.manifestUrl/);

    // ② 下载原样带上它
    const download = extractHook(app, 'startUpdateDownload');
    expect(download).toMatch(/downloadAppUpdate\(updateManifestUrlRef\.current\)/);
    // 破坏：写回 `downloadAppUpdate()`（不传）⇒ 本条红
    //   ⇒ Rust 回落根清单 ⇒ 灰度设备永远下载不下来。
    expect(download).not.toMatch(/downloadAppUpdate\(\s*\)/);
  });
});
