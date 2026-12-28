/**
 * `context-file-gate.ts` —— **项目上下文文件（AGENTS.md 等）的注入闸门**。
 *
 * ── 它解决什么（2026-11-17 真机取证）────────────────────────────────
 *
 * 用户报「我这是开启的新会话，怎么出现上下文达到上限？」
 * ⇒ 真机证据（`~/ClawDao/sessions/employee:6f0f0b76-…:fe2c6592-….jsonl`）：
 *
 *   · 那个**全新**员工会话（只有 1 条 user 消息）的**第一轮** LLM 调用
 *     `usage.input = 114,893` tokens ⇒ **一次性占掉 128k 窗口的 89.8%**。
 *   · 它的 system 消息里 `sections.project_context` 长 **232,993 字符**
 *     ⇒ 内容就是 `AGENTS.md` **全文**（仓库里 366,711 bytes / 232,801 字符）。
 *
 * ⇒ **不是**「会话聊久了涨上去的」，是**每个新会话一开门就自带 11 万 token
 *   的固定前缀**。
 *
 * ## 为什么「自动压缩」救不了场（机制性，不是配置问题）
 *
 * 三条机制**互相印证**，压测全部落在「压不动前缀」这一条上：
 *
 *   1. **SDK 压缩时明确排除 system 消息** ——
 *      `pi-coding-agent/dist/core/compaction/compaction.js:51`
 *      → `entry.messages.filter(m => m.role !== "system")`
 *      （源码注释：*System messages are prompt state, not conversation*）
 *   2. **压缩后 system 前缀被原样复制回去** ——
 *      `session-manager.js:895` → `appendCompaction()` 把 `systemMessage`
 *      整个塞进 compaction entry ⇒ **11 万 token 一字不减**。
 *   3. **ClawDao 自己的护栏也丢不掉它** ——
 *      `sdk-context-budget.ts:383` → `protectedPrefix = messages.slice(0, firstUserIndex)`
 *      **永不裁剪**（那恰好就是 system 前缀所在的位置）。
 *
 * ⇒ 压缩只能压**对话**，压不动那 11 万的**固定前缀** ⇒
 *   「新建会话」只是重新灌一遍同样的前缀 ⇒ 必然重现。
 *
 * 真机旁证：CEO 会话里前缀占 **82.7%**、对话只占 17.3% ⇒
 *   SDK 直接报 `Compaction failed: Nothing to compact (session too small)`（实测 4 次）。
 *
 * ## 注入者是谁（**两条独立路径，别只防一条**）
 *
 * | 路径 | 注入内容 | 上限 |
 * |---|---|---|
 * | **A. SDK** `resource-loader.js` → `loadContextFileFromDir()` → `system-prompt.js` 的 `renderProjectContext()` | `system.sections.project_context` = **AGENTS.md 全文** | ❌ **无上限**（`readFileSync` 全文） |
 * | **B. ClawDao 自有** `pi-runtime.ts` 的 `readProjectDocFile()` | user 消息里的 `<context from …>` | ✅ `MAX_FILE_CHARS = 8000` |
 *
 * ⇒ 仓库里那道 8000 字符的闸门**只拦住了 B** ⇒ **A 是漏网的**。
 * ⇒ 本模块只管 **A**（B 已有上限，且它进的是 user 消息、会被 `protectedPrefix` 保护）。
 *
 * ## 「加载错文件」这个质疑 —— 已排除（2026-11-17 取证）
 *
 * SDK 的 `loadProjectContextFiles()` 是**从 cwd 逐级向上**找
 * `AGENTS.override.md / AGENTS.md / AGENTS.MD / CLAUDE.md / CLAUDE.MD`，
 * **每个目录只取第一个命中的**。⇒ **注入的始终是「当前 Project 自己的」那份**：
 *
 *   近 7 天 142 个会话实测 ⇒ **6 个不同项目分别加载 6 个不同文件**：
 *   `Hub/clawdao`（366KB）/ `Hub/ddn-hub`（20KB）/ `Agents/clawdao-image-factory`（66KB）/
 *   `Agents/clawdao-wechat-agent`（6.5KB）/ `Agents/选题智能体` / `~/ClawDao`（4.5KB，非项目目录）。
 *
 * ⇒ **没有「无论当前 Project 是谁都加载 clawdao 那份」这回事** ⇒ 不是加载错文件。
 * ⇒ 真正的问题是 **clawdao 仓库这份 366KB 是唯一的异类**（其余项目 4~66KB 都正常）。
 *
 * ## 本模块做什么
 *
 * **只做一件事**：给 SDK 那条路径（A）加**逐文件**的长度闸门 ——
 * 超过上限就截断，并留一条**可被模型看见的**指引，告诉它「完整版在哪、怎么取」。
 *
 * ⚠️ 为什么用 `agentsFilesOverride` 而不是 `noContextFiles: true`：
 *   `noContextFiles` 是**全有全无**的开关 ⇒ 会把项目规范**整段删掉**，
 *   模型连「有这个文件」都不知道 ⇒ 违反「只动一处、别让另一处更糟」。
 *   `agentsFilesOverride` 是**逐文件**改写 ⇒ 只压超限的那一份，其余原样。
 *
 * @module server/context-file-gate
 */

