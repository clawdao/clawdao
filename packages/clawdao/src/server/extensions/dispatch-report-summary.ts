/**
 * `extensions/dispatch-report-summary.ts` —— **派工回报的「交接稿契约」**（纯函数）。
 *
 * ⭐⭐⭐ v1.0.35 / plan 128 —— 为什么有这个模块（真机取证 2026-11-17）
 *
 * 用户截图（老板页 · Alex CEO · 唤醒 Zuckerberg 后）：
 * 员工交回的是**一整份 markdown 报告**（16.5 KB：结论 + 表格 + 实现要点 +
 * 验证清单 + 截图清单），而 CEO 拿到它之后只是把它**再总结一遍**给用户。
 *
 * ⭐ **量化（真机会话 `ceo-1794921828153-13.jsonl`，本机实测）**：
 *
 * | 口径 | 字节 |
 * |---|---|
 * | 员工回话全文（`reply`） | 12.5 KB（3 条） |
 * | 落进 CEO 会话的 `custom_message`（**进 LLM 上下文**） | 同上全文 |
 * | 唤醒 prompt 里的 `notice.text`（**又进一次上下文**） | 同上全文 |
 * | ⇒ 同一份过程日志在 CEO 上下文里 | **≈ 2 份全文，永久驻留** |
 * | 整个 CEO 会话正文 | 103 KB |
 * | ⇒ 派工过程日志占 CEO 上下文 | **23.4%** |
 *
 * ⚠️ 为什么「驻留」是致命的：Pi SDK 的 `convertToLlm()` 把 `custom_message`
 * 一律映射成 **role='user'** 的消息（`node_modules/@earendil-works/pi-coding-agent/dist/core/messages.js`
 * 的 `case "custom"`）⇒ 它**每一轮**都要被 CEO 重读一遍，直到压缩。
 *
 * ⭐⭐ **本模块的判据：CEO 只需要「结论」，不需要「过程」。**
 *
 * ⇒ 员工回话被切成两层：
 * - **交接稿（结论层）** ⇒ 进 CEO 上下文（几百字）
 * - **过程明细（全文）** ⇒ 落盘留档 + 给指针（不在 CEO 上下文里）
 *
 * ⭐ **为什么解析放在 sidecar 而不是让 CEO 自己读全文再总结**：
 * CEO 重读 16 KB 全文再复述一遍 = **同一份信息付两次钱**（一次输入、
 * 一次输出）⇒ 而结论层只需要一次输入 ⇒ 直接省掉整轮输出。
 *
 * ## 摘要有四级兜底（**永远不许假装完整**）

 * | source | 触发条件 | 正文 |
 * |---|---|---|
 * | `handoff` | 员工回话里有 ≥2 个结构化字段 | 抽出的字段 |
 * | `head` | 没有结构化字段，但有正文 | 回话开头节选（标注「节选」） |
 * | `truncated` | 正文超长 | 硬截断（标注「已截断」） |
 * | `empty` | 员工没回话 | 如实说没有回话 |
 *
 * ⭐ **诚实性是硬约束**：任何非完整情形都必须在正文里**显式标注**，
 * 并且**必须**给出全文指针（用户可查）—— 不许让 CEO / 用户以为看到的是全部。
 *
 * @module extensions/dispatch-report-summary
 */

/** 交接稿的字段（**标签是契约** ⇒ 派工尾注与解析共用这一份 ⇒ 不会漂移）。 */
export const HANDOFF_FIELDS = [
  { label: '结论', hint: '一句话说明做完了什么，或卡在哪' },
  { label: '改动', hint: '改了哪些文件、各自做了什么（没有就写「无」）' },
  { label: '验证', hint: '跑了什么检查、结果如何（没有就写「未跑」）' },
  { label: '产物', hint: '可查看的路径 / 链接（没有就写「无」）' },
] as const;

/** 交接稿字段名（类型安全用）。 */
export type HandoffFieldLabel = (typeof HANDOFF_FIELDS)[number]['label'];

