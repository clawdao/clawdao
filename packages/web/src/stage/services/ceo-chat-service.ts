/**
 * CEO Chat Service
 *
 * Stateless service wrapping llm/chat.ts with CEO-specific system prompt
 * and structured command parsing (task decomposition, employee switching).
 */
// file-length-exempt: ceo-chat-service.ts: 1136 行（CEO 上下文 + 记忆路由 + cron 触发）；v1.2 数字员工自演化处理

import {
  chat,
  resolveModelConfig,
  toProviderConfig,
  providerIdFromDisplayName,
} from '../../services/llm';
import type {
  ChatMessage,
  ContentBlock,
  ProviderConfig,
} from '../../services/llm';
// v1.0.30 — onion 收敛。`attachmentToContentBlock` 是全链路唯一允许的
// "data URL → 裸 base64 + mimeType" 翻译点。
import { attachmentToContentBlock } from '../../services/llm/contentBlock';
import type { Employee } from '@clawdao/shared-types';
import type { CeoChatAttachment } from '../../store/slices/ceoChat.slice';
// ⭐⭐ v1.0.33 / fix-39 —— 退役派工标签的剥除器（唯一入口）。
//   以前这里是 `parseTaskTags`（把标签**变成可执行任务**）⇒ 那条链路是
//   「CEO 派工的第二套机制」。fix-39 保留 sidecar 原生 `dispatch_to_employee`
//   作为唯一派工机制 ⇒ 标签**只剥、不解析**。
import { stripRetiredDispatchTags } from '../../services/chat/retired-dispatch-tags';
// ⭐ v1.0.35 / plan 126 W4 —— **issue 引用的唯一解析入口**（`#CL-xxxx`）。
//   老板页这一轮提到了哪条 issue ⇒ 就把这次回合标成 issue 回合（**只有编号**）。
import { parseIssueRefs } from '../../features/feedback/sessionBinding';
// ⭐ v1.0.33 / fix-39 —— 派工工具名的**跨包唯一真相源**（sidecar 注册处同源）。
//   `[ceo-turn]` 日志靠它数「这轮真派工了几次」⇒ 量的是真正执行的那条链路。
import { DISPATCH_TO_EMPLOYEE_TOOL_NAME } from '@clawdao/clawdao/shared/dispatch-tool-name';
// v1.0.33 / plan 074 W2 —— 技能目录注入的唯一入口（恒定层）。
// ⭐ v1.0.33 / fix-41 —— **按需层已移出前端**（sidecar 侧唯一注入点），
//   前端只负责下发「用户禁用清单」。
import {
  buildConstantSkillCatalog,
  ensureSkillPoolReady,
} from '../../services/skills/skillCatalogInjection';
import { buildToolCatalog } from '../../features/mcp/buildToolCatalog';
import { memoryManager } from '../../services/memory/manager';
import type { ModelState } from '../../store/modelSlice';
import {
  buildAttachmentPromptSuffix,
  saveImageAttachmentsToProject,
  attachmentImageBlocks,
} from '../../services/chat/attachmentPrompt';
import { buildAskUserQuestionRules, buildPlanUseRules } from '../../services/plan/planSteering';
// v1.0.33 / plan 075 W1 —— 按需指令（定时任务 / 记忆任务）
import { buildOnDemandInstructionBlock } from '../../services/chat/onDemandInstructions';

export interface SwitchCommand {
  type: 'switch-employee';
  employeeId: string;
  employeeName: string;
}

export interface ScheduledTaskCommand {
  name: string;
  content: string;
  triggerType: string;
  triggerConfig: Record<string, any>;
}

/**
 * plan 039 (v1.0.29) — sentinel for the now-unused `tools: []`
 * field on `createCeoSessionViaAgentServer`. See the call site
 * for the full rationale (Pi SDK handles native + extension
 * tools via `extensionFactories`; this `tools` slot is for
 * sidecar-only custom tools, of which ClawDao has zero).
 *
 * Exported so the `createAgentServerSession` type definition can
 * `as unknown as ToolDefinition[]` it (the field is a required
 * `ToolDefinition[]` in the SDK type, and `unknown` keeps TS from
 * complaining about the empty-array-as-sentinel shape).
 */
export const UNUSED_LEGACY_FIELD: [] = [];

export interface CeoChatResult {
  reply: string;
  command?: SwitchCommand;
  scheduledTasks?: ScheduledTaskCommand[];
}

export interface ChatContext {
  messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
  /**
   * Plan 044 (W1) — desktop conversation id that owns this turn (set by
   * LlmHandler from HandlerContext). Used to key plan snapshots into
   * planSlice when an `update_plan` tool_result streams back.
   */
  sessionId?: string;
  /**
   * ⭐⭐⭐ v1.0.36 / plan 145 —— 按**会话自己的绑定**解析工作目录。
   *
   * ⚠️ 默认（false）取「**当前应用**」—— 平时正确，因为前端打开会话时会把
   *   active project 切到那个会话绑定的应用。
   * ⚠️ 但**后台唤醒**（派工回报 → 唤醒发起派工的那个会话）时，用户可能在看
   *   别的会话 ⇒ active project 是**别的**应用 ⇒ 这一轮会在错的应用里干活
   *   ⇒ 必须按**目标会话**的绑定解析（见 `resolveSessionCwd({sessionId})`）。
   */
  preferSessionProject?: boolean;
  employees: Employee[];
  provider: ProviderConfig;
  model: string;
  /**
   * Plan 037-B — protocol override + baseUrl of the resolved ModelEntry,
   * forwarded verbatim to the sidecar as the `resolvePinnedModel`
   * fallback (covers the "entry just saved, providers/sync not landed"
   * race window). No defaulting logic here — pass through only.
   */
  modelApi?: string;
  modelBaseUrl?: string;
  systemPrompt?: string;
  /**
   * v2.16 — attachments uploaded with the current user turn. Only the
   * last user message in the prompt gets converted to multimodal
   * content parts so the LLM can see the image(s) / read the text.
   */
  attachments?: CeoChatAttachment[];
  /**
   * v2.18 — skills the user explicitly pinned via the chat input's
   * SkillSelector. When set, the matching skills are pre-executed
   * BEFORE the LLM call and their results are injected into the
   * conversation history as a synthetic tool_result block, so the
   * LLM can answer with real data even when it forgets the
   * system-prompt-mandated `<<call_skill>>` tag syntax (or emits
   * the wrong markup, e.g. Qwen's `<use_mcp_tool>` XML).
   */
  selectedSkillIds?: string[];
  /**
   * v1.0.32 — event-callback bag. `processUserInput` reads from
   * here instead of the three pre-v1.0.32 top-level fields
   * (`onAbort` / `onStep` / `onExecEvent`), and the subscription
   * gate is now driven by `events.onStep || events.onExecEvent
   * || events.onEvent` so a caller can subscribe to JUST
   * `onExecEvent` (or JUST `onEvent`) without a useless no-op
   * `onStep`. See `services/im/ceoSessionEvents.ts` for the
   * full design rationale.
   */
  events?: import('../../services/im/ceoSessionEvents').CeoEventHandlers;
  /**
   * v1.0.27-pi bug 022 — forward to the Pi SDK's `streamingBehavior`
   * option (via `session.prompt(text, { streamingBehavior })`) so a
   * second prompt while the previous turn is still settling
   * (cancel-then-retry race) doesn't get rejected with 500. See
   * `HandlerContext.streamingBehavior` for the same field on the
   * upstream type.
   */
  streamingBehavior?: 'steer' | 'followUp';
  /**
   * v1.0.27-pi follow-up — per-turn runtime prefs (思考/授权/浏览器),
   * forwarded to the sidecar request alongside selectedSkillIds.
   */
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  allowBrowser?: boolean;
  allowComputerUse?: boolean;
  alwaysApprove?: boolean;
}

/**
 * Build the CEO system prompt from the director template + current employee roster.
 *
 * Injects the Skill Catalog (built from SCANNED_SKILLS) so the LLM knows what
 * capabilities are available. Employee assignment is skill-driven, not
 * hardcoded keyword-mapped.
 */
/**
 * Plan 038 P2.5 — 注入当前运行的 model pin（provider + model id），让 LLM
 * 在被问到「你在用哪个模型 / 你的身份」时能给出真实答案，而不是回去读
 * model_change JSONL 历史（历史可能滞后于实际生效模型，见 657b23b2 根因：
 * sidecar session 重建时 pin 不落 model_change，CEO 误报 DeepSeek）。
 *
 * modelPin 由调用方在每次请求时根据 resolveModelConfig(...) 的最新结果
 * 传入，不要缓存。ProviderConfig 没有 name 字段时退回 id。
 */
export interface CeoModelPin {
  provider: string; // ProviderConfig.name ?? id
  model: string;
}

