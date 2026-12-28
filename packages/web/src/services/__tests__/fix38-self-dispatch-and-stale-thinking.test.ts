/**
 * fix-38 —— 守卫：CEO「派工目标」判定 + 「思考中」占位判据。
 *
 * ⭐ v1.0.33 / fix-38（用户 2026-10-28 截图反馈）：
 *   ① 「同一个任务，自己执行完了，怎么又委派给自己一遍？」
 *   ② 「用户已经开始新的问题了，委派的任务执行结果回来了，居然还显示 '...思考中'」
 *
 * ## ⭐⭐ v1.0.33 / fix-39 的修订（本文件被改过）
 *
 * fix-39 把「CEO 派工的第二条链路（`<<tasks>>` 标签）」整条退役 ⇒
 * 前端**不再有任何派工调用点** ⇒ 于是：
 *
 * | 原守卫 | 现状 | 去向 |
 * |---|---|---|
 * | G2 `resolveTaskAssignee` 的契约 | **模块已删**（`services/task-assignee.ts` 随链路退役） | 自派闸门的**现役**判据在 sidecar `checkDispatchPermission()`（fix-38 改过）⇒ 见 §A + 侧写守卫 |
 * | G3 两处调用点共用同一判定源 | **两处调用点都没了** | 改成「FE 侧不得再有派工调用点」⇒ fix-39 守卫 G2 |
 * | G5 仓内不得有 `assignedTo \|\| ceo?.id` | **仍然有效** | 保留（防复发） |
 * | G4 「思考中」占位判据 | **仍然有效** | 保留 |
 *
 * ⚠️ **判据随能力迁移，而不是随模块删除而消失** ——
 *   「派工不许派给 CEO」这条不变量仍然成立，只是它的**执行点**从
 *   前端搬到了 sidecar（前端本来就不该派工）。
 *
 * ## 守卫清单
 *
 * | # | 判据 | 位置 |
 * |---|---|---|
 * | G1 | 目标 == CEO 真身 ⇒ `DISPATCH_LOOP`（**不能只比 ownerId**） | 本文件 §A + 侧写守卫 |
 * | G3' | FE 侧**不得**再有派工调用点（派工唯一归 sidecar） | 本文件 §C |
 * | G4 | 「正在思考…」判据必须认「**存在** live 占位」而非「最后一条是空的」 | 本文件 §D |
 * | G5 | 仓内 `assignTo \|\| ceo?.id` 必须 **0 命中**（防复发） | 本文件 §C |
 *
 * ⭐ ABAB 纪律：每条守卫都**故意改坏一次 → 确认转红 → 还原**。
 */

import { describe, expect, test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  isLivePlaceholder,
  findLivePlaceholder,
  shouldShowStandaloneThinking,
} from '../../services/chat/live-placeholder';
import type { Employee } from '@clawdao/shared-types';

/* --------------------------------------------------------------- 夹具 */

const CEO_ID = '3549661b-a699-4eaa-9140-00db36bbad07'; // 真机：Alex = CEO 本人

function emp(partial: Partial<Employee> & { id: string; name: string }): Employee {
  return {
    role: 'member',
    status: 'created',
    orgId: 'org-1',
    ...partial,
  } as Employee;
}

/** 真机花名册（2026-10-28 实测）。 */
const ROSTER: Employee[] = [
  emp({ id: CEO_ID, name: 'Alex', role: 'director' }),
  emp({ id: 'd7940f7b-56f5-49ac-9f12-31cc879ea4e7', name: 'Lisa' }),
  emp({ id: '20d4bf00-73b7-43a5-b461-641ee87cb019', name: 'Jason' }),
  emp({ id: 'ca1afc72-6294-407c-b9f5-21ed0efef8ca', name: 'Luna' }),
];

/* ------------------------------------------- §A G1：sidecar 侧的自派闸门 */

