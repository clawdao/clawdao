/**
 * errorHandler — Sub-Plan F-3 U5
 *
 * Translates tool execution errors into user-friendly messages with
 * installation/configuration suggestions.
 *
 * ## Design
 * Fully self-contained — no dependencies on other services so both the
 * desktop app and the Pi Gateway sidecar can use this module without
 * pulling in unexpected transitive dependencies.
 *
 * The function signature accepts an optional `alternatives` array so
 * callers can list currently-configured tools alongside any error
 * message.
 */

// ── known unconfigured / not-yet-wired tools ─────────────────────────

const TOOL_UNCONFIGURED_MESSAGES: Record<string, string> = {
  image_gen:
    '图像生成功能未配置。请在设置中配置图像生成 API Key（如 fal.ai 或 replicate.com）。',
  video_edit:
    '视频编辑功能未配置。请配置视频处理服务。',
  run_shell:
    'Shell 执行功能未配置或未授权。请在设置中启用 Shell 执行。',
  web_search:
    '网络搜索需要配置搜索 API。请在设置中配置搜索引擎。',
};

// ── error message patterns ───────────────────────────────────────────

const UNCONFIGURED_PATTERNS: RegExp[] = [
  /not configured/i,
  /未配置/,
  /not yet wired/i,
  /暂未启用/,
  /未启用/,
  /尚未配置/,
];

const MCP_OFFLINE_PATTERNS: RegExp[] = [
  /MCP.*offline/i,
  /MCP.*not found/i,
  /MCP.*connection.*refused/i,
  /MCP.*ECONNREFUSED/i,
  /MCP.*server.*(?:not|unreachable)/i,
  /connection refused.*MCP/i,
  /ECONNREFUSED.*MCP/i,
  /MCP transport error/i,
  /MCP.*timeout/i,
];

// ── public API ───────────────────────────────────────────────────────

/**
 * Create a user-friendly error message for a tool execution failure.
 *
 * @param toolName  - The name of the tool that failed (e.g. 'image_gen', 'run_shell')
 * @param error     - The error object or string from the tool execution
 * @param alternatives - Optional list of **currently configured** tool names
 *                    to suggest as alternatives.  When omitted, no
 *                    "alternatives" section is appended.
 * @returns A user-friendly message string in Chinese.
 */
export function createToolErrorHandler(
  toolName: string,
  error: unknown,
  alternatives?: string[],
): string {
  const errorStr = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : String(error ?? 'Unknown error');

  // 1. MCP server offline — specific diagnostic
  if (MCP_OFFLINE_PATTERNS.some((p) => p.test(errorStr))) {
    const msg =
      `MCP 服务器连接失败：「${toolName}」。请确保对应的 MCP 服务正在运行，` +
      '或在设置中检查 MCP 配置。';
    return appendAlternatives(msg, alternatives);
  }

  // 2. Known tool with unconfigured pattern — use its dedicated message
  if (TOOL_UNCONFIGURED_MESSAGES[toolName] &&
      UNCONFIGURED_PATTERNS.some((p) => p.test(errorStr))) {
    return appendAlternatives(
      TOOL_UNCONFIGURED_MESSAGES[toolName]!,
      alternatives,
    );
  }

  // 3. Unknown tool with unconfigured-looking error
  if (UNCONFIGURED_PATTERNS.some((p) => p.test(errorStr))) {
    return appendAlternatives(
      `工具「${toolName}」未配置。请检查设置或安装对应的 SKILL/MCP 服务。`,
      alternatives,
    );
  }

  // 4. Generic / unexpected error — pass through with context
  return appendAlternatives(
    `工具「${toolName}」调用失败：${errorStr}`,
    alternatives,
  );
}

// ── helpers ──────────────────────────────────────────────────────────

function appendAlternatives(
  message: string,
  alternatives?: string[],
): string {
  if (!alternatives || alternatives.length === 0) return message;
  const list = alternatives.map((name) => `  - ${name}`).join('\n');
  return `${message}\n\n当前已配置的其他工具：\n${list}`;
}