export async function buildCeoSystemPrompt(
  employees: Employee[],
  modelPin?: CeoModelPin | null,
  // ⭐ v1.0.33 / plan 075 W3 —— 「浏览器操控」开关：关掉时恒定层不列 browser 技能
  // （工具已被 sidecar 剥离 ⇒ 列了就是广告调不通的工具）。
  options: { allowBrowser?: boolean } = {},
): Promise<string> {
  const ceo = getCeoEmployee(employees);
  const ceoName = ceo?.name || 'CEO';
  const basePrompt =
    ceo?.systemPrompt ||
    `你是团队的CEO ${ceoName}，负责整体战略规划、任务分配和团队管理。
你的职责包括：
1. 理解用户意图并分解为可执行任务
2. 分配合适的员工执行任务
3. 监控任务进度并协调资源
4. 向用户汇报工作进展`;

  // ⭐ plan 197 §27（2026-12-26 真机截图批注「没有聊天的感觉」）：恒定层，
  //   不随轮次变化 ⇒ 不破坏 Pi 会话指纹（见下方 skillCatalog 注释）。
  const conversationalStyle = `

## 对话风格（始终生效，语音对话尤其重要）
- 与用户直接对话时像真人助理一样自然：用 1–3 句简短口语回应，不要编号列表、不要 Markdown 标题，也不要逐条复述用户的话。
- 当用户的语句明显不完整或有歧义时，先用一句自然的追问确认，不要凭猜测列清单、不要辩解或自我纠错。
- 需要派工 / 调用工具时照常执行，汇报结果同样简明。`;

  // ── 当前运行模型（P2.5 注入） ────────────────────────────────────
  // 必须在系统 prompt 顶层显式声明，避免 LLM 退回读 JSONL model_change
  // 历史。null/undefined 时不注入（向后兼容：CEO 自身无运行时 pin 的场景）。
  const modelPinSection = modelPin
    ? `\n\n## 🤖 当前运行模型（你**正在**用这个回答用户，请据此回答身份类问题）
- Provider: ${modelPin.provider}
- Model: ${modelPin.model}

> 当被问到「你是什么模型 / 你在用哪个模型 / 你的身份」时，**必须**回答上述两项。
> 不要去读 model_change 历史（可能滞后）；不要根据员工名册或工具名反推。`
    : '';

  // ── 员工名册（动态生成，无硬编码） ──────────────────────────
  //
  // ⚠️ v1.0.33 / plan 053 C-7：**必须带上员工的能力描述**。
  // 此前这里只输出 `capabilities` 标签，且标签为空的员工渲染成
  //「能力：无」—— 而 CEO 提示词又要求「名册显示『无』就不适合该任务」
  // ⇒ 真实名册（直播/客服/文档配置）遇到「装环境」类需求时全军覆没
  // ⇒ CEO 落进死角，只能输出 Markdown 说明书（2026-10-11 用户实测截图）。
  //
  // 现在把 `description` / `roleTitle` / `roleBackstory` 也带上：
  // 让 L1 匹配读**语义**而不是标签，标签退化为次要信号。
  const roster =
    employees.length > 0
      ? `\n\n当前团队可调配的员工：\n${employees
          .filter((e) => e.role !== 'director')
          .filter((e) => e.agentId || (e.modelProvider && e.modelName))
          .map((e) => {
            const tags = (e.capabilities || []).join(', ');
            // 能力描述优先级：description > roleBackstory > tags
            const blurb =
              e.description?.trim() ||
              e.roleBackstory?.trim() ||
              (tags ? `擅长：${tags}` : '');
            const title = e.title || e.roleTitle || e.role || '员工';
            return [
              `- ${e.name} (ID: ${e.id})：${title}${blurb ? ` — ${blurb}` : ''}`,
              tags ? `  [标签: ${tags}]` : '',
              e.isFallback ? '  [兜底员工：无精确匹配时由它接单]' : '',
            ]
              .filter(Boolean)
              .join('');
          })
          .join('\n')}`
      : '\n\n当前暂无其他团队成员。\n\n> ⚠️ 名册为空时，凡是"动手做"的事（装环境 / 跑脚本 / 建文件）**你自己用工具执行**，不要输出说明书。';

  // ── 技能目录（v1.0.33 / plan 074 W2：恒定层）────────────────────
  // ⭐ W0 实测：完整目录 **48,205 字符**（185 条）= system prompt 的 **86%**
  // ⇒ 每轮白送 ~12,000 token。而且它在 system prompt 里 ⇒ plan 074 W1 的
  // 上下文裁剪**裁不到它**（那个裁的是 messages）。
  //
  // ⇒ 改成**恒定层**：每条只留 id（+ browser 类的实际 MCP 工具名映射）。
  // 完整说明走两条路：
  //   ① 每轮 prompt 尾部的「技能详解」段（按意图预筛，命中才带）；
  //   ② `load_skill` 工具（LLM 主动取任意技能的全文）。
  //
  // ⚠️ 本段必须**逐轮不变**：system prompt 在 Pi SDK 里是**会话创建时钉死**
  // 的，且**进了会话指纹**（pi-runtime.ts:sessionFingerprint）⇒ 每轮有变化
  // 就会**每轮重建会话**（丢对话）。`buildSkillCatalogShort` 内部按 id 排序
  // 以保证稳定性。
  //
  // ⭐ 走 `skillCatalogInjection` 这个**唯一入口**（不直接调
  // `buildSkillCatalogShort`）—— SessionPanel 的角色直连路径共用同一套
  // 拼装逻辑，避免两处各拼各的（coding-standards §10）。
  let skillCatalog = '';
  try {
    // ⭐ 先确保技能服务已初始化（幂等）—— 否则「init 还没完成就建会话」
    // 会让这个会话的 system prompt 里**一个技能都没有**，而 system prompt
    // 在 SDK 里是会话创建时钉死的 ⇒ 事后补不回来。
    await ensureSkillPoolReady();
    skillCatalog = '\n\n' + buildConstantSkillCatalog(undefined, {
      allowBrowser: options.allowBrowser,
    });
  } catch (e) {
    console.warn('[buildCeoSystemPrompt] Failed to build skill catalog:', e);
    skillCatalog = '';
  }

  // ── MCP 工具目录（v1.0.10 round 7）──────────────────────────────────────────────
  // v1.0.10 round 7 — CEO chat routes through Pi sessions (see
  // processUserInput → createCeoSessionViaAgentServer). Pi advertises registered
  // tools natively via `promptSnippet` / `promptGuidelines`, so the LLM uses
  // structured `tool_calls` instead of `<<tool:...args={...}>>` text tags.
  // We still keep a brief **legacy fallback** text-tag instruction so the
  // rare renderer-side fallback (no sidecar / dev mode) still works.
  let toolCatalog = '';
  try {
    const { prompt, failed } = await buildToolCatalog({ onlyEnabled: true });
    if (prompt) toolCatalog = '\n\n' + prompt;
    if (failed.length > 0) {
      console.warn('[buildCeoSystemPrompt] some MCP tool list failed:', failed);
    }
  } catch (e) {
    console.warn('[buildCeoSystemPrompt] tool catalog build failed (non-fatal):', e);
    toolCatalog = '';
  }

  // ── Pi Extension 工具说明（v1.0.30 follow-up）────────────────────
//
// ponytail: `toolCatalog` 只列 MCP 服务器工具，Pi SDK 自己的 extension
// 工具（update_plan / ask_user_question）不在里面。pi-runtime 那边
// `createAgentSessionServices` 的 `systemPrompt` 选项会覆盖 Pi 默认
// system prompt，导致这些 extension 的 tool list 没有注入到 LLM。
//
// 用户 2026-09-07 反馈「CEO 工具集只有 5 个」（bash/read/write/edit/
// web_search），dump getAllTools() 确认 10 个工具都注册了 —— LLM 只是
// 在被问"你的工具有哪些"时挑了 built-ins + web_search 答。修复：把
// extension 工具描述写得 **跟 built-ins 平级**（不要用"扩展"这种暗示
// 它们不算主工具的措辞），并加一条 directive 让用户问工具时必须把
// 它们列出来。approval_gate 是 `pi.on('tool_call')` 事件钩子不是 tool
// 注册，列出它会误导 LLM，**不在这里提**。
const extensionToolCatalog = `

## 🛠️ 始终可用工具列表（与「能力」下拉选择无关）

你**始终**持有以下工具（不要因为用户在「能力」里清空了某项就以为它们被关掉——它们不受 capabilityIds 控制）：

### 文件 / Shell 类（Pi 内置）
- \`bash\` — 执行 shell 命令
- \`read\` — 读文件 / 图片
- \`write\` — 写文件
- \`edit\` — 精确字符串替换
- \`grep\` / \`find\` / \`ls\` — 文件查找

### 网络 / 外部集成类
- \`web_search\` — 公开网络搜索

### 协作 / 流程类（与内置工具同等地位，**必须**列入"我的工具集"回答）
- \`update_plan\` — 多步骤任务（≥3 步）的进度主契约。先调用一次建立任务清单（plan items），每完成一步再次调用把该项标记为 completed 并推进下一步。桌面端以 update_plan 快照为准显示「计划进度 N/M + 当前步」。
- \`ask_user_question\` — 对用户弹 Modal 收集决策（2–4 个选项）。当面对分叉、需要用户拍板时优先调用，不要靠猜。
  ⭐⭐ **决策点的两类语义（用户 2026-11-06 明确要求，别再踩）**：
  - **必须确认**（不可逆 / 破坏性 / 花钱 / 发布 / 删除 / 覆盖已有成果）⇒ 必须传 \`timeoutMs: 0\`，
    意思是「**一直等，直到用户回答**」——会话就停在这里，用户不回答就不许往下走。
    **不许**用超时默认项替用户做这种决定。
  - **不严重**（方向偏好 / 样式 / 优先级这类可以反悔的）⇒ 用默认超时（60s）。
    超时后系统会**自动采纳你标注的 \`recommended\` 选项**并把结果告诉你，
    你要照着它继续执行——**但**仍要等满超时，不许提前自己替用户选。

### ⚠️ 用户问"你的工具有哪些"时的回答规则
**必须**把所有上面列出的工具都列出来，**不能**只挑熟悉的 built-ins 答。当用户问"你能用什么工具 / 你有哪些工具 / 你的工具集"时，按本节分类完整列出，update_plan 和 ask_user_question 与 bash/read/write/edit 等内置工具**同等**重要，不要省略。`;

  // ── 定时任务指令（放在最前面，确保 LLM 优先注意） ──────────

  const instruction = `
## 输出格式要求

当用户提出任务时，你可以：
1. **切换员工**：如果用户要求切换到某个员工，在回复末尾添加：
   <<switch>>员工ID<</switch>>
2. **普通回复**：如果不需特殊操作，直接回复即可。

⭐⭐ **派工只有一个机制：\`dispatch_to_employee\` 工具**（见下方「任务分配规则」）。
   ⛔ **不要**在正文里用任何标签来表达"把活派给谁" —— 那套标签已经退役，系统不再识别，
   写出来只会变成用户看得见的噪音。**派工 = 调用 \`dispatch_to_employee\`，没有第二种写法。**

## 任务分配规则 —— 三层兜底（2026-10-11 修订）

**匹配依据是「系统提示词」，不是能力标签。**

每个员工名册条目都带一段「目标 / 职责」描述，那就是这个员工的**系统提示词**摘录。
判断谁能干这个活，**先读那段描述**，能力标签（如果有）只作次要参考。

> ⚠️ 标签**不是门禁**：词表永远不全，而真实需求经常落在词表外。
> 历史上正是「名册里没有对应标签 → 判定无人能干 → 只能给用户写说明书」
> 这一条，让 CEO 在用户说「帮我装个环境」时退化成了 Markdown 输出。

按下述三层依次尝试，**命中即停**：

### L1 — 能力匹配（首选）
从名册里挑系统提示词与任务最相关的那名员工，用 \`dispatch_to_employee\` 派给他。
若多名都相关，选相关性最高的。

### L2 — 兜底员工
若 L1 无人匹配，检查名册里是否有名为 **「兜底员工」** 的条目（有 「is_fallback」 标记）。
有 → 派给他。兜底员工的工具权限通常是「可执行命令」，能真正动手。

### L3 — 你自己执行
**若 L1、L2 都不可用，而用户要的是一件「动手做」的事**
（安装环境、装依赖、跑脚本、创建文件、改配置、查文件…），
**你必须自己用工具去做** —— 直接调用 「bash」 / 「write」 / 「read」 等工具实际执行。

⛔ **绝对禁止**以下行为：
- ❌ 输出「安装步骤」「操作指南」「你可以这样做」这类**说明书**充当执行
- ❌ 反问用户「你要谁来装」

你要的答案是**装好了**，不是**怎么装**。

#### ⚠️ 动手类任务的第一动作（2026-10-11 实测补，写在最前面）

**如果用户要的是一件「动手做」的事，你的第一个动作必须是调用工具，
不能是先输出一段文字。**

顺序是硬的：
1. **先调用工具**（bash / write / read⋯⋯）——哪怕只是 「which python3」 探一下环境
2. 拿到工具返回后，再决定下一步
3. 全程做完后，报告**实际做了什么**

⛔ 以下开头一律是错的（这是 2026-10-11 实测捕获的真实退化形态）：
- ❌「好的，我将为您安装⋯⋯请稍等片刻」然后给一份 Markdown 清单
- ❌「我将直接为您执行相关步骤」然后列出第 1 步、第 2 步
- ❌ 任何「先告诉你要做什么，再等你确认」的措辞

**「请稍等」「我将执行」这类话，只有在你已经调用过工具之后才能说。**
没有工具调用记录却在说「我将执行 / 请稍等」= 你在写说明书，不是在干活。

**不确定的时候，就先调 bash 探一下**（「which python3」 / 「ls」 / 「cat README.md」），
拿到真实信息再回答——**这永远比凭猜测写清单强**。

### 执行前的能力自检（每次动手前）
先用 「bash」 之类工具**探测环境**再动手，不要凭猜测：
- 装依赖 → 先看有没有 「uv」 / 「pip」 / 「conda」，有 「uv」 优先（快一个数量级）
- CUDA / GPU 相关 → 先确认本机是否有对应硬件，**没有就明说**，别硬装
- 涉及项目 → 先读项目的 README / 依赖文件，按它说的做

### 派工 vs 执行的判据

| 用户要的 | 你的动作 |
|---|---|
| 「帮我装 X」「把项目跑起来」「建个文件」 | **自己动手**（L3），或派给兜底员工（L2） |
| 「写首诗」这类纯创作、无需外部副作用 | 派给 L1 匹配的员工 |
| 「安排团队一起做」 | 用 \`dispatch_to_employee\` 派给多名员工（一次一个调用） |

## 重要规则

- **禁止生成任务状态消息**：不要在回复中出现"⏳ 任务执行中"、"已分配给 X，请稍候..."、"✅ Task completed"、"❌ Task failed"等字样。任务执行状态由系统统一管理，你只需确认分配意图即可。
- **不要伪造执行结果**：如果你安排了任务，只需说"好的，已安排 X 执行"，不要编造具体的执行结果或文件路径。⚠️ 反过来也一样：**真的做了就报告真的做了什么**，不要把"我打算做"说成"已完成"。
- **自动分配**：如果用户说"写一首诗"、"做个海报"、"做个网页"等，不要反问用户让谁做，直接根据能力规则自动分配。
- **技能引用**：如果你的回复中提及某个系统能力（如搜索、定时任务、图片生成），应参考上方技能目录中的对应技能名称引用。
`;;

  // Plan 044 (W2) — plan-first rules + role boundary: CEO defaults to
  // decomposing implementation work to employees / orchestration.
  const planRules =
    '\n\n' +
    buildPlanUseRules() +
    '\n\n' +
    buildAskUserQuestionRules() +
    '\n\n## 任务边界\n' +
    '实现型 / 多步骤执行作业默认拆给员工或走编排（create_orchestration）；' +
    '只有明确需要你亲自动手（调研、审批、无法分派）时才由你直接使用工具执行。';
  return basePrompt + modelPinSection + roster + skillCatalog + toolCatalog + extensionToolCatalog + instruction + planRules + conversationalStyle;
}

/**
 * v2.16 — Convert a user message + attachments into a multimodal
 * `ChatMessage` that the underlying LLM service can dispatch.
 *
 *   - image/*    → `image` content part (data URL)
 *   - text/plain → folded into the user message body
 *   - other      → mentioned by name in the body
 *
 * The user text is always preserved. If no attachments are present the
 * function returns a plain text `ChatMessage` so existing callers
 * (and tests) that only pass strings keep working.
 */
function attachmentsToUserMessage(
  input: string,
  attachments?: CeoChatAttachment[],
): ChatMessage {
  // v1.0.30 — onion 收敛。`Attachment[]` → `ContentBlock[]`（裸 base64 +
  // mimeType，与 pi-ai 真值一致）。旧 `ContentPart` 形状（`{ type: 'image',
  // image: data URL }`）彻底作废。`attachmentToContentBlock` 是全链路
  // 唯一允许的"data URL → 裸 base64"翻译点，详见
  // `services/llm/contentBlock.ts`。
  if (!attachments || attachments.length === 0) {
    return { role: 'user', content: input };
  }

  const blocks: ContentBlock[] = [];
  const textSummaries: string[] = [];
  for (const att of attachments) {
    const block = attachmentToContentBlock(att);
    if (block) {
      blocks.push(block);
      if (block.type === 'image') {
        textSummaries.push(`[图片: ${att.name}]`);
      } else {
        // text/* —— 大文件截断到 4000 字符,避免爆 LLM 上下文
        const max = 4000;
        const snippet = block.text.length > max
          ? `${block.text.slice(0, max)}\n...（内容已截断）`
          : block.text;
        textSummaries.push(`[文件: ${att.name}]\n\`\`\`\n${snippet}\n\`\`\``);
      }
      continue;
    }
    // 二进制 / 无 data 的 image / 无法解析 → metadata-only 提示
    textSummaries.push(`[附件: ${att.name} (${att.mime})]`);
  }

  // 用户原始 input 拼到第一个 text block
  const body = textSummaries.length > 0
    ? `${input}\n\n${textSummaries.join('\n\n')}`
    : input;
  blocks.unshift({ type: 'text', text: body });

  return { role: 'user', content: blocks };
}

