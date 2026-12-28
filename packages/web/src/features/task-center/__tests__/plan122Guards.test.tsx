/**
 * `features/task-center/__tests__/plan122Guards.test.tsx` —— plan 122 的**新守卫**（W5 + W6 收口）
 *
 * 守卫清单（plan 122 §3）：
 *
 * | ID | 断言 | 变异 |
 * |---|---|---|
 * | **G11** | 统计**只有一个出口**；selector 内无 `.filter()/.map()` 现算 | M11 |
 * | **G12** | 统计卡区**不换行**；今日/本周**合并一张卡** | M12 |
 * | **G17** | 客户端**不按域自行过滤**（服务端给什么渲染什么） | M17 |
 * | **G18** | 统计卡区**溢出指示**（左缘《/右缘》），**两个区域都要有** | M18 |
 * | **G19** | 「立即执行」三态**绝不显示「已执行」** | M19 |
 * | **G20** | 三道门**分别渲染**，不合并成一个「不可认领」（Bug A 回归守卫） | M20 |
 * | **G21** | 「认领」按钮走**人侧**端点，不走 agent 端点（Bug B 回归守卫） | M21 |
 * | **G22** | 状态筛选**真正生效**（`statuses` 进入查询，不是死代码） | M22 |
 * | **G23** | 私有 issue 写清三件事 + **公共承接单同样不上报** | M23 |
 * | **G24** | 「任务中心 ≠ 派工」口径说明保留并强化 | M24 |
 * | **G25** | 日历月份 off-by-one / 跨年 bug 不复发 | M25 |
 * | **G26** | 编辑断链（`OrgTaskPanel` 传 `editTask`）+ orgId 不硬编码 + 删除三步清理 | M26 |
 *
 * ⚠️ **ABAB 纪律**：每条守卫都做过变异验证（去掉关键行 ⇒ 转红 ⇒ 还原 ⇒ 全绿）。
 *   判红判据是**退出码**（不是 `grep -E "[0-9]+ fail"` —— 那会匹配「0 fail」造成假阳性）。
 *
 * @module features/task-center/__tests__
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

import { listSourceFiles } from '../../../test-utils/sourceFiles';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const TASK_CENTER_DIR = join(__dirname, '..');
const FEEDBACK_DIR = join(__dirname, '..', '..', 'feedback');
const WEB_SRC = join(__dirname, '..', '..', '..');

/** 去注释后的源码（⚠️ 读源码的守卫**必须先剥注释** —— 本仓踩过三次）。 */
function sourceOf(path: string): string {
  return stripSourceComments(readFileSync(path, 'utf-8'));
}

/** 目录下全部源码文件（不含测试）。 */
function featureFiles(dir: string): string[] {
  return listSourceFiles(dir, { includeTests: false });
}

// ─────────────────────────────────────────────────────────────────────────────
// G11 · 统计唯一出口
// ─────────────────────────────────────────────────────────────────────────────

