/**
 * 「没有可用的模型」时**到底缺什么** —— 状态机（2026-10-11）。
 *
 * ⚠️ 为什么单独成文件：`llmSetupPrompt.ts` 已有 800 行的**硬阻断**阈值
 *   （`scripts/check-file-length.mjs`，ts 类 hard=800），本函数约 110 行，
 *   塞回去会让那个文件变成 807 行 —— 整仓 lint 直接红。
 *   ⇒ 按仓里既有习惯拆成小而专的模块，而不是去抬阈值
 *   （抬阈值会让下一个文件继续长）。
 *
 * ── 依赖方向 ───────────────────────────────────────────────────────────
 *   本文件 → `llmSetupPrompt`（取 `LlmSetupReason` 与 `GATEWAY_BUBBLE_COPY`）
 *   **单向**。反向绝不能有：`officialGateway.ts` 已经 import `llmSetupPrompt`
 *   （理由见那里的注释：反过来会成环）。所以调用方**直接从本文件**导入
 *   `diagnoseNoUsableModel`，而不是经由 `llmSetupPrompt` re-export
 *   （re-export 会把两个模块绑成一个环）。
 */
import type { LlmSetupReason } from './llmSetupPrompt';
import { GATEWAY_BUBBLE_COPY } from './llmSetupPrompt';

/**
 * 「没有可用的模型」时**到底缺什么** —— 状态机入口（2026-10-11）。
 *
 * ── 缺陷（先于本函数存在）───────────────────────────────────────────────
 *   `llm-handler.ts` 与 `SessionPanel` 各自写死了一句：
 *     「❌ 还没有可用的模型，已为你打开登录 / 配置引导。」
 *   而用户**当前就是登录态**（官方算力余额、DAO 都读得到）。
 *   ⇒ 界面让一个已登录用户去「登录」。这类话术不是「不够友好」，
 *     是**把确定知道的事说成不知道**（Δ47/Δ70 同一条纪律）。
 *
 * ── 为什么这件事以前做不了，现在能做 ────────────────────────────────────
 *   当年 `LlmSetupReason` 只覆盖**服务端错误码**（401/403/429/503…），
 *   「本地压根没有可解析的条目」这一支只能落到 `no-model`。
 *   现在下面这些事实**客户端全都读得到**：
 *     · 模型条目与激活位（`modelState`，单一真值源）
 *     · 登录态（`accountBridge`）
 *     · 官方算力余额与目录同步结果（`officialGatewaySlice`）
 *   ⇒ 把它们收进**一个**函数，两个界面共用（§10 单一机制）。
 *
 * ⚠️ 判据顺序是承重的：**先看有没有条目，再看是不是官方算力挡的路**。
 *   一个连条目都没有的用户，说「你的算力用完了」是纯噪音。
 */
export interface NoUsableModelDiagnosisInput {
  /** 模型条目 + 激活位（modelState） */
  entries?: Array<{ type?: string; enabled?: boolean; category?: string; id?: string }>;
  activeModelIds?: Record<string, string | null> | null;
  /** 是否已登录 DDN 账号 */
  loggedIn?: boolean;
  /** 官方算力账本（`officialGateway.balance`；null = 读不到） */
  balance?: { available?: number | null; dailyCap?: number | null; dailyUsed?: number | null } | null;
  /** 官方算力目录同步的归因（`officialGateway.syncReason`） */
  gatewaySyncReason?: LlmSetupReason | null;
}

export interface NoUsableModelDiagnosis {
  reason: LlmSetupReason;
  /** 给用户看的一句话：说**具体缺什么**，而不是「去配置引导」 */
  copy: string;
}

export function diagnoseNoUsableModel(
  input: NoUsableModelDiagnosisInput,
): NoUsableModelDiagnosis {
  const entries = input.entries ?? [];
  const activeLlmId = input.activeModelIds?.llm ?? null;

  // ① 真的一个可用的 llm 条目都没有 —— 只有这一种情况才该说「去配模型」
  const usableLlm = entries.some(
    (e) => e.type === 'llm' && e.enabled,
  );
  if (!usableLlm) {
    return {
      reason: 'no-model',
      copy: input.loggedIn
        ? '❌ 还没有配置任何可用模型，请添加一个模型或 API Key 后重试。'
        : '❌ 还没有可用模型。请先登录，再添加一个模型或 API Key。',
    };
  }

  // ② 有条目、激活位指着官方算力 —— 那么「不可用」的原因在算力/网关那一侧，
  //    说「去配模型」会把用户引向一个**他已经做完**的动作。
  if (isOfficialGatewayEntryId(activeLlmId)) {
    if (input.gatewaySyncReason) {
      return {
        reason: input.gatewaySyncReason,
        copy: GATEWAY_BUBBLE_COPY[input.gatewaySyncReason]
          ?? '⚠️ 官方算力暂时不可用（平台侧问题），已为你打开说明。',
      };
    }
    if (input.loggedIn === false) {
      return {
        reason: 'no-login',
        copy: '❌ 你开启了官方算力但还没登录亿检链账号，登录后即可直接用赠送额度。',
      };
    }
    const available = input.balance?.available;
    if (available === 0) {
      return {
        reason: 'balance-exhausted',
        copy: '⚠️ 你的官方算力已用完，已为你打开处理方式。',
      };
    }
    if (input.balance?.dailyCap != null && input.balance.dailyCap > 0
      && input.balance.dailyUsed != null && input.balance.dailyUsed >= input.balance.dailyCap) {
      return {
        reason: 'daily-cap',
        copy: '⚠️ 今天的算力用完了（明天自动恢复），已为你打开处理方式。',
      };
    }
    if (available === null || available === undefined) {
      // 读不到 ≠ 没有。按 Δ70 绝不能显示成 0。
      return {
        reason: 'gateway-unavailable',
        copy: '⚠️ 暂时读不到你的官方算力余额（平台侧问题），已为你打开说明。',
      };
    }
    return {
      reason: 'unknown',
      copy: '⚠️ 官方算力暂时没有可用的模型，已为你打开说明。',
    };
  }

  // ③ 有可用条目、激活位也不是网关 —— 那问题多半出在凭证/网络，
  //    同样不该说「去配模型」。
  return {
    reason: 'no-api-key',
    copy: '❌ 模型已配置，但没有可用的 API Key，请检查密钥后重试。',
  };
}

/** 官方网关条目 id（与 `officialGateway.ts` 同源；此处避免循环 import 只取常量语义）。 */
function isOfficialGatewayEntryId(id: string | null | undefined): boolean {
  return id === 'api-llm-ddn-official';
}
