/**
 * onboarding/tours/*.json —— 页签引导回归（v1.0.32）。
 *
 * 这批测试守三件容易静默失效的事：
 *   1. 每份 tour JSON 都过得了 normalizeGuide（写坏字段不会静默丢文件）；
 *   2. featureKey 唯一 + pagePath 与 App 的 `/${activeView}` 对得上
 *      （对不上 = 自动引导永远不触发，而且**不报错**）；
 *   3. 欢迎 tour 覆盖全部左侧导航项 —— 用户点名的「应用 / 发现」此前缺席，
 *      同类缺陷（任务）一并纳入守。
 */
import { describe, it, expect } from 'vitest';
import { GUIDE_DEFINITIONS, findGuideByFeatureKey } from '../guideData';
import { normalizeGuide } from '../guideTypes';
import { matchPagePath } from '../guideStorage';

/** App.tsx `<nav>` 里那一组按钮的 key（apps / discover / settings 也在其中）。 */
const NAV_KEYS = [
  'stage',
  'sessions',
  'taskCenter',
  'files',
  'capabilities',
  'apps',
  'discover',
] as const;

/** 本批要求「页内必须有引导」的页签 featureKey。 */
const TAB_FEATURE_KEYS = [
  'stage',
  'sessions',
  'task-center',
  'space',
  'capabilities',
  'apps',
  'discover',
  'settings',
] as const;

describe('tours 目录', () => {
  it('每份 JSON 都能通过 normalizeGuide（写坏字段不会被静默丢弃）', () => {
    // 前提断言：glob 真的捞到了文件，否则下面的循环是空转。
    expect(GUIDE_DEFINITIONS.length).toBeGreaterThanOrEqual(10);

    for (const guide of GUIDE_DEFINITIONS) {
      expect(normalizeGuide(guide), `${guide.name} 反序列化后丢了字段`).toEqual(guide);
    }
  });

  it('featureKey 全局唯一', () => {
    const keys = GUIDE_DEFINITIONS.map((g) => g.featureKey);
    expect(keys.every((k) => typeof k === 'string' && k.length > 0)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('每份 guide 都有 uuid / name / type 且已发布启用', () => {
    for (const guide of GUIDE_DEFINITIONS) {
      expect(guide.uuid, guide.name).toBeTruthy();
      expect(guide.type, guide.name).toBeTruthy();
      expect(guide.enabled, guide.name).toBe(true);
      expect(guide.status, guide.name).toBe('published');
    }
  });
});

describe('页签引导覆盖', () => {
  it.each(TAB_FEATURE_KEYS)('featureKey "%s" 有对应的 tour', (key) => {
    expect(findGuideByFeatureKey(key), `缺少 tours/<key>.tour.json`).toBeDefined();
  });

  it.each(TAB_FEATURE_KEYS)('"%s" 的 tour 至少一步且每步都有 target', (key) => {
    const guide = findGuideByFeatureKey(key)!;
    expect(guide.type).toBe('tour');
    expect(guide.steps?.length ?? 0).toBeGreaterThan(0);
    for (const step of guide.steps ?? []) {
      expect(step.title, `${key} 有一步缺 title`).toBeTruthy();
      expect(step.target?.value, `${key} 的「${step.title}」缺 target`).toBeTruthy();
    }
  });

  it.each(TAB_FEATURE_KEYS)('"%s" 的 pagePath 能匹配 App 的 /${route}', (key) => {
    const guide = findGuideByFeatureKey(key)!;
    // App.tsx 传的是 `/${activeView}`；写错 pagePath ⇒ 自动引导静默不触发。
    const routes: Record<string, string> = {
      stage: '/stage',
      sessions: '/sessions',
      'task-center': '/taskCenter',
      space: '/files',
      capabilities: '/capabilities',
      apps: '/apps',
      discover: '/discover',
      settings: '/settings',
    };
    expect(matchPagePath(guide.pagePath, routes[key])).toBe(true);
  });

  it('页签 tour 之间不会互相抢（pagePath 互不匹配）', () => {
    const routes: Record<string, string> = {
      stage: '/stage',
      sessions: '/sessions',
      'task-center': '/taskCenter',
      space: '/files',
      capabilities: '/capabilities',
      apps: '/apps',
      discover: '/discover',
      settings: '/settings',
    };
    for (const [key, route] of Object.entries(routes)) {
      const mine = findGuideByFeatureKey(key)!;
      for (const other of Object.keys(routes)) {
        if (other === key) continue;
        const theirs = findGuideByFeatureKey(other)!;
        expect(
          matchPagePath(theirs.pagePath, route),
          `${other} 的 pagePath 命中了 ${key} 的路由`,
        ).toBe(false);
      }
      expect(matchPagePath(mine.pagePath, route)).toBe(true);
    }
  });

  it('页签 tour 走 once + auto（首次进该 Tab 弹一次），手动 replay 不受限', () => {
    for (const key of TAB_FEATURE_KEYS) {
      const guide = findGuideByFeatureKey(key)!;
      expect(guide.trigger, key).toBe('auto');
      expect(guide.frequency?.mode, key).toBe('once');
      // 优先级必须低于 welcome(100) 与 llm-setup(90)，否则新用户进老板页
      // 会先看到页内引导而不是全局欢迎引导。
      expect(guide.priority ?? 0, key).toBeLessThan(90);
    }
  });
});

describe('全局欢迎引导覆盖全部左侧导航项', () => {
  it('应用 / 发现 / 任务 三项此前缺席，现已覆盖', () => {
    const welcome = findGuideByFeatureKey('welcome')!;
    const anchored = new Set(
      (welcome.steps ?? []).map((s) => s.target?.value).filter(Boolean) as string[],
    );

    // 用户 2026-10-17 明确点名「应用 / 市场」；任务属同类缺陷，一并补齐。
    for (const key of NAV_KEYS) {
      expect(anchored.has(`nav.${key}`), `欢迎引导缺 nav.${key}`).toBe(true);
    }
    // 右侧两个固定锚点也不能丢。
    expect(anchored.has('nav.settings')).toBe(true);
    expect(anchored.has('account.menu')).toBe(true);
  });

  it('每一步都锚在左侧导航或账号菜单上（不锚页内元素）', () => {
    const welcome = findGuideByFeatureKey('welcome')!;
    for (const step of welcome.steps ?? []) {
      const value = step.target?.value ?? '';
      expect(
        value.startsWith('nav.') || value === 'account.menu',
        `欢迎引导的「${step.title}」锚点异常：${value}`,
      ).toBe(true);
    }
  });
});
