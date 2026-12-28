/**
 * 「市场 → 本地」桥接的事件形态契约（v1.0.32 / plan 069）
 *
 * ⚠️ **这个测试是为一次真实回归写的。**
 *
 * 桥接（ddn-hub-marketplace.tsx）在 2026-10-12 从 emit 裸字符串 `url`
 * 改成了 emit 对象 `{url, payload}`（为了把内联正文带过去）。
 * 而 `MarketplaceInstallHandler` 仍按 string 收 —— 于是它把**对象**
 * 喂给 parseUrl，`typeof raw !== 'string'` 直接返回 null ⇒
 * **应用安装静默失效**：不报错、不弹窗、什么都不发生。
 *
 * 单测全绿也不会发现 —— 崩的是「类型」，不是「逻辑」。
 * 所以这里把**两种形态都钉成契约**：谁改了 emit，就必须同时改这里。
 */

import { describe, it, expect } from 'vitest';
import { parseMarketplaceDeepLink, isAppInstallLink } from '../marketplaceTransfer';

const VALID_UUID = 'a1111111-1111-4111-8111-111111111111';
const base = `clawdao://marketplace/install?uuid=${VALID_UUID}&name=看板&url=https://cdn.limschain.com/app.zip`;

describe('桥接事件形态：两种都要能解析', () => {
  it('形态 1：裸 URL 字符串（旧版 ddn-hub / OS deeplink）', () => {
    const link = parseMarketplaceDeepLink(base);
    expect(link).not.toBeNull();
    expect(link!.type).toBe('app'); // 无 type 参数 → 向后兼容按 app
    expect(isAppInstallLink(link!)).toBe(true);
  });

  it('形态 2：{url, payload} 对象里的 url 同样可解析（桥接改成对象后）', () => {
    const item = { url: base, payload: { snapshotVersion: '1.0', assetType: 'app' } };
    // 监听器会先归一化出 item.url —— 这一步之后必须还能正常解析
    const link = parseMarketplaceDeepLink(
      typeof item === 'string' ? item : item.url,
    );
    expect(link).not.toBeNull();
    expect(isAppInstallLink(link!)).toBe(true);
  });

  it('若把对象直接喂给 parseUrl 会返回 null —— 这正是那次回归的机理', () => {
    // ⚠️ 这条断言不是"期望行为"，是**回归机理本身**的记录：
    // 若将来 parseUrl 改成能吃对象，下面这条会失败 —— 那是好事，
    // 因为那意味着两侧形态真的统一了，届时本文件可简化。
    expect(parseMarketplaceDeepLink({ url: base, payload: {} } as any)).toBeNull();
  });
});

describe('type 参数分流', () => {
  it('带 type=template 时归组织模板，不再被当 app', () => {
    const link = parseMarketplaceDeepLink(
      `clawdao://marketplace/install?type=template&uuid=${VALID_UUID}&name=AI%20开发团队`,
    );
    expect(link).not.toBeNull();
    expect(link!.type).toBe('template');
    expect(isAppInstallLink(link!)).toBe(false);
  });

  it('每类 type 都正确分流', () => {
    for (const t of ['app', 'skill', 'mcp', 'prompt', 'employee', 'template']) {
      const link = parseMarketplaceDeepLink(
        `clawdao://marketplace/install?type=${t}&uuid=${VALID_UUID}&name=x`,
      );
      expect(link, `${t} 应能解析`).not.toBeNull();
      expect(link!.type).toBe(t);
    }
  });

  it('不认识的 type 直接拒 —— 不能默默退回 app', () => {
    // 这条是「装提示词变应用」的根治点：
    // 宁可明确失败，也不能把 prompt/plugin 当 app 装进目录
    const link = parseMarketplaceDeepLink(
      `clawdao://marketplace/install?type=plugin&uuid=${VALID_UUID}&name=x`,
    );
    expect(link).toBeNull();
  });

  it('内联发布资产没有 url 也能解析（正文走 payload）', () => {
    const link = parseMarketplaceDeepLink(
      `clawdao://marketplace/install?type=template&uuid=${VALID_UUID}&name=AI%20开发团队`,
    );
    expect(link).not.toBeNull();
    expect(link!.url).toBe('');
  });
});