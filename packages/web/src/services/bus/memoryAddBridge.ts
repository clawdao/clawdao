/**
 * memoryAddBridge.ts — 桌面对 `memory-add-request` 的应答
 *
 * v1.0.33 / plan 075 W6
 *
 * 与 `installAppBridge.ts` / `createEmployeeBridge.ts` 同构的 bus 往返：
 *   1. **Receive**：sidecar 在 ws bus 上发 `memory-add-request`
 *   2. **Execute**：调 `memoryManager.add()`（= 桌面端 `memory_add` 工具
 *      用的**同一条**写入路径 ⇒ 校验/去重/TTL 规则完全一致）
 *   3. **Answer**：把结果 POST 回 sidecar `/api/desktop-command/result`
 *
 * ⚠️ 为什么必须由桌面端写：记忆存储（memories_v2）只能经 Tauri 命令
 * `memv2_upsert` 访问 ⇒ sidecar 没有写入通道。
 */

import { fetchWithAuth } from '../http/gatewayService';
import { memoryManager } from '../memory/manager';

export interface MemoryAddRequestEvent {
  callId: string;
  content: string;
  type?: string;
  scope?: string;
  priority?: string;
  subject?: string;
  predicate?: string;
  tags?: string[];
  confidence?: number;
  importance?: number;
}

/** 把结果回填给 sidecar。失败只记日志 —— sidecar 会自己超时兜底。 */
async function submitResult(
  callId: string,
  result: { ok: boolean; id?: string; error?: string },
): Promise<void> {
  try {
    const res = await fetchWithAuth('/api/desktop-command/result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callId, result }),
    });
    if (!res.ok) {
      console.warn(`[memoryAddBridge] 回填失败 HTTP ${res.status}（callId=${callId}）`);
    }
  } catch (err) {
    console.warn('[memoryAddBridge] 回填请求异常:', err);
  }
}

/**
 * 处理一次记忆写入请求：写入 → 回填。
 *
 * 导出以便单测直接调用。
 */
export async function handleMemoryAddRequest(evt: MemoryAddRequestEvent): Promise<void> {
  const callId = evt?.callId;
  if (!callId || typeof evt.content !== 'string' || !evt.content.trim()) {
    if (callId) await submitResult(callId, { ok: false, error: '缺少 content' });
    return;
  }
  try {
    const memory = await memoryManager.add({
      type: (evt.type ?? 'fact') as never,
      content: evt.content.trim(),
      scope: (evt.scope ?? 'global') as never,
      // ⚠️ scopeOwner 由桌面端裁决（谁在写）⇒ 这里不给 agent/session scope
      //   兜底 owner，交给 memoryManager 侧校验。
      scopeOwner: undefined,
      subject: evt.subject,
      predicate: evt.predicate,
      tags: evt.tags,
      source: 'tool_write',
      priority: (evt.priority ?? 'short_term') as never,
      confidence: evt.confidence,
      importanceScore: evt.importance,
    } as never);
    await submitResult(callId, { ok: true, id: memory.id });
  } catch (err) {
    await submitResult(callId, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
