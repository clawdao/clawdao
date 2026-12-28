/**
 * src/tool-gating.ts — per-prompt tool allowlist (v1.0.27-pi follow-up)
 *
 * Maps the renderer's capability selection ("能力" dropdown) + the
 * "浏览器操控" toggle onto Pi's native `session.setActiveToolsByName()`
 * API. Pi already owns the tool registry (built-in read/write/edit/
 * bash/grep/find/ls + web_search extension + MCP bridge tools); this
 * module only computes WHICH of those names stay active for the next
 * turn — no tool implementation lives here (no from-scratch dev).
 *
 * Semantics:
 *   - capabilityIds undefined/empty → keep ALL registered tools
 *     (current behavior; selection is off).
 *   - capabilityIds non-empty AND at least one selected id maps to a
 *     tool that actually exists in the registry → allowlist mode:
 *       * Pi built-ins stay always (they are the session's core file
 *         ops, not "capabilities").
 *       * web_search  ⇔ 'web-search' skill selected
 *       * mcp__<serverId>__* ⇔ that MCP server id selected
 *       * browser MCP tools (playwright / chrome-devtools) ⇔ a
 *         browser-* skill selected AND the browser MCP server enabled
 *         (its tools are only in the registry when enabled).
 *     Non-tool skills (datetime-tool, add-memory, ...) stay visible to
 *     the LLM via the system-prompt skill catalog; selecting them alone
 *     does NOT restrict the tool set (no tool-bearing selection).
 *   - allowBrowser === false → strip every browser-class tool name
 *     regardless of selection (real server-side gate for the toggle).
 *   - ⭐ plan 197 §19 B 线 / §24 —— allowComputerUse !== true → strip every
 *     `computer_use_*` tool regardless of selection: 「＋更多 › 电脑操控」
 *     开关是唯一授权入口，默认关（无人值守 / 员工后台回合绝不拿到桌面工具）。
 */

import { isComputerUseToolName } from '../shared/computer-use-contract';

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Pi built-in tools — always active (session core file ops).
 *  ponytail: 实际 Pi SDK 只注册 read/write/edit/bash（grep/find/ls 是
 *  历史误列）。把它们留在 allowlist 列表里不影响功能（filter 自然跳过
 *  不存在的 tool name），但保持列表干净免得误导 audit。
 *
 *  v1.0.33 / fix-09：加 `powershell` ——
 *    Windows 上 Pi 的 bash 工具**依赖 Git**（Git for Windows 才带 bash.exe），
 *    没装 Git 时 bash 是死的；我们改为装配 Pi 自带的 `powershell` 工具
 *    （见 shell-tool.ts）。它必须留在 allowlist 里，
 *    否则「用户选了某个能力」时它会被静默摘掉 ⇒ 又回到「没有可执行的工具」。
 */
export const PI_BUILTIN_TOOLS = ['read', 'write', 'edit', 'bash', 'powershell'] as const;

/**
 * Extension tools that must stay active under allowlist mode (Plan 044 W1).
 * `update_plan` is a session-core planning contract, not an opt-in
 * "capability" — hiding it behind the 能力 dropdown would silently break
 * the plan-first rule once a user pins any capability.
 *
 * v1.0.30 follow-up — `ask_user_question` (Plan 047 W8) and the
 * approval gate are session-core contracts too: the ask-user-question
 * prompt discipline (Plan 047 §11) requires the LLM to be able to ask
 * the user via the Modal bus, and the approval gate is the security
 * contract for bash/write/edit. Pinning one capability used to silently
 * strip these and reduce CEO chat to `bash/read/write/edit/web_search`
 * (5 tools, user-reported 2026-09-07). Keep them all on.
 */
export const ALWAYS_ACTIVE_EXTENSION_TOOLS = ['update_plan', 'ask_user_question', 'approval_gate', 'select_tenant'] as const;

/**
 * ⭐ v1.0.38 / plan 166 W1-9 —— **空间工具面必须永远在**。
 *
 * 空间段（W1-8）在系统提示词里**承诺**了 `space_list/read/search/write/trash`。
 * 若它们落在 allowlist 模式之外（用户选了 tool-bearing 能力 ⇒ 只留
 * `PI_BUILTIN_TOOLS` + always-on + 选中的那些），模型就会「知道空间在哪、
 * 却没有合规手段」⇒ 回到 plan §1.8 说的**假能力**（要么违规用 bash 绕过，
 * 要么直接拒绝）。⇒ 与 `update_plan` / `ask_user_question` 同命：会话核心契约。
 */
