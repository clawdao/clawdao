/**
 * toolCallBus.ts — 统一 ToolCall 事件总线。
 *
 * plan 25 中期方案：确保所有 agent 路径通过同一通道发送 tool call 事件。
 * ADR-034 Stage 3a (2026-09-02)：原实现走 module bus round-trip
 * (`agentRouter.sendEvent(EVENT_TOOL_CALL, …)` → Rust → bus WS → echo
 * → `dao:bus:event` → `dispatchBusEvent` → `ceoChat.pushToolCall`)。
 * Audit 显示 Rust 侧从未实现 `app.emit("dao:bus:event", …)` 桥接，
 * 所以 round-trip 永远到不了 ceoChat。本函数改为直 Redux dispatch，
 * 不再依赖 bus。入口保留 (Plan 25)，调用方 (base.ts / pi.ts /
 * SessionPanel) 无需改动。
 *
 * 使用方式：
 * ```ts
 * import { emitToolCallEvent } from '../agentRouter/toolCallBus';
 * emitToolCallEvent({
 *   sessionId: 'xxx',
 *   timestamp: new Date().toISOString(),
 *   sourceModule: 'opencode-default',
 *   agentType: 'opencode',
 *   toolCall: { name: 'bash', parameters: 'ls -la', result: '...', success: true },
 * });
 * ```
 */
import { store } from '../../store';
import { pushToolCall, pushToolResult } from '../../store/slices/ceoChat.slice';
import type { ToolCallEventPayload } from './agentRouterService';

/**
 * 发送 tool call 事件。
 *
 * 通道 (post ADR-034 Stage 3a)：直 Redux dispatch → ceoChat.pushToolCall /
 * ceoChat.pushToolResult → ChatBubble stepsFromToolCalls → <ExecBlocksPanel>。
 *
 * @param data - ToolCallEventPayload
 */
export function emitToolCallEvent(data: ToolCallEventPayload): void {
  const { sessionId, toolCall } = data;
  if (!sessionId || !toolCall?.name) {
    console.warn('[toolCallBus] missing sessionId or toolCall.name:', data);
    return;
  }
  if (typeof toolCall.result === 'string' || typeof toolCall.success === 'boolean') {
    // tool_result path — name + result
    store.dispatch(pushToolResult({
      id: sessionId,
      name: toolCall.name,
      content: toolCall.result ?? '',
      isError: toolCall.success === false,
    }));
  } else {
    // tool_call path — name + args
    store.dispatch(pushToolCall({
      id: sessionId,
      name: toolCall.name,
      argsPreview: toolCall.parameters,
    }));
  }
}

/**
 * 从 agent 的文本输出中解析工具调用并生成 ExecStep 数组。
 *
 * 用于非 Pi 场景（OpenClaw / OpenCode / MCP 等），这些 agent 的
 * 工具调用发生在内部进程，adapter 只能拿到最终文本输出。
 *
 * 解析规则：
 *   - `Running <command>... ✓` 或 `$ <command>` → bash 类
 *   - `Creating <filepath>` 或 `Writing <filepath>` → write 类
 *   - `Reading <filepath>` 或 `Loading <filepath>` → read 类
 *   - `Searching for <query>` → search 类
 *   - 其他可识别的 shell 命令 → bash 类
 *
 * @param text - Agent 的文本输出
 * @returns ExecStep-like 对象数组
 */
export function parseTextToExecSteps(text: string): Array<{
  name: string;
  kind: 'bash' | 'write' | 'read' | 'search' | 'unknown';
  command: string;
  status: 'running' | 'completed' | 'failed';
  output?: string;
}> {
  const steps: Array<{
    name: string;
    kind: 'bash' | 'write' | 'read' | 'search' | 'unknown';
    command: string;
    status: 'running' | 'completed' | 'failed';
    output?: string;
  }> = [];

  if (!text || typeof text !== 'string') return steps;

  const lines = text.split('\n');

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // ── 失败的步骤 ──
    const failMatch = trimmed.match(/^❌\s*(.+)/);
    if (failMatch) {
      steps.push({
        name: failMatch[1],
        kind: 'unknown',
        command: failMatch[1].slice(0, 60),
        status: 'failed',
        output: trimmed,
      });
      continue;
    }

    // ── 成功的步骤 ──
    const doneMatch = trimmed.match(/^[✅✓✔]\s*(.+)/);
    if (doneMatch) {
      const cmd = doneMatch[1];
      steps.push({
        name: cmd,
        kind: deriveKind(cmd),
        command: cmd.slice(0, 60),
        status: 'completed',
        output: trimmed,
      });
      continue;
    }

    // ── 运行中的步骤 ──
    const runningMatch = trimmed.match(/^(?:Running|Executing|Creating|Building|Installing|Cloning|Fetching|Downloading)\s+(.+?)(?:\.\.\.|\s*…)?\s*/i);
    if (runningMatch) {
      const cmd = runningMatch[1];
      steps.push({
        name: cmd,
        kind: deriveKind(cmd),
        command: cmd.slice(0, 60),
        status: 'completed',
        output: trimmed,
      });
      continue;
    }

    // ── Shell 命令 ──
    if (trimmed.startsWith('$ ') || trimmed.startsWith('> ')) {
      const cmd = trimmed.slice(2).trim();
      if (cmd) {
        steps.push({
          name: cmd,
          kind: 'bash',
          command: cmd.slice(0, 60),
          status: 'completed',
          output: trimmed,
        });
      }
      continue;
    }

    // ── Creating / Writing 等 → write ──
    const createMatch = trimmed.match(/^(Creating|Writing|Writing to|Editing|Modifying|Updating)\s+(.+?)(?:\.\.\.|\s*…)?\s*/i);
    if (createMatch) {
      steps.push({
        name: createMatch[2],
        kind: 'write',
        command: createMatch[2].slice(0, 60),
        status: 'completed',
        output: trimmed,
      });
      continue;
    }
  }

  return steps;
}

