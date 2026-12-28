/**
 * services/telemetry/__tests__/plan083-crash-bundle.test.ts —— v1.0.34 / plan 083
 *
 * 盯的是「**崩溃报告的收集口径**」：
 *
 *   G1 脱敏的 5 条规则逐条单测
 *   G2 字段白名单（键集合快照）—— 防「以后有人顺手把正文塞进 bundle」
 *   G3 指纹稳定（同一崩溃 20 次 ⇒ 1 个指纹）
 *   G4 **不新建存储**（只调 `audit_record`，不出现第 2 个写入口）
 *   G5 `off` 档 ⇒ **采集压根没发生**（不是「采集了但没落盘」）
 *
 * ⚠️ 静态扫描**先剥注释再匹配** —— 本仓在这个坑上栽过三次
 *   （fix-26 G7 / fix-27 G16 / fix-39 M5）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import {
  buildCrashBundle,
  crashBundleKeys,
  type CrashAppInfo,
} from '../crashBundle';
import {
  clamp,
  computeFingerprint,
  detectReactCrashSignal,
  redact,
} from '../crashSignals';
import {
  _resetCrashCollectorForTests,
  _setCrashBundleBuilderForTests,
  _setCrashSenderForTests,
  collectCrash,
  getCrashReportMode,
  setCrashReportMode,
  type CrashBundleBuilder,
} from '../crashCollector';

const APP: CrashAppInfo = {
  version: '1.0.34',
  platform: 'darwin',
  arch: 'arm64',
  isDev: false,
  gatewayPort: 5291,
};

beforeEach(() => {
  _resetCrashCollectorForTests();
});

describe('G1 —— 脱敏规则逐条', () => {
  it('① 路径打码到**项目级**（`/Users/<u>/ClawDao/projects/<app>/x` ⇒ `<app>/x`）', () => {
    expect(redact('/Users/alice/ClawDao/projects/客户A/src/x.ts')).toBe('<客户A>/src/x.ts');
  });

  it('② 其余用户目录打码成 `~`', () => {
    expect(redact('/Users/alice/Documents/report.pdf')).toBe('~/Documents/report.pdf');
    expect(redact('C:\\Users\\alice\\report.pdf')).toBe('~\\report.pdf');
  });

  it('③ token / key 兜底（`sk-` / `Bearer ` / `lims_`）', () => {
    expect(redact('failed with sk-abcdefgh12345678')).toBe('failed with ***');
    expect(redact('Authorization: Bearer abcdefgh1234')).toBe('Authorization: ***');
    expect(redact('token lims_abcdefgh1234')).toBe('token ***');
  });

  it('④ 长度封顶（message ≤ 500、栈 ≤ 4000）', () => {
    expect(clamp('x'.repeat(600), 500).length).toBe(501); // 500 + 省略号
    expect(clamp('x'.repeat(100), 500)).toHaveLength(100);
  });

  it('⑤ 员工名 / 应用名**保留**（产品语义，不是隐私）', () => {
    expect(redact('员工 Lisa 的应用 PPT')).toBe('员工 Lisa 的应用 PPT');
  });

  it('⚠️ 脱敏对空值不抛', () => {
    expect(redact(undefined)).toBe('');
    expect(redact(null)).toBe('');
  });
});

describe('G2 —— 字段白名单（键集合快照）', () => {
  it('⭐ **满字段** bundle 的键集合逐字等于快照（快照 = 完整白名单）', () => {
    const bundle = buildCrashBundle({
      signal: 'E1',
      app: APP,
      error: { name: 'Error', message: 'boom', stack: 'at x (a.ts:1:1)', componentStack: '\n at Foo' },
      busTypeCounts: { text: 3 },
      turn: { sessionKind: 'ceo', steps: 2, durationMs: 100, toolNameCounts: { bash: 1 }, outcome: 'completed' },
      approval: { streak: 3, lastToolName: 'bash' },
      // ⭐ v1.0.35 / plan 131 —— 新增 `context` 段（操作位置）。
      context: { view: 'taskCenter', route: '/taskCenter', origin: 'tauri://localhost' },
    });
    expect(Object.keys(bundle).sort()).toEqual(crashBundleKeys());
  });

  it('⭐ 缺省的**可选**字段不出现（不得塞 `undefined` 占位）', () => {
    const bundle = buildCrashBundle({ signal: 'E1', app: APP });
    for (const key of ['error', 'turn', 'approval', 'context']) {
      expect(Object.keys(bundle), `可选字段 ${key} 不该以空值出现`).not.toContain(key);
    }
  });

  it('⭐ 正文类字段**结构上不存在**（不是「删」，是「没有」）', () => {
    const bundle = buildCrashBundle({
      signal: 'E3',
      app: APP,
      error: { name: 'Error', message: 'boom', stack: 'at x (a.ts:1:1)' },
    });
    const json = JSON.stringify(bundle);
    for (const forbidden of ['"text"', '"content"', '"prompt"', '"sessionKey"', '"employeeId"']) {
      expect(json, `bundle 里出现了 ${forbidden} ⇒ 白名单被破了`).not.toContain(forbidden);
    }
  });

  it('error 子对象的键也在白名单内', () => {
    const bundle = buildCrashBundle({
      signal: 'E1',
      app: APP,
      error: { name: 'Error', message: 'boom', stack: 'at x (a.ts:1:1)', componentStack: '\n at Foo' },
    });
    expect(Object.keys(bundle.error ?? {}).sort()).toEqual(
      ['componentStackTop', 'message', 'name', 'stackTop'].sort(),
    );
  });
});

describe('G3 —— 指纹稳定', () => {
  it('同一个错误 20 次 ⇒ 同一个指纹', () => {
    // ⭐ 用假时钟把时间**冻住**：否则 20 次调用若跨过毫秒边界，
    //   一旦指纹里混进时间戳，这条就会**偶发**红（测的是运气，不是行为）。
    //   ⭐ 更重要的是它的**反面**：ABAB 变异 M3（指纹里加 `Date.now()`）
    //   只有在两次调用**跨过**毫秒时才抓得住 ⇒ 守卫必须自己制造时间差，
    //   否则那条变异就是**概率性**被抓（实测已飘过 1 次）。
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-28T00:00:00.000Z'));
      const stack = 'Error: boom\n    at doThing (/Users/alice/app/src/x.ts:12:3)';
      const first = computeFingerprint('E1', 'Error', stack);
      for (let i = 0; i < 20; i += 1) {
        expect(computeFingerprint('E1', 'Error', stack)).toBe(first);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('⭐ 指纹**不含时间戳**（否则 24h 去重形同虚设）', () => {
    // ⭐ 两次构建之间**必须**有时间差（见上一条的注释）：
    //   若两次落在同一毫秒，「指纹含时间戳」的变异就抓不住 ⇒ 假绿。
    vi.useFakeTimers();
    try {
      const stack = 'Error: boom\n    at doThing (/Users/alice/app/src/x.ts:12:3)';
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const a = buildCrashBundle({ signal: 'E1', app: APP, occurredAt: '2026-01-01T00:00:00.000Z', error: { name: 'Error', message: 'boom', stack } });
      // 时钟往前拨 5 分钟（**跨过**任何毫秒边界 ⇒ 变异必现）
      vi.setSystemTime(new Date('2026-01-01T00:05:00.000Z'));
      const b = buildCrashBundle({ signal: 'E1', app: APP, occurredAt: '2026-12-31T23:59:59.000Z', error: { name: 'Error', message: 'boom', stack } });
      expect(a.fingerprint).toBe(b.fingerprint);
      expect(a.occurredAt).not.toBe(b.occurredAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it('不同信号 / 不同错误名 ⇒ 不同指纹', () => {
    const stack = 'at x (/Users/alice/app/src/x.ts:12:3)';
    expect(computeFingerprint('E1', 'Error', stack)).not.toBe(computeFingerprint('E2', 'Error', stack));
    expect(computeFingerprint('E1', 'Error', stack)).not.toBe(computeFingerprint('E1', 'TypeError', stack));
  });

  it('#185 ⇒ E2（critical），其余 ⇒ E1', () => {
    expect(detectReactCrashSignal({ message: 'Maximum update depth exceeded' })).toBe('E2');
    expect(detectReactSignalAlias({ message: 'Minified React error #185' })).toBe('E2');
    expect(detectReactCrashSignal({ message: '普通崩溃' })).toBe('E1');
  });
});

/** 别名（测试里少写一层）。 */
function detectReactSignalAlias(error: { message?: string }): string {
  return detectReactCrashSignal(error);
}

