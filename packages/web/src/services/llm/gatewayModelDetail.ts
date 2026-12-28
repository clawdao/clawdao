/**
 * 网关错误的「模型细节」解析（clawdao plan 070 · D3）
 *
 * ── 它从错误里取什么 ─────────────────────────────────────────────────────
 * 服务端 `model_not_found` / `model_not_in_allowlist` 的响应体里带着
 *   · `message: "模型不可用：<被拒的模型名>"` —— 是**哪个**模型
 *   · `availableModels: [...]`                  —— **现在能用哪些**（plan 070 §2.1）
 * 客户端要靠这两样做两件事：自愈换模、以及给用户一句「换到哪个」的文案。
 * 没有它们，用户只看到「这个模型官方暂未开放」，而那正是用户
 * 2026-10-18 反馈的原话：「更详细的信息没有，比如：什么模型不存在？」
 *
 * ── 为什么独立成一个模块（而不是塞进 `llmSetupPrompt.ts`）───────────────
 * `llmSetupPrompt.ts` 是**跨面共用**的判定/文案底座（分类器 + 气泡文案 +
 * 引导事件），本来就已经贴着 800 行硬阈值。它会因为「多解析一个字段」
 * 而被推过线 —— 那说明这些字段解析**不属于**它。
 * 更结构性的理由是**依赖方向**：本模块**不 import 任何东西**
 * （自己那点取文本逻辑见下），所以 `llmSetupPrompt` 可以安全地 import 它；
 * 若反过来让它去 import `extractGatewayErrorText`，就成环了。
 *
 * ── 取文本为什么自己来一份 ───────────────────────────────────────────────
 * 这里只需要「把任意形态的错误压成一段文本」，而它在本模块里**只有一个**
 * 消费点（`llmSetupPrompt` 的薄封装已经把文本喂进来了）。
 * 为此在模块内部再写一份 `extractGatewayErrorText` 的复制品，
 * 就是制造第二份真相源（§10）—— 所以这里**不复制**：本模块的公开函数
 * 一律接收 **已经取好的文本**，取文本由调用方做。
 * （`parseGatewayErrorText(input)` 这一层便利封装在 `llmSetupPrompt` 里。）
 */

/** 解析失败时返回 null = 「这份错误里没有模型细节」，不是「模型细节为空」。 */
export type ModelDetail = string | null;

// ── JSON 子串定位 ───────────────────────────────────────────────────────

/**
 * 从一段文本里取出**可能的 JSON 子串**候选（最多两个）。
 *
 * 候选一：整段 trim 后直接是 JSON。
 * 候选二：第一个 `{` 到**与之配平**的那个 `}` 之间的内容 ——
 *   服务端错误被 sidecar 二次包装时，`availableModels` 往往就藏在这一段里，
 *   而它外面还裹着 `LLM 请求失败: 404: ` 这样的前缀和一层转义。
 *
 * ⚠️⚠️ 为什么**必须配平**，而不能取「最后一个 `}`」：
 *   真实 wire 里，`error` 的**值本身是一段含 `}` 的文本** ——
 *     {"error":"LLM 请求失败: 404: {\"message\":…,\"availableModels\":[\"X\"]}"}
 *                                                       ↑ 这些 } 都在字符串内部
 *   `lastIndexOf('}')` 分不清「字符串里的 }」与「结构性的 }」，
 *   一旦外层 JSON 本身不完整（被二次包装截断、或某一层丢了收尾括号），
 *   它就会切出一段**半截**片段；那半截**可能仍能 parse 成功**
 *   （少几个尾字段而已），于是 `availableModels` 被**静默丢掉** ——
 *   而「静默丢掉要显示的细节」正是本次要修的那个缺陷本身。
 *   配平扫描数不到收尾就返回 -1 ⇒ 老老实实当「没解析出来」，
 *   绝不拿一个残缺对象冒充完整结果。
 *
 * 配平扫描只做一件事：跳过字符串字面量（含 `\"` 转义），数花括号深度。
 * 复杂度 O(n)、无回溯，不存在 ReDoS 面。
 */
function jsonCandidates(text: string): string[] {
  const trimmed = text.trim();
  const out: string[] = [];
  if (trimmed) out.push(trimmed);

  const open = trimmed.indexOf('{');
  if (open >= 0) {
    const close = matchingBraceEnd(trimmed, open);
    if (close > open) {
      const slice = trimmed.slice(open, close + 1);
      if (slice !== trimmed) out.push(slice);
    }
  }
  return out;
}

