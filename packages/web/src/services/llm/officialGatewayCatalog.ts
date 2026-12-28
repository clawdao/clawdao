/**
 * 官方算力「模型目录」真值闭环（plan 070 · D1）
 *
 * ── 这个模块解决什么 ─────────────────────────────────────────────────────
 * 2026-10-18 实测事故：运营把平台侧的 `doubao-seed-1-6-251015` 换成了
 * `ERNIE-Bot-turbo`，客户端**每一轮仍在请求旧模型**（sidecar 日志可证），
 * 服务端回 404 `model_not_found`，而客户端把原因显示成「未知错误」。
 *
 * 根因不是「同步失败一次」，而是三件事叠在一起：
 *   ① 同步**只在 App 启动跑一次**（`App.tsx` bootstrap + 登录翻转重试）；
 *   ② 同步失败/返回空时**刻意保留旧列表**（`syncOfficialGatewayCatalog`），
 *      不报错、不提示；
 *   ③ 保留下来的旧列表会经 `providerSync` 写进 `~/.clawdao/models.json`，
 *      被 sidecar 当成**合法模型目录**热加载。
 * ⇒ 于是「本地缓存」事实上成了真值源，而它只在平台改模型那一刻开始过期。
 *
 * ⭐ 关键设计取舍：**不靠「同步成功」来保证正确，靠「同步失败要可见 +
 *   失败后可自愈」**。理由：同步是网络调用，任何「同步失败就不许发请求」
 *   的强策略，都会把一次抖动放大成官方算力整体不可用 —— 那比现在更糟。
 *   真正致命的是**陈旧且无声**，所以这里做的是：
 *     · 发送**前**按 TTL 校准（多数情况根本不会走到 404）
 *     · 真走到 404/403 且服务端回了可用清单 → **自愈并重试一次**
 *     · 目录陈旧时**标记 stale** 并向上暴露，而不是假装同步成功
 *
 * ── 为什么不在这里 dispatch Redux ────────────────────────────────────────
 * 本模块是**纯逻辑 + 一次网络读取**，不认识 store。落盘/落 store 由
 * `officialGatewayThunks.ts` 负责（它已经拥有 `syncOfficialGatewayEntry`），
 * 调用点（`llm-handler`）拿到的只是一个「本轮该用哪个模型」的判定。
 * 依赖方向：调用点 → 本模块 → `officialGateway.ts`（纯读取）。
 */

import {
  fetchOfficialModels,
  isOfficialGatewayEntry,
} from './officialGateway';
import type { ModelEntry } from './catalog';
import { extractGatewayErrorText } from './llmSetupPrompt';

/**
 * 目录校准的默认 TTL。
 *
 * ⚠️ 取 10 分钟而不是「每次请求都拉」：`/v1/models` 是一次带鉴权的网络往返，
 *   而 CEO 一个回合可能展开成**十几次**模型调用（计划 → 派工 → 每个员工 → 工具
 *   → 追问）。每次都拉会把一次目录校准变成十几次，收益却只有「秒级新鲜度」。
 *
 * ⚠️ 也不取「永远不拉」：那正是本次事故的成因 —— 平台改了模型，客户端
 *   要等到下次启动才知道。一个用户开着应用用了半小时，那半小时全是 404。
 *
 * 10 分钟的代价：改完模型后最多 10 分钟内还会撞一次 404 ——
 * 而这一撞会被 §2.2 的自愈接住并自动切过去，所以这个代价是有界的。
 */
export const OFFICIAL_CATALOG_TTL_MS = 10 * 60 * 1000;

/** 目录校准的结果。`stale` 是**独立于 ok 的第三个状态**。 */
export interface CatalogSnapshot {
  /** 本次是否拿到了一份可信的目录（`ok:false` 时 `models` 可能是上一次的旧值）。 */
  ok: boolean;
  /**
   * 手里这份目录有多旧：`false` = TTL 内的成功结果；
   * `true` = 拿不到新的，只能用缓存（**包括从来没有成功过一次**）。
   */
  stale: boolean;
  /** 当前可知的模型清单（可能是陈旧的）。 */
  models: string[];
  /** 最近一次**成功**同步的时刻（epoch ms）；从未成功过为 0。 */
  checkedAt: number;
  /** 最近一次失败的原因（可展示给用户）。 */
  error?: string;
}

/**
 * 进程内缓存。刻意**只存成功结果**。
 *
 * ⚠️ 为什么失败不写缓存：失败缓存会把「刚才失败过一次」变成 TTL 内的既定事实，
 *   于是恢复后仍要再等一个 TTL 才能拿到新目录 —— 把一次抖动放大成 10 分钟。
 *   失败只更新 `lastErrorAt`，让下一次调用立刻可以再试。
 */