export const SPACE_TOOLS = [
  'space_list',
  'space_read',
  'space_search',
  'space_write',
  'space_trash',
  // ⭐ §4.29 —— 整理派工的收口工具：任务说明承诺了它，缺席 = 假能力（同上）
  'space_tidy_submit',
] as const;

/**
 * ⭐⭐ v1.0.38 —— **整理员会话的只读工具面**（用户 2026-12-08 拍板）。
 *
 * ## 为什么必须是**工具面**约束，而不是提示词
 *
 * 旧实现只在任务说明里写「⛔ 只提案、不动文件」，但派工 request **不传 `capabilityIds`**
 * ⇒ `computeActiveToolNames` 不过滤 ⇒ 整理员会话里 `space_write` / `space_trash` /
 * `bash` / `write` / `edit` **全部在场**。而审批闸门只闸 `bash/powershell/write/edit`
 * （`extensions/approval-gate.ts` 的 `GATED_TOOLS`）⇒ `space_write` / `space_trash`
 * **根本不在闸门里**；定时链路（weekly/monthly）没有交互订阅者时 `bash/write/edit`
 * 还会被**直接放行**。
 *
 * ⇒ 「只提案」当时是**纯提示词软约束**，且运行记录只记提案、不记文件变更 ⇒ 事后不可审计。
 *
 * ## 现在的口径
 *
 * `tidyMode: true` ⇒ 活跃工具集**只有**这四个（连 pi 内置 `read`/`bash` 都不给：
 * 读文件走 `space_read`，它有 `resolvePath` 的空间根边界）。
 * 任务说明里承诺的能力（列 / 读 / 搜 / 提交）一个不少 ⇒ 不会变成「假能力」。
 */
export const TIDY_TOOLS = [
  'space_list',
  'space_read',
  'space_search',
  'space_tidy_submit',
] as const;

/** plan 099 Phase 3 —— 只在公开 issue 会话里启用的工具。 */
export const ISSUE_TOOLS = [ 'issue_progress', 'issue_comment', 'issue_ask', 'issue_triage', 'issue_request_close' ] as const;

/** Known ClawDao skill id → Pi tool name(s). */
export const SKILL_TO_TOOLS: Record<string, string[]> = {
  'web-search': ['web_search'],
  'read-file': ['read'],
  'write-file': ['write'],
  'file-manager': ['read', 'write', 'edit', 'bash', 'find', 'grep', 'ls'],
  glob: ['find', 'ls'],
  grep: ['grep'],
  'run-shell': ['bash', 'powershell'],
  bash: ['bash'],
};

/** Browser MCP server ids (their tools are registered only when enabled). */
const BROWSER_MCP_SERVERS = ['playwright', 'chrome-devtools'];

export function isMcpToolName(name: string): boolean {
  return name.startsWith('mcp__');
}

export function isBrowserToolName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.includes('browser') ||
    lower.includes('playwright') ||
    lower.includes('puppeteer') ||
    lower.startsWith('mcp__chrome-devtools__')
  );
}

function isBrowserMcpToolName(name: string): boolean {
  return BROWSER_MCP_SERVERS.some((sid) => name.startsWith(`mcp__${sid}__`));
}

/**
 * plan 039 (v1.0.29) — classify a tool name into the three
 * registration kinds the runtime can have. Used by
 * `/api/employee/:id/tools` and the planned `sessionToolsSlice`
 * so the CEO 老板页 can show "extension tool set:
 * [bash, read, edit, mcp__playwright__navigate, web_search]"
 * without making the renderer re-derive the bucket from the
 * name string.
 *
 * Classification priority (first match wins):
 *   1. `mcp__*` prefix → `mcp`
 *   2. `PI_BUILTIN_TOOLS` (read/write/edit/bash/grep/find/ls) → `native`
 *   3. anything else (web_search, browser MCP tools, future
 *      extension tools) → `extension`
 */
export type ToolKind = 'native' | 'extension' | 'mcp';

export function getToolKind(name: string): ToolKind {
  if (isMcpToolName(name)) return 'mcp';
  if ((PI_BUILTIN_TOOLS as readonly string[]).includes(name)) return 'native';
  return 'extension';
}

/** Normalize a capability id from the dropdown (accepts mcp: / mcp@ prefixes). */
export function normalizeCapabilityId(id: string): string {
  return id.replace(/^mcp[:@]/, '').trim();
}

/**
 * Does this capability id map to at least one tool present in the
 * registry? Used to decide whether the selection is "tool-bearing"
 * (allowlist mode) or only skill-manifest/pre-execute material
 * (keep all tools).
 */
