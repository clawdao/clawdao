/**
 * `server/session-custom-message.ts` —— **往会话 JSONL 追加一条 custom 消息**（文件级）。
 *
 * ⭐ v1.0.34 / plan 109。
 *
 * ## 为什么需要「文件级」这条路
 *
 * `pi-runtime.appendSessionCustomMessage` 走的是**内存里的活会话**
 * （`session.sendCustomMessage`）⇒ 好处是「会话正忙时排队到回合结束」
 * （不会把消息插到「assistant 工具调用」与「工具结果」中间 —— provider 会拒绝）。
 *
 * ⛔ 但它有个硬前提：**会话得在 `_employeeEntries` 里**。
 * ⇒ 侧写重启过、或这个会话**从未在本进程被 prompt 过** ⇒ 找不到 ⇒ 直接 `false`
 * ⇒ 通知**落不了盘** ⇒ 前端刷新后看不见。
 *
 * ⇒ 这里补一条**文件级**兜底：`SessionManager.appendCustomMessageEntry`
 * 直接往 JSONL 追加一条 `custom_message`。
 *
 * ## 安全性
 *
 * ⚠️ 只有在**会话不在内存表里**时才会走这条路 ⇒
 * **没有活回合持有这个文件** ⇒ 不会出现两个写者打架。
 *
 * @module server/session-custom-message
 */

import { existsSync } from 'node:fs';
import type { SessionManager } from '@earendil-works/pi-coding-agent';
// ⭐ plan 196 / P2-8 —— 会话文件的**唯一**打开入口（sessionDir 语义见该文件头注）。
import { openSessionFile } from './session-open';

/**
 * 往会话 JSONL 追加一条 custom 消息。
 *
 * @param file 会话 JSONL 的绝对路径。
 * @param customType 用途标识（重载时前端按它决定要不要渲染）。
 * @param text 正文。
 * @returns 是否真的落盘了（文件不存在 ⇒ false）。
 */
export function appendCustomMessageToFile(
  file: string,
  customType: string,
  text: string,
): boolean {
  if (!file || !existsSync(file)) return false;
  let manager: SessionManager | null = null;
  try {
    manager = openSessionFile(file);
    manager.appendCustomMessageEntry(
      customType,
      [{ type: 'text', text }],
      true,
    );
    return true;
  } catch (err) {
    console.warn('[session-custom-message] append failed:', err);
    return false;
  } finally {
    // ponytail: 释放 JSONL 句柄 —— 否则每次追加都漏一个 FD
    // （同类：clawdao-session-dispose-leak）。
    try {
      (manager as unknown as { dispose?: () => void } | null)?.dispose?.();
    } catch {
      /* best-effort */
    }
  }
}
