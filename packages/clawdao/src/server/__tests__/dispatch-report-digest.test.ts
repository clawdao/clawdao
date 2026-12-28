/**
 * `server/__tests__/dispatch-report-digest.test.ts` —— **派工回报分层**的端到端守卫。
 *
 * ⭐ v1.0.35 / plan 128。
 *
 * ## 用户诉求（2026-11-17 截图）
 *
 * > 「每次唤醒 CEO，派工的子员工每次返回都给它那么多信息吗？」
 *
 * 真机答案是「是」：员工回话**全文**（单条实测 16.5 KB）被原样塞进 CEO 上下文，
 * 且在「落盘气泡」与「唤醒 prompt」里**各存一份** ⇒ 同一份过程日志付两次钱，
 * 并且**每一轮**都要重读（Pi SDK 把 `custom_message` 映射成 `role='user'`）。
 *
 * ## 本文件守住的**三条通道**
 *
 * | # | 通道 | 进 LLM 上下文？ |
 * |---|---|---|
 * | ① | bus 事件 `dispatch.completed` 的 `text` | 否（UI） |
 * | ② | 落进 CEO 会话的 `custom_message` | **是** |
 * | ③ | 唤醒 prompt 的 `notice.text` | **是** |
 *
 * ⇒ 三条通道的正文**都**必须只有「结论层」，过程明细必须**留档 + 给指针**。
 *
 * ⚠️ 读源码的守卫一律**先剥注释**再匹配（本仓已踩同款坑 3 次）。
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripComments } from './helpers/strip-comments';
import {
  startAsyncDispatch,
  renderDispatchReportText,
  DISPATCH_COMPLETED_EVENT_TYPE,
  type DispatchReport,
} from '../extensions/dispatch-async';
import { DISPATCH_REPORTS_DIR_ENV } from '../extensions/dispatch-report-store';

/** 有辨识度的「过程日志」标记（全文里才有 ⇒ 摘要里出现就是回归）。 */
const PROCESS_MARKER = 'PROCESS_ONLY_MARKER_7c1e';

const REPLY = [
  '结论：把写死的 430ms 拆成了三条独立滑块',
  '改动：rhythm-panel.ts、livewall.carousel.step',
  '验证：npm run typecheck ✅ / npm test ✅ 30/30',
  '产物：outputs/p0-evidence/（截图 6 张）',
  '',
  '## 实现要点',
  PROCESS_MARKER,
].join('\n');

describe('① G1 —— 渲染层：回报正文**绝不含**过程日志全文', () => {
  test('⭐ 有 digest ⇒ 只渲染 digest', () => {
    const report = {
      dispatchId: 'd1',
      sessionKey: 'clawdao:ceo:s1',
      employeeId: 'e1',
      employeeName: 'Zuckerberg',
      ok: true,
      reply: REPLY,
      digest: '结论：拆成三条滑块',
      digestSource: 'handoff',
    } as DispatchReport;
    const text = renderDispatchReportText(report);
    expect(text).toContain('结论：拆成三条滑块');
    expect(text).not.toContain(PROCESS_MARKER);
  });

  test('⭐⭐ 没有 digest（兜底）⇒ **现场算摘要**，仍然不许出全文', () => {
    // ⚠️ 这是关键的一格：旧调用方只给 `reply` ⇒ 若兜底直接用 reply，
    //   全文就会从这里漏回 CEO 上下文。
    const report = {
      dispatchId: 'd2',
      sessionKey: 'clawdao:ceo:s1',
      employeeId: 'e1',
      employeeName: 'Zuckerberg',
      ok: true,
      reply: REPLY,
    } as DispatchReport;
    const text = renderDispatchReportText(report);
    expect(text).toContain('结论：把写死的 430ms 拆成了三条独立滑块');
    expect(text).not.toContain(PROCESS_MARKER);
  });

  test('失败分支仍然如实报失败（不许被摘要逻辑吞掉）', () => {
    const report = {
      dispatchId: 'd3',
      sessionKey: 'clawdao:ceo:s1',
      employeeId: 'e1',
      employeeName: 'Jobs',
      ok: false,
      reply: '',
      error: '炸了',
    } as DispatchReport;
    expect(renderDispatchReportText(report)).toContain('失败');
    expect(renderDispatchReportText(report)).toContain('炸了');
  });
});

