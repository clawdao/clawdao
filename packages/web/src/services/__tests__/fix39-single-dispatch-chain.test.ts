/**
 * fix-39 —— 守卫：**CEO 派工只有一条链路**。
 *
 * ⭐ v1.0.33 / fix-39（用户 2026-10-28 拍板「两条链路并存本身还在，请单独开一轮，
 *   彻底解决该问题」）。
 *
 * ## 为什么需要这组守卫
 *
 * 历史上 CEO 有**两套并行的派工机制**，而且**两段提示词分别要求用其中一套**：
 *
 * | 机制 | 提示词怎么说 | 真机触发 |
 * |---|---|---:|
 * | A · sidecar 原生 `dispatch_to_employee` | 「第一步就该是 `dispatch_to_employee`」 | 20 次 |
 * | B · 前端 `<<tasks>>` 标签 → taskQueue | 「**必须**在回复末尾添加 `<<tasks>>` 标签……不可省略」 | 4 次 |
 *
 * ⇒ 模型**两条都照做** ⇒ **同一个任务被做两遍**（真机：同一目标被 A 派 9 次 + 被 B 派 3 次）。
 * ⇒ 而且 CEO 自己在派工参数里写下：「用户已明确授权 CEO 自己写，但系统规则要求先派工，
 *   故本次派工为满足流程」——**双链路的自证**。
 *
 * ⇒ fix-39：**保留 A，退役 B**（权威依据 071 §0：「保留并强化的只有一条：sidecar 原生派工工具」）。
 *
 * ## 这组守卫钉住的不变量
 *
 * | # | 不变量 |
 * |---|---|
 * | G1 | 前端 CEO 提示词**不得**再指示/提及任何退役派工标签 |
 * | G2 | CEO 回合**不得**创建 taskQueue 条目（三个入口点逐一钉） |
 * | G3 | 退役标签必须**无条件**被剥除（不裸露给用户） |
 * | G4 | `[ceo-turn]` 可观测日志必须量**真正执行的那条链路**（sidecar 真派工次数） |
 * | G5 | taskQueue 及其**合法消费者**必须仍在（不许误伤） |
 * | G6 | 退役的解析器**不得**复活 |
 * | G7 | 关键词规则假派工**不得**复活 |
 *
 * ⭐ ABAB 纪律：每条守卫都**故意改坏一次 → 确认转红 → 还原**。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
// ⭐⭐ 「读源码的守卫」**必须先剥注释**再匹配 ——
//   否则注释里提到的符号名会被当成代码读出来 ⇒ **守卫恒绿、变异直接漏过**。
//   ⭐ 本仓已经在这个坑上踩过两次（Δ155 sidecar / Δ164 App.tsx），
//   本轮（fix-39 M5）**第三次**踩到 —— 故此处一律走收敛后的唯一实现。
import { stripSourceComments } from '../../test-utils/stripSourceComments';

const WEB_SRC = join(__dirname, '..', '..');

/** 读源码**原文**（含注释）—— 只用于「取模板体」这类需要原文的地方。 */
function read(rel: string): string {
  return readFileSync(join(WEB_SRC, ...rel.split('/')), 'utf-8');
}

/** 读源码**剥掉注释**的代码体 —— 源码级判据一律用它。 */
function readCode(rel: string): string {
  return stripSourceComments(read(rel));
}

/* -------------------------------------------------- 退役标签清单（唯一真相源） */

const RETIRED_TAGS = ['tasks', 'delegate', 'escalate'] as const;

/* ------------------------------------------------------ G1：提示词不再指示 */