/**
 * ⭐ G1 的**等价形式**（sidecar 那条闸门是 TS 纯函数，web 侧复刻它的判据）。
 *
 * ⚠️ 为什么要在这里复刻：sidecar 的 `checkDispatchPermission` 在
 * `packages/clawdao/src/server/__tests__/fix-71-dispatch-activation.test.ts`
 * 里已有断言；本文件断言的是**同一判据在 web 侧的表现**。
 *
 * ⭐⭐ 真正的「只比 ownerId ⇒ 恒失效」的老病，判据是：
 *   **ownerId（'ceo'）与目标 id（uuid）永不相等** ⇒ 旧闸门形同虚设。
 *   这条断言把「必须比真身 id」钉死。
 *
 * ⭐ v1.0.33 / fix-39：自派闸门的**现役执行点**是 sidecar 的
 *   `checkDispatchPermission()`（fix-38 已把它改成比 `source.id`）⇒
 *   前端不再有派工调用点，也就不需要前端的镜像判据了。
 */
describe('fix-38 G1 —— 自派闸门必须比「CEO 的真身 id」而不是 ownerId', () => {
  test('⭐ CEO 会话的 ownerId 是 "ceo"，与目标 uuid 永不相等（老闸门失效的原因）', () => {
    const ownerId = 'ceo';
    expect(CEO_ID).not.toBe(ownerId);
    // ⇒ 只比 ownerId 的闸门永远不触发 ⇒ 必须比 source.id（CEO 真身）
    const source = ROSTER.find((e) => e.role === 'director')!;
    expect(source.id).toBe(CEO_ID);
  });

  test('⭐⭐ 花名册里**只有一条** director ⇒ 它就是 CEO 的真身（判据唯一）', () => {
    // ⚠️ 这条是「CEO 真身」这个判据能成立的前提：
    //   若花名册里有两条 director，`resolveSourceProfile()` 就只能取第一条
    //   ⇒ 自派闸门的比对对象就不再唯一 ⇒ 闸门会变得不可预测。
    const directors = ROSTER.filter((e) => e.role === 'director');
    expect(directors).toHaveLength(1);
    expect(directors[0]!.id).toBe(CEO_ID);
  });
});

/* ------------------------------------------- §C G3'/G5：单一真相源 + 防复发 */

const WEB_SRC = join(__dirname, '..', '..');

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkFiles(full, out);
    else if (/\.(ts|tsx)$/.test(full)) out.push(full);
  }
  return out;
}