describe('G11 —— 统计只有一个出口（`selectTaskStats`），selector 内不现算', () => {
  it('⭐⭐ 任务中心面板**只**从 `selectTaskStats` 取统计（不许手写第二套计数）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'TaskCenterPanel.tsx'));
    expect(src).toContain('selectTaskStats');
    // 不许在面板里自己 reduce / filter 出统计（旧的 `counts` 就是这么写的）
    expect(src, '面板里不许再手写状态计数').not.toMatch(/\.reduce\(\(acc[^)]*Record<string, number>/);
    // ⚠️ 更狠的一条（M11 就是从这里漏过的）：面板里**不许**出现「按状态数数」的表达式。
    //   包括 `tasks.filter(t => t.status === ...)` / `items.filter(...).length` 这类。
    // ⚠️ 放宽到「filter 后跟任意内容再跟 .status 比较」（`[^)]*` 抓不住 `t => t.status`，
    //   M11 就是这样漏过的）—— 用跨行非贪婪匹配。
    expect(src, '面板里不许按状态现算条数').not.toMatch(/\.filter\([\s\S]{0,120}?\.status\s*===/);
    // 统计对象的**唯一**来源必须是 selectTaskStats 的返回值
    const statsAssignments = src.match(/const stats = [^;]+;/g) || [];
    expect(statsAssignments).toHaveLength(1);
    expect(statsAssignments[0]).toContain('selectTaskStats');
  });

  it('⭐ 统计出口全仓只有一份实现（`computeTaskStats`）', () => {
    const impls: string[] = [];
    for (const file of [...featureFiles(TASK_CENTER_DIR), ...featureFiles(FEEDBACK_DIR)]) {
      const src = sourceOf(file);
      if (/export function computeTaskStats\s*\(/.test(src)) impls.push(file);
    }
    expect(impls).toHaveLength(1);
    expect(impls[0]).toContain('taskStats.ts');
  });

  it('⭐⭐ AST：`createSelector` 的输出函数里不直接现算数组（React #185）', () => {
    const offenders: string[] = [];
    for (const file of featureFiles(TASK_CENTER_DIR).concat(featureFiles(FEEDBACK_DIR))) {
      const src = sourceOf(file);
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(sf) === 'createSelector') {
          const args = node.arguments;
          const last = args[args.length - 1];
          if (last) {
            const text = last.getText(sf);
            const delegates = /compute[A-Z]\w*|sortUnifiedTasks|mergeUnifiedTasks/.test(text);
            if (/\.(filter|map|sort)\(/.test(text) && !delegates) {
              offenders.push(`${file}: ${text.slice(0, 60)}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐⭐ 展示层：「今日 · 本周完成」两个数来自**同一个** stats 对象（同源同聚合）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'TaskCenterPanel.tsx'));
    // 合并卡的 key 必须是 today-week，且读 stats.doneToday / stats.doneWeek
    expect(src).toContain("key: 'today-week'");
    expect(src).toContain('stats.doneToday');
    expect(src).toContain('stats.doneWeek');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G12 · 统计卡不换行 + 今日本周合并
// ─────────────────────────────────────────────────────────────────────────────

describe('G12 —— 统计卡区不换行 + 「今日/本周」合并成一张卡', () => {
  it('⭐ `StatCards` 用 `flex-nowrap` + `overflow-x-auto`（绝不第二行）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'components', 'StatCards.tsx'));
    expect(src).toContain('flex-nowrap');
    expect(src).toContain('overflow-x-auto');
    expect(src, '不许出现 wrap').not.toContain('flex-wrap');
  });

  it('⭐⭐ 全仓**没有**第二套统计卡实现（`stat-grid` / grid-cols 恒等）', () => {
    const offenders: string[] = [];
    for (const file of featureFiles(TASK_CENTER_DIR).concat(featureFiles(FEEDBACK_DIR))) {
      const src = sourceOf(file);
      // 别的组件里再写一遍 `flex-wrap` 的卡片容器 ⇒ 就会有第二个会换行的统计卡区
      if (file.endsWith('StatCards.tsx')) continue;
      if (/data-testid=\{?["']statGrid["']\}?[\s\S]{0,400}flex-wrap/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐ 页面头部摘要与统计卡**同源**（都来自 stats，不各算一套）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'TaskCenterPanel.tsx'));
    const summaryBlock = src.slice(src.indexOf('task-center-summary'), src.indexOf('task-center-summary') + 400);
    expect(summaryBlock).toContain('stats.doneToday');
    expect(summaryBlock).toContain('stats.doneWeek');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G18 · 溢出指示两区域
// ─────────────────────────────────────────────────────────────────────────────

describe('G18 —— 溢出指示：两个统计卡区都要有，且各自独立', () => {
  it('⭐⭐ 任务中心 `statGrid` 与 Issue 工作台 `fbStats` **各自**渲染一次 StatCards', () => {
    const taskCenter = sourceOf(join(TASK_CENTER_DIR, 'TaskCenterPanel.tsx'));
    const workbench = sourceOf(join(FEEDBACK_DIR, 'components', 'FeedbackWorkbench.tsx'));
    expect(taskCenter).toContain('testId="statGrid"');
    expect(workbench).toContain('testId="fbStats"');
  });

  it('⭐⭐ 溢出判据只看 `scrollWidth - clientWidth` 与 `scrollLeft`（滑到头该侧消失）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'components', 'StatCards.tsx'));
    expect(src).toContain('scrollWidth');
    expect(src).toContain('clientWidth');
    expect(src).toContain('scrollLeft');
    // 左缘 = 还能往左 ⇒ scrollLeft > 0；右缘 = 还能往右 ⇒ scrollLeft < max
    expect(src).toMatch(/setHasLeft\(over && el\.scrollLeft > 2\)/);
    expect(src).toMatch(/setHasRight\(over && el\.scrollLeft < max - 2\)/);
  });

  it('⭐ 箭头是**按钮**且带 title + aria-label，点击按 0.8 × clientWidth 平滑滚动', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'components', 'StatCards.tsx'));
    expect(src).toContain('向左查看更多');
    expect(src).toContain('向右查看更多');
    expect(src).toContain('el.clientWidth * 0.8');
    expect(src).toContain("behavior: 'smooth'");
  });

  it('⭐ 渐隐遮罩存在（被裁的卡是「淡出」不是「被压住」）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'components', 'StatCards.tsx'));
    expect(src).toContain('fade-left');
    expect(src).toContain('fade-right');
    expect(src).toContain('bg-gradient-to-r');
    expect(src).toContain('bg-gradient-to-l');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G19 · 「立即执行」三态，绝不「已执行」
// ─────────────────────────────────────────────────────────────────────────────

describe('G19 —— 「立即执行」三态文案：绝不显示「已执行」', () => {
  it('⭐⭐ 全仓（含界面文案与源码）**没有**「已执行」这四个字', () => {
    const offenders: string[] = [];
    for (const file of featureFiles(TASK_CENTER_DIR).concat(featureFiles(FEEDBACK_DIR))) {
      // ⚠️ 这里**不能**剥注释：注释里写「绝不显示已执行」是允许的说明，
      //   但**字符串字面量**（界面文案）里出现就是违规 ⇒ 用 AST 只查字符串。
      const src = readFileSync(file, 'utf-8');
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          if (node.text.includes('已执行')) offenders.push(`${file}: ${node.text.slice(0, 40)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐⭐ 三态文案与判据逐条正确（在线 / 未运行 / 已下发）', async () => {
    const { resolveDispatchPhase, DISPATCH_PHASE_MESSAGE } = await import('../../feedback/dispatchState');
    // 未下发
    expect(resolveDispatchPhase({ autoManage: null, daemon: null })).toBe('idle');
    // 已下发 + 本机在跑
    expect(
      resolveDispatchPhase({
        autoManage: { dispatchedAt: '2026-11-15T00:00:00Z' },
        daemon: { running: true, lastPollAt: null, lastRegisteredAt: null },
      }),
    ).toBe('dispatched-running');
    // 已下发 + 本机没运行
    expect(
      resolveDispatchPhase({
        autoManage: { dispatchedAt: '2026-11-15T00:00:00Z' },
        daemon: { running: false, lastPollAt: null, lastRegisteredAt: null },
      }),
    ).toBe('dispatched-waiting');
    // 已终态
    expect(
      resolveDispatchPhase({
        autoManage: { dispatchedAt: '2026-11-15T00:00:00Z', terminalAt: '2026-11-15T01:00:00Z' },
        daemon: { running: true, lastPollAt: null, lastRegisteredAt: null },
      }),
    ).toBe('terminal');
    // 文案必须说「已下发」，且**不含**「已执行」
    expect(DISPATCH_PHASE_MESSAGE['dispatched-running']).toContain('已下发');
    expect(DISPATCH_PHASE_MESSAGE['dispatched-waiting']).toContain('未运行');
    expect(DISPATCH_PHASE_MESSAGE['dispatched-waiting']).toContain('启动后立即执行');
    for (const msg of Object.values(DISPATCH_PHASE_MESSAGE)) {
      expect(msg).not.toContain('已执行');
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G20 · 三道门分别渲染（Bug A 回归）
// ─────────────────────────────────────────────────────────────────────────────

describe('G20 —— 三道门分别渲染，不合并成一个「不可认领」（修 Bug A）', () => {
  it('⭐⭐⭐ 人侧判据**不读 type**：feedback 类 ⇒ 门① 仍可认领（只看等级）', async () => {
    const { resolveIssueGates } = await import('../../feedback/issueGates');
    const gates = resolveIssueGates({
      type: 'feedback' as never,
      humanClaimable: true,
      claimable: false,
      claimBlockedReason: '类型「反馈」不在 agent 可认领范围内',
    } as never);
    expect(gates.human.verdict).toBe('yes');
    expect(gates.agent.verdict).toBe('no');
    // ⭐ v1.0.35 / plan 123：**门③ 不再耦合门②**（用户拍板「放宽门禁」）
    //   ⇒ 「ClawDao 不接此类」只影响**公共抢单池**，不影响「定向托管给本机」。
    expect(gates.manage.verdict).not.toBe('no');
  });

  it('⭐⭐ `question` / `security` 三类人可认领、ClawDao 不接（用户退出标准①）', async () => {
    const { resolveIssueGates } = await import('../../feedback/issueGates');
    for (const type of ['feedback', 'question', 'security']) {
      const gates = resolveIssueGates({
        type,
        humanClaimable: true,
        claimable: false,
        claimBlockedReason: '类型不在自动处理的范围内',
      } as never);
      expect(gates.human.verdict, type).toBe('yes');
      expect(gates.agent.verdict, type).toBe('no');
    }
  });

  it('⭐⭐ 服务端没给人侧判据 ⇒ unknown，**绝不**拿 agent 判据顶替（Bug A 的根）', async () => {
    const { humanClaimGate } = await import('../../feedback/issueGates');
    const gate = humanClaimGate({ humanClaimable: undefined, claimable: false, claimBlockedReason: '未连接修复终端' } as never);
    expect(gate.verdict).toBe('unknown');
  });

  it('⭐⭐ 降级只读（`toReadOnlyIssue`）**不写** `claimable: false`（Bug A 的另一半）', async () => {
    const { toReadOnlyIssue } = await import('../../feedback/browseQueue');
    const issue = toReadOnlyIssue({ publicNo: 'CL-1', type: 'feedback', status: 'new', priority: 2, title: 't' });
    expect(issue.claimable).toBeUndefined();
    expect(issue.claimBlockedReason).toBeUndefined();
    expect(issue.humanClaimable).toBeUndefined();
  });

  it('⭐ `IssueTable` 渲染**两个独立列**（可认领（人）/ ClawDao 能接）', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'IssueTable.tsx'));
    expect(src).toContain('可认领（人）');
    expect(src).toContain('ClawDao 能接');
    // 两个 testId 前缀必须不同（不允许只渲染一个合并标记）
    expect(src).toContain('gate-human-');
    expect(src).toContain('gate-agent-');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G21 · Bug B：认领走人侧端点
// ─────────────────────────────────────────────────────────────────────────────

describe('G21 —— 「认领」按钮走**人侧**端点（修 Bug B）', () => {
  it('⭐⭐ `FeedbackSegment` 的确认认领调 `claimIssueForUser`（不是 `claimIssueByNo`）', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'FeedbackSegment.tsx'));
    expect(src).toContain('claimIssueForUser');
    // ⚠️ `claimIssueByNo` 可以 import 但**不许**在组件里被调用
    expect(src).not.toMatch(/claimIssueByNo\(/);
  });

  it('⭐⭐ `claimIssueForUser` 打的是人侧端点（`/api/v1/issues/:no/claim`，无 `/agent/`）', () => {
    const api = sourceOf(join(FEEDBACK_DIR, 'agentApi.ts'));
    const start = api.indexOf('export async function claimIssueForUser');
    expect(start).toBeGreaterThan(-1);
    const body = api.slice(start, start + 1200);
    expect(body).toContain('claimIssue');
    expect(body).not.toContain('issue_agent_claim_by_no');
    const client = sourceOf(join(WEB_SRC, 'services', 'issues', 'issueClient.ts'));
    expect(client).toContain('/api/v1/issues/${encodeURIComponent(publicNo)}/claim');
    expect(client).not.toContain('/api/v1/agent/issues/');
  });

  it('⭐ AST：全仓只有 `agentApi` 内部可以调用 agent 侧认领命令', () => {
    const offenders: string[] = [];
    for (const file of featureFiles(FEEDBACK_DIR).concat(featureFiles(TASK_CENTER_DIR))) {
      const src = sourceOf(file);
      if (file.endsWith('agentApi.ts')) continue;
      if (/['"]issue_agent_claim_by_no['"]/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G22 · 状态筛选真正生效
// ─────────────────────────────────────────────────────────────────────────────

describe('G22 —— 状态筛选真正生效（修既有死筛选）', () => {
  it('⭐⭐ `FeedbackSegment` 把 `statuses` 传给取数（以前根本没传）', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'FeedbackSegment.tsx'));
    const loadBlock = src.slice(src.indexOf('browseQueue({'), src.indexOf('browseQueue({') + 600);
    expect(loadBlock).toContain('statuses');
  });

  it('⭐⭐ `listIssues` 真的用 `statuses` 过滤（单值走服务端 / 多值回筛）', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'agentApi.ts'));
    const start = src.indexOf('export async function listIssues');
    const body = src.slice(start, start + 2200);
    expect(body).toContain('multi.length === 1');
    expect(body).toContain('.filter(item => allow.has(item.status))');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G23 · 私有 issue 三件事 + 公共同样不上报
// ─────────────────────────────────────────────────────────────────────────────

describe('G23 —— 作用域说明已被用户删掉（v1.0.35 / plan 123 改口径）', () => {
  it('⭐⭐ 作用域说明条**已删除**（用户批注⑦：「这些都是设计说明，不应该放这里，删除」）', () => {
    const notePath = join(FEEDBACK_DIR, 'components', 'ScopeNote.tsx');
    expect(existsSync(notePath), 'ScopeNote.tsx 必须删掉（删而不藏）').toBe(false);
    const workbench = sourceOf(join(FEEDBACK_DIR, 'components', 'FeedbackWorkbench.tsx'));
    expect(workbench).not.toContain('ScopeNote');
    expect(workbench).not.toContain('feedback-scope-note');
  });

  it('⭐⭐ 排期弹窗里「公共承接单与私有 issue 一样不上报进度」**仍保留**', () => {
    // 排期弹窗那句是**提交前**必须知道的事实（不是页面装饰）⇒ 不在删除范围内
    const modal = sourceOf(join(FEEDBACK_DIR, 'components', 'ManageScheduleModal.tsx'));
    expect(modal).toContain('公共承接单与私有 issue 在这一点上完全一样');
  });

  it('⭐ 私有不能匿名 + 类型只有服务端 7 类（同表复用的连带约束）', () => {
    const modal = sourceOf(join(FEEDBACK_DIR, 'components', 'NewIssueModal.tsx'));
    expect(modal).toContain('私有 issue 不能匿名');
    // 私有时强制 anonymous: false
    expect(modal).toMatch(/anonymous: isPrivate \? false : anonymous/);
  });

  it('⭐⭐ 新建 issue 私有时强制 `anonymous=false`、公开时必须 `consentPublic`', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'NewIssueModal.tsx'));
    expect(src).toContain('consentPublic: true');
    expect(src).toMatch(/isPrivate \? \{\} : \{ consentPublic: true \}/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G24 · 任务中心 ≠ 派工
// ─────────────────────────────────────────────────────────────────────────────

describe('G31 —— 远端状态显示中文标签，不把英文枚举摊给用户（G8）', () => {
  it('⭐⭐ 托管行用 `ISSUE_STATUS_META` 翻译 `remoteStatus`（与 Issue 工作台同源）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'components', 'UnifiedTaskList.tsx'));
    expect(src).toContain("from '../../feedback/constants'");
    expect(src).toMatch(/ISSUE_STATUS_META\[task\.remoteStatus\]/);
    // ⚠️ 不许裸渲染英文枚举（`{task.remoteStatus}` 单独出现 = 用户看到 ready / in_progress）
    expect(src, '不许裸渲染 remoteStatus').not.toMatch(/远端：\{task\.remoteStatus\}/);
  });

  it('⭐ 12 态标签表覆盖全部服务端状态（缺一个就会漏英文）', async () => {
    const { ISSUE_STATUS_META } = await import('../../feedback/constants');
    const statuses = [
      'new', 'triaging', 'need_info', 'ready', 'in_progress', 'blocked',
      'verifying', 'resolved', 'closed', 'duplicate', 'wontfix', 'stale',
    ];
    for (const status of statuses) {
      expect(ISSUE_STATUS_META[status], status).toBeTruthy();
      // 标签必须是中文（不能是英文枚举本身）
      expect(ISSUE_STATUS_META[status].label, status).toMatch(/[\u4e00-\u9fa5]/);
    }
  });
});

describe('G31 —— 远端状态显示中文，绝不上英文枚举（G8）', () => {
  /** 服务端 12 态 + 几个 agent 侧常见取值（都**不许**裸上屏）。 */
  // ⚠️ 服务端 12 态（`feedbackIssue.js:26-32`）—— **没有** `triaged`（那是 `triaging`，
  //   我第一版写错导致这条守卫转红，正好说明「表里缺一个就会漏英文」这个判据是有效的）
  const ENUM_TOKENS = [
    'new', 'triaging', 'need_info', 'ready', 'in_progress', 'blocked',
    'verifying', 'resolved', 'closed', 'duplicate', 'wontfix', 'stale',
  ];

  it('⭐⭐ 源码级：托管行用 `ISSUE_STATUS_META` 翻译，未知名回落中文而不是英文', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'components', 'UnifiedTaskList.tsx'));
    expect(src).toMatch(/ISSUE_STATUS_META\[task\.remoteStatus\]/);
    // ⚠️ 回落**必须**是中文说明，不能是 `?? task.remoteStatus`（那等于英文上屏）
    expect(src).toContain('状态未知（以服务端为准）');
    expect(src, '不许回落成原始英文枚举').not.toMatch(/\?\?\s*task\.remoteStatus/);
  });

  it('⭐⭐ 行为级：托管行渲染文本里不出现任何英文状态枚举', async () => {
    const { render, screen } = await import('@testing-library/react');
    const React = (await import('react')).default;
    const { UnifiedTaskList } = await import('../components/UnifiedTaskList');
    const makeManaged = (remoteStatus: string) => ({
      id: `CL-${remoteStatus}`,
      name: `CL-x ${remoteStatus}`,
      content: `标题 ${remoteStatus}`,
      kind: 'instant' as const,
      status: 'running' as const,
      source: 'managed' as const,
      priority: 'normal' as const,
      runCount: 0,
      failCount: 0,
      sourceRef: { kind: 'issue' as const, publicNo: 'CL-x' },
      // ⚠️ 每个状态都试一遍 —— 包括**未知值**
      remoteStatus,
    });
    for (const status of [...ENUM_TOKENS, 'some_future_status']) {
      const { unmount } = render(
        React.createElement(UnifiedTaskList, {
          tasks: [makeManaged(status)] as never,
          onEdit: () => {},
          onToggle: () => {},
          onDelete: () => {},
          onTrigger: () => {},
          showManagedDetail: true,
        }),
      );
      const row = screen.getByTestId('task-row-managed');
      const text = row.textContent || '';
      // ⚠️ 标题里我刻意带了 status 字样 ⇒ 只查**「远端：」之后**那一段
      const remotePart = text.slice(text.indexOf('远端：'));
      for (const token of ENUM_TOKENS) {
        expect(remotePart, `row "${status}" 的远端段出现了英文枚举 ${token}`).not.toMatch(
          new RegExp(`(?<![A-Za-z_])${token}(?![A-Za-z_])`),
        );
      }
      expect(remotePart).not.toMatch(/some_future_status/);
      unmount();
    }
  });

  it('⭐ 12 态标签表完整且是中文（缺一个就会漏英文）', async () => {
    const { ISSUE_STATUS_META } = await import('../../feedback/constants');
    for (const status of ENUM_TOKENS) {
      expect(ISSUE_STATUS_META[status], status).toBeTruthy();
      expect(ISSUE_STATUS_META[status].label, status).toMatch(/[\u4e00-\u9fa5]/);
      expect(ISSUE_STATUS_META[status].label.toLowerCase(), status).not.toBe(status);
    }
  });
});

describe('G32 —— 两个动作主体不同：「认领」（人）vs「让 ClawDao 自动领一条」（本机）', () => {
  it('⭐⭐ 主区按钮文案点明「谁在领」+ 说明**收进 hover**（plan 123）', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'FeedbackSegment.tsx'));
    expect(src).toContain('让 ClawDao 自动领一条');
    // 不能还留着裸的「领取一条」（会与「认领」混淆）
    expect(src).not.toContain('>领取一条<');
    // ⭐ v1.0.35 / plan 123：独立说明段落已删（用户批注⑧）⇒ 说明在按钮的 title 里
    expect(src).not.toContain('feedback-claim-vs-poll-note');
    expect(src).toContain('就点那一行右侧的「认领」');
    // 核心动作必须**常驻主区**（不许藏进左栏）
    expect(src).toContain('testId="feedback-poll-claim"');
  });

  it('⭐ 空池提示说清是「本机 ClawDao」没有，不是「你没有」', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'FeedbackSegment.tsx'));
    expect(src).toContain('本机 ClawDao 现在没有可领的条目');
  });
});

describe('G30 —— 页签引导锚点在重构后仍然存在（引导不会指到空气上）', () => {
  it('⭐⭐ `tasks.stats` / `tasks.list` 两个锚点还在任务中心里', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'TaskCenterPanel.tsx'));
    // ⚠️ 这条是本轮**真实踩到**的回归：重写 TaskCenterPanel 时把 `data-guide-id`
    //   一起丢了 ⇒ `onboarding/__tests__/tabTourAnchors.test.ts` 4 条转红。
    //   引导 JSON 是**数据**、锚点是**代码**，两边靠这个字符串对齐 ⇒ 必须钉死。
    expect(src).toContain('data-guide-id="tasks.stats"');
    expect(src).toContain('data-guide-id="tasks.list"');
  });
});

describe('G24 —— 「任务中心 ≠ 派工」口径说明保留并强化', () => {
  it('⭐ `task-center-scope-note` 仍在，且说清三类执行任务 + 派工去哪看', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'TaskCenterPanel.tsx'));
    expect(src).toContain('task-center-scope-note');
    expect(src).toContain('托管承接单');
    expect(src).toContain('派工');
    expect(src).toContain('老板');
  });

  it('⭐⭐ 任务中心的 selector **不读** dispatch slice（不把派工塞回来）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'TaskCenterPanel.tsx'));
    expect(src).not.toContain('state.dispatch');
    // ⚠️ 口径层可以有 `dispatchedAt`（托管事实的 11 键之一，与「派工」无关）
    const unified = sourceOf(join(TASK_CENTER_DIR, 'unifiedTask.ts'));
    expect(unified).not.toMatch(/state\.dispatch|dispatch\.slice|dispatchItems/);
  });

  it('⭐ `unifiedTask` 的 source 枚举只有三类（没有 dispatch）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'unifiedTask.ts'));
    expect(src).toMatch(/export type UnifiedSource = 'scheduled' \| 'queue' \| 'managed';/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G25 · 日历 bug 不复发
// ─────────────────────────────────────────────────────────────────────────────

describe('G25 —— 日历 off-by-one / 跨年不复发', () => {
  it('⭐ 日期串**只有** `formatDateKey`／`dateKeyOf` 两个格式化入口', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'calendarModel.ts'));
    // 旧的 bug 形态：用 0-indexed 月份直接拼串
    expect(src).not.toMatch(/String\(viewMonth\)\.padStart/);
    expect(src).toContain('export function formatDateKey');
    expect(src).toContain('export function dateKeyOf');
  });

  it('⭐⭐ 网格由**真实 Date** 逐日推进生成（结构上不可能 off-by-one）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'calendarModel.ts'));
    expect(src).toMatch(/new Date\(gridStart\.getFullYear\(\), gridStart\.getMonth\(\), gridStart\.getDate\(\) \+ i\)/);
  });

  it('⭐ `CalendarView` 数据源是 `UnifiedTask[]`（不再是 `ScheduledTask[]`）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'CalendarView.tsx'));
    expect(src).toContain('tasks: UnifiedTask[]');
    expect(src).not.toContain('tasks: ScheduledTask[]');
    // 三类日期语义必须给图例
    expect(src).toContain('calendar-legend');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G26 · CRUD 接线（编辑断链 / orgId / 删除三步）
// ─────────────────────────────────────────────────────────────────────────────

describe('G26 —— CRUD 接线修的三处', () => {
  it('⭐⭐ `OrgTaskPanel` 渲染 `CreateTaskModal` 时**传了 `editTask`**（修编辑断链）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'OrgTaskPanel.tsx'));
    const start = src.indexOf('<CreateTaskModal');
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 400);
    expect(block).toContain('editTask={editingTask');
  });

  it('⭐⭐ `CreateTaskModal` **不再硬编码** `default-org`', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'CreateTaskModal.tsx'));
    expect(src).not.toContain("const orgId = 'default-org'");
    expect(src).toContain('resolveOrgIdFromStore');
  });

  it('⭐⭐⭐ 删除**三步清理**（DB 定义+执行记录 / 内存 cron / 运行中队列实例）', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'taskCenter.thunks.ts'));
    const start = src.indexOf('export const deleteScheduledTask');
    const body = src.slice(start, start + 1600);
    expect(body, '① 内存 cron 注销').toContain('unregisterCronJob');
    expect(body, '② DB 删除').toContain("invoke('scheduled_task_delete'");
    // ⚠️ 必须是**调用**（`dispatch(cancelTasksByScheduledId(id))`），
    //   只「提到这个名字」（`void cancelTasksByScheduledId`）不算 —— M26c 就是从这里漏过的
    expect(body, '③ 队列实例清理（必须是调用）').toMatch(/dispatch\(cancelTasksByScheduledId\(/);
  });

  it('⭐ 不新造 CRUD：`CreateTaskModal` 只走 `taskCenter.thunks`', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'CreateTaskModal.tsx'));
    expect(src).toContain('createScheduledTask');
    expect(src).toContain('updateScheduledTask');
  });

  it('⭐⭐ `taskQueue.scheduleTask` 死 thunk 已删（零 dispatch 点 + 形状错误）', () => {
    const src = sourceOf(join(WEB_SRC, 'store', 'slices', 'taskQueue.slice.ts'));
    expect(src).not.toContain('taskQueue/schedule');
    expect(src).not.toMatch(/export const scheduleTask = createAsyncThunk/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G27 · 编排面板：两个池分开标注 + 不伪造
// ─────────────────────────────────────────────────────────────────────────────

describe('G27 —— 编排面板：两个容量池分开标注，拿不到不伪造', () => {
  it('⭐⭐ 池 A（前端队列）与池 B（sidecar 编排器）是**两个**对象', () => {
    const src = sourceOf(join(TASK_CENTER_DIR, 'orchestration.ts'));
    expect(src).toContain("key: 'queue'");
    expect(src).toContain("key: 'orchestrator'");
    // 界面上必须有一句「两个池要分开看」（用户要知道为什么是两个数）
    const panel = sourceOf(join(TASK_CENTER_DIR, 'components', 'OrchestrationPanel.tsx'));
    expect(panel).toContain('两个池');
  });

  it('⭐⭐ 池 B 拿不到数据 ⇒ `available: false`（**不是** 0）', async () => {
    const { computeOrchestratorPool } = await import('../orchestration');
    const pool = computeOrchestratorPool(null, 5);
    expect(pool.available).toBe(false);
    expect(pool.running).toBeNull();
    expect(pool.unavailableReason).toBeTruthy();
  });

  it('⭐⭐ 池 A 里**不**包含托管承接单（托管不走前端队列）', async () => {
    const { computeQueuePool } = await import('../orchestration');
    const pool = computeQueuePool([
      { id: 'a', status: 'running' } as never,
      { id: 'b', status: 'queued' } as never,
    ] as never);
    expect(pool.managedCount).toBe(0);
    expect(pool.running).toBe(1);
    expect(pool.queued).toBe(1);
  });

  it('⭐ 每条等待中的托管单都带**等待原因**（四种）', async () => {
    const { computeWaitingManaged } = await import('../orchestration');
    const { QUEUE_REASON_LABEL } = await import('../unifiedTask');
    const waiting = computeWaitingManaged(
      [
        { id: 'CL-1', source: 'managed', status: 'queued', content: 'a', queueReason: 'capacity' } as never,
        { id: 'CL-2', source: 'managed', status: 'queued', content: 'b', queueReason: 'not_before' } as never,
        { id: 'CL-3', source: 'managed', status: 'queued', content: 'c', queueReason: 'employee_busy' } as never,
        { id: 'CL-4', source: 'managed', status: 'queued', content: 'd', queueReason: 'dependency' } as never,
        { id: 'CL-5', source: 'managed', status: 'running', content: 'e' } as never,
      ],
      QUEUE_REASON_LABEL,
    );
    expect(waiting).toHaveLength(4);
    expect(waiting.map(w => w.reasonLabel)).toEqual([
      '等容量',
      '等排期窗口',
      '等执行人空闲',
      '等前置任务',
    ]);
  });

  it('⭐⭐ 紧急预留槽只用 `mgMode=urgent` 且未结束的条数；编排器未上报 ⇒ `used: null`（不显示 0）', async () => {
    const { computeUrgentSlots } = await import('../orchestration');
    const tasks = [
      { id: 'a', source: 'managed', status: 'queued', autoManage: { mgMode: 'urgent' } },
      { id: 'b', source: 'managed', status: 'running', autoManage: { mgMode: 'urgent' } },
      { id: 'c', source: 'managed', status: 'done', autoManage: { mgMode: 'urgent' } }, // 已结束 ⇒ 不占槽
      { id: 'd', source: 'managed', status: 'queued', autoManage: { mgMode: 'normal' } },
      { id: 'e', source: 'scheduled', status: 'running' },
    ] as never;
    const withOrch = computeUrgentSlots(tasks, { urgentReserve: 2 });
    expect(withOrch).toEqual({ used: 2, total: 2 });
    // 编排器未上报 ⇒ used 是 null（**不**拿「我们看得到的条数」冒充全局占用）
    const noOrch = computeUrgentSlots(tasks, null);
    expect(noOrch.used).toBeNull();
    expect(noOrch.total).toBeNull();
  });

  it('⭐ 托管漏斗六段合计 = 托管总数（自洽）', async () => {
    const { computeManagedFunnel } = await import('../orchestration');
    const funnel = computeManagedFunnel([
      { id: 'a', source: 'managed', status: 'queued' } as never,
      { id: 'b', source: 'managed', status: 'running' } as never,
      { id: 'c', source: 'managed', status: 'verifying' } as never,
      { id: 'd', source: 'managed', status: 'done' } as never,
      { id: 'e', source: 'managed', status: 'cancelled' } as never,
      { id: 'f', source: 'scheduled', status: 'done' } as never,
    ]);
    expect(funnel.total).toBe(5);
    expect(funnel.queued + funnel.running + funnel.verifying + funnel.done + funnel.cancelled + funnel.managed).toBe(5);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G28 · 执行人清单只来自本机 sidecar
// ─────────────────────────────────────────────────────────────────────────────

describe('G28 —— 排期弹窗执行人清单只来自本机 sidecar（不伪造）', () => {
  it('⭐⭐ `employeeOptions` 走 `employee_list`，无 org / 无 sidecar ⇒ 不给选', async () => {
    const { loadEmployeeOptions } = await import('../../feedback/employeeOptions');
    const noOrg = await loadEmployeeOptions(null);
    expect(noOrg.available).toBe(false);
    expect(noOrg.options).toEqual([]);
    expect(noOrg.reason).toBeTruthy();
    const src = sourceOf(join(FEEDBACK_DIR, 'employeeOptions.ts'));
    expect(src).toContain("invoke<RawEmployee[]>('employee_list'");
  });

  it('⭐⭐ 全仓**没有**硬编码的执行人名（原型里的「李工 / 王工 / 赵工」是 demo 数据）', () => {
    const offenders: string[] = [];
    for (const file of featureFiles(FEEDBACK_DIR).concat(featureFiles(TASK_CENTER_DIR))) {
      const src = readFileSync(file, 'utf-8');
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) && /李工|王工|赵工/.test(node.text)) offenders.push(file);
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐ 弹窗在清单不可得时**禁用**执行人下拉并给出原因', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'ManageScheduleModal.tsx'));
    expect(src).toContain('disabled={!employees.available');
    expect(src).toContain('manage-assignee-unavailable');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G29 · 客户端不按域自行过滤
// ─────────────────────────────────────────────────────────────────────────────

describe('G29 —— 客户端不按域自行过滤（G17 的源码侧）', () => {
  it('⭐⭐ 口径层 / 工作台里**没有**按 daoId / visibility 过滤的判据', () => {
    const offenders: string[] = [];
    for (const file of featureFiles(TASK_CENTER_DIR).concat(featureFiles(FEEDBACK_DIR))) {
      const src = sourceOf(file);
      // ⚠️ `visibility === 'private'` 用于**渲染私有标记 / 跳过认领列**是允许的；
      //   禁止的是**拿它过滤列表**（`.filter(... visibility ...)`）。
      if (/\.filter\([^)]*\.(visibility|daoId)\b/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐ 作用域切换只切数据源，不自行过滤结果', () => {
    const src = sourceOf(join(FEEDBACK_DIR, 'components', 'FeedbackSegment.tsx'));
    // 私有作用域走 `browseMyIssues`（服务端过滤 + 分页 total 准）
    expect(src).toContain('browseMyIssues');
    expect(src).not.toMatch(/items\.filter\([^)]*visibility/);
  });
});