describe('fix-39 G1 —— 前端 CEO 提示词不得再出现退役派工标签', () => {
  /** CEO 提示词模板体（`const instruction = \`…\`;`）。 */
  function ceoPromptTemplate(): string {
    const src = read('stage/services/ceo-chat-service.ts');
    const start = src.indexOf('const instruction = `');
    expect(start, '找不到 instruction 模板').toBeGreaterThan(-1);
    const body = src.slice(start + 'const instruction = `'.length);
    const m = body.match(/\n[^\n]*?`;/);
    expect(m, '找不到 instruction 模板结尾').not.toBeNull();
    return body.slice(0, m!.index!);
  }

  it('⭐⭐⭐ 提示词模板体里不得有任何退役标签', () => {
    const prompt = ceoPromptTemplate();
    for (const tag of RETIRED_TAGS) {
      expect(prompt, `提示词里仍有 <<${tag}>>`).not.toContain(`<<${tag}>>`);
    }
  });

  it('⭐⭐ 提示词必须明确指向 sidecar 工具（唯一派工机制）', () => {
    expect(ceoPromptTemplate()).toContain('dispatch_to_employee');
  });

  it('⭐⭐⭐ 不得有解析器被重新引入（那会把标签又变成可执行任务）', () => {
    const src = readCode('stage/services/ceo-chat-service.ts');
    for (const tag of RETIRED_TAGS) {
      expect(src, `出现了 <<${tag}>> 的 RegExp 解析器`)
        .not.toMatch(new RegExp(`new RegExp\\(['"\`]<<${tag}>>`));
    }
  });

  it('⭐⭐ 按需指令块也不得提旧标签（它也会进模型上下文）', () => {
    const src = readCode('services/chat/onDemandInstructions.ts');
    for (const tag of RETIRED_TAGS) {
      expect(src, `onDemandInstructions 里仍有 <<${tag}>>`).not.toContain(`<<${tag}>>`);
    }
  });
});

/* --------------------------------------------- G2：CEO 回合不得造 taskQueue 条目 */

describe('fix-39 G2 —— CEO 回合不得创建 taskQueue 条目', () => {
  /** 三个「CEO 回合 ⇒ 造任务」的入口点。 */
  const CEO_TURN_ENTRY_POINTS = [
    'stage/hooks/useCeoChat.ts',
    'services/agentRouter/ceoChatRouter.ts',
    'stage/hooks/useStageVoiceChat.ts',
  ];

  it('⭐⭐⭐ 三个入口点都不得 import / 调用造任务 API', () => {
    for (const rel of CEO_TURN_ENTRY_POINTS) {
      const src = readCode(rel);
      expect(src, `${rel} 仍 import 了 taskQueue 的造任务 API`)
        .not.toMatch(/from ['"][^'"]*taskQueue\.slice['"]/);
      expect(src, `${rel} 仍调用了 addTaskItem`).not.toMatch(/addTaskItem\(/);
      expect(src, `${rel} 仍调用了 enqueueTask`).not.toMatch(/enqueueTask\(/);
      expect(src, `${rel} 仍调用了 delegateTask`).not.toMatch(/delegateTask\(/);
      expect(src, `${rel} 仍调用了 escalateTask`).not.toMatch(/escalateTask\(/);
    }
  });

  it('⭐⭐⭐ 全仓：不得再有「从 LLM 结果取任务」的代码', () => {
    const offenders: string[] = [];
    for (const file of walk(WEB_SRC)) {
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue;
      const src = stripSourceComments(readFileSync(file, 'utf8'));
      if (/result\.tasks|result\.delegations|result\.escalations/.test(src)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/* ---------------------------------------------------- G3：退役标签无条件剥除 */

describe('fix-39 G3 —— 退役标签必须无条件被剥除', () => {
  it('⭐⭐⭐ 剥除器模块必须存在（唯一入口）', () => {
    expect(existsSync(join(WEB_SRC, 'services', 'chat', 'retired-dispatch-tags.ts'))).toBe(true);
  });

  it('⭐⭐⭐ 三类标签都会被剥掉', async () => {
    const { stripRetiredDispatchTags, RETIRED_DISPATCH_TAGS } = await import(
      '../chat/retired-dispatch-tags'
    );
    expect([...RETIRED_DISPATCH_TAGS].sort()).toEqual([...RETIRED_TAGS].sort());

    for (const tag of RETIRED_DISPATCH_TAGS) {
      const { cleanText, counts } = stripRetiredDispatchTags(
        `前面\n<<${tag}>>[{"a":1}]<</${tag}>>\n后面`,
      );
      expect(cleanText, `<<${tag}>> 没被剥掉`).not.toContain(`<<${tag}>>`);
      expect(cleanText).toContain('前面');
      expect(cleanText).toContain('后面');
      expect(counts[tag], `<<${tag}>> 的剥除次数没记上`).toBe(1);
    }
  });

  it('⭐⭐⭐ payload 是坏 JSON 也照样剥（无条件）', async () => {
    const { stripRetiredDispatchTags } = await import('../chat/retired-dispatch-tags');
    const { cleanText } = stripRetiredDispatchTags('a <<tasks>>{not json}<</tasks>> b');
    expect(cleanText).not.toContain('<<tasks>>');
    expect(cleanText).not.toContain('not json');
    expect(cleanText).toContain('a');
    expect(cleanText).toContain('b');
  });

  it('⭐⭐⭐ 目标不存在时也照样剥（这是旧实现的 latent bug）', async () => {
    // ⚠️ 旧 `parseDelegateTags` 的写法是「**解析出员工才剥**」
    //   ⇒ 目标解析不出来时标签会裸露在聊天气泡里。
    const { stripRetiredDispatchTags } = await import('../chat/retired-dispatch-tags');
    const { cleanText } = stripRetiredDispatchTags(
      '结果 <<delegate>>[{"to":"不存在的人","content":"x"}]<</delegate>> 完毕',
    );
    expect(cleanText).not.toContain('<<delegate>>');
    expect(cleanText).toContain('完毕');
  });

  it('⭐⭐ 多个同名标签会被全部剥掉', async () => {
    const { stripRetiredDispatchTags } = await import('../chat/retired-dispatch-tags');
    const { cleanText, counts } = stripRetiredDispatchTags(
      '<<tasks>>a<</tasks>> 中 <<tasks>>b<</tasks>> 尾',
    );
    expect(cleanText).not.toContain('<<tasks>>');
    expect(counts.tasks).toBe(2);
  });

  it('⭐⭐ 未闭合的落单标记：只删标记本身，正文保留', async () => {
    // ⚠️ 刻意**不**「删标记 + 删到结尾」—— 那会吞掉用户真正想说的话。
    const { stripRetiredDispatchTags } = await import('../chat/retired-dispatch-tags');
    const { cleanText } = stripRetiredDispatchTags('前面 <<tasks>> 后面');
    expect(cleanText).not.toContain('<<tasks>>');
    expect(cleanText).toContain('前面');
    expect(cleanText).toContain('后面');
  });

  it('⭐ 没有标签时正文原样返回（不误伤）', async () => {
    const { stripRetiredDispatchTags } = await import('../chat/retired-dispatch-tags');
    const input = '普通回复，里面有 <<switch> 标签也不该被动。';
    const { cleanText, counts } = stripRetiredDispatchTags(input);
    expect(cleanText).toBe(input);
    expect(counts).toEqual({});
  });
});

/* ------------------------------------- G4：可观测日志必须量「真正执行的那条」 */

describe('fix-39 G4 —— [ceo-turn] 日志必须量真正执行的那条链路', () => {
  // ⚠️ 必须用**剥掉注释**的代码体 ——
  //   否则注释里那句「`[ceo-turn] dispatch=1 …`」的示例会让判据恒绿
  //   ⇒ 变异（把日志改回数标签条数）直接漏过（fix-39 M5 实测踩到）。
  const SRC = readCode('stage/services/ceo-chat-service.ts');

  it('⭐⭐⭐ 日志必须含 `dispatch=`（sidecar 真派工次数）', () => {
    expect(SRC).toMatch(/\[ceo-turn\] dispatch=/);
    expect(SRC).toMatch(/toolCalls=/);
  });

  it('⭐⭐⭐ 工具调用必须**按工具名分类**计数（否则答不了「派了几次」）', () => {
    expect(SRC).toMatch(/toolCallCounts/);
    expect(SRC).toMatch(/toolCallCounts\[name\]/);
  });

  it('⭐⭐ 派工计数必须用**跨包共享的常量**（不许两处各写一个字面量）', () => {
    expect(SRC).toContain("from '@clawdao/clawdao/shared/dispatch-tool-name'");
    expect(SRC).toMatch(/DISPATCH_TO_EMPLOYEE_TOOL_NAME/);
  });

  it('⭐⭐ 退役标签的残留次数必须可观测（提示词没改干净时要看得见）', () => {
    expect(SRC).toMatch(/retiredTags=/);
  });
});

/* --------------------------------------------- G5：taskQueue 合法消费者不许误伤 */

describe('fix-39 G5 —— taskQueue 及其合法消费者必须仍在', () => {
  /** 退役的是「CEO 用 <<tasks>> 派工」这一个意图，**不是** taskQueue 本身。 */
  const LEGIT_CONSUMERS = [
    'services/appInstallTask.ts',
    'components/Marketplace/MarketplaceInstallHandler.tsx',
    'features/task-center/CreateTaskModal.tsx',
    'features/org-editor/components/OrgChatPanel.tsx',
    'services/agentRouter/cronBridge.ts',
  ];

  it('⭐⭐⭐ 五个合法消费者必须仍在（应用安装 / 任务中心 / 组织聊天 / 定时任务 …）', () => {
    for (const rel of LEGIT_CONSUMERS) {
      const src = read(rel);
      expect(src, `${rel} 不再碰 taskQueue 了`).toMatch(/addTaskItem|enqueueTask/);
    }
  });

  it('⭐⭐⭐ taskQueue slice 本体必须还在（执行引擎没动）', () => {
    const src = read('store/slices/taskQueue.slice.ts');
    expect(src).toMatch(/executeTaskById/);
    expect(src).toMatch(/processNextTask/);
  });
});

/* ------------------------------------------------------ G6/G7：不得复活 */

describe('fix-39 G6/G7 —— 退役的机制不得复活', () => {
  it('⭐⭐⭐ 三个退役解析器不得再存在', () => {
    const src = readCode('stage/services/ceo-chat-service.ts');
    expect(src).not.toMatch(/export function parseTaskTags/);
    expect(src).not.toMatch(/export function parseDelegateTags/);
    expect(src).not.toMatch(/export function parseEscalateTags/);
  });

  it('⭐⭐⭐ 前端派工判定模块 `services/task-assignee.ts` 必须已删除', () => {
    // ⚠️ 留着它 = 留着一个「随时可被接活的派工判定副本」⇒ 会出现第二份真相源。
    expect(existsSync(join(WEB_SRC, 'services', 'task-assignee.ts'))).toBe(false);
  });

  it('⭐⭐⭐ `DECOMPOSE_TASK` 这个意图类型不得存在（关键词规则假派工）', () => {
    const src = readCode('orgs/director-core.ts');
    // ⚠️ 判据只查 **IntentType 别名块**，不是整个文件 ——
    //   文件里的**历史说明注释**（讲「为什么删掉它」）应该保留。
    const alias = src.match(/export type IntentType\s*=\s*([^;]+);/);
    expect(alias, '找不到 IntentType 别名').not.toBeNull();
    expect(alias![1]).not.toContain('DECOMPOSE_TASK');
    // ⇒ 规则派工的种子（关键词表 + 分类器）也必须一并消失
    // ⚠️ 判据只查**代码**（注释里可以解释「为什么删掉它」）。
    expect(src).not.toMatch(/const INTENT_PATTERNS/);
    expect(src).not.toMatch(/const ROUTING_PATTERNS/);
    expect(src).not.toMatch(/export class DirectorCore/);
  });

  it('⭐⭐⭐ `classifyIntent` 不得再能返回规则派工意图', () => {
    const src = readCode('stage/services/intent-classifier.ts');
    // ⚠️ 同上：判据只查**代码**，不查注释（注释里可以解释这段历史）。
    expect(src).not.toMatch(/case 'DECOMPOSE_TASK'/);
    expect(src).not.toMatch(/TaskHandler/);
  });
});

/* ------------------------------------------------------------------ 工具函数 */

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (['node_modules', 'dist', '.git'].includes(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(full)) out.push(full);
  }
  return out;
}