/** 返回 `open` 处 `{` 的配平 `}` 下标；扫不到返回 -1。 */
function matchingBraceEnd(text: string, open: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// ── 公开解析 ────────────────────────────────────────────────────────────

/**
 * 从**任意形态**的错误里取回 `availableModels`。
 *
 * ⭐ 三态，不要压成两态：
 *   · `string[]`（可能为空数组）—— 服务端**确实**说了「你现在能用这些」
 *   · `null` —— 字段不存在（老服务端 / 别的错误码 / 第三方厂商）
 * 调用方靠这个区分「平台说目录是空的」（⇒ 平台侧配置问题，提示找运营）
 * 与「平台没告诉我们」（⇒ 只能给通用文案）。
 *
 * 三种形态都要吃，因为错误的实际形态在这一层已被压成字符串了：
 *   ① 纯 JSON：`{"error":{…,"availableModels":[…]}}`
 *   ② 字符串里嵌 JSON：`LLM 请求失败: 404: {"message":…,"availableModels":[…]}`
 *   ③ 双层包裹：`Gateway error: 500 — {"error":"…{\"availableModels\":[…]}…"}`
 */
export function parseGatewayAvailableModels(input: unknown): string[] | null {
  const found: string[] = [];
  let sawField = false;

  const visit = (node: unknown, depth: number): void => {
    if (depth > 6 || node === null || node === undefined) return;

    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (node instanceof Error) {
      // Error 的 `.message` 就是这段文本；继续交给字符串分支。
      visit(node.message, depth + 1);
      return;
    }
    if (typeof node === 'string') {
      for (const candidate of jsonCandidates(node)) {
        try {
          visit(JSON.parse(candidate), depth + 1);
          if (sawField) return;
        } catch {
          /* 不是 JSON，继续试下一个候选 */
        }
      }
      return;
    }
    if (typeof node !== 'object') return;

    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'availableModels') {
        sawField = true;
        if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'string' && item.trim()) found.push(item.trim());
          }
        }
        continue;
      }
      visit(value, depth + 1);
    }
  };

  visit(input, 0);
  if (!sawField) return null;
  return [...new Set(found)];
}

/**
 * 从**已取好的错误文本**里捞出「被拒的那个模型名」。
 *
 * 服务端两条文案（`service/platform/openaiCompat.js`）：
 *   · `模型不可用：<ref>`           （404 model_not_found）
 *   · `模型不在可用范围内：<key>`    （403 model_not_in_allowlist）
 * ⚠️ 只认这两条**我们自己的**文案形状；匹配不到就返回 null，
 * 绝不从任意文本里瞎猜一个「看起来像模型名」的 token（用户内容里
 * 也会出现像模型名的词，猜错就是在编造故障原因）。
 */
export function parseRejectedModelKeyFromText(text: string): ModelDetail {
  const m = text.match(/模型(?:不可用|不在可用范围内)\s*[:：]\s*([^\s"'，,。；;）)\]}]+)/);
  if (!m) return null;
  // ⚠️ 去掉尾部残留的转义反斜杠：真实 wire 里模型名常以 `…251015\"` 结尾
  //   （JSON-in-JSON 的转义层，`pi-runtime.ts` 的 `LLM 请求失败: {…}` 造成）。
  //   不去掉的话气泡里会出现「模型「doubao-seed-1-6-251015\」已不在…」——
  //   正是「细节给错了」本身。
  const key = m[1].trim().replace(/\\+$/, '').trim();
  return key && key !== '(未指定)' ? key : null;
}

/**
 * `model-not-allowed` 的**带细节**文案（plan 070）。
 *
 * ⚠️ 两个入参都从**外面**来，而不是在这里自己解析：
 *   被拒模型名要正则匹配**文本**，可用清单要**走对象图**
 *   （服务端也可能以结构化对象递下来，ADR-044 记过这一族）。
 *   若在这里把 input 压成文本再解析，对象形态的 `availableModels` 会被丢掉 ——
 *   那是重构时真踩到并当场修掉的一个回退，判据就是「对象入参也要能出清单」。
 *
 * 为什么不复用 `GATEWAY_BUBBLE_COPY['model-not-allowed']`：
 * 那句「这个模型官方暂未开放」**没有说是哪个** —— 而这正是用户
 * 反馈的原话「更详细的信息没有，比如：什么模型不存在？」。
 * 缺了模型名，用户在聊天界面里唯一能做的事就是回去猜。
 *
 * 三种形态各有各的话可说，少说一种都是把可执行信息丢掉：
 *   · 有模型名 + 有可用列表 → 告诉他换到哪个
 *   · 有模型名 + 列表为空   → 平台侧暂无可用模型（找运营，不是他能解决的）
 *   · 没有模型名            → 返回 null，由调用方退回静态文案，不编造
 */
export function buildModelNotAllowedCopy(
  rejected: string | null,
  available: string[] | null,
): string | null {
  if (!rejected) return null;

  if (available && available.length) {
    // 只列前 3 个：全量可能 20 个，气泡是给「下一步做什么」用的，不是清单。
    const shown = available.slice(0, 3).join('、');
    const more = available.length > 3 ? ` 等 ${available.length} 个` : '';
    return `⚠️ 模型「${rejected}」已不在官方可用范围。当前可用：${shown}${more}。`;
  }
  if (available && available.length === 0) {
    return `⚠️ 模型「${rejected}」已不在官方可用范围，且平台侧暂未返回任何可用模型`
      + '（这需要平台侧处理，不是你的设置问题）。';
  }
  return `⚠️ 模型「${rejected}」已不在官方可用范围，已为你打开处理方式。`;
}
