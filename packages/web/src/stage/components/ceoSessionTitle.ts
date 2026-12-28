/**
 * ceoSessionTitle.ts — CEO 会话**展示名**的纯函数（v1.0.33 / fix-36）。
 *
 * ⭐⭐⭐ 这个文件存在的理由 = 「重命名按钮点了没反应」的**根因就在展示名这一层**，
 *   而它原本埋在 1200+ 行的 `right-panel.tsx` 里 ⇒ 既没法单独测、也没法单独复用。
 *   ⇒ 抽成**零 React / 零 store** 的纯函数模块，守卫才能**行为级**断言
 *     「用户起的名必须赢过派生名」（而不是去 grep 源码里有没有某个字符串）。
 *
 * ── 展示名优先级链（4 步）─────────────────────────────────────────────
 *   ① `session.customTitle` —— 用户**手动重命名**的标题，**逐字**取胜。
 *   ② 首条用户消息（clean + 截断）。
 *   ③ 首条 CEO 消息（会话以 IM 驱动的回复开头时才会走到）。
 *   ④ `session.title`（建会话时自动播种的占位标题「新会话 MM/DD HH:MM」）。
 *
 * ── ⭐⭐⭐ 为什么 ① 与 ④ 必须分成两个字段（这就是本次事故）────────────────
 *   此前 `session.title` **一个字段扛了两种语义**：
 *     · 建会话时自动播种的占位标题（「新会话 10/28 09:23」）；
 *     · 用户手动重命名后的标题（`renameSession` reducer 写的）。
 *   而展示名又优先用「首条用户消息」派生 ⇒ **手动改的名字被彻底盖掉**：
 *   用户点重命名 → 输入 → Enter ⇒ Redux 里 `title` 确实变了，
 *   但**重新渲染后显示的还是派生名** ⇒ 看起来就是「按钮完全没反应」。
 *   ⇒ 现在把「用户起的名」单独放进 `customTitle`（只有它才代表
 *     「用户显式命名过」）⇒ ① 优先、④ 只在没有消息时兜底。
 *
 * ── 为什么不能照抄员工侧的 `SessionPanel.resolveDisplayName` ──────────
 *   它是「`session.title` 优先」—— 因为**员工侧**的 `session.title`
 *   只在用户改名时才有值，从来不播种占位标题 ⇒ 两边字段语义不同，
 *   照抄会把「新会话 10/28 09:23」永远显示在 CEO 列表上（v1.0.32 的
 *   「用首条用户消息派生标题」直接回退）。
 */
import { cleanAndTruncate } from '../../components/SessionPanel/derive';
import { stripAllInjectedBlocks } from '../../services/chat/injectedBlocks';
import type { CeoChatSession } from '../../store/slices/ceoChat.slice';

/**
 * 从一条 user 消息里取出「可当标题用」的文本。
 *
 * ⚠️ sidecar 会给**每一条** CEO user 消息前面注入一段 project-context
 *   （`<project cwd="…">` + `<context from …>`，~1KB XML 味文本）
 *   ⇒ 不剥掉的话，恢复出来的会话标题会集体读成 `<project cwd="…"> …`。
 *   （2026-09-08 的老 bug 2 就是这个。）
 *
 * ⭐ v1.0.33 / fix-41 —— **尾部**还有按需层技能详解等注入块 ⇒ 一并剥
 * （真机：958 条 user 消息里 47 条带「本轮相关技能详解」）。
 *
 * ⚠️ 纯 system 轮次（只有注入块、没有真实输入）⇒ 返回 ''，交给下一条。
 */
export function userMessageTitle(m: CeoChatSession['messages'][number]): string {
  const raw = (m.content || '').trim();
  if (!raw) return '';
  const cleaned = stripAllInjectedBlocks(raw);
  if (!cleaned) return '';
  // 标题 = 真实输入的第一段（SessionPanel 的约定）。
  return cleaned.split(/\n\s*\n/)[0]?.trim() || cleaned;
}

/**
 * CEO 会话的展示名（会话列表里的那行字）。
 *
 * ⚠️ **不要**在这里调 `renameSession` —— 派生名只用于**显示**，
 *   写进状态的是用户自己起的那个名字（`customTitle`）。
 */
export function deriveCeoTitle(session: CeoChatSession): string {
  // ① 用户手动起的名 —— 最高优先级，逐字取胜（fix-36 的核心修复）。
  const custom = (session.customTitle || '').trim();
  if (custom) return custom;

  // ② 首条用户消息（剥掉注入的 project-context）。
  for (const m of session.messages) {
    if (m.role !== 'user') continue;
    const t = userMessageTitle(m);
    if (t) {
      const cleaned = cleanAndTruncate(t);
      if (cleaned) return cleaned;
    }
  }

  // ③ 首条 CEO 消息（会话以 IM 驱动的回复开头时才会走到）。
  for (const m of session.messages) {
    if (m.role !== 'ceo') continue;
    const t = (m.content || '').trim();
    if (t) {
      const cleaned = cleanAndTruncate(t);
      if (cleaned) return cleaned;
    }
  }

  // ④ 建会话时自动播种的占位标题（「新会话 MM/DD HH:MM」）。
  return (session.title || '').trim() || '新会话';
}