describe('G5 —— `off` 档：采集**压根没发生**', () => {
  it('off ⇒ 连 bundle 都没构建（不是「采集了但没落盘」）', async () => {
    const spy = vi.fn() as unknown as CrashBundleBuilder;
    let called = 0;
    _setCrashBundleBuilderForTests((input) => {
      called += 1;
      return spy(input);
    });
    setCrashReportMode('off');

    const result = await collectCrash('E1', { name: 'Error', message: 'boom' });

    expect(result).toBeNull();
    expect(called, 'off 档下采集函数被调用了 ⇒ 「连本地都不留」没做到').toBe(0);
  });

  it('local 档 ⇒ 会构建、也会落盘', async () => {
    const sent: unknown[] = [];
    _setCrashSenderForTests(async (bundle) => { sent.push(bundle); });
    setCrashReportMode('local');

    const result = await collectCrash('E1', { name: 'Error', message: 'boom' });

    expect(result).not.toBeNull();
    expect(sent).toHaveLength(1);
    expect(getCrashReportMode()).toBe('local');
  });
});

describe('去重与封顶 —— 不轰炸用户', () => {
  it('同一指纹 20 次 ⇒ 落盘 20 条，但只有第一次「该弹通知」', async () => {
    const sent: unknown[] = [];
    _setCrashSenderForTests(async (bundle) => { sent.push(bundle); });
    setCrashReportMode('local');

    let notified = 0;
    for (let i = 0; i < 20; i += 1) {
      const res = await collectCrash('E1', { name: 'Error', message: 'boom', stack: 'at x (/a/b.ts:1:1)' });
      if (res?.shouldNotify) notified += 1;
    }

    expect(sent.length, '落盘必须**不去重**（每天仍然落盘）').toBe(20);
    expect(notified, '通知必须 24h 去重').toBe(1);
  });

  it('每小时封顶：超过上限后不再落盘', async () => {
    const sent: unknown[] = [];
    _setCrashSenderForTests(async (bundle) => { sent.push(bundle); });
    setCrashReportMode('local');

    for (let i = 0; i < 25; i += 1) {
      await collectCrash('E3', { name: 'Error', message: `boom ${i}` });
    }
    expect(sent.length).toBeLessThanOrEqual(20);
  });
});

describe('G4 —— 不新建存储：只调 `audit_record`', () => {
  const TELEMETRY_DIR = resolve(__dirname, '..');

  it('⭐ telemetry 目录下不得出现第 2 个写入口（localStorage / appendFile / fs）', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(TELEMETRY_DIR)) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
      const src = stripSourceComments(readFileSync(join(TELEMETRY_DIR, file), 'utf8'));
      for (const needle of ['localStorage.setItem', 'appendFile', 'writeFileSync', 'createWriteStream']) {
        if (src.includes(needle)) offenders.push(`${file}: ${needle}`);
      }
    }
    expect(offenders, '崩溃收集必须只走 audit_record（已有审计 JSONL）').toEqual([]);
  });

  it('⭐ 采集器的送出口就是 `audit_record`（kind=client_error）', () => {
    const src = stripSourceComments(
      readFileSync(resolve(TELEMETRY_DIR, 'crashCollector.ts'), 'utf8'),
    );
    expect(src).toContain("invoke('audit_record'");
    expect(src).toContain("kind: 'client_error'");
    expect(src).toContain("target: bundle.signal");
  });
});
