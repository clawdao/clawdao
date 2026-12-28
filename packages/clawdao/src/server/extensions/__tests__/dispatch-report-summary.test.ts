/**
 * `extensions/__tests__/dispatch-report-summary.test.ts` —— **派工交接稿**的守卫。
 *
 * ⭐ v1.0.35 / plan 128。
 *
 * ## 它守住什么
 *
 * 用户的原始诉求（2026-11-17 截图）：
 * > 「每次唤醒 CEO，派工的子员工每次返回都给它那么多信息吗？」
 *
 * 真机答案是「是」—— 员工回话**全文**被塞进 CEO 上下文（单条实测 16.5 KB），
 * 且在「落盘气泡」与「唤醒 prompt」里**各存一份** ⇒ 同一份过程日志付两次钱，
 * 而且**每一轮**都要重读。
 *
 * ⇒ 本文件守住判据：**进 CEO 上下文的只有结论层（交接稿）**，
 * 过程明细必须留档 + 给指针，且**必须如实标注**是否被节选。
 *
 * ⚠️ 读源码的守卫一律**先剥注释**再匹配（本仓已踩同款坑 3 次）。
 */

import { describe, expect, test } from 'bun:test';
import {
  HANDOFF_FIELDS,
  MAX_DIGEST_CHARS,
  buildDispatchDigest,
  parseHandoffFields,
  appendHandoffInstruction,
} from '../dispatch-report-summary';

/** 一段有辨识度的「过程日志」尾巴（用来证明它**没有**进摘要）。 */
const PROCESS_TAIL = 'ZZZ_PROCESS_LOG_ONLY_MARKER_9f3a';

describe('① G1 —— 交接稿字段抽取（三种写法都要认）', () => {
  test('行内写法：`结论：…` / `- **改动**：…`', () => {
    const fields = parseHandoffFields(
      ['结论：改完了，430ms 的写死延迟去掉了', '- **改动**：a.ts、b.ts'].join('\n'),
    );
    const byLabel = Object.fromEntries(fields.map((f) => [f.label, f.value]));
    expect(byLabel['结论']).toBe('改完了，430ms 的写死延迟去掉了');
    expect(byLabel['改动']).toBe('a.ts、b.ts');
  });

  test('标题式：`## 验证` + 下一段正文', () => {
    const fields = parseHandoffFields(['## 验证', 'npm test 30/30 全绿', '', '## 产物', 'outputs/p0/'].join('\n'));
    const byLabel = Object.fromEntries(fields.map((f) => [f.label, f.value]));
    expect(byLabel['验证']).toContain('npm test 30/30');
    expect(byLabel['产物']).toContain('outputs/p0/');
  });

  test('加粗标题行（`**产物**`）+ 下一段', () => {
    const fields = parseHandoffFields(['**产物**', 'outputs/screens/'].join('\n'));
    expect(fields.find((f) => f.label === '产物')?.value).toContain('outputs/screens/');
  });

  test('⭐ 标签不能被正文误命中（「结论先行」不算「结论」字段）', () => {
    const fields = parseHandoffFields('结论先行，下面是过程日志');
    expect(fields.find((f) => f.label === '结论')).toBeUndefined();
  });
});

describe('② G2 —— 摘要只给结论层，过程日志**不许**进摘要', () => {
  test('⭐ 结构化命中 ⇒ 摘要是 4 行字段，**不含**过程日志', () => {
    const reply = [
      '结论：把写死的 430ms 拆成了三条独立滑块',
      '改动：rhythm-panel.ts、livewall.carousel.step',
      '验证：npm run typecheck ✅ / npm test ✅ 30/30',
      '产物：outputs/p0-evidence/（截图 6 张）',
      '',
      '## 实现要点',
      PROCESS_TAIL,
    ].join('\n');
    const digest = buildDispatchDigest({ reply, fullTextPath: '/tmp/x.md' });
    expect(digest.source).toBe('handoff');
    expect(digest.digest).toContain('结论：把写死的 430ms 拆成了三条独立滑块');
    expect(digest.digest).toContain('验证：npm run typecheck');
    expect(digest.digest).not.toContain(PROCESS_TAIL);
  });

  test('⭐ 没有结构化字段 ⇒ 兜底取开头节选，并**如实标注**是节选', () => {
    const reply = ['老板，改完了，核心问题找到了。', '', PROCESS_TAIL.repeat(40)].join('\n');
    const digest = buildDispatchDigest({ reply });
    expect(digest.source).toBe('truncated');
    expect(digest.digest).toContain('老板，改完了');
    expect(digest.digest).toContain('节选');
    expect(digest.digest).not.toContain(PROCESS_TAIL.repeat(2));
  });

  test('⭐ 开头也被截断 ⇒ source=truncated 且**必须标注已截断**', () => {
    const reply = 'x'.repeat(MAX_DIGEST_CHARS * 3);
    const digest = buildDispatchDigest({ reply });
    expect(digest.source).toBe('truncated');
    expect(digest.truncated).toBe(true);
    expect(digest.digest).toContain('节选');
    expect(digest.digest.length).toBeLessThan(MAX_DIGEST_CHARS * 2);
  });

  test('空回话 ⇒ 如实说没有回话内容', () => {
    const digest = buildDispatchDigest({ reply: '   ' });
    expect(digest.source).toBe('empty');
    expect(digest.digest).toContain('没有回话内容');
  });
});

describe('③ G3 —— 全文指针必带（用户随时能查全过程）', () => {
  test('有落盘路径 ⇒ 指针写「全文：…」', () => {
    const digest = buildDispatchDigest({
      reply: '结论：好了\n改动：无',
      fullTextPath: '/Users/x/.clawdao/dispatch-reports/d1.md',
      employeeSessionKey: 'clawdao:employee:e1:s1',
    });
    expect(digest.digest).toContain('/Users/x/.clawdao/dispatch-reports/d1.md');
    expect(digest.digest).toContain('clawdao:employee:e1:s1');
  });

  test('⭐ 没落盘路径 ⇒ **不许**说「已省略」（诚实性：过程是真的没了）', () => {
    const digest = buildDispatchDigest({ reply: '结论：好了\n改动：无' });
    expect(digest.digest).not.toContain('已省略');
    expect(digest.digest).toContain('未能留存');
  });

  test('⭐ 有落盘路径 ⇒ 才许说「已省略」', () => {
    const digest = buildDispatchDigest({
      reply: '结论：好了\n改动：无',
      fullTextPath: '/tmp/x.md',
    });
    expect(digest.digest).toContain('已省略');
    expect(digest.digest).toContain('/tmp/x.md');
  });
});

describe('④ G4 —— 派工尾注（让员工主动写结论层）', () => {
  test('⭐ 保留原任务正文（一个字都不许丢）', () => {
    const task = '请用 ffmpeg-skill 按 PPT 风格做一份分享视频';
    const composed = appendHandoffInstruction(task);
    expect(composed.startsWith(task)).toBe(true);
  });

  test('⭐ 四个字段标签一个都不能少（与解析器共用同一份契约）', () => {
    const composed = appendHandoffInstruction('任务');
    for (const f of HANDOFF_FIELDS) {
      expect(composed).toContain(`${f.label}：${f.hint}`);
    }
  });

  test('⭐ 尾注必须说清「只有这 4 行会被转交」（否则员工会当噪声）', () => {
    const composed = appendHandoffInstruction('任务');
    expect(composed).toContain('只有这 4 行');
  });
});
