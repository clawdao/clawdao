/**
 * 守卫：**崩溃上报只有一条通道**（plan 164 死代码收口）。
 *
 * ── 它守的是哪一种坏 ─────────────────────────────────────────────────────
 * 崩溃在客户端有**两条**可能的出口：
 *   ① **sidecar 遥测上传器**（真实通道，受 `crashOptIn` 同意位与
 *      `CLAWDAO_TELEMETRY_ENABLED` 闸门约束）⇒ ddn-hub `client_crash_group`；
 *   ② **web 层直发**（`crashReporter.reportCrash()` ⇒ `CRASH_REPORT_PATH`）。
 *
 * ② 此前一直是**空地址**（`CRASH_REPORT_PATH = ''`）⇒ 永远返回「未配置」，
 *   UI 因此**从不显示**「发送」按钮（只显示「复制」）⇒ 事实上的单通道。
 *   但**代码注释写的是「端点待 ddn-hub 确认」** —— 而 ddn-hub 的崩溃入口
 *   早就有了（plan 099 Phase 1）⇒ **注释是过时的假信息**。
 *
 * ⇒ 收口：**把注释改成真相**（已改）+ **钉住「web 层不得自己发崩溃」**。
 *   一旦有人把它填成「看起来能发」的地址：
 *   · 就会变成**第二套出口**（两条通道 ⇒ 数据可能重复、可能绕过脱敏）；
 *   · 更糟：会**绕过 `crashOptIn` 同意位**（用户没同意崩崩溃上报也会发出去）。
 *
 * ⭐ 变异验证（ABAB）：把 `CRASH_REPORT_PATH` 填成 `/api/v1/public/client/crash`
 *   ⇒ 本守卫必须红。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import {
  CRASH_REPORT_PATH,
  isCrashReportConfigured,
} from '../crashReporter';

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
const REPORTER_FILE = path.join(
  REPO_ROOT,
  'packages/web/src/services/telemetry/crashReporter.ts',
);

describe('崩溃上报通道唯一性（crashReportSingleChannel.guard）', () => {
  it('⭐ web 层不得自己直发崩溃（CRASH_REPORT_PATH 必须为空）', () => {
    expect(
      CRASH_REPORT_PATH,
      'CRASH_REPORT_PATH 被填上了 ⇒ 出现了**第二套崩溃上报出口**：' +
        '真实通道是 sidecar 的遥测上传器（受 crashOptIn 同意位约束），' +
        'web 层直发会绕过同意位与 sidecar 脱敏。' +
        '若确实需要新的匿名端点 ⇒ 先改 plan，再改这里。',
    ).toBe('');
  });

  it('⭐ 运行期也必须处于「未配置」态（UI 只显示「复制」）', () => {
    expect(isCrashReportConfigured()).toBe(false);
  });

  it('⭐ 文件头注释必须写明「真实通道是 sidecar 上传器」（不许再写「端点待确认」）', () => {
    const source = fs.readFileSync(REPORTER_FILE, 'utf8');
    expect(
      /sidecar/.test(source),
      'crashReporter.ts 的注释里没提 sidecar ⇒ 读者会以为「崩溃上报还没接通」。',
    ).toBe(true);
    // ⚠️ 比对前先去掉 markdown 强调标记（`*`）：
    //   旧句是「上报端点**需 ddn-hub 侧确认**」⇒ 带 `**` ⇒ 不去标记就**匹配不到**
    //   ⇒ 守卫会空转（恒绿）。
    const normalized = source.replace(/\*/g, '');
    expect(
      !/端点需 ddn-hub 侧确认|端点待确认/.test(normalized),
      'crashReporter.ts 还写着「端点待确认」⇒ 这是**过时信息**：' +
        'ddn-hub 的崩溃入口早就有了（plan 099 Phase 1），真相见文件头。',
    ).toBe(true);
  });
});
