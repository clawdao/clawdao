/**
 * src/exec-steps.ts — standalone utility for extracting execution steps
 * from Pi SDK session messages. Extracted to a separate module to avoid
 * Bun v1.2.18 cross-module export resolution issues (bug 003).
 *
 * ⭐ 2026-10-22：**launcher.ts 里那份内联副本已删除** ⇒ 现在**只有这一份实现**。
 *   原因：那份内联是为绕开「Bun v1.2.18 跨模块导出 bug（bug 003）」而存在的，
 *   而那个 bug 在 Bun 1.4.x 上早已不存在 ⇒ 双实现只剩「会漂移」这一个坏处
 *   （注释里原本就写着 "keep them in sync if either changes shape"）。
 *   ⇒ launcher.ts 现在是 `import` + `re-export`（对外导出面不变，实现只有一份）。
 */

export function extractExecStepsFromMessages(
  messages: ReadonlyArray<unknown> | null | undefined,
): Array<{
  command: string;
  kind: 'bash' | 'other';
  output: string;
  status: 'completed' | 'failed';
  startedAt?: string;
}> {
  if (!messages || messages.length === 0) return [];
  const steps: Array<{
    command: string;
    kind: 'bash' | 'other';
    output: string;
    status: 'completed' | 'failed';
    startedAt?: string;
  }> = [];
  // Find the last user message — marks the start of the current turn.
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string } | undefined;
    if (m?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return steps;
  for (let i = lastUserIdx + 1; i < messages.length; i++) {
    const m = messages[i] as {
      role?: string;
      command?: unknown;
      output?: unknown;
      exitCode?: unknown;
      timestamp?: unknown;
      toolName?: unknown;
      content?: unknown;
      isError?: unknown;
    } | undefined;
    if (!m) continue;
    const role = m.role;
    if (role === 'bashExecution') {
      const cmd = String(m.command ?? '');
      if (!cmd) continue;
      const ts = parseTimestamp(m.timestamp);
      steps.push({
        command: cmd,
        kind: 'bash',
        output: String(m.output ?? ''),
        status: m.exitCode === 0 ? 'completed' : 'failed',
        ...(ts ? { startedAt: ts } : {}),
      });
    } else if (role === 'toolResult') {
      const toolName = String(m.toolName ?? '');
      if (!toolName) continue;
      const blocks = m.content;
      let output = '';
      if (Array.isArray(blocks)) {
        output = blocks
          .filter((c) => typeof c === 'object' && c !== null && (c as { type?: unknown }).type === 'text')
          .map((c) => String((c as { text?: unknown }).text ?? ''))
          .join('');
      }
      const ts = parseTimestamp(m.timestamp);
      steps.push({
        command: toolName,
        kind: 'other',
        output,
        status: m.isError === true ? 'failed' : 'completed',
        ...(ts ? { startedAt: ts } : {}),
      });
    }
  }
  return steps;
}

function parseTimestamp(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
}
