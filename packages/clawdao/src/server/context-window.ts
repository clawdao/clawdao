/**
 * `server/context-window.ts` —— **上下文窗口的唯一解析实现**（v1.0.39 / plan 171 D1②）。
 *
 * ## 它解决什么（170 §1.3 / 171 §1 E1）
 *
 * 取证坐实的一条链路：
 *
 * ```js
 * // SDK `core/provider-composer.js::modelFromJson`（0.80.10 与 1.3.0 逐字一致）
 * contextWindow: definition.contextWindow ?? 128000,
 * ```
 *
 * ⇒ **没有声明窗口的模型一律被当成 128k** ⇒ 本地模型（真实窗口常常只有
 * 32k~64k）被按 128k 发请求 ⇒ provider 直接 400 ⇒ 170 §3 的「永久卡死」。
 *
 * ## ⭐ 三条分支（缺一条就是假修复）
 *
 * | 分支 | 判据 | 结果 |
 * |---|---|---|
 * | **真值** | 声明了 / 内置目录有 / 已知模型窗口表有 | 用它（与今天逐字一致） |
 * | **保守兜底** | 上面全 miss **且** provider 是**本地** | `CONSERVATIVE_LOCAL_CONTEXT_WINDOW` |
 * | **保持原样** | 上面全 miss **且** provider 是**远程** | `undefined` ⇒ SDK 仍兜底 128000 |
 *
 * ⚠️ **远程分支必须保持 `undefined`**：内置 26 个 provider 的远程模型今天
 * 走的**就是**这条 `?? 128000` 兜底路径（`pi-runtime.ts` 里那两条历史注释
 * 讲的就是这件事）⇒ 把全局兜底改小会把远程模型也保守化 ⇒ **功能回退**。
 *
 * ## 单一机制（coding-standards §10）
 *
 * 「窗口怎么解析」只有这一个实现；调用方（`syncModelsJson`）只负责把
 * **数据源**取出来传进来（内置目录查询 / 已知模型窗口表查询）。
 *
 * @module server/context-window
 */

/**
 * provider 类别（渲染层 `ModelEntry.category` 的镜像）。
 *
 * ⚠️ 只有 `'local'` 会走保守兜底；其余（含 `undefined`）一律按远程处理
 *    ⇒ 与今天逐字一致（老渲染层 / 手写 `models.json` 不会被动到）。
 */
export type ProviderKind = 'api' | 'cloud' | 'remote' | 'local';

/**
 * ⭐ **本地模型的保守兜底窗口**（tokens）。
 *
 * ## 为什么是 32768
 *
 * 170 §5 D1 已定的口径：本机 ollama 的历史真值；170 又把运行时抬到了 65536
 * ⇒ 取 32768 仍安全，只是不会一次吃满。
 *
 * ## ⚠️ 这个字面量**只允许出现在本文件**
 *
 * 守卫：`__tests__/context-window-resolution.test.ts`（剥注释后扫全仓源码，
 * 任何别的文件再写一份同样的默认窗口 ⇒ 变红）。
 */
export const CONSERVATIVE_LOCAL_CONTEXT_WINDOW = 32_768;

/** 窗口的来源（用于展示侧标注「用户声明 / 保守兜底」）。 */
export type ContextWindowSource = 'declared' | 'builtin' | 'known' | 'conservative' | 'unknown';

export interface ContextWindowResolution {
  /**
   * 解析出的窗口（tokens）。
   *
   * `undefined` = **不知道** ⇒ 交回 SDK 兜底（`?? 128000`）。
   */
  contextWindow?: number;
  /** 来源（`unknown` ⇒ 没解析出来）。 */
  source: ContextWindowSource;
}

export interface ResolveContextWindowInput {
  /**
   * 用户**显式声明**的窗口（渲染层 `modelMeta[modelId].contextWindow`）。
   *
   * ⚠️ 只要是**数字**就算「声明了」（含 0 / 负数）⇒ 原样带出 ⇒ SDK 侧照旧
   *    抛 `invalid contextWindow`（不静默改写今天的语义）。
   */
  declaredContextWindow?: number;
  /** provider 类别；只有 `'local'` 走保守兜底。 */
  providerKind?: ProviderKind;
  /** 内置目录真值（`plan 072 A1` 的纯内置目录查询结果）。 */
  builtinContextWindow?: number;
  /** 已知模型窗口真值表的结果（`known-model-windows.ts`）。 */
  knownContextWindow?: number;
}

/**
 * ⭐ **上下文窗口的唯一解析实现**。
 *
 * 优先级（与今天逐字一致）：
 * `声明` → `内置目录真值` → `已知模型窗口真值` → （本地 ⇒ 保守兜底 / 远程 ⇒ 不知道）
 */
export function resolveContextWindow(input: ResolveContextWindowInput): ContextWindowResolution {
  const declared = input.declaredContextWindow;
  if (typeof declared === 'number') {
    return { contextWindow: declared, source: 'declared' };
  }

  const builtin = input.builtinContextWindow;
  if (typeof builtin === 'number' && builtin > 0) {
    return { contextWindow: builtin, source: 'builtin' };
  }

  const known = input.knownContextWindow;
  if (typeof known === 'number' && known > 0) {
    return { contextWindow: known, source: 'known' };
  }

  // ⚠️ 远程（含「类别未知」）⇒ 保持今天的 `undefined`
  //    ⇒ SDK 仍兜底 128000 ⇒ **远程模型逐字不变**。
  if (input.providerKind === 'local') {
    return { contextWindow: CONSERVATIVE_LOCAL_CONTEXT_WINDOW, source: 'conservative' };
  }

  return { source: 'unknown' };
}