export function capabilityMapsToTool(capabilityId: string, allToolNames: string[]): boolean {
  const id = normalizeCapabilityId(capabilityId);
  if (id === 'web-search') return allToolNames.includes('web_search');
  if (id.startsWith('browser-')) return allToolNames.some(isBrowserMcpToolName);
  const mapped = SKILL_TO_TOOLS[id];
  if (mapped) return mapped.some((n) => allToolNames.includes(n));
  // Otherwise treat it as an MCP server id.
  return allToolNames.some((n) => n.startsWith(`mcp__${id}__`));
}

export interface ToolGatingOptions {
  /** Selected capability ids (skill ids + MCP server ids). */
  capabilityIds?: string[];
  /** false = strip browser-class tools server-side. */
  allowBrowser?: boolean;
  /** ⭐ plan 197 §24 —— true = 放行 computer_use_* 工具；缺省/false = 一律剥离。 */
  allowComputerUse?: boolean;
  /** Full registered tool names from session.getAllTools(). */
  allToolNames: string[];
  /**
   * ⭐ plan 099 Phase 3 —— 公开 issue 会话：**禁止弹 `ask_user_question`**。
   * 需要信息时只能调用 issue 工具（一次性提问），否则会在无人值守时弹空窗。
   */
  issueMode?: boolean;
  /**
   * ⭐⭐ v1.0.38 —— **整理员会话**（空间 AI 整理）：只留 {@link TIDY_TOOLS}。
   *
   * 优先级**最高**（先于能力选择与 issueMode）：整理派工不传 `capabilityIds`，
   * 不显式收口就等于「全工具面」⇒ 见 {@link TIDY_TOOLS} 的注释。
   */
  tidyMode?: boolean;
}

export function computeActiveToolNames(options: ToolGatingOptions): string[] {
  const { capabilityIds, allowBrowser, allToolNames } = options;

  let names = allToolNames;

  // ⭐⭐ 整理员会话：先收口，**不再往下走**任何放宽分支（能力选择 / 浏览器 / issue）。
  if (options.tidyMode === true) {
    const wanted = new Set<string>(TIDY_TOOLS);
    return names.filter((n) => wanted.has(n));
  }

  if (capabilityIds && capabilityIds.length > 0) {
    const selected = capabilityIds.map(normalizeCapabilityId);
    const toolBearing = selected.some((id) => capabilityMapsToTool(id, allToolNames));
    if (toolBearing) {
      const wanted = new Set<string>([
        ...PI_BUILTIN_TOOLS,
        ...ALWAYS_ACTIVE_EXTENSION_TOOLS,
        // ⭐ plan 166 W1-9 —— 空间工具面（提示词已承诺，不许被能力选择摘掉）
        ...SPACE_TOOLS,
        ...(options.issueMode ? ISSUE_TOOLS : []),
      ]);
      if (selected.includes('web-search')) wanted.add('web_search');
      if (selected.some((id) => id.startsWith('browser-'))) {
        for (const n of allToolNames) if (isBrowserMcpToolName(n)) wanted.add(n);
      }
      for (const id of selected) {
        const mapped = SKILL_TO_TOOLS[id];
        if (mapped) for (const n of mapped) wanted.add(n);
        else for (const n of allToolNames) if (n.startsWith(`mcp__${id}__`)) wanted.add(n);
      }
      names = names.filter((n) => wanted.has(n));
    }
  }

  if (allowBrowser === false) {
    names = names.filter((n) => !isBrowserToolName(n));
  }

  // ⭐ 电脑操控独立于能力选择：只有显式打开开关才放行桌面工具。
  //   放在 capabilityIds / allowBrowser 分支之后，保证任何路径都收得住。
  if (options.allowComputerUse !== true) {
    names = names.filter((n) => !isComputerUseToolName(n));
  }

  // issue 会话：摘掉弹窗工具；补上 issue_* 工具（若已注册）。
  // 非 issue 会话：即使扩展无条件注册了 issue_*，也不许出现在普通聊天里。
  if (options.issueMode) {
    names = names.filter((n) => n !== 'ask_user_question' && n !== 'select_tenant');
    for (const name of ISSUE_TOOLS) {
      if (allToolNames.includes(name) && !names.includes(name)) names.push(name);
    }
  } else {
    const issueSet = new Set<string>(ISSUE_TOOLS);
    names = names.filter((n) => !issueSet.has(n));
  }

  return names;
}