/**
 * 摘要正文的长度上限（**字符**）。
 *
 * ⚠️ 为什么是 600：中文一段话 ≈ 300 字能说清「做了什么 + 验没验过」；
 * 再长就说明员工在写过程日志 ⇒ 那部分进全文档，不进 CEO 上下文。
 */
export const MAX_DIGEST_CHARS = 600;

/** 单个交接稿字段的长度上限（防止某个字段写成小作文）。 */
export const MAX_FIELD_CHARS = 240;

/** 摘要的来源（**诚实性标记** ⇒ 决定正文里要不要写「节选 / 已截断」）。 */
export type DigestSource = 'handoff' | 'head' | 'truncated' | 'empty';

/** 一次摘要的输入。 */
export interface DispatchDigestInput {
  /** 员工回话全文（`extractLastAssistantText` 的产物）。 */
  reply: string;
  /** 员工任务会话 key（指针用：前端可跳转过去看全过程）。 */
  employeeSessionKey?: string;
  /** 全文落盘路径（指针用）。 */
  fullTextPath?: string;
}

/** 一次摘要的结果。 */
export interface DispatchDigest {
  /** 给 CEO 的正文（**不含**「【员工回报 · X】」标题 ⇒ 标题由渲染层拼）。 */
  digest: string;
  /** 摘要来源。 */
  source: DigestSource;
  /** 是否被截断 / 节选（⇒ 正文里必须标注）。 */
  truncated: boolean;
  /** 全文落盘路径（没有则 `undefined`）。 */
  fullTextPath?: string;
  /** 员工任务会话 key。 */
  employeeSessionKey?: string;
}

/** 抽出来的一个交接稿字段。 */
export interface HandoffField {
  label: HandoffFieldLabel;
  value: string;
}

/* ------------------------------------------------------------------ 解析 */

/**
 * 剥掉行首的行内标记（列表符号 / 标题井号 / 粗体 / 反引号）。
 *
 * ⚠️ **只用于「找标签」**，不用于保留正文格式 ——
 * 摘要是给人读的结论，不是 markdown 渲染源。
 */
function stripInlineMarkers(line: string): string {
  let s = line.trim();
  // 列表符号（可叠加：`- ` / `* ` / `1. `）
  s = s.replace(/^(?:[-*+•]\s+)+/, '');
  s = s.replace(/^\d+[.)]\s+/, '');
  // 标题井号
  s = s.replace(/^#{1,6}\s*/, '');
  return s.trim();
}

/**
 * 把一行变成「可找标签的探针」：去掉所有强调标记。
 *
 * ⚠️ 为什么全去掉而不是只去首尾：`**结论**：` 的 `**` 在**中间**，
 * 只去首尾会漏掉它。
 */