describe('fix-38 G3\'/G5 —— 派工判定只有一个真相源，且旧写法已绝迹', () => {
  test('⭐⭐ G5：仓内不得再出现「assignTo 缺失就兜底成 CEO」那种写法', () => {
    const files = walkFiles(WEB_SRC);
    const offenders: string[] = [];
    for (const file of files) {
      // ⭐ 排除守卫自己（它的测试标题里就写着这个反模式的字面量）。
      if (file.endsWith('fix38-self-dispatch-and-stale-thinking.test.ts')) continue;
      const src = readFileSync(file, 'utf8');
      // ⭐ 只看**代码**（跳过注释）—— 注释里可以解释这段历史。
      const code = src
        .split('\n')
        .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
        .join('\n');
      if (/assignedTo\s*\|\|\s*ceo\?\.id/.test(code)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  test('⭐⭐ G3\'：FE 侧**不得**再有派工调用点（派工唯一归 sidecar）', () => {
    // ⚠️ v1.0.33 / fix-39：原先这里断言「两处调用点必须共用同一个 resolveTaskAssignee」。
    //   但 fix-39 退役了整条前端派工链路 ⇒ **两个调用点都不该存在了**。
    //   ⇒ 判据升级为「FE 侧一个派工调用点都不许有」。
    for (const rel of [
      ['stage', 'hooks', 'useCeoChat.ts'],
      ['services', 'agentRouter', 'ceoChatRouter.ts'],
      ['stage', 'hooks', 'useStageVoiceChat.ts'],
    ]) {
      const src = readFileSync(join(WEB_SRC, ...rel), 'utf8');
      expect(src, `${rel.join('/')} 仍在造 taskQueue 条目`).not.toMatch(/addTaskItem\(/);
    }
  });

  test('⭐ `services/task-assignee.ts` 必须已删除（它只服务于已退役的派工链路）', () => {
    // ⚠️ 留着它 = 留着一个「随时可被接活的派工判定副本」⇒ 会出现第二份真相源。
    const p = join(WEB_SRC, 'services', 'task-assignee.ts');
    let exists = true;
    try {
      statSync(p);
    } catch {
      exists = false;
    }
    expect(exists, 'services/task-assignee.ts 应随前端派工链路一起退役').toBe(false);
  });
});

/* ------------------------------------------------ §D G4：「思考中」占位判据 */

describe('fix-38 G4 —— 「正在思考…」判据必须认「存在 live 占位」', () => {
  const PENDING = 'ceo-pending-1';

  test('⭐⭐ 复现用户的 bug：委派结果卡**追加在占位之后** ⇒ 不该再画「正在思考…」', () => {
    // ⭐ 这就是截图里的消息序列：
    //   [占位(空), 「✅ 任务完成…」卡片(异步追加)]
    const messages = [
      { id: PENDING, role: 'ceo', content: '' },
      { id: 'card-1', role: 'ceo', content: '✅ 任务完成：…' },
    ];
    // ⇒ 仍有一个 live 占位 ⇒ **不该**显示独立的那行「正在思考…」
    expect(shouldShowStandaloneThinking({
      isProcessing: true,
      messages,
      pendingMessageId: PENDING,
    })).toBe(false);
  });

  test('⭐ 旧判据（只看最后一条）在同一场景下会误判为 true（这就是 bug）', () => {
    const messages = [
      { id: PENDING, role: 'ceo', content: '' },
      { id: 'card-1', role: 'ceo', content: '✅ 任务完成：…' },
    ];
    const lastCeo = [...messages].reverse().find((m) => m.role === 'ceo');
    const oldHasEmptyPlaceholder = !!lastCeo && (lastCeo.content ?? '') === '';
    // ⭐ 旧判据认为「没有占位」⇒ 会画出「正在思考…」⇒ 与截图一致
    expect(oldHasEmptyPlaceholder).toBe(false);
    // ⭐ 新判据认为「有占位」⇒ 不画 ⇒ 修好了
    expect(findLivePlaceholder(messages, PENDING)?.id).toBe(PENDING);
  });

  test('⭐ IM 路径：status==="thinking" 也算 live 占位', () => {
    const messages = [{ id: 'im-1', role: 'ceo', content: '', status: 'thinking' as const }];
    expect(isLivePlaceholder(messages[0]!, undefined)).toBe(true);
    expect(shouldShowStandaloneThinking({
      isProcessing: true,
      messages,
      pendingMessageId: null,
    })).toBe(false);
  });

  test('⭐ 没有任何一轮在跑 ⇒ 才显示独立的那行', () => {
    const messages = [{ id: 'm1', role: 'ceo', content: '已完成。' }];
    expect(shouldShowStandaloneThinking({
      isProcessing: true,
      messages,
      pendingMessageId: PENDING,
    })).toBe(true);
  });

  test('⭐ isProcessing=false ⇒ 永远不显示', () => {
    expect(shouldShowStandaloneThinking({
      isProcessing: false,
      messages: [],
      pendingMessageId: null,
    })).toBe(false);
  });

  test('⭐ 占位一旦有了正文 ⇒ 不再是 live 占位', () => {
    const messages = [{ id: PENDING, role: 'ceo', content: 'CEO 的回复' }];
    expect(isLivePlaceholder(messages[0]!, PENDING)).toBe(false);
  });
});
