/**
 * services/chat/send-guard.ts — v1.0.34 / plan 105
 *
 * ## 为什么要这个模块
 *
 * 真机 2026-11-10 10:22（员工会话页）：用户点了一次「发送」，侧写侧写抓到
 * **9 毫秒内 7 次 payload 逐字相同的 `POST /api/employee/<id>/prompt`**
 * （`~/.clawdao/logs/agent-server.log`）⇒ 一次用户意图派发了 **7 条完整回合**
 * ⇒ sidecar 卡死、客户端卡死，只能重启。
 *
 * ⭐ 根因不是「用户手抖」：**发送路径上没有任何地方保证「一次意图 ⇒ 一次派发」**。
 * 任何重入（双击 / 重渲染 / 回声 / 目标延续 / 重试 / 未来的任何新调用点）
 * 都会**再发一条完整回合**。
 *
 * ⇒ 这里给出**与触发源无关**的兜底：**幂等闸门**。
 *
 * ## 契约
 *
 * - `begin(sessionId, fingerprint)`：
 *   - 同会话 + **同一 fingerprint 正在飞** ⇒ `{ proceed: false, reason: 'duplicate' }`
 *     （⇒ 调用方**不许**再发一条）；
 *   - 同会话 + **不同 fingerprint** ⇒ `{ proceed: true }`
 *     （⇒ 用户 legitimately 追加问题 ⇒ 放行，走 SDK 的 followUp 队列）；
 *   - 该会话没有在飞的相同 fingerprint ⇒ `{ proceed: true }` 并登记。
 * - `end(sessionId, fingerprint)`：这一轮**派发完成**后释放
 *   （⇒ 之后用户可以再发同样的内容）。
 *
 * ⚠️ 闸门只覆盖「**派发之前**」那段窗口（图片落盘 / 召回 / 记忆注入）。
 * 回合**已经在跑**时的同内容重发，由注册表按 fingerprint 拦
 * （`chatTaskRegistry.hasLiveTurnWithFingerprint`）—— 两段拼起来才是完整防线。
 *
 * ## 为什么做成纯模块（不 import React / Redux）
 *
 * ① 可单测（不依赖渲染环境）；② 可以在**任何**调用点用（CEO 页 / CLI / 未来新路径）；
 * ③ 生命周期跟着「回合」而不是「组件」走 —— 组件卸载不该让闸门失效。
 */

/** 一次发送的**内容指纹**。 */
export type SendFingerprint = string;

export interface SendGuardDecision {
  /** true = 放行；false = 判重（调用方必须放弃这次发送）。 */
  proceed: boolean;
  /** 判重原因（仅在 `proceed === false` 时有值）。 */
  reason?: 'duplicate';
  /** 该会话当前在飞的 fingerprint 数量（诊断用）。 */
  inflight?: number;
}

/**
 * FNV-1a 32bit ×2 —— 轻量、非密码学、够用。
 * ⚠️ 不要换成 crypto：这里要的是「同样的内容 ⇒ 同样的串」，不是抗碰撞。
 */
function fnv1a(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * 内容指纹 = **归一化后的文本** + **附件 id 集合**。
 *
 * - 归一化：去首尾空白 + 连续空白折叠 ⇒ 「同一句话多敲了个空格」不算新消息；
 * - 附件 id 参与指纹 ⇒ 同一段文字 + 不同的图 = 不同的意图（不该被判重）。
 */
export function fingerprintOf(text: string, attachmentIds: readonly string[] = []): SendFingerprint {
  const normalizedText = (text ?? '').trim().replace(/\s+/g, ' ');
  const normalizedAtts = [...(attachmentIds ?? [])].filter(Boolean).sort().join('|');
  const raw = `${normalizedText}::${normalizedAtts}`;
  const a = fnv1a(raw, 0x811c9dc5);
  const b = fnv1a(raw, 0x9e3779b9);
  return `${a.toString(36)}-${b.toString(36)}-${raw.length.toString(36)}`;
}

/**
 * 幂等闸门（进程级单例语义，但**每个测试自己 new 一个**避免互相污染）。
 */
export class SendGuard {
  /** sessionId → 该会话当前在飞的 fingerprint 集合。 */
  private inflight = new Map<string, Set<SendFingerprint>>();

  /**
   * 尝试占用一次发送。
   *
   * @param sessionId 目标会话（草稿态用稳定的占位串）
   * @param fingerprint 内容指纹
   */
  begin(sessionId: string, fingerprint: SendFingerprint): SendGuardDecision {
    const key = sessionId ?? '__default__';
    let set = this.inflight.get(key);
    if (!set) {
      set = new Set<SendFingerprint>();
      this.inflight.set(key, set);
    }
    if (set.has(fingerprint)) {
      // ⭐ 同一内容正在飞 ⇒ 判重（**不再发第二条**）。
      return { proceed: false, reason: 'duplicate', inflight: set.size };
    }
    set.add(fingerprint);
    return { proceed: true, inflight: set.size };
  }

  /** 释放一次占用（这一轮派发完成 / 失败收尾时调用）。 */
  end(sessionId: string, fingerprint: SendFingerprint): void {
    const key = sessionId ?? '__default__';
    const set = this.inflight.get(key);
    if (!set) return;
    set.delete(fingerprint);
    if (set.size === 0) this.inflight.delete(key);
  }

  /** 释放该会话的全部占用（会话被删除 / 组件卸载时用）。 */
  endSession(sessionId: string): void {
    this.inflight.delete(sessionId ?? '__default__');
  }

  /** 某个 fingerprint 当前是否在飞。 */
  isInFlight(sessionId: string, fingerprint: SendFingerprint): boolean {
    return this.inflight.get(sessionId ?? '__default__')?.has(fingerprint) ?? false;
  }

  /** 该会话当前在飞的数量（诊断用）。 */
  inflightCount(sessionId: string): number {
    return this.inflight.get(sessionId ?? '__default__')?.size ?? 0;
  }

  /** 清空（测试用）。 */
  reset(): void {
    this.inflight.clear();
  }
}

/** 生产单例。 */
export const sendGuard = new SendGuard();
