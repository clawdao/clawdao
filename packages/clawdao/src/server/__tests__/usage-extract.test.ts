/**
 * 用量提取的守卫（A18）—— 守住 2026-10-22 修掉的真缺陷。
 *
 * ⭐⭐ 那个缺陷：`pi-runtime.ts` 从 **`finalEvent`（映射后的事件）** 取 usage
 *   ⇒ `mapEvent` 已把 usage 丢掉 ⇒ **恒 undefined**
 *   ⇒ `session.token_usage` **从来没 publish 过** ⇒ A18 不成立。
 *
 * ⭐⭐⭐ **本守卫的关键设计**：
 *   ① **行为断言**（纯函数喂各种形状 ⇒ 断言结果）⇒ 不依赖真跑一个回合；
 *   ② **接线断言**（读 `pi-runtime.ts` 源码 ⇒ 断言它调用的是这个纯函数
 *      且**传了原始事件**）⇒ 防止有人把 `extractTokenUsage(event, finalEvent)`
 *      改回 `extractTokenUsage(finalEvent)`（那就等于没修）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { extractTokenUsage } from '../usage-extract';

describe('⭐⭐⭐ 用量提取（A18）', () => {
  test('① ⭐ 原始事件的 message.usage（真实形状：message_end）能被提取', () => {
    // ⭐ vendor 的 `MessageEndEvent { type:'message_end'; message: AgentMessage }`
    //   且 `AssistantMessage.usage: Usage = {input, output, totalTokens, ...}`
    const raw = {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [],
        usage: { input: 1234, output: 567, totalTokens: 1801, cacheRead: 0, cacheWrite: 0 },
      },
    };
    expect(extractTokenUsage(raw)).toEqual({ input: 1234, output: 567, total: 1801 });
  });

  test('② ⭐ 映射后的事件（没有 usage）⇒ 提取不到（这正是原缺陷的现场）', () => {
    const mapped = { type: 'text', timestamp: 'x', payload: { text: 'hi' } };
    expect(extractTokenUsage(mapped)).toBeUndefined();
  });

  test('③ ⭐ 原件没有、映射后有 ⇒ 退回映射后（兼容别的 vendor 版本）', () => {
    const mapped = { type: 'x', message: { usage: { input: 1, output: 2, totalTokens: 3 } } };
    expect(extractTokenUsage({ type: 'y' }, mapped)).toEqual({ input: 1, output: 2, total: 3 });
  });

  test('④ 缺 totalTokens ⇒ 兜底 input + output', () => {
    const raw = { message: { usage: { input: 7, output: 3 } } };
    expect(extractTokenUsage(raw)).toEqual({ input: 7, output: 3, total: 10 });
  });

  test('⑤ usage 直接挂在对象上（不带 message 包装）也能认', () => {
    const raw = { usage: { input: 5, output: 5, totalTokens: 10 } };
    expect(extractTokenUsage(raw)).toEqual({ input: 5, output: 5, total: 10 });
  });

  test('⑥ 非对象 / 空 ⇒ undefined', () => {
    expect(extractTokenUsage(undefined)).toBeUndefined();
    expect(extractTokenUsage(null)).toBeUndefined();
    expect(extractTokenUsage('x')).toBeUndefined();
    expect(extractTokenUsage({})).toBeUndefined();
  });

  test('⑦ ⭐⭐ 接线断言：pi-runtime 必须用这个纯函数，且**必须传原始事件**', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf-8');
    // ⭐⭐ v1.0.33 / fix-43 —— 提取点与发布点**不再相邻**了
    //   （发布被挪进节流器 ⇒ 两处代码之间隔了几百行）
    // ⇒ 断言改成「**分别**钉住提取点与发布点」，而不是「发布点前 900 字符」。
    //
    // ⚠️ 老写法（窗口断言）在发布点搬家后会**假红**
    //   ⇒ 而它守的其实是「提取用的是原始事件」⇒ 意图必须保住。
    const extractIdx = src.indexOf('extractTokenUsage(');
    expect(extractIdx).toBeGreaterThanOrEqual(0);
    // ⭐⭐ **必须传原始事件**（`event`）⇒ 只传 `finalEvent` 就等于没修
    const extractSeg = src.slice(extractIdx, extractIdx + 200);
    expect(extractSeg).toMatch(/extractTokenUsage\(\s*event\s*,/);
    // ⭐ 且**不能**再出现「直接从 finalEvent 取 usage」的老写法
    expect(extractSeg).not.toMatch(/finalEvent\s+as\s*\{[^}]*usage/);

    // ⭐ 发布点仍在 pi-runtime（节流器的 send 回调里）⇒ 事件形状不许漂。
    const idx = src.indexOf("type: 'session.token_usage'");
    expect(idx).toBeGreaterThanOrEqual(0);
    const publishSeg = src.slice(idx, idx + 400);
    for (const field of ['promptTokens', 'completionTokens', 'totalTokens']) {
      expect(publishSeg, `token_usage 事件应带 ${field}`).toContain(field);
    }
    // ⭐⭐ fix-43：发布必须**经过节流器**（否则高频 topic 会把 bus 预算吃光）。
    expect(src).toContain('publishTokenUsageThrottled(');
  });

  test('⑧ ⭐ vendor 的 Usage 类型确实有 input/output/totalTokens（形状没漂）', () => {
    // ⭐ 直接读 vendor 的 .d.ts ⇒ vendor 改字段名时这里先红
    //   （本文件在 packages/clawdao/src/server/__tests__/ ⇒ 到仓库根要 5 级）
    const dts = readFileSync(
      join(
        import.meta.dir,
        '..', '..', '..', '..', '..',
        'node_modules', '@earendil-works', 'pi-ai', 'dist', 'types.d.ts',
      ),
      'utf-8',
    );
    const i = dts.indexOf('export interface Usage {');
    expect(i).toBeGreaterThanOrEqual(0);
    // ⚠️ 这里原来切的是**固定 600 字符**窗口 —— pi-ai 1.10.0 在 `Usage` 里新增了
    //   `imageOutput?` 等可选字段（带多行注释），把 `totalTokens` 挤出了窗口
    //   ⇒ 形状一个字没漂，守卫却假红。
    //   ⇒ 改成切**整个接口块**（到第一个顶格 `}` 为止）：判据是「字段还在」，
    //     不是「字段在前 600 字符内」。
    const end = dts.indexOf('\n}', i);
    expect(end).toBeGreaterThan(i);
    const seg = dts.slice(i, end + 2);
    expect(seg).toContain('input: number');
    expect(seg).toContain('output: number');
    expect(seg).toContain('totalTokens: number');
  });
});