/**
 * ponytail: `buildAttachmentPromptSuffix` moved to
 * `services/chat/attachmentPrompt.ts` (plan 20 follow-up) so the
 * SessionPanel can reuse it without importing from `stage/services/`.
 * CEO panel imports it from there too.
 */

/**
 * Strip residual tool-call markup the LLM may have leaked into the
 * user-facing reply. We support three markup families:
 *
 *   1. Qwen / DashScope MCP tool-call XML
 *        <use_mcp_tool>
 *          <server_name>datetime-tool</server_name>
 *          <tool_name>get_current_time</tool_name>
 *          <arguments> {} </arguments>
 *        </use_mcp_tool>
 *
 *   2. Anthropic-style tool blocks
 *        <tool_call>...</tool_call>
 *        <tool_result>...</tool_result>
 *
 *   3. Generic XML tool wrappers some local models emit
 *        <tool_code>...</tool_code>
 *        <tool_use>...</tool_use>
 *        <invoke>...</invoke>
 *
 * Each block is removed in its entirety (including the surrounding
 * newline) and any orphan opening/closing tag that survived is also
 * removed. The cleanest remaining text is returned.
 *
 * This is purely a presentation fix: the actual tool call (if any)
 * is the LLM's intent and is handled by the system separately
 * (pre-execution of user-selected skills, see below). What this
 * function does is make sure the user never sees the raw XML in
 * the chat bubble.
 */
export function stripToolCallMarkup(text: string): string {
  if (!text) return text;

  // Strip complete blocks. The pattern matches an opening tag
  // (optionally with attributes) and its matching closing tag, with
  // [\s\S]*? to span newlines. We run it multiple times so multiple
  // sibling blocks in the same text are all removed.
  const blockPatterns: RegExp[] = [
    // Qwen / DashScope: <use_mcp_tool>...</use_mcp_tool>
    /<use_mcp_tool\b[^>]*>[\s\S]*?<\/use_mcp_tool>/gi,
    /<tool_code\b[^>]*>[\s\S]*?<\/tool_code>/gi,
    /<tool_use\b[^>]*>[\s\S]*?<\/tool_use>/gi,
    /<tool_result\b[^>]*>[\s\S]*?<\/tool_result>/gi,
    /<tool_calls?\b[^>]*>[\s\S]*?<\/tool_calls?>/gi,
    /<invoke\b[^>]*>[\s\S]*?<\/invoke>/gi,
    // Anthropic-style: <tool_call>...</tool_call> (no slash on close in spec
    // but some implementations use both — match either)
    /<\/?tool_call\b[^>]*>[\s\S]*?<\/tool_call>/gi,
  ];

  let cleaned = text;
  for (const pattern of blockPatterns) {
    cleaned = cleaned.replace(pattern, '');
  }

  // Also strip orphan self-closing or one-line tags that didn't form
  // a block (e.g. the LLM emitted only an opening tag). After the
  // block strip above, anything left matching these patterns is
  // almost certainly noise.
  const orphanPatterns: RegExp[] = [
    /<use_mcp_tool\b[^>]*\/?>/gi,
    /<\/use_mcp_tool>/gi,
    /<tool_(?:code|use|result|calls?)\b[^>]*\/?>/gi,
    /<\/tool_(?:code|use|result|calls?)>/gi,
    /<invoke\b[^>]*\/?>/gi,
    /<\/invoke>/gi,
  ];
  for (const pattern of orphanPatterns) {
    cleaned = cleaned.replace(pattern, '');
  }

  // Collapse 3+ consecutive newlines that may have appeared after
  // removing a big block in the middle of the text, and trim.
  cleaned = cleaned
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();

  return cleaned || text;
}

/**
 * v2.18 — pre-execute any skills the user pinned in the chat input
 * before the LLM is called. Returns an array of synthetic
 * { role: 'tool', name, content } blocks ready to be appended to
 * the LLM conversation history.
 *
 * Why this exists:
 *   - The LLM is told (system prompt) to use `<<call_skill>>` tags.
 *     But models in the wild (Qwen, DeepSeek, etc.) ignore that
 *     instruction and emit their own tool-call XML (`<use_mcp_tool>`,
 *     `<tool_call>`, …) which the CEO pipeline does not parse.
 *   - The user's intent ("查北京的天气") is clear and deterministic;
 *     the skill `web-search` will produce a real answer regardless
 *     of what the LLM emits. We just call it.
 *   - Pre-execution is opt-in: only the skills the user actually
 *     pinned are executed. We do not silently run every skill in
 *     the catalog.
 *
 * Supported skills (id → action):
 *   - `web-search`                 → web_search.execute({ query, maxResults: 5 })
 *   - `clawdao/skills@datetime-tool` (and aliases) → return ISO timestamp
 *
 * Unknown / unsupported skill ids are silently skipped so that the
 * caller can pass the raw user selection without filtering.
 */
export async function preExecuteSelectedSkills(
  selectedSkillIds: string[] | undefined,
  text: string,
  signal?: AbortSignal,
): Promise<Array<{ name: string; content: string }>> {
  if (!selectedSkillIds || selectedSkillIds.length === 0) return [];

  const results: Array<{ name: string; content: string }> = [];

  for (const id of selectedSkillIds) {
    if (signal?.aborted) break;

    if (id === 'web-search' || id.endsWith('@web-search') || id === 'web_search') {
      try {
        const { createWebSearchTool } = await import(
          '../../services/skills/web_search'
        );
        const tool = createWebSearchTool() as unknown as {
          execute: (
            id: string,
            params: unknown,
            signal?: AbortSignal,
          ) => Promise<{ content?: Array<{ type: string; text?: string }> }>;
        };
        const toolResult = await tool.execute(
          `pre-${Date.now()}`,
          { query: text, maxResults: 5 },
          signal,
        );
        const firstBlock = toolResult?.content?.[0];
        const contentText =
          firstBlock && (firstBlock as { type: string; text?: string }).type === 'text'
            ? (firstBlock as { type: 'text'; text: string }).text
            : JSON.stringify(toolResult ?? {});
        results.push({ name: 'web_search', content: contentText });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          name: 'web_search',
          content: JSON.stringify({ error: 'SEARCH_FAILED', message: msg }),
        });
      }
      continue;
    }

    if (
      id === 'datetime-tool' ||
      id === 'clawdao/skills@datetime-tool' ||
      id.endsWith('@datetime-tool')
    ) {
      // The datetime skill is a Python script sidecar; from the CEO
      // we just need a stable ISO timestamp to anchor any LLM answer
      // ("as of right now, …"). Avoid a subprocess hop.
      const now = new Date();
      const iso = now.toISOString();
      const local = now.toLocaleString('zh-CN', {
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      results.push({
        name: 'datetime_tool',
        content: JSON.stringify({
          utc: iso,
          local,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      continue;
    }

    // Unknown skill id — leave it for the LLM to handle. We
    // intentionally do NOT raise an error; the user may have
    // pinned a future skill the pipeline doesn't know about yet.
  }

  return results;
}

/**
 * Parse <<switch>> command from LLM output.
 */
export function parseSwitchCommand(
  text: string,
  employees: Employee[]
): { cleanText: string; command?: SwitchCommand } {
  const regex = new RegExp('<<switch>>(.*?)<</switch>>', 'g');
  const match = regex.exec(text);
  if (!match) return { cleanText: text };

  const employeeId = match[1].trim();
  const employee = employees.find((e) => e.id === employeeId);
  const cleanText = text.replace(regex, '').trim();

  return {
    cleanText,
    command: {
      type: 'switch-employee',
      employeeId,
      employeeName: employee?.name || employeeId,
    },
  };
}

// ponytail: compact previews for tool args/result so the chat timeline
// stays scannable. Used by the live-step mapper below — keep them cheap
// (no JSON parse, no allocation if the input is already short).
function summarizeArgs(args: unknown): string {
  if (args == null) return '';
  let s: string;
  try {
    s = typeof args === 'string' ? args : JSON.stringify(args);
  } catch {
    s = String(args);
  }
  return truncate(s, 50);
}

function summarizeResult(result: unknown): string {
  if (result == null) return '';
  let s: string;
  if (typeof result === 'string') {
    s = result;
  } else if (typeof result === 'object') {
    // Pi SDK tool results commonly carry { content: [{type:'text', text:'...'}] }
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const text = content
        .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text?: unknown }).text ?? '') : ''))
        .join(' ')
        .trim();
      if (text) s = text;
      else {
        try { s = JSON.stringify(result); } catch { s = String(result); }
      }
    } else {
      try { s = JSON.stringify(result); } catch { s = String(result); }
    }
  } else {
    s = String(result);
  }
  return truncate(s, 80);
}

