/**
 * alwaysApproveSync.ts — v1.0.33：「始终授权」🔓 的**实时**同步通道。
 *
 * ## 为什么需要这个模块
 *
 * 用户实测（2026-10-25）：「授权是选中状态，但是仍然提示没有开启「始终授权」」。
 *
 * 取证（`~/ClawDao/sessions/ceo/ceo-1792902787233-1.jsonl`）：
 *   - 07:09:30Z / 07:10:33Z / 07:11:36Z ⇒ 三次「审批超时（60s 无响应）」
 *   - 08:50:25Z 用户发新回合 ⇒ 08:50:31.630（**+1ms**）第一次 bash 就成功
 *     ⇒ 新回合的授权是好的 ⇒ **开关本身没坏**
 *
 * ⇒ 断链点是**时序**：sidecar 只在**回合开始**时读一次授权态
 *   （`promptEmployee` → `setApprovalContext`）⇒ 用户在回合**进行中**
 *   打开开关 ⇒ sidecar 毫不知情 ⇒ 本回合继续弹审批 ⇒ 连 3 次超时 ⇒
 *   熔断 ⇒ CEO 回话「请开启始终授权」—— 而按钮明明是亮的。
 *
 * ⇒ 这里把「用户意图」**立刻**送到 sidecar ⇒ **当前回合立刻放行**。
 *
 * ## 为什么不放在 slice 里
 *
 * redux 只管**渲染层**的状态；sidecar 才是真正执行审批门的一方 ⇒ 必须
 * 有一条**出网**的通道。slice 的 reducer 是纯函数，不该做 IO ⇒ 单独成模块。
 *
 * ## 失败怎么办
 *
 * 同步失败**不阻塞 UI**（本地 redux 已经是最新的）⇒ 只记 warn。
 * ⭐ 兜底：**下一回合**开始时前端仍会把 `alwaysApprove` 放进 prompt body
 *   ⇒ 下一回合一定正确（这条老机制本来就有效）。
 */
import { postSidecarJson } from '../http/sidecarPost';

/** sidecar 侧「实时改授权态」的端点。 */
export const ALWAYS_APPROVE_ENDPOINT = '/api/approval/always-approve';

/**
 * 把某个会话的「始终授权」开关同步给 sidecar。
 *
 * @param sessionKey sidecar 认的会话 key（用 `alwaysApproveSessionKey()` 算）。
 * @param always true = 放行全部受限工具；false = 恢复逐次询问。
 * @returns 是否同步成功（失败不抛，只返回 false）。
 */
export async function syncAlwaysApprove(sessionKey: string, always: boolean): Promise<boolean> {
  if (!sessionKey) {
    console.warn('[alwaysApprove] 没有 sessionKey，跳过同步');
    return false;
  }
  try {
    const res = await postSidecarJson(ALWAYS_APPROVE_ENDPOINT, { sessionKey, always });
    if (!res.ok) {
      // ⚠️ 不抛：UI 的本地状态已经更新了；下一回合的 body 仍会带上正确值。
      console.warn('[alwaysApprove] 同步失败（当前回合可能仍会弹审批）:', res);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[alwaysApprove] 同步异常:', err);
    return false;
  }
}
