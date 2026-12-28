/**
 * fallback-only-skills.test.ts —— 批注 #2「能力标签不是技能」的守卫。
 *
 * ## 现场（用户 2026-12 截图批注）
 *
 * > 「`image-understanding` 不是技能，是模型标签，告诉程序该模型能理解图片。
 * >  看来，逻辑上把标签当技能了，错误。」
 *
 * 事实上有**两个同名不同物**的东西：
 *
 * | 名字 | 是什么 | 该走的路径 |
 * |---|---|---|
 * | 能力标签 `image-understanding` | 模型能力标签 ⇒ 翻成 `input:['text','image']`（web `catalog.modelInputFromCapabilities`） | **主路径**：图片直接进模型 |
 * | 技能 `clawdao/skills@image-understanding` | 真技能（`scripts/` + 外部 API 密钥） | **兜底**：模型读不了图时才用 |
 *
 * 模型以前会把兜底手段当首选 ⇒ 出现「read 读图失败 → 装 python 脚本 →
 * 没装 Python → 才想到用密钥调视觉模型」这条**反的**顺序。
 * ⇒ 现在注入「按需层」时给这两条追加兜底注记（不删技能目录）。
 */
import { describe, expect, test } from 'bun:test';
import {
  FALLBACK_ONLY_SKILL_BASENAMES,
  FALLBACK_ONLY_SKILL_NOTE,
  isFallbackOnlySkill,
  shouldInjectSkill,
  skillBasename,
  withFallbackOnlyNote,
} from '../skills/fallback-only';

describe('skillBasename —— 两种写法都认', () => {
  test('命名空间写法', () => {
    expect(skillBasename('clawdao/skills@image-understanding')).toBe('image-understanding');
  });

  test('裸 id 写法', () => {
    expect(skillBasename('image-understander')).toBe('image-understander');
  });

  test('其它命名空间', () => {
    expect(skillBasename('other/ns@pdf')).toBe('pdf');
  });

  test('空字符串不炸', () => {
    expect(skillBasename('')).toBe('');
    // @ts-expect-error 故意传非法输入
    expect(skillBasename(undefined)).toBe('');
  });
});

describe('isFallbackOnlySkill —— 只圈住「需外部脚本+密钥的视觉技能」', () => {
  test('两条视觉技能都是兜底', () => {
    expect(isFallbackOnlySkill('clawdao/skills@image-understanding')).toBe(true);
    expect(isFallbackOnlySkill('clawdao/skills@image-understander')).toBe(true);
    expect(isFallbackOnlySkill('image-understanding')).toBe(true);
  });

  test('⚠️ 别的技能不受影响（不许顺手扩大范围）', () => {
    expect(isFallbackOnlySkill('clawdao/skills@pdf')).toBe(false);
    expect(isFallbackOnlySkill('clawdao/skills@image-generation')).toBe(false);
    expect(isFallbackOnlySkill('clawdao/skills@baoyu-image-gen')).toBe(false);
    expect(isFallbackOnlySkill('')).toBe(false);
  });

  test('清单是单一真值（防止在别处又写一份字面量）', () => {
    expect(FALLBACK_ONLY_SKILL_BASENAMES).toContain('image-understanding');
    expect(FALLBACK_ONLY_SKILL_BASENAMES).toContain('image-understander');
  });
});

describe('withFallbackOnlyNote —— 注入「按需层」时的口径', () => {
  test('兜底技能：原描述保留 + 追加注记', () => {
    const out = withFallbackOnlyNote('clawdao/skills@image-understanding', 'Analyze images.');
    expect(out).toBeDefined();
    expect(out!.startsWith('Analyze images.')).toBe(true);
    expect(out!).toContain(FALLBACK_ONLY_SKILL_NOTE);
    // 关键口径：直接看图优先 / 先直调密钥视觉模型 / 不先装脚本
    expect(out!).toContain('直接看图');
    expect(out!).toContain('已配置密钥的视觉模型直调');
    expect(out!).toContain('不要先装环境');
  });

  test('非兜底技能：逐字返回（不改别人的提示词）', () => {
    expect(withFallbackOnlyNote('clawdao/skills@pdf', 'PDF things')).toBe('PDF things');
  });

  test('兜底技能没描述时也给出注记（不返回 undefined）', () => {
    expect(withFallbackOnlyNote('image-understander', '')).toBe(FALLBACK_ONLY_SKILL_NOTE);
    expect(withFallbackOnlyNote('image-understander', undefined)).toBe(FALLBACK_ONLY_SKILL_NOTE);
  });

  test('纯函数（同入同出）', () => {
    const a = withFallbackOnlyNote('image-understanding', 'x');
    const b = withFallbackOnlyNote('image-understanding', 'x');
    expect(a).toBe(b);
  });
});

/**
 * ⭐⭐ v1.0.39（用户批注 #2）—— **能不能读图决定要不要下发兜底技能**。
 *
 * 上一轮只加了一句注记就交差了，真机证明不够：模型声明能读图时，清单里
 * 仍然摆着一个叫 `image-understanding` 的技能（描述还是 “Analyze images
 * using … Vision models”）⇒ 模型把「模型能力标签」当成「必须跑一遍的技能」。
 *
 * ⇒ 现在：能读图 ⇒ **不下发**（它只会误导）；读不了图 ⇒ 照旧下发
 *   （用户明令不许删真能用的兜底手段），并附正确顺序注记。
 */
describe('shouldInjectSkill —— 能力标签不当技能下发（批注 #2）', () => {
  test('⭐ 模型能读图 ⇒ 兜底技能**不进**按需层清单', () => {
    expect(shouldInjectSkill('clawdao/skills@image-understanding', { modelReadsImages: true })).toBe(false);
    expect(shouldInjectSkill('clawdao/skills@image-understander', { modelReadsImages: true })).toBe(false);
  });

  test('⭐ 模型读不了图 ⇒ 兜底技能**照旧下发**（不删用户真能用的手段）', () => {
    expect(shouldInjectSkill('clawdao/skills@image-understanding', { modelReadsImages: false })).toBe(true);
    expect(shouldInjectSkill('clawdao/skills@image-understander', { modelReadsImages: false })).toBe(true);
  });

  test('普通技能两种情形都下发（不许连坐）', () => {
    for (const id of ['clawdao/skills@pdf', 'clawdao/skills@browser-click', 'add-memory']) {
      expect(shouldInjectSkill(id, { modelReadsImages: true })).toBe(true);
      expect(shouldInjectSkill(id, { modelReadsImages: false })).toBe(true);
    }
  });

  test('纯函数（同入同出）', () => {
    const a = shouldInjectSkill('image-understanding', { modelReadsImages: true });
    const b = shouldInjectSkill('image-understanding', { modelReadsImages: true });
    expect(a).toBe(b);
  });
});
