/**
 * modelPin.ts —— 「这一轮到底用哪个模型」的唯一推导口。
 *
 * ⭐ v1.0.33 / fix-37 —— 从 `services/adapters/agent-server.ts` 抽出来的，
 * 因为那个文件**已经贴着 800 行硬门槛**（777 → 本轮改动后 811 ⇒ 越界），
 * 而「本轮 pin 与网关令牌必须同源」这条不变量值得有自己的位置 + 自己的守卫。
 *
 * ── 为什么要「按轮」推导 ────────────────────────────────────────────────
 *   会话创建时的 pin（`CreateAgentServerSessionOptions.modelProvider/modelName`）
 *   是**兜底**；真正生效的是每一轮从 `PromptOptions` 带下来的那个
 *   （派工路会在每轮解析一次员工的模型 —— 员工换了模型 / 老板换了模型都要生效）。
 *   ⇒ sidecar 的会话指纹 `sessionFingerprint(tools, cwd, systemPrompt, shell)`
 *     **不含模型** ⇒ 换模型不会重建会话 ⇒ 只能靠「每轮带 pin」让 sidecar 的
 *     pre-prompt re-pin（`needsModelRepin`）把模型收敛过来。
 *
 * ── ⭐ 为什么「网关令牌」必须跟着**本轮** pin 走 ─────────────────────────
 *   sidecar 的官方网关凭证闸门（plan 065 Δ282）判的是**请求的 provider**
 *   （`req.modelProvider`）⇒ 渲染侧取令牌的判据也必须是**这一轮**的 provider。
 *   若还用会话创建时捕获的那个 ⇒ 会出现
 *   「**pin 指向网关、令牌却没带**」⇒ 401，
 *   症状是「员工突然不干活」而不是「请重新登录」（最难查的一类）。
 *
 * 纯函数 ⇒ 可单测、可做 ABAB 变异。
 */

/** 一份模型 pin（provider wire id + 模型名）。 */
export interface ModelPin {
  /**
   * sidecar 的 `modelProvider` —— **wire id**（如 `minimax-cn`），
   * 不是 `ModelEntry.id`（那带时间戳后缀，sidecar 目录里没有）。
   */
  modelProvider?: string;
  /** 具体模型名。 */
  modelName?: string;
}

/**
 * 推导**本轮生效**的 pin：本轮给的优先，没给就用会话创建时的。
 *
 * @param turn   本轮的 pin（`PromptOptions` 里的那份，可能为空）
 * @param session 会话创建时的 pin（兜底）
 */
export function effectiveModelPin(turn: ModelPin | undefined, session: ModelPin): ModelPin {
  return {
    modelProvider: turn?.modelProvider ?? session.modelProvider,
    modelName: turn?.modelName ?? session.modelName,
  };
}