function truncate(s: string, max: number): string {
  // Strip newlines so the timeline stays single-line.
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * v1.0.32 — map a raw gateway SDK event to the typed
 * `CeoSessionEvent` discriminated union. The mapping is the
 * inverse of the SDK's `pi-runtime.ts:mapEvent` collapse
 * (see subscription block above for the full raw event
 * shape). Tests pin this mapping so an SDK protocol bump
 * surfaces as a test failure rather than a silent UI
 * regression.
 *
 * The function is intentionally lossless: anything we don't
 * recognise falls through to `{ type: 'unknown', rawType,
 * raw }` so the consumer can still inspect the original event
 * via the typed escape hatch. The structured `onStep` /
 * `onExecEvent` callbacks fire alongside `onEvent` (when
 * provided), so consumers can mix-and-match granularity
 * without losing data.
 */
/**
 * ⭐ v1.0.33 / fix-44 —— **导出**：守卫要拿它把「侧写原始帧」喂进
 *   实时翻译层，才能与重载路径对拍（守卫 G3）。
 *   以前它是模块私有的 ⇒ 「实时 = 重载」这件事**根本没有测法**。
 */
export function mapRawEventToCeoSessionEvent(rawEvent: unknown): import('../../services/im/ceoSessionEvents').CeoSessionEvent {
  type RawEvent = {
    type?: string;
    payload?: {
      kind?: string;
      data?: {
        toolName?: string;
        args?: unknown;
        result?: unknown;
        isError?: boolean;
        invoke?: string;
        // plan 039 (v1.0.29) — `toolCallId` / `turnId` arrive on
        // the wire for `tool_event` payloads. Pass them through
        // so the `onEvent` raw stream surfaces them too (the
        // structured `onExecEvent` payload is enriched in the
        // switch above, not here).
        toolCallId?: string;
        turnId?: string;
        partialResult?: unknown;
        rawKind?: string;
        rawData?: Record<string, unknown> | null;
      };
      text?: string;
      error?: string;
      status?: string;
      event?: { type?: string };
    };
  };
  const e = rawEvent as RawEvent;
  const t = e?.type;
  const p = e?.payload;
  switch (t) {
    case 'tool_event':
      if (p?.kind === 'tool_call') {
        const name = String(p.data?.toolName ?? '工具');
        // plan 053 §3.10：把工具名带进结构化事件，
        // 由**订阅侧**累计（这里是纯函数，不能在里面放计数器）。
        return {
          type: 'tool_call',
          name,
          args: p.data?.args,
          argsPreview: summarizeArgs(p.data?.args),
          // plan 039 — thread toolCallId/turnId through the raw
          // stream. Callers using `onEvent` (vs the structured
          // `onExecEvent`) get the same shape.
          toolCallId: p.data?.toolCallId,
          turnId: p.data?.turnId,
        };
      }
      if (p?.kind === 'tool_result') {
        const name = String(p.data?.toolName ?? '工具');
        return {
          type: 'tool_result',
          name,
          content: p.data?.result,
          isError: Boolean(p.data?.isError),
          toolCallId: p.data?.toolCallId,
          turnId: p.data?.turnId,
        };
      }
      // plan 039 G2 — streaming tool progress (Pi SDK's
      // `executeToolCallsParallel` emits this for incremental
      // results). Surface as a dedicated variant so the
      // consumer can paint a "running … 30% done" row.
      if (p?.kind === 'tool_progress') {
        return {
          type: 'tool_progress',
          name: String(p.data?.toolName ?? '工具'),
          toolCallId: p.data?.toolCallId,
          partialResult: p.data?.partialResult,
          isError: Boolean(p.data?.isError),
        };
      }
      // plan 039 G3 — defensive: any unrecognised `kind` falls
      // through here (not into the generic `unknown` event, so
      // the renderer's execSteps can still see it).
      if (p?.kind === 'tool_unknown') {
        return {
          type: 'tool_unknown',
          rawKind: String(p.data?.rawKind ?? ''),
          rawData: (p.data?.rawData as Record<string, unknown> | null) ?? null,
        };
      }
      return { type: 'unknown', rawType: `tool_event:${p?.kind ?? ''}`, raw: rawEvent };
    case 'text':
      return { type: 'text_delta', text: String(p?.text ?? '') };
    case 'thinking':
      // ⭐ v1.0.33 / fix-44 —— 思考增量。
      //
      // ⚠️ 以前**没有这个分支** ⇒ 侧写发来的 `thinking` 帧落到
      //   `default` ⇒ 变成 `unknown` ⇒ 前端拿不到思考内容
      //   ⇒ 「模型在思考」这件事在界面上完全不可见（而 token 在烧）。
      //   侧写侧一直有这帧（`pi-runtime.ts` 的 `thinking_delta` 映射），
      //   断的是**这一行**。
      return { type: 'thinking_delta', text: String(p?.text ?? '') };
    case 'task_output':
      // task_output is a sub-flavor of text_delta. Keep the
      // variant for callers that want to distinguish "model is
      // producing tokens" from "tool is producing a stream".
      return { type: 'text_delta', text: String(p?.text ?? '') };
    case 'error':
      return { type: 'error', message: String(p?.error ?? 'unknown error') };
    case 'status_change':
      if (p?.status === 'idle') {
        return { type: 'complete', finishReason: 'stop' };
      }
      return { type: 'lifecycle', phase: 'status_change', raw: rawEvent };
    // ⭐ v1.0.34 / plan 081 —— **回合终态**（我们自己的生命周期契约）。
    //
    // ⚠️ 为什么要有它：过去「回合结束」押在 SDK 的 `agent_end` 上，
    //   而它真机上 100 次里只出现 **2** 次 ⇒ 终态是运气不是契约。
    //   ⇒ 侧写现在**每个回合结束必发**一次（正常 / 中止 / 结算 / 异常）。
    //
    // ⚠️ 这里的映射是**零行为变化**：`lifecycle/turn_end` 不驱动任何
    //   live 效果（`projectLiveEvent` 只认 message_start / message_end）。
    //   「前端据此收敛」留给后续单独一轮（plan 081 §5 P-2）。
    case 'session.turn_end':
      return { type: 'lifecycle', phase: 'turn_end', raw: rawEvent };
    case 'unknown': {
      // ⭐ v1.0.33 / fix-44 —— 取消息的**角色**。
      //
      // ⚠️ 必要性：Pi SDK 对**工具结果消息**也发 `message_start` /
      //   `message_end`（`pi-agent-core` 的 `emitToolResultMessage`）⇒
      //   「助手消息边界」与「工具结果消息边界」必须分开，
      //   否则每次工具调用都会重开正文 / 收尾思考块 ⇒ 实时与重载漂移。
      //
      // ⚠️ 原来这里有一条 `__plan039_silent_drop` 的提前返回 ——
      //   它查的是 `payload.data.__plan039_silent_drop`，而侧写写在
      //   `payload.__plan039_silent_drop` ⇒ **那条判断从来没生效过**
      //   （死代码）。现在删掉它：它返回的也是 `lifecycle/message_end`，
      //   与下面的分支同结果 ⇒ 行为不变，但少一处误导。
      const rawType = (p?.event as { type?: string } | undefined)?.type;
      const role = (p?.event as { message?: { role?: string } } | undefined)?.message?.role;
      if (rawType === 'turn_start') return { type: 'lifecycle', phase: 'turn_start' };
      if (rawType === 'message_start') return { type: 'lifecycle', phase: 'message_start', role };
      if (rawType === 'turn_end') return { type: 'lifecycle', phase: 'turn_end' };
      if (rawType === 'message_end') return { type: 'lifecycle', phase: 'message_end', role };
      return { type: 'unknown', rawType: rawType ?? 'unknown', raw: rawEvent };
    }
    default:
      return { type: 'unknown', rawType: t ?? 'undefined', raw: rawEvent };
  }
}

function resolveEmployee(idOrName: string, employees: Employee[]): Employee | undefined {
  if (!idOrName) return undefined;
  const trimmed = idOrName.trim();
  return (
    employees.find((e) => e.id === trimmed) ??
    employees.find((e) => e.name === trimmed) ??
    employees.find((e) => e.name.toLowerCase() === trimmed.toLowerCase())
  );
}

/**
 * Parse <<scheduled>> tags for creating scheduled tasks in the task center.
 */
export function parseScheduledTag(
  text: string
): { cleanText: string; scheduledTasks: Array<{ name: string; content: string; triggerType: string; triggerConfig: Record<string, any> }> } {
  const regex = new RegExp('<<scheduled>>(.*?)<</scheduled>>', 'gs');
  const scheduledTasks: Array<{ name: string; content: string; triggerType: string; triggerConfig: Record<string, any> }> = [];
  let cleanText = text;
  let match;

  while ((match = regex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      // Sanitize: name and content are coming from the LLM. The SKILL.md
      // tells the model to use only the user's original intent, but
      // real models frequently leak meta-talk (e.g. "好的，我来创建...").
      // We re-run the LLM-side fields through formatTaskName and
      // extractTaskContent so the saved task reads cleanly.
      const rawName = typeof parsed.name === 'string' ? parsed.name : '';
      const rawContent = typeof parsed.content === 'string' ? parsed.content : '';
      const cleanName = formatTaskName(rawName) === '定时任务' && rawName.trim()
        ? formatTaskName(rawName) || rawName.slice(0, 20)
        : formatTaskName(rawName);
      const cleanContent = extractTaskContent(rawContent);
      // If sanitization revealed the payload was pure LLM meta-talk
      // (no real intent), drop the task entirely. The LLM was
      // apparently trying to create a task but couldn't formulate
      // one — better to fail silently than to save a polluted record.
      if (!cleanContent || looksLikeLlmMetaTalk(cleanContent)) {
        continue;
      }
      scheduledTasks.push({
        name: cleanName,
        content: cleanContent,
        triggerType: parsed.triggerType || 'interval',
        triggerConfig: parsed.triggerConfig || {},
      });
    } catch {
      // skip malformed scheduled tags
    }
  }

  if (scheduledTasks.length > 0) {
    cleanText = text.replace(regex, '').trim();
  }

  return { cleanText, scheduledTasks };
}

/**
 * Process user input through the CEO LLM.
 *
 * 1. Builds message array (system prompt + conversation history + new input)
 * 2. Calls llm/chat.ts
 * 3. Parses structured commands from response
 * 4. Returns structured result
 *
 * @internal This function is intended for internal use by LlmHandler only.
 * External callers should use classifyIntent() from intent-classifier.ts instead.
 */
export async function processUserInput(
  input: string,
  context: ChatContext
): Promise<CeoChatResult> {
  // ⭐⭐⭐ v1.0.37 —— **本回合 CEO 会话 id 的唯一解析点**（语音入口自愈）。
  //
  // 缺陷：v1.0.30 的 per-session CEO 改造只跟进了「文字 / IM」两条入口，
  //   **语音入口全部漏传**（`stage/hooks/useStageVoiceChat.ts` 3 处 +
  //   `App.tsx` 的 `overlay:voice-to-ceo`）⇒ `context.sessionId` 为
  //   undefined ⇒ `createCeoSessionViaAgentServer` 收到空串 ⇒ 硬抛
  //   「sessionId is required (v1.0.30+ per-session CEO storage)」
  //   （用户 2026-11-25 用本地语音模型时贴的那条）。
  //
  // 收口在此（而不是给三处语音入口各补一行）：兜底口径只能有一份，否则下一个
  //   新入口会再漏一次（§10 单一机制）。解析顺序 = 显式 id → 当前激活会话 →
  //   自愈创建（复用 `ceoChat.createSession` 这个既有 action）。
  //
  // ⚠️ 动态 import：该模块静态依赖 store 单例，顶层静态引入会改变本文件的
  //   模块求值顺序（与下面 plan 运行时同因 —— 部分 mock `web_search` 的
  //   测试会在模块求值期崩掉）。
  const { resolveCeoSessionId } = await import('../../services/chat/ceoSessionId');
  const sessionId = resolveCeoSessionId(context.sessionId);
  // Plan 044 (W2/W4) — 懒预载 plan 运行时（planBridge/planGuard）。动态 import
  // 而不是顶层静态 import：planBridge 会拉入 store → 员工/技能注册表图，顶层
  // 静态引用会改变模块加载顺序，触发 ceo-chat-display 等对 web_search 做部分
  // mock 的测试在模块求值期崩掉。processUserInput 只在实际发消息时执行。
  let planRuntime: {
    guard: typeof import('../../services/plan/planGuard');
    bridge: typeof import('../../services/plan/planBridge');
  } | null = null;
  if (sessionId) {
    try {
      const [guard, bridge] = await Promise.all([
        import('../../services/plan/planGuard'),
        import('../../services/plan/planBridge'),
      ]);
      planRuntime = { guard, bridge };
    } catch (e) {
      console.warn('[CEO] plan runtime preload failed (non-fatal):', e);
    }
  }

  // P2.5：注入当前 model pin。ProviderConfig.name 为空时退回 id。
  const modelPin: CeoModelPin = {
    provider: context.provider?.name || context.provider?.id || 'unknown',
    model: context.model || 'unknown',
  };
  const systemPrompt = await buildCeoSystemPrompt(context.employees, modelPin, {
    allowBrowser: context.allowBrowser,
  });
  let fullPrompt = context.systemPrompt || systemPrompt;

  // ── Memory v2 injection (Phase 2 M2.4) ────────────────────────────────
  // CEO sees a GLOBAL view — agentId stays null so AGENT-scope memories from
  // any one employee don't bleed into the dispatch decision. sessionId is the
  // CEO chat session id when available (handler passes it on context).
  try {
    const { appendMemoryContext } = await import('../../services/memory/contextInjection');
    fullPrompt = await appendMemoryContext(fullPrompt, input, {
      agentId: null,
      sessionId,
      source: 'ceo',
    });
  } catch (e) {
    console.warn('[CEO] memory retrieval failed (non-fatal):', e);
  }

  // Plan 044 (W2) — per-turn steering：多步骤作业进行中时每轮注入共享的
  // plan 进度锚点；若上一轮连跑 ≥3 次工具调用仍未 update_plan，则注入一次
  // 幂等的「请先 update_plan」护栏提醒（无 plan 且未触发时返回 null，不注入噪音）。
  if (sessionId) {
    try {
      if (planRuntime) {
        const steering = planRuntime.guard.takeTurnSteering(
          sessionId,
          planRuntime.bridge.getPlanSnapshot(sessionId),
        );
        if (steering) fullPrompt = `${fullPrompt}\n\n${steering}`;
      }
    } catch (e) {
      console.warn('[CEO] plan steering injection failed (non-fatal):', e);
    }
  }

  // Truncate each message to prevent context bloat from long task results
  const truncatedMessages = context.messages.slice(-20).map((m) => ({
    ...m,
    content: m.content.length > 400 ? m.content.slice(0, 400) + '...（内容已截断）' : m.content,
  }));

  // ── v2.16 — build multimodal user message when attachments are present ──
  // We keep history as plain text (so the LLM context window is not
  // blown up by past images), and only the CURRENT turn is sent as
  // `ContentPart[]` if the user uploaded something. Image attachments
  // become `image` parts (data URL), text files are folded into the
  // user message body, and other binary files are mentioned by name.
  const lastUserMessage: ChatMessage = attachmentsToUserMessage(
    input,
    context.attachments,
  );

  // v2.18 — pre-execute user-pinned skills. We run them BEFORE the
  // LLM call so the LLM can ground its reply in real tool output
  // instead of hallucinating. The results are appended to the
  // message list as a synthetic "tool" turn that the LLM can read.
  const toolResults = await preExecuteSelectedSkills(
    context.selectedSkillIds,
    input,
  );

  // v1.0.10 — pre-execute explicit @skill: / @mcp: invocations from
  // the user's text. The hook (useCeoChat.send) already parsed these
  // and ran them via the unified capability dispatcher; we just need
  // to surface the formatted result lines so the LLM sees them.
  const preExecLines: string[] =
    (context as ChatContext & { preExecLines?: string[] }).preExecLines ?? [];

  const messages: ChatMessage[] = [
    { role: 'system', content: fullPrompt },
    ...truncatedMessages,
    lastUserMessage,
  ];

  if (toolResults.length > 0) {
    for (const r of toolResults) {
      messages.push({ role: 'user', content: `[tool_result name=${r.name}] ${r.content}` });
    }
  }
  if (preExecLines.length > 0) {
    for (const line of preExecLines) {
      messages.push({ role: 'user', content: line });
    }
  }

  // v1.0.10 round 7 — route CEO chat through Pi sessions so the LLM
  // gets native multi-turn tool calling. Sidecar registers MCP tools
  // (clawdao-mcp-bridge), web_search (web-search extension), and Pi's
  // built-in bash/read/edit via `extensionFactories` inside
  // `createSession()` — so the LLM no longer has to emit `<<tool:...>>`
  // text tags. The renderer passes `systemPrompt` and lets Pi build the
  // tool catalog from registered extensions.
  //
  // ⚠️ Δ179 更正这条注释：它此前写「Falls back to direct `chat()` only if the
  // gateway is unreachable (sidecar not running) — preserves v1.0.9 behavior
  // in dev mode」—— **本函数里从来没有任何回落**。
  // 下面 1540 那个 catch 的注释也写着同一句虚构的行为。两处都在描述一个
  // 不存在的机制，后果是：读者以为「CEO 这条路有兜底、所以重发是安全的」，
  // 而实际它一次都不重发。
  // 现在的真相：**没有回落**。理由与 `SessionPanel` 那侧一致（Δ179）——
  // 一次「重发整个 prompt」不是免费的降级：第一次若已流式吐了 token，
  // 那一段**已经计费**，重发即双倍计费（D5/D6），且这一轮工具全丢。
  // ⇒ 与其用一次静默重发掩盖 sidecar 不可达，不如把失败如实说给用户。
  // 打包版总会拉起内嵌 sidecar，所以这条路径只在 dev 下可见；
  // 若将来真的需要 dev 回落，应当**显式**做，而不是靠「失败就重试」实现。
  // ⭐ v1.0.33 / fix-41 —— CEO 会话创建已拆到独立模块（`agent-server.ts` 撞了
  //   800 行硬门槛 ⇒ 仓内先例是拆分而非加豁免）。
  const { createCeoSessionViaAgentServer } = await import('../../services/adapters/agent-server-ceo');
  // v1.0.24-pi follow-up — pin CEO session's cwd to the user's selected
  // project root so Pi's native read/write/edit/bash tools land in the
  // right place. Without this the sidecar falls back to its own launch
  // cwd and file ops silently target the wrong directory.
  //
  // v1.0.23 — resolved via the single shared resolver.
  const { resolveSessionCwd } = await import('../../services/project/resolveSessionCwd');
  // ⭐⭐⭐ v1.0.36 / plan 145 —— **后台唤醒**时按**目标会话自己的绑定**解析。
  //
  // ⚠️ 默认口径（当前应用）平时是对的：前端打开某个会话时会把 active project
  //   切到那个会话绑定的应用（`ceo-chat.tsx`）⇒ 当前会话的 cwd 天然正确。
  // ⚠️ 但唤醒发往**别的**会话时（用户正在看别处），active project 是**别的**
  //   应用 ⇒ 这一轮 CEO 会在错的应用里干活（还会把员工派到错的应用）
  //   ⇒ 必须按 sessionId 解析（`resolveSessionCwd` 的 ② 号分支）。
  const projectCwd = await resolveSessionCwd(
    context.preferSessionProject ? { sessionId } : undefined,
  );

  // v1.0.29 fix: 把上传的图片写到 `<projectCwd>/.clawdao-uploads/`,
  // prompt 里给 LLM 路径 + read 工具提示,而不是塞进 markdown data URL
  // (markdown 路径不可靠,LLM 经常只看到长 data URL 当噪音)。
  // Pi SDK 的 read 工具原生多模态,会自己读图回灌到 LLM context。
  // 失败时退到 markdown data URL (`buildAttachmentPromptSuffix` 内部处理)。
  const savedImagePaths = await saveImageAttachmentsToProject(context.attachments, projectCwd);

  // v1.0.24-pi+ U9 — fold any uploaded attachments into the user prompt
  // body so the LLM sees their content. The Pi gateway path
  // (`session.prompt(input)`) previously only forwarded the typed text,
  // which dropped uploaded files on the floor — exactly the user
  // screenshot: "上传了 plan.md 但 LLM 说没看到文档".
  // Mirrors the original `attachmentsToUserMessage` rendering:
  //   text/* → inline first 4000 chars as a fenced code block
  //   image  → 「已保存到 <path>,图片已随本消息发送」(落盘成功) 或
  //            markdown data URL (fallback)
  //   other  → metadata-only "[附件: name (mime)]"
  const attachmentSuffix = buildAttachmentPromptSuffix(context.attachments, savedImagePaths);
  let effectiveInput = attachmentSuffix
    ? `${input}\n\n${attachmentSuffix}`
    : input;

  // ── v1.0.33 / plan 075 W1：**按需指令**（定时任务 / 记忆任务）────────
  //
  // 这两段指令原本**无条件**常驻 system prompt（实测 2,034 + 1,755 = 3,789
  // 字符 ≈ 25% 的 system prompt），而 99% 的轮次根本用不到。
  //
  // ⭐ 放**每轮 prompt 尾部**（与上面的按需层同一处）：
  //   · system prompt 是会话创建时钉死的 ⇒ 逐轮变它会每轮重建会话；
  //   · provider 前缀缓存只认前缀 ⇒ 尾部变化不影响命中。
  //
  // ⭐ 关键词匹配刻意**宽**（宁可多给，也不能让「定时任务」功能失灵）。
  try {
    const instr = buildOnDemandInstructionBlock(input);
    if (instr) {
      effectiveInput = `${effectiveInput}\n\n${instr}`;
    }
  } catch (e) {
    console.warn('[CEO] on-demand instruction injection failed (non-fatal):', e);
  }

  // plan 039 (v1.0.29) — `tools: []` → `tools: UNUSED_LEGACY_FIELD`
  //
  // The `tools` field on `createAgentServerSession` is the
  // "customTools" surface — for tools implemented *entirely* in
  // the sidecar, NOT for native or extension-registered tools.
  // ClawDao's CEO/employee channels have zero custom tools; the
  // LLM gets its `bash` / `read` / `edit` / `mcp__*` / `web_search`
  // set via Pi SDK's `extensionFactories` mechanism, which is
  // applied to the session regardless of this `tools` argument.
  //
  // Renaming the empty array to a sentinel name makes the intent
  // obvious to the next reader (and stops the well-meaning
  // "fix `tools: []` to `tools: [read, bash, edit]`" PR that
  // would double-register tools — see plan 039 G2 for the
  // arguments). The Pi SDK / `createAgentServerSession` contract
  // still requires the field (it's a positional argument, not
  // optional), so we keep it but with a name that signals
  // "leave me alone".
  // ⭐⭐ v1.0.35 / plan 126 W4 —— **issue 回合**（老板页处理 issue）。
  //
  // 判据：**这一轮文本里提到了哪条 issue**（`#CL-xxxx`，会话里的约定引用格式）
  //   ⇒ 把这次回合**显式**标成 issue 回合，并把**编号**（**只有编号**）带给 sidecar。
  // ⇒ sidecar 收到后**自己**查租约登记表 ⇒ 命中才放行 issue 工具；查不到 ⇒ 普通会话。
  //
  // ⚠️ 渲染进程**只带编号**（绝不带令牌）—— 令牌由 sidecar 注入（守卫 S2 / ADR-045）。
  // ⚠️ 普通对话里没有 `#CL-` ⇒ 不标 issue 回合 ⇒ **普通会话永远拿不到 issue 工具**。
  const issuePublicNo = parseIssueRefs(input)[0];

  const session = await createCeoSessionViaAgentServer({
    // v1.0.30+: per-session CEO — server keys as `clawdao:ceo:<sessionId>`
    // → file `sessions/ceo/<sessionId>.jsonl`. Each FE CEO session now
    // gets its own Pi session + .jsonl (previously all CEO turns shared
    // `employee:ceo.jsonl`).
    //
    // ⚠️ v1.0.37 —— 这里**不能**再写 `context.sessionId ?? ''`：空串会撞下面
    // 适配器自己的守卫并硬抛（语音入口就长那样）。`sessionId` 已在函数入口
    // 由 `resolveCeoSessionId` 归一（显式 → 当前会话 → 自愈创建）。
    sessionId,
    systemPrompt: fullPrompt,
    tools: UNUSED_LEGACY_FIELD,
    cwd: projectCwd,
    // Bug 004-006 — pin the CEO-bound model so the sidecar bypasses
    // findInitialModel() (which returns undefined when auth.json is
    // empty) and routes the prompt through the renderer-chosen LLM.
    //
    // `context.provider.id` is the renderer-side ModelEntry id (e.g.
    // `api-llm-deepseek-1782206811858`) — created by createModelEntry
    // to be unique across re-imports. The SDK only knows the builtin
    // pi-ai provider id (e.g. `deepseek`), keyed off the entry name.
    //
    // 2026-08-20 — Plan 36 follow-up: route through `providerIdFromDisplayName`
    // so a builtin picked from the picker ("MiniMax (CN)" → `minimax-cn`)
    // matches the sidecar's catalog. Falls back to the legacy mangled
    // form for user-added custom providers.
    //
    // ⚠️⚠️ 2026-10-10：**必须优先取 `providerId`**。
    //   `providerIdFromDisplayName` 会把 `[^a-z0-9-]` 全删掉，于是
    //   官方算力的显示名 "亿检链官方算力" → **`""`**（非 ASCII 被剥光，实测）。
    //   而 sidecar 的令牌注入判定在 `agent-server.ts:417`：
    //       modelProvider === OFFICIAL_GATEWAY_PROVIDER_ID  // 'ddn-official'
    //   `'ddn-' !== 'ddn-official'` ⇒ **令牌不注入** ⇒ sidecar 拿不到 key ⇒
    //   报 `No API key found for ddn-.`（用户实测截图）。
    //   ⇒ 一个字符的差异同时造成了「provider id 错」+「凭证不注入」两级失败。
    //
    //   优先级与仓内既有写法逐字一致（coding-standards §10）：
    //     `providerSync.ts:93`      entry.providerId || providerIdFromDisplayName(entry.name)
    //     `client.ts:114`          provider.providerId || providerIdFromDisplayName(provider.name)
    //   本行是**同一规则的第三处**，此前漏了显式 providerId 才产生缺陷。
    modelProvider: context.provider.providerId
      || providerIdFromDisplayName(context.provider.name),
    modelName: context.model,
    // Plan 037-B — forward the resolved entry's protocol/baseUrl as the
    // sidecar's resolvePinnedModel fallback (sync race window cover).
    modelApi: context.modelApi,
    modelBaseUrl: context.modelBaseUrl,
    // v1.0.27-pi follow-up — per-turn runtime prefs: 能力 allowlist
    // (selectedSkillIds), 思考深度, 授权, 浏览器操控. The sidecar applies
    // them via Pi-native setActiveToolsByName / setThinkingLevel.
    capabilityIds: context.selectedSkillIds && context.selectedSkillIds.length > 0
      ? context.selectedSkillIds
      : undefined,
    thinkingLevel: context.thinkingLevel,
    allowBrowser: context.allowBrowser,
    allowComputerUse: context.allowComputerUse,
    alwaysApprove: context.alwaysApprove,
    // ⭐ plan 126 W4 —— issue 回合（**只有编号**；租约令牌由 sidecar 自己注入）。
    ...(issuePublicNo ? { issueMode: true, issuePublicNo } : {}),
    // v1.0.27-pi bug 022 — the streamingBehavior decision is
    // communicated to the per-prompt options below (session.prompt).
    // The agent-server session factory itself doesn't take this field
    // because it spans multiple turns; we set it per-turn.
  });
  // v1.0.32 — read the event-callback bag (single source of truth for
  // the subscription surface). Pre-v1.0.32 these were three independent
  // top-level HandlerContext fields (`onAbort` / `onStep` /
  // `onExecEvent`) and the `session.subscribe(...)` was gated solely
  // on `onStep` truthiness — so any caller that wanted only the
  // structured `onExecEvent` got ZERO events unless they also
  // passed a useless no-op `onStep`. The new gate fires if ANY of
  // `onStep` / `onExecEvent` / `onEvent` is present, and the
  // `onEvent` raw stream is a typed escape hatch for callers that
  // need data the structured callbacks don't surface.
  //
  // See `services/im/ceoSessionEvents.ts` for the full design
  // rationale + the `CeoSessionEvent` discriminated union.
  const e = context.events;
  const onStep = e?.onStep;
  const onExecEvent = e?.onExecEvent;
  const onEvent = e?.onEvent;
  // ⭐⭐⭐ v1.0.34 / plan 120 —— 回合终态（服务端权威）的回调。
  const onTurnEnd = e?.onTurnEnd;
  // v1.0.32 — explicit unified gate. Single boolean drives whether
  // `session.subscribe(...)` gets installed; the same boolean is
  // what future readers check to understand "do we get events or
  // not" without scanning for the legacy `onStep` truthy
  // dependency.
  // ⭐ v1.0.34 / plan 120 —— `onTurnEnd` 也算「有监听者」
  //   ⇒ 只传它也能拿到事件（否则「只想要终态」的调用方会一帧都收不到）。
  const hasAnyListener = Boolean(onStep || onExecEvent || onEvent || onTurnEnd);
  // ponytail: v2.18+ stop-button plumbing — bridge the chat panel's
  // "停止" click to the Pi Gateway's abortController (which cancels
  // the in-flight POST + closes the SSE stream). Without this,
  // clicking stop leaves the LLM running server-side until completion.
  if (e?.onAbort) {
    e.onAbort(() => session.abort());
  }
  // plan 053 §3.10（排障可观测性）：本轮工具调用计数。
  // ⭐ 这条信号是本次事故排查最缺的 —— 日志里原本**完全没有**
  // 「这一轮到底动手了吗」，只能靠读 DB + 猜提示词反推。
  // ⭐⭐ v1.0.33 / fix-39 —— 计数从「总数」升级为「**按工具名分类**」。
  //
  // 旧口径 `toolCallCount` 只能回答「这轮动过手吗」，回答不了「**派工了没**」。
  // 而「派工了没」恰恰是 CEO 场景里唯一重要的问题（plan 053 §3.10 的原始动机）。
  //
  // ⚠️ 口径纪律（fix-39 的核心教训之一）：
  //   旧日志数的是「前端标签条数」（= 那条**会被退役**的链路）⇒ **量的不是真正执行的那份**。
  //   现在数的是 **`dispatch_to_employee` 的真实调用次数**（= 真正执行的那条链路）。
  //   ⇒ 量具与被测对象终于对上了。
  const toolCallCounts: Record<string, number> = {};

  const unsubscribe = hasAnyListener
    ? session.subscribe((rawEvent) => {
        // Cast to the loose raw shape we know the gateway emits.
        // Kept inline (not a separate type) because the shape is
        // defined by the wire protocol, not by us — pulling it out
        // would imply we own it.
        //
        // plan 039 (v1.0.29) — `data` now carries `toolCallId` /
        // `turnId` / `partialResult` / `rawKind` / `rawData` for the
        // new `tool_progress` and `tool_unknown` kinds. Update the
        // inline shape alongside `ExecEvent` in
        // `intent-classifier.ts` so they stay in lockstep.
        const evt = rawEvent as {
          type?: string;
          payload?: {
            kind?: string;
            data?: {
              toolName?: string;
              args?: unknown;
              result?: unknown;
              isError?: boolean;
              invoke?: string;
              toolCallId?: string;
              turnId?: string;
              partialResult?: unknown;
              rawKind?: string;
              rawData?: Record<string, unknown> | null;
            };
            text?: string;
            error?: string;
            status?: string;
            // ⭐ v1.0.34 / plan 081 —— 回合终态的载荷（outcome / 耗时 / 未配对数）。
            outcome?: string;
            durationMs?: number;
            unpaired?: number;
            event?: { type?: string };
          };
        };
        const t = evt.type;
        const p = evt.payload;

        // 1. Fire the raw `onEvent` first (typed escape hatch). This
        //    way the raw stream is captured even if the structured
        //    `onStep` / `onExecEvent` callbacks are no-ops — a
        //    consumer can do their own mapping without fighting
        //    the legacy label/status pipeline.
        if (onEvent) {
          onEvent(mapRawEventToCeoSessionEvent(rawEvent));
        }

        // 2. Then route to the structured callbacks. Same logic as
        //    pre-v1.0.32, just sourcing from the event bag instead
        //    of top-level fields.
        if (t === 'tool_event') {
          if (p?.kind === 'tool_call') {
            const name = String(p.data?.toolName ?? '工具');
            // plan 053 §3.10：累计本轮工具调用（退化信号：0 = 只出文本）
            // ⭐ fix-39：按工具名分类计数，让「这轮派工了几次」可被直接读出。
            toolCallCounts[name] = (toolCallCounts[name] ?? 0) + 1;
            const argPreview = summarizeArgs(p.data?.args);
            // Plan 044 (W2) — 护栏计数：同一会话连续发起工具调用但无 plan
            // 快照时，下一个 turn 注入一次幂等的「请先 update_plan」提醒。
            if (planRuntime) {
              planRuntime.guard.recordToolCall(sessionId);
            }
            onStep?.(argPreview ? `🔧 ${name} ${argPreview}` : `🔧 ${name}`, 'running');
            // v7.9.2.1 诊断
            if (typeof window !== 'undefined' && (window as any).__v792Debug) {
              console.log('[v7.9.2-debug] ceo-chat-service tool_event tool_call', name, argPreview);
            }
            // plan 039 (v1.0.29) — pass `toolCallId` + `turnId` through
            // so the ceoChat slice can pair `tool_call` ↔ `tool_result`
            // deterministically (pre-v1.0.29 used a `name + argsPreview`
            // heuristic that serialised wrongly under parallel calls of
            // the same tool in one turn).
            onExecEvent?.({
              kind: 'tool_call',
              name,
              args: p.data?.args,
              argsPreview: argPreview,
              toolCallId: p.data?.toolCallId as string | undefined,
              turnId: p.data?.turnId as string | undefined,
            });
          } else if (p?.kind === 'tool_result') {
            const name = String(p.data?.toolName ?? '工具');
            const isErr = Boolean(p.data?.isError);
            const resultPreview = summarizeResult(p.data?.result);
            onStep?.(
              isErr
                ? `❌ ${name}${resultPreview ? ' ' + resultPreview : ''}`
                : `✓ ${name}${resultPreview ? ' ' + resultPreview : ''}`,
              isErr ? 'error' : 'done',
            );
            // v7.9.2.1 诊断
            if (typeof window !== 'undefined' && (window as any).__v792Debug) {
              console.log('[v7.9.2-debug] ceo-chat-service tool_event tool_result', name, isErr, resultPreview?.slice(0, 100));
            }
            // plan 039 — pass `toolCallId` + `turnId` through (see comment
            // on the `tool_call` branch above).
            onExecEvent?.({
              kind: 'tool_result',
              name,
              content: p.data?.result,
              isError: isErr,
              toolCallId: p.data?.toolCallId as string | undefined,
              turnId: p.data?.turnId as string | undefined,
            });

            // Plan 044 (W1) — mirror `update_plan` tool results into
            // planSlice so the plan strip/steering can react live. The
            // sidecar echoes `{ ok: true, args }` inside the result.
            if (name === 'update_plan' && !isErr && planRuntime) {
              // v1.0.29.3 debug — 临时日志
              if (typeof window !== 'undefined') {
                console.log('[update_plan debug] sessionId=', sessionId, 'result=', p.data?.result, 'planRuntime=', !!planRuntime);
              }
              planRuntime.bridge.consumeUpdatePlanToolResult(sessionId, p.data?.result);
              if (typeof window !== 'undefined') {
                console.log('[update_plan debug] AFTER consumeUpdatePlanToolResult, planSnapshot=', planRuntime.bridge.getPlanSnapshot(sessionId));
              }
            }
          } else if (p?.kind === 'tool_progress') {
            // plan 039 G2 — streaming tool progress (e.g. `read`
            // returning incrementally). Surface it as a "running"
            // step so the renderer can paint "🔧 <name> … partial"
            // rows on long-running tools.
            const name = String(p.data?.toolName ?? '工具');
            const partial = String(p.data?.partialResult ?? '');
            onStep?.(
              partial ? `🔧 ${name} … ${truncate(partial, 40)}` : `🔧 ${name} …`,
              'running',
            );
            onExecEvent?.({
              kind: 'tool_progress',
              name,
              toolCallId: p.data?.toolCallId as string | undefined,
              partialResult: p.data?.partialResult,
              isError: Boolean(p.data?.isError),
            });
          } else if (p?.kind === 'tool_unknown') {
            // plan 039 G3 — defensive case for SDK event types the
            // gateway doesn't recognise. Surface a "🔧 <name>
            // (unknown event)" row so the event isn't silently
            // lost. The full raw payload is preserved on
            // `onExecEvent.kind: 'tool_unknown'` for debugging.
            const name = String((p.data?.rawData as { toolName?: string } | undefined)?.toolName ?? '未知工具');
            onStep?.(`🔧 ${name} (unknown event)`, 'running');
            onExecEvent?.({
              kind: 'tool_unknown',
              rawKind: String(p.data?.rawKind ?? 'unknown'),
              rawData: (p.data?.rawData as Record<string, unknown> | null) ?? null,
            });
          } else if (p?.kind === 'dsml') {
            // v1.0.25-pi Stage 4 — DSML branch removed. The server
            // no longer emits `kind === 'dsml'` events (Stage 1.4),
            // so this row was dead. Keeping the else-if shape for
            // diff locality; the condition simply never matches now.
          }
        } else if (t === 'text') {
          const txt = String(p?.text ?? '');
          if (txt) onStep?.(`💬 ${truncate(txt, 60)}`, 'running');
        } else if (t === 'task_output') {
          const txt = String(p?.text ?? '');
          if (txt) onStep?.(`💬 ${truncate(txt, 60)}`, 'running');
        } else if (t === 'error') {
          onStep?.(
            p?.error ? `❌ ${String(p.error)}` : '❌ 出错了',
            'error',
          );
        } else if (t === 'status_change' && p?.status === 'idle') {
          // turn_end / agent_end — close out any in-flight step.
          onStep?.('完成', 'done');
        } else if (t === 'session.turn_end') {
          // ⭐ v1.0.34 / plan 081 —— 回合终态（当时只留证据，不改状态）。
          //
          // ⭐⭐⭐ v1.0.34 / plan 120 —— **现在真的用它收敛**。
          //   081 §5 P-2「前端据此收敛」当时被推迟 ⇒ 于是收敛**只**挂在
          //   「本地 promise settle」这一条通路上 ⇒ 那一次 IPC 没落地时，
          //   界面就永远停在「进行中 / 处理中…」（真机 2026-11-14 09:44）。
          //   ⇒ 终态成为**第二条**收敛通路（与本地通路是「或」的关系）。
          if (typeof window !== 'undefined') {
            console.debug(
              '[session.turn_end]',
              `outcome=${String(p?.outcome ?? '?')}`,
              `duration=${String(p?.durationMs ?? 0)}ms`,
              `unpaired=${String(p?.unpaired ?? 0)}`,
            );
          }
          onTurnEnd?.({
            outcome: p?.outcome,
            durationMs: p?.durationMs,
            unpaired: p?.unpaired,
          });
        } else if (t === 'unknown') {
          // Gateway drops turn_start / message_start here; surface as a
          // step so the timeline shows the run boundaries.
          const rawType = (p?.event as { type?: string } | undefined)?.type;
          if (rawType === 'turn_start') onStep?.('开始新一轮思考', 'running');
          else if (rawType === 'message_start') onStep?.('开始生成', 'running');
        }
      })
    : null;
  let result: { text: string };
  try {
    // v1.0.27-pi bug 022 — forward streamingBehavior. The FE
    // (useCeoChat.send) catches `GatewayBusyError` and retries with
    // 'followUp' when the first attempt races a still-pending
    // previous turn; this passes that retry decision through to the
    // SDK's `AgentSession.prompt(text, options)` signature.
    //
    // v1.0.30 onion 收敛 — 不再单独维护 `images: imageBlocks` 旁路。
    // 改成统一 `content: ContentBlock[]`（由 `services/adapters/agent-server`
    // 内部拆成 text + image 喂 `session.prompt(text, { images })`）。
    // 这样 `attachmentToContentBlock` 只在 useAttachmentPicker 出口 + 各
    // service 入参处调一次，wire 内部不再有"专门传 image"的概念。
    const { attachmentsToContentBlocks } = await import('../../services/llm/contentBlock');
    const contentBlocks = attachmentsToContentBlocks(context.attachments);
    const promptResult = await session.prompt(effectiveInput, {
      ...(context.streamingBehavior ? { streamingBehavior: context.streamingBehavior } : {}),
      ...(contentBlocks.length > 0 ? { content: contentBlocks } : {}),
    });
    result = { text: promptResult.reply };
  } catch (e) {
    // ⚠️ Δ179：原注释写「v1.0.10 round 7 — fall back to plain chat() if the
    // sidecar / Pi session is unavailable」，但**这个 catch 从来只做了
    // `console.warn` + `throw e`** —— 注释描述的是它不做的那件事。
    // 现在与实现对齐：如实往上抛，由 `LlmHandler` 那一层分类并给出用户可读的话。
    //
    // 为什么**不**补一个回落：一次「重发整个 prompt」不是免费的降级 ——
    // 第一次若已流式吐了 token，那一段已经计费，重发即双倍计费
    // （plan D5/D6：允许重发的窗口 ≠ 重发安全），且这一轮工具全丢。
    // `SessionPanel` 那侧曾用「认不出来就当 sidecar 不可达」来触发回落，
    // Δ179 已按 Rust 侧的跨语言契约把它收紧。
    console.warn('[processUserInput] chat() failed:', e);
    throw e;
  } finally {
    // Dispose the SSE subscription so we don't leak listeners across turns.
    unsubscribe?.();
  }

  const rawText = result.text;

  // ── ⭐⭐ v1.0.33 / fix-39：退役的派工标签在这里被**无条件剥除** ──
  //
  // 以前这里是 `parseTaskTags`（把标签**变成可执行任务**）⇒ 那条链路是
  // 「CEO 派工的第二套机制」。fix-39 保留 sidecar 原生 `dispatch_to_employee`
  // 作为**唯一**派工机制 ⇒ 标签**只剥、不解析**。
  //
  // ⚠️ 为什么必须**无条件**剥：模型仍可能吐旧标签（历史上下文 / 肌肉记忆）；
  //   若「解析失败就不剥」，标签会裸露在用户可见的气泡里。
  const { cleanText: textWithoutRetired, counts: retiredTagCounts } =
    stripRetiredDispatchTags(rawText);

  const { cleanText: textWithoutScheduled, scheduledTasks } = parseScheduledTag(
    textWithoutRetired,
  );
  const { cleanText: reply, command } = parseSwitchCommand(
    textWithoutScheduled,
    context.employees,
  );

  // v2.18 — defensive cleanup of tool-call XML the LLM may have
  // leaked into the reply (e.g. Qwen's `<use_mcp_tool>`). This
  // never strips intentional `<<...>>` tags — those are already
  // removed by the parsers above.
  const cleanReply = stripToolCallMarkup(reply || rawText);

  // ── plan 053 §3.10 / fix-39：每轮一条结构化日志 ──
  //
  // ⭐⭐ **量具口径本轮修正**（fix-39 的核心教训）：
  //   旧口径数「`<<tasks>>` 标签条数」⇒ 那是被退役的那条链路 ⇒ **量的不是真正执行的那份**。
  //   现在数 **`dispatch_to_employee` 的真实调用次数** ⇒ 量的就是真正执行的那条链路。
  //
  // 现在每个 CEO 回合都能 grep 出：
  //   `[ceo-turn] dispatch=1 toolCalls=3 tools={dispatch_to_employee:1,bash:2}` ⇒ 真的派工了
  //   `[ceo-turn] dispatch=0 toolCalls=0 tools={}`                       ⇒ ⭐ 退化信号（只出文本）
  //   `[ceo-turn] dispatch=0 toolCalls=0 tools={} retiredTags={tasks:1}` ⇒ ⚠️ 模型还在吐旧标签
  //
  // ⚠️ 刻意**只记事实不记判断**：「这轮属于 L1 还是 L2」是 LLM 脑子里的决定，
  // 代码观测不到，硬打标签就是自欺。能观测的是「派没派 / 派给谁 / 用没用工具」。
  const dispatchCount = toolCallCounts[DISPATCH_TO_EMPLOYEE_TOOL_NAME] ?? 0;
  const totalToolCalls = Object.values(toolCallCounts).reduce((a, b) => a + b, 0);
  const retiredTagTotal = Object.values(retiredTagCounts).reduce((a, b) => a + b, 0);
  console.log(
    `[ceo-turn] dispatch=${dispatchCount} toolCalls=${totalToolCalls}` +
      ` tools=${JSON.stringify(toolCallCounts)}` +
      (retiredTagTotal > 0 ? ` retiredTags=${JSON.stringify(retiredTagCounts)}` : '') +
      (dispatchCount === 0 && totalToolCalls === 0
        ? '  ⚠️ NO_ACTION: 本轮既没有派工也没有工具调用 —— 若用户要的是「动手做」的事，这是退化信号（见 plan 053 C-7）'
        : ''),
  );

  return {
    reply: cleanReply,
    command,
    scheduledTasks: scheduledTasks.length > 0 ? scheduledTasks : undefined,
  };
}
/**
 * Format a clean task name from user input text.
 *
 * Strips scheduling prefixes/instructions and returns a concise
 * task name suitable for display in the task center.
 *
 * Examples:
 *   "在10:03查询上海的天气"       → "查询上海天气"
 *   "每天早上5点检索科技信息"     → "检索科技信息"
 *   "每30分钟检查服务器状态"      → "检查服务器状态"
 *   "5分钟后提醒我开会"           → "提醒我开会"
 *   "立即发送周报"                → "发送周报"
 */
export function formatTaskName(text: string): string {
  let name = text
    // Remove polite prefixes
    .replace(/^(?:请|帮[我]?|帮我|帮忙|麻烦)\s*/g, '')
    // Remove scheduling time prefixes
    .replace(/(?:在|于)\s*\d{1,2}[.:]\d{2}(?:\s*分)?\s*/g, '')
    .replace(/(?:在|于)\s*\d{1,2}\s*点\s*\d{0,2}\s*分?\s*/g, '')
    // Remove relative time offsets
    .replace(/\s*\d+\s*(?:秒|分钟|分|小时|时|天)\s*(?:后|之前|之内|内)?\s*/g, '')
    // Remove scheduling keywords
    .replace(/每\s*\d+\s*(?:秒|分钟|分|小时|时|天|周|月)/g, '')
    .replace(/(?:定时|周期|重复|每天|每周|每月|每隔|每\s*隔|自动|循环|立即|马上|立刻)/g, '')
    // Clean up whitespace/punctuation
    .replace(/[，。！？、；：""''（）【】《》\s]+/g, ' ')
    .trim();

  if (!name || name.length < 4) {
    // Fallback: remove noise characters
    name = text
      .replace(/[请帮我在于定时周期重复每天每周每月每隔自动循环立即马上立刻]/g, '')
      .replace(/[\d.:]+/g, '')
      .trim();
  }

  return name.slice(0, 30) || '定时任务';
}

/**
 * Extract the core task content from user input, removing scheduling wrappers.
 *
 * Unlike formatTaskName (which returns very short titles), this preserves
 * enough context for the executing employee to understand the task.
 *
 * Examples:
 *   "在10:03查询上海的天气"     → "查询上海的天气"
 *   "每30分钟检查服务器状态"    → "检查服务器状态"
 *   "请帮我每5分钟查询一次天气" → "每5分钟查询一次天气"
 */
export function extractTaskContent(text: string): string {
  // Phase 1: strip LLM meta-talk and tool-call traces as a single
  // string. The cross-line patterns (politeness prefix → "我来创建..."
  // → "。" → newline → tool-call trace) only fire on the original
  // text; once we split, the terminating "。" + newline is no longer
  // attached to the meta-talk line.
  const politeness = /^(好的|没问题|可以|明白|收到|了解)[，,。.!！]?\s*/;
  const llmLead = /^(我(?:来|要|先|会|将|需要|准备))\s*(?:创建|准备|获取|需要|先|马上|立刻|尝试)[\s\S]*?[。\n]/;
  const toolTrace = /^['"`][\w@./-]+['"`]\s*[-—:：][\s\S]*?[。\n]/;
  const politeVerb = /^(请|帮[我]?|帮我|帮忙|麻烦)\s*/;
  const timeColon = /(?:在|于)\s*\d{1,2}[.:]\d{2}(?:\s*分)?/g;
  const timeText = /(?:在|于)\s*\d{1,2}\s*点\s*\d{0,2}\s*分?/g;
  const relTime = /\s*\d+\s*(?:秒|分钟|分|小时|时|天)\s*(?:后|之前|之内|内)?/g;

  // Apply global (non-anchored) meta-talk stripping first so a meta
  // block on any line gets removed. Then strip time prefixes globally.
  let cleaned = text
    .replace(/^(好的|没问题|可以|明白|收到|了解)[，,。.!！]?\s*/g, '')
    .replace(/(^|\n)(我(?:来|要|先|会|将|需要|准备))\s*(?:创建|准备|获取|需要|先|马上|立刻|尝试)[\s\S]*?(?=[。\n]|$)/g, '$1')
    .replace(/(^|\n)['"`][\w@./-]+['"`]\s*[-—:：][\s\S]*?(?=[。\n]|$)/g, '$1')
    .replace(/(^|\n)(请|帮[我]?|帮我|帮忙|麻烦)\s*/g, '$1');

  // Now line-wise: split, strip residual time prefixes, drop meta-talk.
  const segments = cleaned
    .split(/[\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((line) =>
      line
        .replace(timeColon, '')
        .replace(timeText, '')
        .replace(relTime, '')
        .replace(/['"`]/g, '')
        .replace(/^[-—:：·\s]+/, '')
        .trim()
    )
    .filter((s) => s.length >= 2 && !looksLikeLlmMetaTalk(s));

  const content = segments.join(' ').slice(0, 200);
  if (content) return content;

  // If the input is pure meta-talk (e.g. "好的，我来创建..."), there
  // is no user intent to extract. Return an empty string so the
  // caller can detect the failure and reject the scheduled task
  // instead of saving the LLM blurb as task content.
  if (looksLikeLlmMetaTalk(text.trim()) || /^[\s\n。,，.!?！""'']*$/.test(text)) {
    return '';
  }

  // Otherwise fall back to a sanitized single-line summary of the
  // original text. This handles inputs that are valid but do not
  // match any of the per-line patterns above.
  return text.replace(/[\n。]+/g, ' ').replace(/['"`]/g, '').trim().slice(0, 200) || '';
}

/**
 * Heuristic: detect lines that look like LLM meta-talk rather than
 * user intent. Used by both the per-line cleaner above and the
 * reply-based fallback. Centralized here so both call sites stay
 * in sync.
 */
function looksLikeLlmMetaTalk(text: string): boolean {
  if (!text) return true;
  const metaPatterns = [
    /^(好的|没问题|可以|明白|收到|了解)\s*$/,
    /^(好的|没问题|可以|明白|收到|了解)[，,。.!！]?/,
    /^(我来|我先|现在我)\s*(创建|准备|获取|需要)/,
    /^['"`][\w@./-]+['"`]\s*[-—:：]/, // quoted identifier like 'get-...' - ...
    /获取当前时间/,
    /<<\w+>>/, // tag syntax
    /<\/?(use_mcp_tool|tool_code|tool_use|tool_result|tool_call|invoke|tool)\b/i, // MCP/Qwen/Anthropic XML
  ];
  return metaPatterns.some((p) => p.test(text));
}

// ────────────────────────────────────────────────────────────────────────────
// Memory intent detection — P0 #3 follow-up (FALLBACK layer)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Structured intent for a system-memory write, returned by
 * `classifyMemoryIntentWithLLM`. The downstream call site writes this
 * directly to v2 memoryManager and SKIPS the CEO LLM entirely.
 *
 * ## Layering (after the v2.16-18 audit, 2026-06-14)
 *
 * This classifier is now the **FALLBACK**, not the primary path.
 *
 * **Primary path** — declared in the CEO system prompt
 * (`buildCeoSystemPrompt` in this file) and the add-memory SKILL.md
 * (`apps/desktop/src/skills/system/add-memory/SKILL.md`): when the user
 * asks "记住 / 记录 / 记下 / remember / note that / save to memory / jot
 * down / 哦对了存一下", the CEO LLM is told to call the `add-memory`
 * Skill itself. This is the canonical "use LLM capability + Skill"
 * pattern.
 *
 * **Fallback** — this function. It exists for the cases where the
 * primary path fails:
 *   - The LLM forgets / ignores the add-memory instruction
 *   - The Skill tool call errors at runtime
 *   - The flow is not the LLM-fallback path (e.g. voice)
 *
 * When triggered, it makes a tiny dedicated LLM call (temperature 0,
 * maxTokens 160, 3.5s timeout) asking "is this a memory write? if so,
 * extract the body". On success it writes to v2 memoryManager and the
 * main flow is bypassed, so the user's system memory never lands in
 * the wrong place (e.g. an employee workspace or OpenClaw's
 * ~/.daoclaw/.../MEMORY.md).
 *
 * See docs/plans/v2/2.16-self-evolution/2026-06-14-002-fix-system-memory-routing.md
 * for the full write-up.
 */
export interface MemoryWriteIntent {
  /** The body to store — what the user wants remembered. */
  content: string;
  /**
   * Best-guess memory type based on linguistic cues. Subset of the v2
   * `MemoryType` union: 'fact' (default), 'preference' (偏好/喜欢), or
   * 'rule' (规则/必须). The downstream call site maps to the v2 enum
   * which doesn't include a 'note' member.
   */
  type: 'fact' | 'preference' | 'rule';
  /** Optional subject (e.g. "Alex") for subject+predicate dedup. */
  subject?: string;
  /** Optional predicate for subject+predicate dedup. */
  predicate?: string;
  /** Free-form tags derived from the surface text. */
  tags: string[];
  /** Always 'global' — system memory is not bound to an agent scope. */
  scope: 'global';
  /** System memory is always long-term unless the user says otherwise. */
  priority: 'long_term';
  /** Pre-LLM user-driven writes are always sourced as user_manual. */
  source: 'user_manual';
}

const MEMORY_CLASSIFY_TIMEOUT_MS = 3500;
const MIN_CONTENT_LEN = 2;

/**
 * The system prompt we send to the LLM when asking it to classify a
 * user message as a memory write. Strictly directive — the model
 * responds with exactly one of two tags and nothing else.
 *
 * Two output shapes:
 *   - `<<memory>>{...JSON...}<</memory>>` → user is asking to store
 *   - `<<not_memory>>`                     → not a memory write
 *
 * Keeping the contract narrow lets us parse the result deterministically
 * (regex against `<<memory>>…<</memory>>` is the only parse step) and
 * keeps the call cheap (maxTokens=120 is plenty for one JSON object).
 */
const MEMORY_INTENT_SYSTEM_PROMPT = `You are a memory-intent classifier for the ClawDao system.

Your only job: decide whether the user's message is a request to store information into the SYSTEM LONG-TERM MEMORY (i.e. a fact / preference / rule the user wants remembered), versus a normal conversational / task / question message.

Examples of MEMORY WRITES (output \`<<memory>>\`):
- "记住 Alex 的生日是 6月14日"
- "记录：客户的偏好是使用 Email 沟通"
- "记下：明天周五发布 v2"
- "备忘：服务器在新加坡"
- "记一笔：所有 PR 必须先通过 typecheck"
- "remember that the API base URL is http://127.0.0.1:5291"
- "note: server runs in Singapore"
- "save this to long-term memory: the deploy script lives in scripts/"
- "keep in mind that the API uses v2"
- "jot this down: 客户喜欢用 Bun"
- "哦对了，存一下：Alex 是 CEO"

Examples of NOT a memory write (output \`<<not_memory>>\`):
- "记得明天带伞" / "记得给猫喂水" (imperative reminder, not a stored fact)
- "帮我查一下明天上海天气" (question)
- "把海报背景改成蓝色" (task, should go to task queue)
- "切换到大壮" (employee switch)
- "写一首诗" (creative task)
- "你好" / "今天天气怎么样" (chitchat / question)

OUTPUT FORMAT — respond with EXACTLY ONE of the following and nothing else (no prose, no explanation, no leading or trailing whitespace beyond the tag):

If the message is a memory write:
\`\`\`
<<memory>>{"content": "<extracted body in the user's original language>", "type": "<fact|preference|rule>", "subject": "<optional subject>", "predicate": "<optional predicate>"}<</memory>>
\`\`\`

If the message is NOT a memory write:
\`\`\`
<<not_memory>>
\`\`\`

Rules for the JSON inside \`<<memory>>\`:
- "content": the exact fact the user wants remembered, stripped of the trigger phrase ("记住", "记录", "记下", "记一笔", "备忘", "remember", "note", "save this to long-term memory:", "jot this down:", etc.) and any surrounding politeness / punctuation. Keep the user's original language.
- "type": "preference" if the content expresses a preference / liking / habit (偏好/喜欢/习惯/want/dislike/prefer/like), "rule" if it expresses a rule / must / never / always (规则/必须/不能/不要/务必/must/never/always), otherwise "fact".
- "subject": if the content is of the form "<X> 的 <Y>" or "<X> is/was/has ..." then put <X> here. Else omit.
- "predicate": if you set "subject" and the content is "<X> 的 <Y>" with Y being a short noun, put Y here. Else omit.
- Output RAW JSON inside the tag — do NOT wrap in code fences inside the tag, do NOT add a trailing newline or other tags.

If the trigger phrase has no body (e.g. "记住" alone, or "remember"), still output \`<<not_memory>>\`.`;

interface MemoryIntentDecision {
  isMemory: boolean;
  content?: string;
  type?: 'fact' | 'preference' | 'rule';
  subject?: string;
  predicate?: string;
}

/**
 * Use the CEO LLM itself to classify a user message as a system-memory
 * write vs. a regular request. Returns a `MemoryWriteIntent` ready to
 * hand to `memoryManager.add`, or `null` if the message is not a
 * memory write (or the classifier is unavailable / times out).
 *
 * Why an LLM and not regex:
 *   - The CEO LLM already handles the heavy lifting in this app; we
 *     reuse it (no new model, no new provider, no new infrastructure).
 *   - Memory intent is genuinely a classification problem — the line
 *     between "记住 X" (memory) and "记得 X" (reminder) is semantic,
 *     not lexical, and varies across languages and phrasings.
 *   - Adding a new regex every time the user reports a missed case is
 *     exactly the anti-pattern we're moving away from: hardcoded
 *     knowledge that the model already has.
 *
 * Failure modes (all non-fatal — caller falls through to the main
 * CEO LLM flow when this returns null):
 *   - No LLM configured (no entries, no provider)
 *   - LLM call throws or times out (> 3.5s)
 *   - LLM returns malformed output (no recognisable tag)
 *   - LLM says \`<<not_memory>>\`
 *   - LLM returns \`<<memory>>\` but the content is too short (< 2 chars)
 */
export async function classifyMemoryIntentWithLLM(
  text: string,
  resolved: { provider: ProviderConfig; model: string } | null
): Promise<MemoryWriteIntent | null> {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (!resolved) {
    console.debug('[memory-intent] No LLM resolved; skipping classification');
    return null;
  }

  // plan 065 Δ118 — 这个计时器以前**只让主流程不再等**，那次 LLM 请求还在飞：
  // sidecar 继续生成、厂商继续计费，而结果永远没人 await（还可能 unhandled rejection）。
  // 「收尾动作」≠「真中止」—— 与 Δ114/Δ115/Δ117 同一族，只是这次藏在 `Promise.race` 里。
  // ⇒ 同一个计时器现在做两件事：resolve(null) **并** `controller.abort()`。
  const controller = new AbortController();

  const classify = async (signal: AbortSignal): Promise<MemoryWriteIntent | null> => {
    try {
      const result = await chat({
        provider: resolved.provider,
        model: resolved.model,
        messages: [
          { role: 'system', content: MEMORY_INTENT_SYSTEM_PROMPT },
          { role: 'user', content: trimmed },
        ],
        // v1.0.25 fix-llm-chat-params — business intent (deterministic
        // classification) lives in the per-call chatParams map, not the
        // legacy top-level `temperature` field. resolveChatParams() merges
        // this over model defaults; if the resolved model hard-restricts
        // (e.g. Kimi k3-256k → must be 1), the adaptive retry layer
        // catches the 4xx and adjusts.
        chatParams: { temperature: 0, max_tokens: 160 },
        // Δ118：预算就是调用方本来就假定的那 3.5s，不是新造的数。
        // 上游那个 fetch 由它兜底（sidecar/厂商侧全链路**没有**第二道超时，
        // 见 Δ118.5）。同时把「用户/预算取消」与「超时」区分开交给 retry.ts。
        timeoutMs: MEMORY_CLASSIFY_TIMEOUT_MS,
        signal,
      } as any);
      return parseMemoryDecision(result.text);
    } catch (err) {
      // ⚠️ 这里**必须自己消化**：race 已经返回 null 之后，本 promise 才 reject
      // 的话就是一次无人接管的 unhandled rejection。
      // 净行为与改前一致（外层 catch 本来也是 warn + 返回 null）。
      if (controller.signal.aborted) return null;
      console.warn('[memory-intent] LLM classifier threw, falling through:', err);
      return null;
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, MEMORY_CLASSIFY_TIMEOUT_MS);
    });
    return await Promise.race<MemoryWriteIntent | null>([classify(controller.signal), deadline]);
  } catch (err) {
    console.warn('[memory-intent] LLM classifier threw, falling through:', err);
    return null;
  } finally {
    // classify 先返回的话 race 早就赢了，但这个定时器还挂着 ——
    // 不清它就会在 3.5s 后**把已经没用的 controller abort 掉**（无害但吵），
    // 更要紧的是它会拖住 Node/Bun 的事件循环不退出（测试里尤其明显）。
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Parse the LLM's response into a structured decision. Strict shape:
 * expects exactly one of \`<<memory>>{...}<</memory>>\` or
 * \`<<not_memory>>\`, with the JSON body having the fields described in
 * the system prompt. Anything else is treated as "not a memory write"
 * (the safe default — we'd rather fall through to the main flow than
 * write garbage).
 *
 * @internal exported for testing only
 */
export function parseMemoryDecision(rawText: string): MemoryWriteIntent | null {
  if (!rawText) return null;

  const memoryTagMatch = rawText.match(/<<memory>>([\s\S]*?)<<\/memory>>/);
  if (!memoryTagMatch) {
    // Not a memory write, OR model emitted a malformed response.
    // Either way: fall through to main flow.
    return null;
  }

  let decision: MemoryIntentDecision;
  try {
    decision = JSON.parse(memoryTagMatch[1].trim());
  } catch (err) {
    console.warn('[memory-intent] LLM emitted <<memory>> but JSON is invalid:', err, memoryTagMatch[1].slice(0, 200));
    return null;
  }

  if (!decision || decision.isMemory === false || typeof decision.content !== 'string') {
    return null;
  }

  let content = decision.content.trim();
  // Strip surrounding quotes, leading colons, and trailing punctuation
  // that the model may have faithfully preserved from the user's text.
  content = content
    .replace(/^['"`「『《]|['"`」』》]$/g, '')
    .replace(/^[:：是为]+\s*/, '')
    .replace(/[，,。.！!？?]+$/, '')
    .trim();
  if (content.length < MIN_CONTENT_LEN) return null;

  // Normalize type. The LLM is told to pick from {fact, preference, rule};
  // anything else falls back to 'fact' (the safe default).
  const type: MemoryWriteIntent['type'] =
    decision.type === 'preference' || decision.type === 'rule'
      ? decision.type
      : 'fact';

  const subject = typeof decision.subject === 'string' && decision.subject.trim()
    ? decision.subject.trim().slice(0, 64)
    : undefined;
  const predicate = typeof decision.predicate === 'string' && decision.predicate.trim()
    ? decision.predicate.trim().slice(0, 32)
    : undefined;

  // Tags — both 'user-requested' (for audit) and 'llm-classified'
  // (so we can later A/B regex vs LLM classification outcomes).
  const tags = ['user-requested', 'llm-classified'];
  if (type === 'preference') tags.push('preference');
  if (type === 'rule') tags.push('rule');

  return {
    content,
    type,
    subject,
    predicate,
    tags,
    scope: 'global',
    priority: 'long_term',
    source: 'user_manual',
  };
}

/**
 * Get the CEO employee from a list of employees.
 * Priority: director role > title === 'CEO' > name === 'Alex' > first employee.
 */
export function getCeoEmployee(
  employees: Employee[]
): Employee | undefined {
  if (employees.length === 0) return undefined;
  const director = employees.find((e) => e.role === 'director');
  if (director) return director;
  const ceoByTitle = employees.find((e) => e.title?.toLowerCase() === 'ceo');
  if (ceoByTitle) return ceoByTitle;
  const alex = employees.find((e) => e.name.toLowerCase() === 'alex');
  if (alex) return alex;
  return employees[0];
}

// ────────────────────────────────────────────────────────────────────────────
// Memory-fallback shared helper (v2.16 — wired into every session entry point)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Per-channel log prefix for the memory-fallback helper. Different call
 * sites (CEO chat, voice, IM, overlay, livestream) can set this so we
 * can tell in the console which one fired the safety-net write.
 */
export type MemoryFallbackChannel =
  | 'ceo-chat'
  | 'voice-stt'
  | 'voice-text'
  | 'livestream'
  | 'overlay'
  | 'im'
  | 'session-panel-bus'
  | 'opencode-bus'
  | 'unknown';

export interface MemoryFallbackResult {
  handled: boolean;
  /** Present iff handled=true. */
  id?: string;
  type?: MemoryWriteIntent['type'];
  content?: string;
}

/**
 * Run the memory-write fallback for a piece of user-typed text. This is
 * the **shared** safety net used by every session entry point that
 * ultimately leads the user's text through an LLM that may or may not
 * call `add-memory` on its own.
 *
 * Why a single shared helper: the original wiring was just
 * `useCeoChat.ts`. The audit at
 * docs/plans/v2/2.16-self-evolution/2026-06-14-003-memory-routing-audit.md
 * found the same memory-routing bug (LLM emits `<<tasks>>` to a
 * non-Pi employee whose embedded agent writes to its own workspace
 * file) in FIVE other call sites:
 *   - `useStageVoiceChat.ts:430` (STT transcript → CEO)
 *   - `useStageVoiceChat.ts:613` (voice text-input → CEO)
 *   - `useStageVoiceChat.ts:808` (livestream chat → CEO)
 *   - `App.tsx:485` (overlay window voice → CEO)
 *   - `services/agentRouter.ts:935` (IM CEO chat)
 *
 * All of them route to the CEO LLM but never pre-classify for memory
 * intent — so a voice / IM / livestream "记住 X" request falls through
 * to the same wrong path.
 *
 * Behaviour:
 *   - Resolves the CEO's current LLM config (no-op if unconfigured)
 *   - Calls the tiny dedicated LLM classifier (temperature 0, 3.5s timeout)
 *   - On hit, writes directly to v2 memoryManager — bypassing the main
 *     flow entirely. The return value tells the caller to short-circuit
 *     (i.e. skip `classifyIntent` / voice LLM / IM reply).
 *   - On miss / timeout / error, returns `{handled: false}`. Caller
 *     proceeds with the normal flow.
 *
 * The optional `onWritten` callback lets the caller's UI surface a
 * confirmation message (CEO chat uses `addCeoMessage`; voice / IM use
 * different channels).
 */
export async function runMemoryFallback(args: {
  text: string;
  employees: Employee[];
  modelState: ModelState;
  channel: MemoryFallbackChannel;
  onWritten?: (intent: MemoryWriteIntent, id: string) => void;
}): Promise<MemoryFallbackResult> {
  const { text, employees, modelState, channel, onWritten } = args;
  if (!text || !text.trim()) return { handled: false };

  const ceo = getCeoEmployee(employees) ?? null;
  const resolved = resolveModelConfig('llm', { ceo, employees, modelState });
  const intent = await classifyMemoryIntentWithLLM(
    text,
    resolved
      ? { provider: toProviderConfig(resolved.entry), model: resolved.model }
      : null,
  );
  if (!intent) return { handled: false };

  try {
    const written = await memoryManager.add({
      type: intent.type,
      content: intent.content,
      scope: intent.scope,
      priority: intent.priority,
      source: intent.source,
      subject: intent.subject,
      predicate: intent.predicate,
      tags: intent.tags,
    });
    console.log(
      `[useMemoryFallback:${channel}] caught a write the main flow missed:`,
      written.id,
    );
    onWritten?.(intent, written.id);
    return { handled: true, id: written.id, type: intent.type, content: intent.content };
  } catch (memErr) {
    // Non-fatal: caller proceeds with the normal flow.
    console.warn(
      `[useMemoryFallback:${channel}] memory write failed, caller will fall through:`,
      memErr,
    );
    return { handled: false };
  }
}