let lastSuccess: { models: string[]; checkedAt: number } | null = null;
let lastFailure: { error: string; at: number } | null = null;

/** 仅测试用：清空进程内缓存，避免用例之间互相污染。 */
export function resetOfficialGatewayCatalogCache(): void {
  lastSuccess = null;
  lastFailure = null;
}

/**
 * 按 TTL 校准一次目录。**永不抛错**。
 *
 * @param opts.force 忽略 TTL 强制重拉（404 自愈路径用：那一刻必须拿到最新的）
 */
export async function ensureOfficialGatewayCatalog(
  opts: { force?: boolean; ttlMs?: number; now?: number } = {},
): Promise<CatalogSnapshot> {
  const now = opts.now ?? Date.now();
  const ttl = opts.ttlMs ?? OFFICIAL_CATALOG_TTL_MS;

  if (!opts.force && lastSuccess && now - lastSuccess.checkedAt < ttl) {
    return { ok: true, stale: false, models: lastSuccess.models, checkedAt: lastSuccess.checkedAt };
  }

  const result = await fetchOfficialModels();
  if (result.ok && result.models.length) {
    lastSuccess = { models: result.models, checkedAt: now };
    lastFailure = null;
    return { ok: true, stale: false, models: result.models, checkedAt: now };
  }

  // 失败：**不覆盖**上一次的成功结果（用户的目录选择不该被一次抖动清空），
  // 但必须把「这份是旧的」如实标出来。
  lastFailure = { error: result.error ?? '未知原因', at: now };
  return {
    ok: false,
    stale: true,
    models: lastSuccess?.models ?? [],
    checkedAt: lastSuccess?.checkedAt ?? 0,
    error: result.error,
  };
}

/**
 * 把「本轮要用的模型」与「平台当前的目录」对一次账（纯函数）。
 *
 * ⭐ 为什么是**纯函数**而不是直接改 store：它要同时服务两条路径
 *   （发送前预判、404 后自愈），两条都要能单测，且都不该有副作用。
 *   真正落 store 由调用方按需决定 —— 发送前预判只需**本轮**换模型，
 *   而把目录同步回 store 已经在 `syncOfficialGatewayCatalog` 里做过了。
 *
 * @returns `switched=false` 表示原模型仍在目录内（正常路径，无需任何动作）
 */
export function reconcilePinnedModel(
  entry: ModelEntry | null | undefined,
  models: string[],
  current: string,
): { model: string; switched: boolean; from?: string; to?: string } {
  const list = (models ?? []).filter((m) => typeof m === 'string' && m.trim());
  if (!list.length) {
    // 目录为空 ⇒ **什么都判断不了**。刻意不返回 switched=true：
    // 「平台说目录是空的」不等于「你选错了」，此时换成一个未知模型
    // 只会把一次可诊断的失败换成一个不可诊断的失败。
    return { model: current, switched: false };
  }
  if (!current || list.includes(current)) {
    return { model: current || list[0], switched: false };
  }
  // ⭐ 换到目录里的**第一个**而不是「最接近的」：条目顺序即平台给的白名单顺序
  //   （`buildModelsList` 按 `listAllowedModels` 的白名单顺序返回），
  //   它是运营对「同档位换模」的显式排序，比任何本地相似度猜测都可信。
  const next = list[0];
  return { model: next, switched: true, from: current, to: next };
}

/**
 * 这次失败是不是「模型不可用」？（plan 070 §2.2 自愈的触发条件）
 *
 * ⚠️ 刻意**只认错误码**，不按文案猜。理由与 `GATEWAY_ERROR_REASONS` 那段注释同源：
 *   文案一改就静默失效，而 `model_not_found` / `model_not_in_allowlist`
 *   在响应体里是**稳定字段**。
 *
 * ⚠️ 但 `model_not_found` 也是 OpenAI / Anthropic 的**官方码**（Δ177 的撞名），
 *   所以这个判定**只回答「是不是模型问题」**，不回答「是谁的模型」——
 *   归因仍然由 `isOfficialGatewayEntry` 决定，调用点必须两个都判。
 */
export function isModelUnavailableFailure(input: unknown): boolean {
  const text = extractGatewayErrorText(input);
  if (!text) return false;
  return (
    text.includes('model_not_found') ||
    text.includes('model_not_in_allowlist') ||
    // code 在某些传输层会被丢掉，只剩文案（Δ218 记录过这一族）
    /模型不可用\s*[:：]/.test(text) ||
    /模型不在可用范围内\s*[:：]/.test(text)
  );
}

/** 这次解析到的条目是不是官方网关？（自愈只在官方网关上做） */
export function shouldSelfHealModel(entry: ModelEntry | null | undefined): boolean {
  return isOfficialGatewayEntry(entry);
}
