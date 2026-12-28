/**
 * space-section —— **「空间」系统提示词段**（plan 166 W1-8 / D14）。
 *
 * ## 为什么需要它（用户 2026-12-05 的原话）
 *
 * 「把『空间』注入系统提示词，让用户在与 LLM 交互的时候，只要提到【空间】
 * 就知道是默认知识库的位置及相关规则，而不需要用户通过复制路径等方式与之沟通。」
 *
 * ## ⚠️ 铁律：段内**只写已落地能力**
 *
 * 提示词承诺了工具层没有的能力 = **假能力**（plan §1.8：「管道通 ≠ 能力成立」）。
 * 所以：
 *
 * - ✅ 可以写：位置 / 称呼规则 / 边界 / **已注册的工具** / 垃圾箱（W0-4 已落地）/
 *   按内容检索（W0-5 已落地，且**如实说明它是扫描式、可能不全**）/
 *   **成稿只读**（W2-3/W2-4 已落地，**且在工具层强制**：`space_write` 拒绝覆盖成稿）；
 * - ⛔ 不许写：向量 / 语义检索（W1-4，默认关）、自动整理（W2-3 只落地了 L1 规则层，
 *   是 UI 面板不是模型能力）、知识图谱（W2-1）、对外 MCP（W3-2）。
 *
 * 守卫 `__tests__/space-prompt-section.test.ts` ⑥ 钉住这条（正向 + 负向两半）。
 *
 * ## 两个装配点（只改一个会静默失效，见 plan §1.8 ②）
 *
 * 1. **稳定层**：`getOrCreateEmployeeSession()` 里并进 `mergeWithRoleSection` ⇒ 进会话指纹
 *    ⇒ 改空间根 ⇒ 指纹变 ⇒ 会话重建（否则模型继续用旧根）。
 * 2. **逐轮层**：`CLAWDAO_DSML_FALLBACK=1` 时 SDK 拿不到 systemPrompt ⇒ 必须并进
 *    每轮的 `[系统指令]` 前缀，否则 fallback 形态下**整段消失**。
 *
 * ## 预算
 *
 * §9.1 A5：除**空间根绝对路径本身**之外，段内文本 ≤ 800 字符
 * （路径长度由用户决定，不该因此吃掉预算；超预算时按「最不重要」顺序丢可选行）。
 *
 * @module server/prompt/space-section
 */

import { resolveSpaceRoot } from '../commands/space';

/** 除空间根路径本身外的字符预算（§9.1 A5）。 */
export const SPACE_SECTION_MAX_CHARS = 800;

/** 空间工具面的 5 个工具名 —— 与 `extensions/space-tools.ts` 保持一致。 */
export const SPACE_TOOL_NAMES = [
  'space_list',
  'space_read',
  'space_search',
  'space_write',
  'space_trash',
] as const;

/**
 * 拼「空间」段。
 *
 * @param spaceRoot 空间根**绝对路径**（来自 `commands/space.ts#resolveSpaceRoot()`）
 * @param cwd 会话 cwd（可选）。与空间根不同时补一句「别用原生工具绕边界」。
 * @returns 段文本；`spaceRoot` 为空 ⇒ 返回 `''`（调用方不注入，**不**抛错）。
 */
export function buildSpaceSection(spaceRoot: string, cwd?: string): string {
  const root = (spaceRoot ?? '').trim();
  // ⭐ 拿不到空间根 ⇒ 不注入（宁可不告诉模型，也不告诉它一个错的路径）。
  //   调用方负责记日志；这里不抛 —— 提示词拼装失败不该让会话创建失败。
  if (!root) return '';

  const lines: string[] = [
    '## 空间（用户的默认知识库）',
    `- 「空间」/「知识库」/「存到空间」指的就是这个目录：\`${root}\``,
    '- ⭐ **不要向用户索要路径**：他说「空间」时，位置就是上面这一行，直接用工具读写。',
    `- 读写空间一律用这 5 个工具：${SPACE_TOOL_NAMES.map((n) => `\`${n}\``).join(' / ')}（列目录 / 读文件 / 按内容检索 / 写文件 / 删除·垃圾箱·还原）。`,
    '- 边界：只能在空间根**之内**读写；`../`、绝对路径、指向空间外的软链都会被工具拒绝。',
    // ⭐ plan 166 W2-7 ②：检索优先用 space_search（并如实写明它是扫描式的）。
    '- 找内容优先用 `space_search`（按内容检索），**不要**自己拿 bash / grep 扫空间；它是扫描式的（默认最多 1000 个文件 / 单文件 1 MiB / 5 秒），没搜到就只说「没搜到」，**不要断言空间里没有**。',
    // ⭐ plan 166 W2-7 ③：成稿只读（工具层强制，不靠提示词自觉）。
    '- 成稿只读：用户标了「成稿」或 frontmatter 写了 `status: final` 的文件，`space_write` 会**拒绝覆盖** —— 不要试图改写它们（要改先让用户取消成稿）。',
  ];

  // 可选行：按**优先级**从高到低排（放不下时后面的先丢，不截半句）。
  //   ① cwd 不是空间根的提醒（最容易让模型拿原生工具绕边界）② 垃圾箱口径。
  const optional: string[] = [];
  if (cwd && cwd.trim() && cwd.trim() !== root) {
    optional.push(
      `- 会话 cwd 是 \`${cwd.trim()}\`，**不是**空间根 ⇒ 访问空间只能用上面的 \`space_*\` 工具（原生 read/write/edit/bash 仍受 cwd 边界约束，不要拿它们绕过）。`,
    );
  }
  // ⭐ 检索口径已并进必需行（W2-7）—— 它是「怎么找」的规矩，不该因为根路径长就被丢掉。
  optional.push(
    '- 删除不是永久的：先进垃圾箱，30 天内可用 `space_trash` 还原，到期自动清除。',
  );

  const budgetLeft = () => SPACE_SECTION_MAX_CHARS - lines.join('\n').length;
  for (const line of optional) {
    if (budgetLeft() - line.length - 1 < 0) continue; // 放不下就整行丢，不截半句
    lines.push(line);
  }

  return lines.join('\n');
}

/**
 * **两个装配点的唯一入口**：自己解析空间根，再调 `buildSpaceSection`。
 *
 * ⚠️ 为什么要有这层（advisor 2026-12-05）：
 * `resolveSpaceRoot()` 要读库 ⇒ 库不可用时它会抛。**提示词拼装失败不该让会话创建失败**
 * ⇒ 这里 try/catch + 记日志 + 返回空串（不注入）。
 *
 * ⚠️ 静态守卫的判据因此是「两个装配点都调 `resolveSpaceSection`」
 * **且**「`resolveSpaceSection` 调 `buildSpaceSection`」（实现只有一处）。
 */
export function resolveSpaceSection(cwd?: string): string {
  let root: string;
  try {
    root = resolveSpaceRoot();
  } catch (err) {
    console.warn(
      '[space-section] 空间根不可用 ⇒ 本轮不注入空间段：',
      err instanceof Error ? err.message : String(err),
    );
    return '';
  }
  return buildSpaceSection(root, cwd);
}
