/**
 * memorySearchBridge.ts — 桌面对 `memory-search-request` 的应答
 *
 * 2026-11-30 记忆/梦境全链路审计修复。与 `memoryAddBridge.ts`（plan 075 W6）
 * 同构的 bus 往返：
 *   1. **Receive**：sidecar 在 ws bus 上发 `memory-search-request`
 *   2. **Execute**：`memv2_fts_search`（FTS5 + LIKE 兜底）+ 梦境日记候选匹配
 *   3. **Answer**：结果 JSON 序列化进 `data`，POST 回 sidecar
 *      `/api/desktop-command/result`（白名单只收 string ⇒ 复杂载荷走 JSON 字符串）
 *
 * ⚠️ 为什么必须由桌面端查：记忆存储（memories_v2）只能经 Tauri 命令访问，
 * sidecar 没有读取通道；梦境日记（DREAMS.md）同理在配置根目录。
 */

import { fetchWithAuth } from '../http/gatewayService';
import { memoryStorage } from '../memory/storage';
import { searchDreamCandidates } from '../memory/retrieval';

export interface MemorySearchRequestEvent {
  callId: string;
  query: string;
  limit?: number;
  type?: string;
  scope?: string;
}

/** 单条记忆检索结果（精简形态，只给 LLM 看的字段）。 */
export interface MemorySearchHit {
  id: string;
  type: string;
  scope: string;
  content: string;
  confidence: number;
  importance: number;
  createdAt: string;
}

/** 单条梦境候选（线索性质）。 */
export interface DreamSearchHit {
  text: string;
  durability: string;
  diaryDate: string | null;
}

/** 把结果回填给 sidecar。失败只记日志 —— sidecar 会自己超时兜底。 */
async function submitResult(
  callId: string,
  result: { ok: boolean; data?: string; error?: string },
): Promise<void> {
  try {
    const res = await fetchWithAuth('/api/desktop-command/result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callId, result }),
    });
    if (!res.ok) {
      console.warn(`[memorySearchBridge] 回填失败 HTTP ${res.status}（callId=${callId}）`);
    }
  } catch (err) {
    console.warn('[memorySearchBridge] 回填请求异常:', err);
  }
}

function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(v)));
}

/**
 * 处理一次记忆检索请求：FTS + 梦境候选 → 回填。
 *
 * 导出以便单测直接调用。
 */
export async function handleMemorySearchRequest(evt: MemorySearchRequestEvent): Promise<void> {
  const callId = evt?.callId;
  if (!callId || typeof evt.query !== 'string' || !evt.query.trim()) {
    if (callId) await submitResult(callId, { ok: false, error: '缺少 query' });
    return;
  }
  const query = evt.query.trim();
  const limit = clampInt(evt.limit, 1, 50, 10);
  try {
    // ── 1. memories_v2 FTS（与统一检索/FE memory_search 同一后端）───────
    const all = await memoryStorage.ftsSearch(query, Math.max(limit * 2, 20));
    const filtered = all
      .filter((m) => {
        if (evt.type && m.type !== evt.type) return false;
        if (evt.scope && m.scope !== evt.scope) return false;
        return true;
      })
      .slice(0, limit);
    const results: MemorySearchHit[] = filtered.map((m) => ({
      id: m.id,
      type: m.type,
      scope: m.scope,
      content: m.content,
      confidence: m.confidence,
      importance: m.importanceScore,
      createdAt: m.createdAt,
    }));

    // ── 2. 梦境日记候选（未扎根线索；失败静默——绝不影响主检索）────────
    let dreams: DreamSearchHit[] = [];
    try {
      const hits = await searchDreamCandidates(query, 5);
      dreams = hits.map((h) => ({
        text: h.candidate.text,
        durability: h.candidate.durability,
        diaryDate: h.diaryDate,
      }));
    } catch (err) {
      console.warn('[memorySearchBridge] dream candidates failed (non-fatal):', err);
    }

    await submitResult(callId, {
      ok: true,
      data: JSON.stringify({ results, dreams }),
    });
  } catch (err) {
    await submitResult(callId, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
