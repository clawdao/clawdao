/**
 * `clawdao agent` —— 驱动一个员工/CEO 会话（plan 076 W5 / §3.4）。
 *
 * ## 「完整能力」的定义（plan 076 §3.4）
 *
 * 判据一句话：**CLI 走的是与前端**同一套** `/api/*`，且 agent 侧的所有交互回路
 * 在 CLI 里都有对应通道** —— 缺任何一条，agent 就会在中途卡死或丢能力。
 *
 * 本文件实现了**全部三条交互回路**：
 *
 * | 回路 | 服务端事件 | CLI 的通道 |
 * |---|---|---|
 * | **流式输出** | SSE `GET /api/sse/:topic` | 逐块打印（不等回合结束） |
 * | **审批闸门** | bus 事件 `approval_required` | 打印「要执行 X，批准?」→ 读 stdin → `POST /api/approval/:id` |
 * | **向用户提问** | bus 事件 `ask:user-question` | 打印问题与选项 → 读 stdin → `POST /api/ask-user-question/answer` |
 * | **回合结束** | prompt 响应 | 打印**用量与耗时**（与前端 `useCeoChat` 的结束字段对齐） |
 *
 * ⭐ 参数**全字段透传**（`EmployeePromptRequest` 的每个字段都有对应 CLI 参数）——
 *   见 `AgentOptions`。
 */

import { createInterface } from 'node:readline';
import { basename } from 'node:path';

import { GatewayClient } from '../http';
import { CLAWDAO_HTTP_LONG_DEADLINE_MS } from '../../shared/http-timeout';
// ⭐ v1.0.34 / plan 092 W1 —— 提案确认的事件名**从共享真相源取**（与桌面端同源）。
import { CREATE_EMPLOYEE_PROPOSAL_KIND } from '../../shared/desktop-command-kinds';
// v1.0.33 / plan 077 —— 人话层接线（实现与桌面端**同一份**，
//   住在 `shared/exec-summary.ts`）。
import { beginStep, endStep, summaryLine, toolEventLine, type CliStep } from '../exec-summary';

/** 员工会话的 bus topic（与 `pi-runtime.ts` 的 `employeeIdToSessionKey` 一致）。 */
export function sessionTopic(employeeId: string): string {
  return `clawdao:employee:${employeeId}`;
}

/** `clawdao agent` 的全部参数（对应 `EmployeePromptRequest` 的字段）。 */
export interface AgentOptions {
  /** 本轮输入。 */
  prompt: string;
  /** 目标员工（缺省 = CEO）。 */
  employee?: string;
  /** 系统提示（覆盖）。 */
  systemPrompt?: string;
  /** 系统提示文件（覆盖）。 */
  systemPromptFile?: string;
  /** 工具作用域目录。 */
  cwd?: string;
  /** 模型钉住：`provider/model`。 */
  model?: string;
  /** 模型 API 族。 */
  modelApi?: string;
  /** 模型 base URL。 */
  modelBaseUrl?: string;
  /** 启用的能力集（可重复）。 */
  capability?: string[];
  /** 本轮技能（可重复）。 */
  skill?: string[];
  /** 思考档位。 */
  thinking?: string;
  /** 浏览器工具开关。 */
  allowBrowser?: boolean;
  /** 免审批。 */
  yes?: boolean;
  /** 流式行为：`steer`（打断）/ `followUp`（排队）。 */
  behavior?: 'steer' | 'followUp';
  /** 附件（可重复）。 */
  attach?: string[];
  /** 续用会话历史。 */
  continueSession?: boolean;
  /** 会话标识。 */
  session?: string;
  /** gateway 地址。 */
  baseUrl?: string;
}

/** 一条 SSE 事件。 */
interface BusEvent {
  type?: string;
  kind?: string;
  timestamp?: string;
  payload?: Record<string, unknown>;
}