/** SDK 交给我们改写时的**原始**上下文文件形状。 */
export interface RawContextFile {
  path: string;
  content: string;
}

/** 单个上下文文件的注入上限（**字符**，不是 token）。 */
export const DEFAULT_MAX_CONTEXT_FILE_CHARS = 24_000;

/**
 * 超限时在文件末尾追加的**指引块**。
 *
 * ⚠️ 必须**显式告诉模型去哪取完整版** —— 否则截断就变成「静默丢信息」，
 * 模型会以为自己已经看完了整个规范（比超长注入更危险）。
 *
 * ⚠️ 这块**自己也占 token** ⇒ 但它只有几百字符，
 * 而被截掉的是几万字符 ⇒ 净收益仍然是数量级的。
 */
export function buildTruncationNotice(
  path: string,
  originalChars: number,
  limitChars: number,
): string {
  return [
    '',
    '',
    '---',
    '',
    `⚠️ **本文件已截断**（原文 ${originalChars.toLocaleString()} 字符，只保留前 ${limitChars.toLocaleString()} 字符）。`,
    `完整版在：\`${path}\`（用 \`read\` 工具按路径读取，或 \`grep\` 定位需要的章节）。`,
    '',
    '**你看到的是索引，不是全文** ⇒ 需要引用具体条款时，**先 read/grep 完整版**，不要凭截断内容推测。',
  ].join('\n');
}

/** 截断一个上下文文件的内容；未超限则**原样返回**（不改一个字节）。 */
export function truncateContextFileContent(
  file: RawContextFile,
  limitChars: number = DEFAULT_MAX_CONTEXT_FILE_CHARS,
): RawContextFile {
  if (file.content.length <= limitChars) return file;
  return {
    ...file,
    content: file.content.slice(0, limitChars) + buildTruncationNotice(file.path, file.content.length, limitChars),
  };
}

/**
 * 闸门的统计口径（供日志与守卫使用）。
 */
export interface ContextFileGateStats {
  /** 被截断的文件路径。 */
  truncated: Array<{ path: string; originalChars: number; keptChars: number }>;
  /** 未被截断的文件路径（**原样保留**的那些）。 */
  passedThrough: string[];
  /** 截断前的总字符数。 */
  originalTotalChars: number;
  /** 截断后的总字符数。 */
  gatedTotalChars: number;
}

/**
 * **SDK 注入闸门**：改写 SDK 加载出来的上下文文件。
 *
 * 契约与 SDK 的 `agentsFilesOverride` 一字不差：
 * `(base: { agentsFiles: Array<{path,content}> }) => { agentsFiles: Array<{path,content}> }`
 *
 * ⚠️ **纯函数**（不碰 IO、不碰全局状态）⇒ 单测可直接调用，不需要起会话。
 *
 * @param base  SDK 加载出来的原始上下文文件
 * @param limitChars 单文件上限（字符）
 */
export function gateContextFiles(
  base: { agentsFiles: RawContextFile[] },
  limitChars: number = DEFAULT_MAX_CONTEXT_FILE_CHARS,
): { agentsFiles: RawContextFile[] } {
  const files = base?.agentsFiles ?? [];
  const originalTotalChars = files.reduce((sum, f) => sum + (f?.content?.length ?? 0), 0);

  const gated = files.map((f) => truncateContextFileContent(f, limitChars));
  const gatedTotalChars = gated.reduce((sum, f) => sum + (f?.content?.length ?? 0), 0);

  const stats: ContextFileGateStats = {
    truncated: gated
      .map((f, i) => {
        const before = files[i]?.content?.length ?? 0;
        return before > f.content.length
          ? { path: f.path, originalChars: before, keptChars: f.content.length }
          : null;
      })
      .filter((x): x is { path: string; originalChars: number; keptChars: number } => x !== null),
    passedThrough: gated
      .filter((f, i) => (files[i]?.content?.length ?? 0) <= f.content.length)
      .map((f) => f.path),
    originalTotalChars,
    gatedTotalChars,
  };

  if (stats.truncated.length > 0) {
    console.warn(
      `[context-file-gate] truncated ${stats.truncated.length} context file(s): ` +
        stats.truncated
          .map((t) => `${t.path} ${t.originalChars}→${t.keptChars} chars`)
          .join(', ') +
        ` (total ${stats.originalTotalChars}→${stats.gatedTotalChars} chars)`,
    );
  }
  lastGateStats = stats;

  return { agentsFiles: gated };
}

/**
 * 最近一次闸门统计（**进程级单槽**，仅供日志/诊断）。
 *
 * ⚠️ 不是业务真值 —— 业务真值是**注入进去的字符数**。
 */
let lastGateStats: ContextFileGateStats | undefined;

/** 读取最近一次闸门统计（测试用）。 */
export function getLastContextFileGateStats(): ContextFileGateStats | undefined {
  return lastGateStats;
}

/** 仅测试用：重置统计。 */
export function _resetContextFileGateStatsForTests(): void {
  lastGateStats = undefined;
}