describe('② G2 —— 端到端：三条通道拿到的都是「结论层」，全文**留档**', () => {
  let dir: string;
  let prevEnv: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'clawdao-dispatch-reports-'));
    prevEnv = process.env[DISPATCH_REPORTS_DIR_ENV];
    process.env[DISPATCH_REPORTS_DIR_ENV] = dir;
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env[DISPATCH_REPORTS_DIR_ENV];
    else process.env[DISPATCH_REPORTS_DIR_ENV] = prevEnv;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 忽略 */
    }
  });

  test('⭐⭐⭐ bus 事件 / 落盘正文 / 全文文件，三者各司其职', async () => {
    const events: Array<Record<string, unknown>> = [];
    const persisted: Array<{ text: string; report: DispatchReport }> = [];

    const handle = startAsyncDispatch({
      sessionKey: 'clawdao:ceo:s1',
      employeeId: 'e1',
      employeeName: 'Zuckerberg',
      employeeSessionKey: 'clawdao:employee:e1:sess1',
      request: { prompt: '干活' },
      deps: {
        promptEmployee: async () => ({ success: true, reply: REPLY }),
        publish: (_topic, event) => {
          events.push(event);
        },
        persist: (_key, report, text) => {
          persisted.push({ text, report });
        },
      },
    });
    await handle.done;

    // ① bus 事件：正文是摘要，不是全文
    const done = events.find((e) => e.type === DISPATCH_COMPLETED_EVENT_TYPE);
    expect(done).toBeDefined();
    expect(String(done?.text)).toContain('结论：把写死的 430ms 拆成了三条独立滑块');
    expect(String(done?.text)).not.toContain(PROCESS_MARKER);

    // ② 落盘正文（**进 CEO 上下文的那条**）：同样只有摘要
    expect(persisted).toHaveLength(1);
    expect(persisted[0].text).not.toContain(PROCESS_MARKER);
    expect(persisted[0].text).toContain('结论：把写死的 430ms 拆成了三条独立滑块');

    // ③ 全文留档：文件里**确实有**全文（用户可查，CEO 想细看时可读）
    const fullTextPath = persisted[0].report.fullTextPath;
    expect(fullTextPath).toBeTruthy();
    expect(existsSync(fullTextPath as string)).toBe(true);
    const archived = readFileSync(fullTextPath as string, 'utf-8');
    expect(archived).toContain(PROCESS_MARKER);
    expect(archived).toContain('结论：把写死的 430ms 拆成了三条独立滑块');

    // ④ 指针必须出现在给 CEO 的正文里（否则用户拿不到全过程）
    expect(persisted[0].text).toContain(fullTextPath as string);
    expect(persisted[0].report.digestSource).toBe('handoff');
  });
});

describe('③ G3 —— 单一渲染点（不许第二处自己拼回报正文）', () => {
  test('⭐ 两个包的生产代码里，只有 dispatch-async.ts 渲染「【员工回报」', () => {
    // ⚠️⚠️ **口径教训（ABAB M2 实测）**：这条守卫第一版写的是
    //   「扫 `packages/clawdao/src`」⇒ 在 web 侧另拼一份「【员工回报」时
    //   **它照样绿** ⇒ 量具只覆盖了一半，却声称「全仓」。
    //   ⇒ 判据必须**同时**覆盖 sidecar 与 web 两个包（回报正文的两端）。
    const pkgRoot = join(import.meta.dir, '..', '..', '..'); // → packages/clawdao
    const repoRoot = join(pkgRoot, '..'); // → packages/
    const scanRoots = [join(pkgRoot, 'src'), join(repoRoot, 'web', 'src')];
    // ⚠️ plan 190 ③a —— 渲染器从 `dispatch-async.ts` **搬到了** `dispatch-report-text.ts`
    //   （那个文件当时 875 行 > 800 硬门禁 ⇒ 必须拆）。
    //   ⇒ 守卫的「唯一真值」不变（**仍然只允许一个文件**渲染「【员工回报」），
    //   只是允许清单里的**路径**变了。
    //   ⚠️ 下面另外断言「渲染点**恰好一个**」⇒ 搬家不会让守卫变弱。
    const allowed = [join('extensions', 'dispatch-report-text.ts')];

    const offenders: string[] = [];
    const renderers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (full.includes('__tests__')) continue;
        const src = stripComments(readFileSync(full, 'utf-8'));
        if (src.includes('【员工回报')) {
          renderers.push(full.replace(repoRoot, ''));
          if (!allowed.some((a) => full.endsWith(a))) {
            offenders.push(full.replace(repoRoot, ''));
          }
        }
      }
    };
    for (const root of scanRoots) walk(root);
    expect(offenders).toEqual([]);
    // ⭐ 单一渲染点：**恰好一个**文件在渲染（不许因为搬家就变成两个）。
    expect(renderers.length, `渲染点必须恰好一个，实际：${renderers.join(', ')}`).toBe(1);
    // ⚠️ 路径分隔符归一（Windows 是 `\`）⇒ 断言不能写死平台分隔符。
    const normalizedRenderers = renderers.map((r) => r.replace(/\\/g, '/').replace(/^\//, ''));
    expect(normalizedRenderers[0]).toBe('clawdao/src/server/extensions/dispatch-report-text.ts');
  });
});