function probeOf(line: string): string {
  return stripInlineMarkers(line).replace(/[*_`~]/g, '').trim();
}

/**
 * 从一行里取「标签后面的内容」。
 *
 * @returns 内容；这一行不是该标签 ⇒ `null`。
 */
function valueAfterLabel(line: string, label: string): string | null {
  const probe = probeOf(line);
  if (!probe.startsWith(label)) return null;
  const rest = probe.slice(label.length).trim();
  // 标签后面必须是分隔符或行尾（否则「结论」会命中「结论先行」这种正文）
  if (rest.length === 0) return '';
  if (rest[0] !== '：' && rest[0] !== ':') return null;
  return rest.slice(1).trim();
}

/**
 * ⭐ 抽取回话里的结构化交接稿字段。
 *
 * 支持三种写法（真机回话三种都出现过）：
 *
 * | 写法 | 例子 |
 * |---|---|
 * | 行内标签 | `结论：改完了` / `- **改动**：a.ts、b.ts` |
 * | 标题式 | `## 验证` + 下一段正文 |
 * | 加粗标题 | `**产物**` + 下一段正文 |
 */
export function parseHandoffFields(reply: string): HandoffField[] {
  const lines = (reply ?? '').split(/\r?\n/);
  const found: HandoffField[] = [];

  for (const label of HANDOFF_FIELDS.map((f) => f.label)) {
    let value: string | undefined;

    for (let i = 0; i < lines.length && value === undefined; i++) {
      const inline = valueAfterLabel(lines[i], label);
      if (inline !== null) {
        // 行内写法：内容可能在同一行，也可能在**下一行**（标签行以「：」结尾）
        if (inline.length > 0) {
          value = inline;
        } else {
          value = collectFollowingBody(lines, i + 1);
        }
        break;
      }

      // 标题式：`## 验证` / `**产物**`（整行只有标签）
      const probe = probeOf(lines[i]);
      if (probe === label) {
        value = collectFollowingBody(lines, i + 1);
        break;
      }
    }

    if (value !== undefined && value.trim().length > 0) {
      found.push({ label: label as HandoffFieldLabel, value: clamp(value.trim(), MAX_FIELD_CHARS) });
    }
  }

  return found;
}

/**
 * 收集标签之后的内容（**遇到下一个标题 / 下一个标签就停**）。
 */
function collectFollowingBody(lines: string[], start: number): string {
  const parts: string[] = [];
  for (let i = start; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      // 空行：内容还没开始就跳过；已经开始则停（段落结束）
      if (parts.length > 0) break;
      continue;
    }
    // 遇到新的标题（`#` 开头）⇒ 停
    if (/^#{1,6}\s/.test(trimmed)) break;
    // 遇到别的交接稿标签 ⇒ 停
    if (HANDOFF_FIELDS.some((f) => valueAfterLabel(raw, f.label) !== null)) break;
    parts.push(trimmed);
    if (parts.join('\n').length >= MAX_FIELD_CHARS) break;
  }
  return parts.join('\n');
}

/* -------------------------------------------------------------- 兜底取文 */

/**
 * 取回话的**开头节选**（兜底 1）。
 *
 * ⚠️ 为什么取开头：员工的报告几乎总是「结论先行」（真机 12 份回话里
 * 12 份的第一段就是结论）⇒ 开头的信息密度最高。
 */
function takeHead(reply: string, limit: number): { text: string; truncated: boolean } {
  const paragraphs = reply
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length === 0) return { text: '', truncated: false };

  const parts: string[] = [];
  let used = 0;
  for (const p of paragraphs) {
    if (used + p.length > limit) break;
    parts.push(p);
    used += p.length + 2;
  }
  if (parts.length === 0) {
    // 第一段就超限 ⇒ 在段落内部按行切
    const first = paragraphs[0];
    const cut = first.slice(0, limit);
    const lastNl = cut.lastIndexOf('\n');
    const text = lastNl > limit * 0.4 ? cut.slice(0, lastNl) : cut;
    return { text, truncated: true };
  }
  return { text: parts.join('\n\n'), truncated: used < reply.length };
}

/** 截断到上限（兜底 2：连开头都取不出来时的硬上限）。 */
function clamp(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const lastNl = cut.lastIndexOf('\n');
  return (lastNl > limit * 0.4 ? cut.slice(0, lastNl) : cut).trimEnd() + '…';
}

/* -------------------------------------------------------------- 指针行 */

/**
 * ⭐ 全文指针行（**摘要永远要带它** ⇒ 用户随时能查全过程）。
 *
 * ⚠️ **诚实性（这里最容易骗人）**：
 * - 有留存处（落盘文件 / 员工会话）⇒ 才许说「过程明细已省略」；
 * - 没有任何留存处 ⇒ **不许**说「已省略」（那会让 CEO / 用户以为
 *   「过程还在某个地方」⇒ 其实是**丢了**）⇒ 改说「节选 + 未能留存」。
 */
function pointerLine(input: DispatchDigestInput, omitted: boolean): string {
  const bits: string[] = [];
  if (input.fullTextPath) bits.push(`全文：${input.fullTextPath}`);
  if (input.employeeSessionKey) bits.push(`员工会话：${input.employeeSessionKey}`);
  const canLookUp = bits.length > 0;

  if (!canLookUp) {
    return omitted ? '（以下为节选；过程明细本机未能留存）' : '';
  }
  const head = omitted ? '（过程明细已省略' : '（';
  return `${head}${bits.join('；')}）`;
}

/* -------------------------------------------------------------- 主入口 */

/**
 * ⭐⭐⭐ **把员工回话压成「交接稿」**（进 CEO 上下文的唯一形态）。
 *
 * @param input 员工回话全文 + 指针。
 */
export function buildDispatchDigest(input: DispatchDigestInput): DispatchDigest {
  const reply = (input.reply ?? '').trim();
  const employeeSessionKey = input.employeeSessionKey;
  const fullTextPath = input.fullTextPath;

  if (!reply) {
    return {
      digest: `（员工没有回话内容）${pointerLine(input, false)}`,
      source: 'empty',
      truncated: false,
      ...(fullTextPath ? { fullTextPath } : {}),
      ...(employeeSessionKey ? { employeeSessionKey } : {}),
    };
  }

  const fields = parseHandoffFields(reply);

  // ① 结构化交接稿命中（≥2 个字段才算「结构化」⇒ 单个字段多半是正文里恰好提到）
  if (fields.length >= 2) {
    const body = fields.map((f) => `${f.label}：${f.value}`).join('\n');
    return {
      digest: `${body}\n${pointerLine(input, true)}`,
      source: 'handoff',
      truncated: true, // ⭐ 过程明细确实被省略了 ⇒ 标 true（诚实性）
      ...(fullTextPath ? { fullTextPath } : {}),
      ...(employeeSessionKey ? { employeeSessionKey } : {}),
    };
  }

  // ② 兜底：取开头节选
  const head = takeHead(reply, MAX_DIGEST_CHARS);
  if (head.text.length > 0) {
    const body = head.truncated ? `${clamp(head.text, MAX_DIGEST_CHARS)}\n（以上为节选）` : head.text;
    return {
      digest: `${body}\n${pointerLine(input, head.truncated)}`,
      source: head.truncated ? 'truncated' : 'head',
      truncated: head.truncated,
      ...(fullTextPath ? { fullTextPath } : {}),
      ...(employeeSessionKey ? { employeeSessionKey } : {}),
    };
  }

  // ③ 兜底：空
  return {
    digest: `（员工没有回话内容）${pointerLine(input, false)}`,
    source: 'empty',
    truncated: false,
    ...(fullTextPath ? { fullTextPath } : {}),
    ...(employeeSessionKey ? { employeeSessionKey } : {}),
  };
}

/* -------------------------------------------------------------- 派工尾注 */

/**
 * ⭐ 派给员工的 prompt 尾注：**要求最后附一段交接稿**。
 *
 * ## 为什么要在**派工时**就说，而不是事后截断
 *
 * - 事后截断只能拿到「过程日志的前 N 字」⇒ 结论可能被切掉；
 * - 让员工**自己**在最后写 4 行结论 ⇒ CEO 拿到的是**结论**，
 *   过程日志原样留在员工自己的会话里（用户想看就看得到）。
 *
 * ## 为什么写成「附加在最后」而不是「替换任务」
 *
 * 员工的**工作方式**不能被这条尾注改变（那会干扰他干活）⇒
 * 只约束「**最后一段怎么写**」，前面照常。
 *
 * @param composed 已经拼好的任务正文（任务 + 补充上下文）。
 * @returns 加上尾注的完整 prompt。
 */
export function appendHandoffInstruction(composed: string): string {
  const fieldLines = HANDOFF_FIELDS.map((f) => `  ${f.label}：${f.hint}`).join('\n');
  return (
    `${composed}\n\n` +
    `【回话格式 · 只影响你最后一段的写法】\n` +
    `你的**最后一段**请附一份**交接稿**（就这 4 行，每行一句）：\n` +
    `${fieldLines}\n` +
    `前面该有的过程日志照常写（用户看得到）；但**只有这 4 行**会被转交给你的上级。\n` +
    `上级只拿这 4 行做判断 ⇒ **结论要写清楚**，不要写「已修复」这种没有信息量的话。`
  );
}