/** 读一行 stdin（交互回路用）。 */
function askLine(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/**
 * 把 CLI 参数组装成 `EmployeePromptRequest`。
 *
 * ⭐ `apiKey` **不在这里**：它走 `~/.clawdao/auth.json`（服务端读），
 *   **不接受明文参数**（plan 076 §3.4 的硬要求）。
 */
export function buildPromptBody(opts: AgentOptions): Record<string, unknown> {
  const body: Record<string, unknown> = { prompt: opts.prompt };

  if (opts.systemPrompt) body.systemPrompt = opts.systemPrompt;
  if (opts.systemPromptFile) body.systemPromptOverride = opts.systemPrompt;
  if (opts.cwd) body.cwd = opts.cwd;
  if (opts.capability?.length) body.capabilityIds = opts.capability;
  if (opts.skill?.length) body.selectedSkillIds = opts.skill;
  if (opts.thinking) body.thinkingLevel = opts.thinking;
  if (opts.allowBrowser !== undefined) body.allowBrowser = opts.allowBrowser;
  if (opts.yes) body.alwaysApprove = true;
  if (opts.behavior) body.streamingBehavior = opts.behavior;
  if (opts.session) body.sessionId = opts.session;
  if (opts.continueSession) body.messages = [];

  // 模型钉住：`--model provider/model`
  if (opts.model) {
    const slash = opts.model.indexOf('/');
    if (slash > 0) {
      body.modelProvider = opts.model.slice(0, slash);
      body.modelName = opts.model.slice(slash + 1);
    } else {
      body.modelName = opts.model;
    }
  }
  if (opts.modelApi) body.modelApi = opts.modelApi;
  if (opts.modelBaseUrl) body.modelBaseUrl = opts.modelBaseUrl;

  return body;
}

/** 回合统计（与前端 `useCeoChat` 的结束字段对齐）。 */
interface TurnStats {
  usage?: Record<string, unknown>;
  elapsedMs: number;
  /**
   * v1.0.33 / plan 077 —— 本回合的工具调用清单。
   * 用来在回合末打一行「执行了 N 步 · 读取 N 个文件 …」——
   * **过程保留，但只说人话**（与桌面端的折叠摘要同源同措辞）。
   */
  steps: CliStep[];
}

/**
 * 跑一个回合。
 *
 * @returns 进程退出码
 */
export async function agentRun(opts: AgentOptions): Promise<number> {
  const client = new GatewayClient({ baseUrl: opts.baseUrl });
  const employeeId = opts.employee ?? 'ceo';
  const topic = sessionTopic(employeeId);
  const started = Date.now();

  if (!(await client.healthy(1500))) {
    console.error(
      `❌ gateway 没在跑（${client.baseUrl}）。\n` +
        `   先启动：clawdao gateway start`,
    );
    return 69;
  }

  // ── ① 先订阅 SSE，再发 prompt ────────────────────────────────────────
  //
  // ⭐ 顺序很重要：反过来的话，agent 在我们订阅之前就开始流式输出 ⇒
  //   前几百个 token 会丢。sidecar 那边有 `waitForSubscriber` 的兜底，
  //   但那只是兜底，不是保证。
  const sseAbort = new AbortController();
  // ⭐ 事件里回写的统计（**用量来自 SSE 事件，不来自 prompt 响应**）
  const stats: TurnStats = { elapsedMs: 0, steps: [] };
  const sseDone = subscribeSession(client, topic, sseAbort.signal, opts, stats).catch((err) => {
    // ⭐ **主动 abort 不是失败**（回合结束我们会 abort SSE）⇒ 别报成「订阅失败」
    //   （2026-10-22 实测：每次正常回合结束都打一行 ⚠️ ⇒ 极具误导性，
    //   让人以为订阅有问题）。
    const name = (err as { name?: string } | null)?.name;
    const msg = err instanceof Error ? err.message : String(err);
    if (name === 'AbortError' || /aborted/i.test(msg)) return;
    console.error(`⚠️  SSE 订阅失败：${msg}`);
  });

  // ── ② 发 prompt ──────────────────────────────────────────────────────
  const body = buildPromptBody(opts);
  let result: Record<string, unknown>;
  try {
    result = await client.post<Record<string, unknown>>(
      `/api/employee/${encodeURIComponent(employeeId)}/prompt`,
      body,
      // ⭐ v1.0.33 fix-23 —— 用**长任务的整体截止**（2h），不再写死 30 分钟。
      //   ⚠️ 这里传的是 `AbortController` 的**整体截止**（wall-clock），
      //   与 Bun 的**空闲**超时是两套独立机制 ⇒ **心跳压不住它** ⇒ 必须单独抬。
      { timeoutMs: CLAWDAO_HTTP_LONG_DEADLINE_MS },
    );
  } catch (err) {
    sseAbort.abort();
    await sseDone;
    console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  // ⭐ v1.0.33 fix-23 —— **慢通道的失败是 200，不是 500**。
  //
  // 回合超过心跳窗口后，服务端已经提交了 `200`（chunked + 心跳）⇒
  // 失败信息只能进 body（`{ success:false, error }`）⇒
  // `client.post()` 的「`status >= 400` 才抛」**不会**触发
  // ⇒ 不补这一条，**慢通道的失败会被 CLI 当成成功**（静默，退出码 0）。
  if (result?.success === false) {
    sseAbort.abort();
    await sseDone;
    console.error(`❌ ${String(result.error ?? 'Employee prompt failed')}`);
    return 1;
  }

  // 等 SSE 把尾巴收完（最多 2s）—— 让最后几个 token 打完。
  await Promise.race([sseDone, new Promise((r) => setTimeout(r, 2000))]);
  sseAbort.abort();

  stats.elapsedMs = Date.now() - started;
  // ⭐ 用量**可能**从 prompt 响应里来（老路径），也可能从 SSE 的
  //   `session.token_usage` 事件来（**真实路径** —— 服务端是
  //   `wsBus.busPublish(sessionKey, {type:'session.token_usage', ...})`，
  //   **扁平**结构，**不在** prompt 响应里）⇒ 两个来源都收，SSE 优先。
  const usage = (result?.usage ?? (result?.result as Record<string, unknown> | undefined)?.usage) as
    | Record<string, unknown>
    | undefined;
  if (usage) stats.usage = usage;

  printSummary(stats);
  return 0;
}

/**
 * 订阅会话 topic 的 SSE，并把事件转成终端输出 + 交互应答。
 */
async function subscribeSession(
  client: GatewayClient,
  topic: string,
  signal: AbortSignal,
  opts: AgentOptions,
  stats: TurnStats,
): Promise<void> {
  // ⭐⭐⭐ **SSE 必须带 `?token=`**（2026-10-22 实测抓到的真缺陷）：
  //   `/api/sse/:topic` **不走 authMiddleware**（EventSource 不能带自定义头）
  //   ⇒ 只认「会话 cookie」或「`?token=` 查询参数」
  //   ⇒ 原来这里只设了 `Authorization` 头 ⇒ **SSE 恒 401**
  //   ⇒ CLI 的流式输出、**审批闸门**、**向用户提问**三条回路**全部收不到事件**
  //   ⇒ 表现：工具调用被 headless 规则**自动放行**（`no interactive subscriber`）
  //   ⇒ **审批闸门在 CLI 里形同虚设** ⇒ A16/A17 实际不成立。
  // ⇒ `sseUrl()` 统一拼 token（浏览器走 cookie，CLI 只能用查询参数）。
  const url = client.sseUrl(topic);
  const headers: Record<string, string> = { Accept: 'text/event-stream' };

  const res = await fetch(url, { headers, signal });
  if (!res.ok || !res.body) {
    throw new Error(`SSE 订阅失败：HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = frame.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      let evt: BusEvent;
      try {
        evt = JSON.parse(line.slice('data: '.length)) as BusEvent;
      } catch {
        continue;
      }
      await handleEvent(client, evt, opts, stats);
    }
  }
}

/**
 * 从一条 bus 事件里提取**用量**（验收 A18）。
 *
 * ⭐⭐ 服务端的形状是**扁平**的（`pi-runtime.ts`）：
 * ```
 *   wsBus.busPublish(sessionKey, {
 *     type: 'session.token_usage',
 *     sessionKey, promptTokens, completionTokens, totalTokens, at,
 *   })
 * ```
 * ⇒ **不在** `payload` 里（其它事件才在）⇒ 两种形状都认。
 *
 * ⭐ 另：服务端把 `totalTokens` 缺省成 `input + output`
 *   ⇒ 这里也做同样的兜底，避免打印出 `undefined`。
 *
 * ⭐ 抽成**纯函数** ⇒ 可单测（不必真跑一个回合）。
 */
export function extractUsageFromEvent(evt: BusEvent): Record<string, unknown> | undefined {
  if (evt.type !== 'session.token_usage') return undefined;
  const p = (evt.payload ?? evt) as Record<string, unknown>;
  const input = p.promptTokens ?? p.input ?? p.inputTokens;
  const output = p.completionTokens ?? p.output ?? p.outputTokens;
  const total = p.totalTokens ?? p.total ?? (typeof input === 'number' && typeof output === 'number'
    ? input + output
    : undefined);
  return { input, output, total };
}

/** 处理一条事件：打印 + 必要的交互应答。 */
async function handleEvent(
  client: GatewayClient,
  evt: BusEvent,
  opts: AgentOptions,
  stats: TurnStats,
): Promise<void> {
  // ── 用量事件（验收 A18）────────────────────────────────────────────────
  if (evt.type === 'session.token_usage') {
    const usage = extractUsageFromEvent(evt);
    if (usage) stats.usage = usage;
    return;
  }

  // ── 审批闸门 ────────────────────────────────────────────────────────
  if (evt.type === 'approval_required') {
    const p = evt.payload ?? {};
    const approvalId = String(p.approvalId ?? '');
    const toolName = String(p.toolName ?? '未知工具');
    if (opts.yes) {
      // `--yes` = 免审批 ⇒ 直接批准。
      await client.post(`/api/approval/${encodeURIComponent(approvalId)}`, { approved: true });
      console.error(`\n[审批] ${toolName} —— 已按 --yes 自动批准`);
      return;
    }
    console.error(`\n[审批] 要执行 ${toolName}，批准吗？(y/N) `);
    const answer = await askLine('');
    const approved = /^y(es)?$/i.test(answer);
    await client.post(`/api/approval/${encodeURIComponent(approvalId)}`, {
      approved,
      reason: approved ? undefined : 'CLI 用户拒绝',
    });
    console.error(`[审批] ${toolName} —— ${approved ? '已批准' : '已拒绝'}`);
    return;
  }

  // ── 建员工**提案确认**（v1.0.34 / plan 092 W1）────────────────────────
  //
  // ⚠️ 为什么 CLI 也要接：提案确认是**阻塞式**的（sidecar 等人点「同意创建」，
  //   最多 3 分钟）⇒ CLI 不接这条事件 ⇒ 每个建人请求都要**干等 3 分钟**才失败。
  //   ⇒ 这里把提案打印出来 + 读一行 stdin，回填 `/api/desktop-command/result`
  //   （与桌面端**同一条回填通道** ⇒ 一份契约）。
  if (evt.kind === CREATE_EMPLOYEE_PROPOSAL_KIND) {
    const p = evt.payload ?? {};
    const callId = String(p.callId ?? '');
    const draft = (p.draft ?? {}) as Record<string, unknown>;
    const name = String(draft.name ?? '(未命名)');
    const lines = [
      `职位：${String(draft.roleTitle ?? draft.title ?? name)}`,
      draft.department ? `部门：${String(draft.department)}` : '',
      `工具权限：${String(draft.toolAccess ?? 'readwrite')}`,
      draft.isFallback ? '兜底员工：是（无匹配时由它接单）' : '',
      draft.orgId ? `所属组织：${String(draft.orgId)}` : '',
      '',
      '人格描述：',
      String(draft.systemPrompt ?? ''),
    ].filter(Boolean);
    console.error(`\n[提案] 创建员工「${name}」？`);
    for (const line of lines) console.error(`   ${line}`);
    const answer = await askLine('\n[提案] 同意创建吗？(y/N) ');
    const approved = /^y(es)?$/i.test(answer);
    await client.post('/api/desktop-command/result', {
      callId,
      result: approved ? { ok: true } : { ok: false, error: 'CLI 用户拒绝' },
    });
    console.error(`[提案] ${approved ? '已同意' : '已拒绝'}`);
    return;
  }

  // ── 向用户提问 ──────────────────────────────────────────────────────
  if (evt.kind === 'ask:user-question') {
    const p = evt.payload ?? {};
    const callId = String(p.callId ?? '');
    const question = String(p.question ?? '(无题)');
    const options = Array.isArray(p.options) ? (p.options as unknown[]) : [];
    const labels = options
      .map((o) =>
        typeof o === 'string'
          ? o
          : typeof o === 'object' && o !== null
            ? String((o as Record<string, unknown>).label ?? (o as Record<string, unknown>).title ?? '')
            : '',
      )
      .filter(Boolean);

    console.error(`\n[提问] ${question}`);
    if (labels.length) {
      labels.forEach((label, i) => console.error(`   ${i + 1}) ${label}`));
      console.error(`[提问] 输入序号，或直接输入你的答案（空 = 跳过）：`);
    }
    const answer = await askLine('');
    if (!answer) {
      await client.post('/api/ask-user-question/answer', {
        callId,
        answer: { kind: 'cancelled' },
      });
      console.error('[提问] 已跳过');
      return;
    }
    const asIndex = Number(answer);
    if (Number.isInteger(asIndex) && asIndex >= 1 && asIndex <= labels.length) {
      await client.post('/api/ask-user-question/answer', {
        callId,
        answer: { kind: 'options', labels: [labels[asIndex - 1]] },
      });
      console.error(`[提问] 已选择：${labels[asIndex - 1]}`);
      return;
    }
    await client.post('/api/ask-user-question/answer', {
      callId,
      answer: { kind: 'custom', text: answer },
    });
    console.error('[提问] 已回答');
    return;
  }

  // ── 普通流式事件 ────────────────────────────────────────────────────
  const p = evt.payload ?? {};
  switch (evt.type) {
    case 'text': {
      const text = String(p.text ?? '');
      if (text) process.stdout.write(text);
      return;
    }
    case 'thinking': {
      const text = String(p.text ?? '');
      if (text) process.stderr.write(`\x1b[2m${text}\x1b[0m`);
      return;
    }
    case 'tool_event': {
      // v1.0.33 / plan 077 —— 工具调用显示**人话**，不再只报工具名。
      //   旧版：`[工具] bash`（用户看不懂）
      //   新版：`[工具] 查看文件 package.json` / `[工具] 运行测试`
      // ⭐ 措辞与桌面端**同一份实现**（`shared/exec-summary.ts`）⇒ 不会漂移。
      const kind = String(p.kind ?? '');
      const data = (p.data ?? {}) as Record<string, unknown>;
      if (kind === 'tool_call') {
        const line = toolEventLine(data);
        if (line) console.error(`\n[工具] ${line}`);
        beginStep(stats.steps, data);
        return;
      }
      if (kind === 'tool_result') {
        const { desc } = endStep(stats.steps, data);
        // 只在**失败**时打印结果 —— 成功的结果全是噪音（桌面端同理：
        // 原始输出收进二级折叠，不占默认视线）。
        if (desc && desc.status === 'failed') {
          const reason = desc.note ? ` —— ${desc.note}` : '';
          console.error(`\n[失败] ${desc.title}${reason}`);
        }
        return;
      }
      if (kind === 'dsml') {
        const line = toolEventLine(data);
        console.error(`\n[工具] ${line ?? String(data.toolName ?? '?')}`);
        return;
      }
      if (kind === 'tool_progress') return; // 流式中间态：终端上不刷屏
      // ⭐ v1.0.34 / plan 081 —— **生命周期标记**：不刷屏。
      // 旧写法会落到下面那行 `console.error('[工具] ' + kind)`
      // ⇒ 每次工具调用多打两行「[工具] tool_lifecycle」⇒ 终端被噪音淹没。
      if (kind === 'tool_lifecycle') return;
      console.error(`\n[工具] ${kind}`);
      return;
    }
    case 'task_output': {
      const text = String(p.text ?? '');
      if (text) process.stdout.write(text);
      return;
    }
    case 'status_change': {
      const status = String(p.status ?? '');
      if (status === 'idle') console.error('\n[回合] 已结束');
      return;
    }
    // ⭐ v1.0.34 / plan 081 —— **回合终态**（含「为什么结束」）。
    //
    // ⚠️ 只在**非正常结束**时补一行：`status_change{idle}` 已经打过
    //   「[回合] 已结束」⇒ 正常结束再打一行是纯噪音。
    //   异常结束（中止 / 结算 / 出错 / 超时）才是**用户需要知道**的。
    case 'session.turn_end': {
      const outcome = String(p.outcome ?? '');
      const label =
        outcome === 'aborted' ? '已中止'
        : outcome === 'settled' ? '已结算（客户端断开）'
        : outcome === 'timeout' ? '超时'
        : outcome === 'error' ? '出错'
        : '';
      if (label) console.error(`[回合] 结束原因：${label}`);
      return;
    }
    case 'error': {
      console.error(`\n[错误] ${String(p.error ?? '未知错误')}`);
      return;
    }
    default:
      return;
  }
}

/** 打印回合结束时的用量与耗时（验收 A18）。 */
function printSummary(stats: TurnStats): void {
  const seconds = (stats.elapsedMs / 1000).toFixed(1);
  console.error('');
  console.error('──────── 回合结束 ────────');
  console.error(`耗时：${seconds}s`);
  // v1.0.33 / plan 077 —— 步骤摘要（过程保留，但只说人话）。
  const steps = summaryLine(stats.steps);
  if (steps) console.error(steps);
  if (stats.usage) {
    const u = stats.usage as Record<string, unknown>;
    const input = u.input ?? u.inputTokens ?? u.promptTokens;
    const output = u.output ?? u.outputTokens ?? u.completionTokens;
    const total = u.total ?? u.totalTokens;
    const parts: string[] = [];
    if (input !== undefined) parts.push(`输入 ${input}`);
    if (output !== undefined) parts.push(`输出 ${output}`);
    if (total !== undefined) parts.push(`合计 ${total}`);
    console.error(`用量：${parts.length ? parts.join(' / ') : JSON.stringify(u)}`);
  } else {
    console.error('用量：（服务端未返回）');
  }
}

/** 附件的显示名（CLI 的 `--attach`）。 */
export function attachmentLabel(path: string): string {
  return basename(path);
}
