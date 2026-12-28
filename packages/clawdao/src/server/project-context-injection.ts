/**
 * `server/project-context-injection.ts` —— **项目上下文注入的会话级去重**（纯函数）。
 *
 * ⭐⭐⭐ v1.0.35 / plan 129 —— 为什么有这个模块（真机取证 2026-11-18）
 *
 * 用户 2026-11-18 提问：
 * > 「每轮固定注入的项目上下文 ≈ 14 KB/轮，唤醒消息里是不是可以不带上，
 * >   或者带个索引或指针就行吧」
 *
 * ⭐ **取证（`~/ClawDao/sessions/ceo/`，8 个最近会话，逐条 user 消息精确统计）**：
 *
 * | 口径 | 数值 |
 * |---|---|
 * | user 消息里带注入块的条数 | **25 / 25（100%）** |
 * | 单个注入块大小 | 7.1–8.2 KB（`MAX_FILE_CHARS = 8000` 的文档 + 技能清单 + cwd 规则） |
 * | 注入占 user 文本的比例 | **52% ~ 76%** |
 * | 8 个会话合计注入体积 | **198,489 B / 342,747 B = 57.9%** |
 *
 * ⚠️ **关键：同一份内容在同一个会话里被重复了 N 次**
 * （N = 该会话的 user 消息数）⇒ 一个 10 轮会话 = 10 份一模一样的 8 KB。
 *
 * ## ⭐⭐⭐ 为什么「每轮重发」是纯浪费
 *
 * ① 注入块在**第一轮**就已经进过上下文 ⇒ 后面每轮再发一遍**不增加任何信息**；
 * ② 它落在 **user 消息**里 ⇒ 每次都**重写**会话文件 ⇒ 磁盘与解析成本同步放大；
 * ③ 派工回报唤醒（plan 128）那一轮尤其冤：**系统自动续跑**，
 *    用户没说话，却要为一份已有的上下文再付一次钱。
 *
 * ## ⭐ 修法：**全量注入一次 + 之后只带指针**（用户提的「索引或指针」）
 *
 * ```
 * 第 1 轮：<project cwd="…">【完整文档正文】</project>   ← 全量
 * 第 2 轮：<project cwd="…">（已在上文注入，需要原文请 read 该文件）</project>  ← 指针
 * 第 N 轮：同上
 * ```
 *
 * ## 三条硬约束（**不许**为了省 token 破坏它们）
 *
 * | # | 约束 | 为什么 |
 * |---|---|---|
 * | 1 | ⭐ **cwd 边界规则每轮都带**（不指针化） | 它含**安全约束**（「写入必须拒绝 cwd 之外」）⇒ 压缩/遗忘后仍必须生效 |
 * | 2 | ⭐ **cwd 变了 ⇒ 全量重灌** | 用户切应用 ⇒ 新项目的文档必须进来 |
 * | 3 | ⭐ **压缩过后 ⇒ 全量重灌** | 压缩把上文摘要掉 ⇒ 指针会悬空 ⇒ 必须重新给原文 |
 *
 * ## ⭐ 为什么指针必须带**文件路径**
 *
 * 模型可能已经「忘了」上文那份（上下文长了 / 被压缩过）⇒
 * 指针里写清「要原文用 read 读哪个文件」⇒ **模型自己能补回来**
 * （`buildCwdRule` 里本来就要求「回答项目相关问题第一步先 read 项目文件」）。
 *
 * ## ⭐ 为什么指针**保留 `<project cwd=…>` 标签**
 *
 * web 侧的注入块剥离器（`packages/web/src/services/chat/injectedBlocks.ts`
 * 的 `stripHeadInjectedBlocks`）按 `<project cwd=` … `</project>` 切头
 * ⇒ 指针**必须**沿用同一对标签，否则用户气泡里会漏出注入内容。
 *
 * @module server/project-context-injection
 */

/** 一个会话的「项目上下文注入状态」。 */
export interface ProjectContextState {
  /** 已注入过**完整**项目上下文的 cwd。 */
  cwd?: string;
  /** 全量注入时用的是哪个项目文档（指针里写「原文在哪」）。 */
  docPath?: string;
  /**
   * ⭐ 压缩发生过 ⇒ 上文那份可能已被摘要掉 ⇒ 下一轮必须**全量重灌**。
   */
  stale?: boolean;
}

/** 注入模式。 */
export type ProjectContextMode = 'full' | 'pointer' | 'none';

/** 一次判定的结果。 */
export interface ProjectContextDecision {
  /** 要注入的块（`null` = 本轮不注入项目上下文）。 */
  block: string | null;
  /** 下一轮要记的状态。 */
  nextState: ProjectContextState;
  /** 本轮的模式（观测 / 守卫用）。 */
  mode: ProjectContextMode;
}

/**
 * ⭐ 指针文案（**必须保留 `<project cwd=…>` 标签** ⇒ web 剥离器依赖它）。
 *
 * @param cwd 项目根目录。
 * @param docPath 全量注入时用的项目文档路径（不知道时给 `undefined`）。
 */
export function buildProjectContextPointer(cwd: string, docPath?: string): string {
  const where = docPath
    ? `项目文档已在上文注入：${docPath}`
    : '项目上下文已在上文注入（未变化）';
  return (
    `<project cwd="${cwd}">\n` +
    `（${where} —— 需要原文请用 read 工具读该文件；项目目录规则见下）\n` +
    `</project>`
  );
}

/**
 * ⭐⭐⭐ **本轮该注入什么**（纯函数 ⇒ 可单测、可做 ABAB 变异）。
 *
 * @param opts.cwd        本轮的项目根（`undefined` = 无项目）。
 * @param opts.state      该会话上一次的注入状态。
 * @param opts.full       本轮**全量**块（首次 / cwd 变了 / 压缩后用）。
 * @param opts.fullDocPath 全量块对应的项目文档路径（指针里要用）。
 */
export function decideProjectContextInjection(opts: {
  cwd: string | undefined;
  state: ProjectContextState | undefined;
  full: string | null;
  fullDocPath?: string;
}): ProjectContextDecision {
  const { cwd, state, full, fullDocPath } = opts;

  // ① 没有项目 ⇒ 不注入。
  if (!cwd || !full) {
    return { block: null, nextState: {}, mode: 'none' };
  }

  // ② 本会话已经注入过同一个 cwd、且此后没被压缩 ⇒ **只带指针**。
  if (state?.cwd === cwd && !state.stale) {
    return {
      block: buildProjectContextPointer(cwd, state.docPath ?? fullDocPath),
      nextState: { ...state, cwd, docPath: state.docPath ?? fullDocPath },
      mode: 'pointer',
    };
  }

  // ③ 首次 / cwd 变了 / 压缩过了 ⇒ **全量注入**。
  return {
    block: full,
    nextState: { cwd, ...(fullDocPath ? { docPath: fullDocPath } : {}) },
    mode: 'full',
  };
}