function deriveKind(cmd: string): 'bash' | 'write' | 'read' | 'search' | 'unknown' {
  const lower = cmd.toLowerCase();
  if (/^\s*(git|npm|yarn|pip|bun|cargo|make|cmake|docker|kubectl|curl|wget|ls|cd|mkdir|rm|cp|mv|cat|echo|chmod|chown)\s/.test(lower)) return 'bash';
  if (/^\s*(?:create|write|edit|modify|update|patch)\s/.test(lower)) return 'write';
  if (/^\s*(?:read|load|open|view|cat|show|display)\s/.test(lower)) return 'read';
  if (/^\s*(?:search|find|grep|lookup|query|retrieve)\s/.test(lower)) return 'search';
  if (/\.(ts|tsx|js|jsx|py|rs|go|rb|java|kt|swift|c|cpp|h|hpp|css|scss|less|html|json|yaml|yml|toml|md|sql|sh|bash|zsh)$/.test(cmd)) return 'write';
  return 'unknown';
}

/**
 * 从 agent 回复文本中提取 ```exec { "steps": [...] } ``` JSON 块并解析为 ExecStep 数组。
 *
 * 这是 Step 4（短期方案）的核心函数：agent 的 system prompt 被指示在多步骤任务
 * 的最后输出一个结构化 exec 块，渲染端通过此函数提取并显示。
 *
 * @param text - Agent 的完整回复文本
 * @returns ExecStep-like 对象数组，如果未找到 exec 块则返回空数组
 */
export function parseExecBlock(
  text: string
): Array<{
  name: string;
  kind: 'bash' | 'write' | 'read' | 'search' | 'unknown';
  command: string;
  status: 'running' | 'completed' | 'failed';
  output?: string;
  durationMs?: number;
}> {
  const steps: Array<{
    name: string;
    kind: 'bash' | 'write' | 'read' | 'search' | 'unknown';
    command: string;
    status: 'running' | 'completed' | 'failed';
    output?: string;
    durationMs?: number;
  }> = [];

  if (!text || typeof text !== 'string') return steps;

  // 匹配 ```exec\n...\n``` 或 ```json\n...\n``` 块
  const blockMatch = text.match(/```(?:exec|json)\s*\n?([\s\S]*?)\n?```/);
  if (!blockMatch) return steps;

  try {
    const jsonStr = blockMatch[1].trim();
    const parsed = JSON.parse(jsonStr);
    const rawSteps = parsed.steps;
    if (!Array.isArray(rawSteps)) return steps;

    for (const raw of rawSteps) {
      const kind = raw.kind || deriveKind(raw.command || '');
      const status =
        raw.status === 'failed'
          ? 'failed'
          : raw.status === 'running'
            ? 'running'
            : 'completed';
      const command = raw.command || raw.name || '';
      steps.push({
        name: command,
        kind,
        command: command.slice(0, 120),
        status,
        output: raw.output || raw.result || '',
        durationMs: raw.duration ? parseFloat(raw.duration) : undefined,
      });
    }
  } catch (e) {
    console.warn('[toolCallBus] parseExecBlock JSON parse failed:', e);
    return [];
  }

  return steps;
}

/**
 * ExecBlock visualization system prompt instruction.
 *
 * Plan 044 (W2) semantics — `update_plan` is the MAIN progress contract
 * for multi-step tasks; the ```exec { "steps": [...] } ``` block is only
 * a display supplement for renderers that fall back to LLM text (no live
 * tool-call channel). Injected into the fallback chat system prompt; the
 * renderer extracts this block via parseExecBlock() and displays it as
 * collapsible execution steps.
 *
 * ⚠️ 双副本同步约束：本文案必须与
 * `agent-server/src/pi-runtime.ts` 内同名 const 保持一字不差。
 *
 * 当主路径（Pi gateway + tool-call bus）不可用时，这是 ExecBlock 的唯一数据来源。
 * 渲染端先尝试 parseExecBlock（精准），再 fallback 到 parseTextToExecSteps（文本匹配）。
 */
export const EXEC_BLOCK_INSTRUCTION =
  '## 多步骤任务契约（主契约：update_plan）\n' +
  '\n' +
  '任务预计包含 3 个或以上工具调用时，先调用一次 `update_plan` 建立任务清单；' +
  '每完成一步立即再次调用 `update_plan` 把该步标记为 completed 并推进下一步。' +
  '桌面端以 update_plan 快照为准显示「计划进度 N/M + 当前步」。\n' +
  '\n' +
  '## 执行摘要块（仅展示补充）\n' +
  '\n' +
  '下面的 JSON 执行摘要块只用于渲染端展示可折叠的「执行步骤」时间线，是展示补充，不能替代 `update_plan`。' +
  '如果工具调用事件已实时到达桌面（tool-call bus / SSE），本块可以省略；需要输出时，' +
  '在你的最后一条回复前插入一段与真实工具调用一一对应的摘要：\n' +
  '\n' +
  '```exec\n' +
  '{"steps":[\n' +
  '  {"kind":"bash","command":"实际命令","status":"done","duration":"0.3s"},\n' +
  '  {"kind":"write","command":"文件路径","status":"done","duration":"0.1s"},\n' +
  '  {"kind":"read","command":"文件名","status":"done","duration":"0.2s"}\n' +
  ']}\n' +
  '```\n' +
  '\n' +
  '这个块不会被用户看到（渲染端会自动提取并显示为可折叠的执行步骤列表）。务必与真实工具调用一一对应。每个 step 必须包含 kind / command / status 字段，status 可选 done / running / failed。duration 为秒数。';
