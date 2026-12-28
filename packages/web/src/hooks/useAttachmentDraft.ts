/**
 * hooks/useAttachmentDraft.ts — v1.0.39 / plan 182（v0.1.41 修：大图丢失）
 *
 * 输入框里**还没发出去的附件**（图片 / 文本 / 文件）的暂存：**状态 + 存储**。
 *
 * ## 为什么需要它
 *
 * 用户批注（2026-12-11）：
 *   「如果切换其他窗口，图片就丢失了，期望像文字那样始终保留」
 *
 * 取证：附件原本只活在 `useAttachmentPicker` 的 `useState` 里
 * ⇒ 组件一卸载（切应用 / 切窗口 / 切会话再回来）就没了；
 * 而**文字**在 `useChatDraft` 的 localStorage 里 ⇒ 还在。
 *
 * ⇒ 这里给附件一套**和文字完全一样**的生命周期：
 *   · 按会话分桶（不会把 A 会话的图串到 B 会话）；
 *   · 挂载时复原、换会话时换成那个会话自己的；
 *   · 每次变更立即落盘（发完由 `clearAttachments()` 清空）。
 *
 * ## ⭐ v0.1.41 —— 为什么不再住 localStorage（用户 2026-12-21 报「图又丢了」）
 *
 * ── 症状 ────────────────────────────────────────────────────────────────
 * 「在输入框挂两张截图 → 切到别的页面再回来 → 图没了」。而文字草稿还在。
 *
 * ── 真因 ────────────────────────────────────────────────────────────────
 * plan 182 给了一个 `ATTACHMENT_DRAFT_MAX_CHARS = 2_000_000` 的**字符数上限**，
 * 超了就 **`drop()`**（不写 + 删掉旧副本）—— 本意是保护同源共享的
 * localStorage 配额（别把文字草稿挤掉）。
 * 但图片附件的 `data` 是 **base64 data URL**：一张 2.88 MB 的截图 ⇒ 3.84 M 字符
 * ⇒ **永远超限** ⇒ 永远不落盘 ⇒ 切走就没了。
 *
 * ── 解法 ────────────────────────────────────────────────────────────────
 * 附件草稿**搬出 localStorage**，落到桌面端的持久化存储
 * （`createLocalStore('attachment-drafts.bin')` ⇒ Tauri plugin-store 的一个
 * 独立文件；浏览器形态自动回退到带前缀的 localStorage）：
 *   · **没有字符上限** ⇒ 大图一样存得住；
 *   · 与设置那份 `store.bin` **分文件** ⇒ 几 MB 的草稿不会把每次设置保存都拖成
 *     一次几 MB 的整份重写；
 *   · 文字草稿仍在 localStorage ⇒ 配额不再被附件挤（比旧方案更安全）。
 *
 * ⚠️ 读写因此是**异步**的（旧版是同步的 localStorage）：挂载后一拍才复原。
 *
 * ## 边界
 *
 * - **只管附件**：怎么选文件 / 怎么读文件是 `useAttachmentPicker` 的事。
 * - **scope = `undefined` ⇒ 纯内存**（不落盘，老行为）；
 *   `null` ⇒ 「还没会话 id」⇒ 默认桶（与文字草稿的 `__default__` 同义）。
 */
import { useCallback, useEffect, useState } from 'react';
import type { Attachment } from './useAttachmentPicker';
import { createLocalStore } from '../services/store';
import { CHAT_DRAFT_NAMESPACE } from './useChatDraft';

/** 附件草稿的存储（独立文件；见文件头「为什么不再住 localStorage」）。 */
const draftStore = createLocalStore('attachment-drafts.bin');

/** 桶 key 的前缀（在这份独立存储里）。 */
const ATTACHMENT_STORAGE_PREFIX = 'attachment_draft:v1:';

/**
 * v1.0.39–v1.0.40 的旧位置（localStorage）。只用于**升版一次性迁移**：
 * 老版本存下的小草稿别因为换了存储就丢。
 */
const LEGACY_STORAGE_PREFIX = `${CHAT_DRAFT_NAMESPACE}attachments:v1:`;

/**
 * ⭐ 附件暂存的**桶标识**。
 *
 * - `undefined` = 「本调用点不落盘」（纯内存，老行为）；
 * - `null` = 「还没会话 id」⇒ 默认桶；
 * - 字符串 = 桶名（会话 id）。
 */
export type AttachmentDraftScope = string | null;

/** 「还没会话 id」时的默认桶名（与文字草稿的 `__default__` 同义）。 */
export const ATTACHMENT_DRAFT_DEFAULT_BUCKET = '__default__';

/** 附件暂存的存储 key（按桶分桶）；`null` = 不落盘 ⇒ 没有 key。 */
export function attachmentDraftKey(scope: AttachmentDraftScope): string | null {
  if (scope === null) return null;
  return `${ATTACHMENT_STORAGE_PREFIX}${scope}`;
}

/** 脏数据守卫：只认形状对的附件（存储里的东西一律当不可信输入）。 */
function isAttachmentLike(value: unknown): value is Attachment {
  if (!value || typeof value !== 'object') return false;
  const a = value as Partial<Attachment>;
  return (
    typeof a.id === 'string' &&
    typeof a.name === 'string' &&
    typeof a.mime === 'string' &&
    typeof a.size === 'number' &&
    typeof a.data === 'string' &&
    typeof a.isImage === 'boolean'
  );
}

/**
 * 读回某个桶暂存的附件（挂载 / 换会话时复原用）。
 *
 * 读不到 / 形状不对 ⇒ 空数组（最坏是回到「附件丢了」的老行为，不会崩）。
 */
export async function readAttachmentDraft(scope: AttachmentDraftScope): Promise<Attachment[]> {
  const key = attachmentDraftKey(scope);
  if (key === null) return [];
  try {
    const stored = await draftStore.getItem<unknown>(key);
    if (Array.isArray(stored)) {
      const items = stored.filter(isAttachmentLike);
      if (items.length > 0) return items;
    }
    // ── 升版一次性迁移：老版本把（小）草稿存在 localStorage 里 ──
    if (typeof window !== 'undefined') {
      const legacy = window.localStorage.getItem(`${LEGACY_STORAGE_PREFIX}${scope}`);
      if (legacy) {
        const parsed: unknown = JSON.parse(legacy);
        const items = Array.isArray(parsed) ? parsed.filter(isAttachmentLike) : [];
        if (items.length > 0) {
          await draftStore.setItem(key, items);
          window.localStorage.removeItem(`${LEGACY_STORAGE_PREFIX}${scope}`);
          return items;
        }
      }
    }
    return [];
  } catch (err) {
    console.warn('[useAttachmentDraft] 读附件暂存失败（当成空草稿）:', err);
    return [];
  }
}

/**
 * 把当前附件列表落盘（每次变更都调）。
 *
 * - 空列表 ⇒ 直接删键（与文字草稿一致，不在命名空间里留空壳）。
 * - 写失败（存储不可用）⇒ 只记日志，**不抛** ⇒ 最坏情况是「切窗口后图没了」，
 *   而不是整个输入框炸掉。
 * - **没有大小上限**（大图就该存得住 —— 这正是 v0.1.41 修的那个 bug）。
 */
export async function writeAttachmentDraft(
  scope: AttachmentDraftScope,
  attachments: Attachment[],
): Promise<void> {
  const key = attachmentDraftKey(scope);
  if (key === null) return;
  try {
    if (!attachments || attachments.length === 0) {
      await draftStore.removeItem(key);
      return;
    }
    await draftStore.setItem(key, attachments);
  } catch (err) {
    console.warn('[useAttachmentDraft] 附件暂存写入失败:', err);
  }
}

/** 清掉某个桶的附件暂存（发送成功后调用）。 */
export async function clearAttachmentDraft(scope: AttachmentDraftScope): Promise<void> {
  await writeAttachmentDraft(scope, []);
}

/** 内存态：这一份附件属于哪个桶 + 附件本身。 */
interface AttachmentDraftState {
  /** 桶名（`null` = 不落盘）。 */
  bucket: string | null;
  items: Attachment[];
}

/**
 * 把「调用点给的 scope」翻译成桶名。
 *
 * - `undefined` ⇒ `null`（**不落盘**，纯内存）
 * - `null`      ⇒ `__default__`（还没会话 id，与文字草稿同义）
 * - 字符串      ⇒ 会话 id 本身
 */
function bucketOf(scope: string | null | undefined): string | null {
  if (scope === undefined) return null;
  return scope ?? ATTACHMENT_DRAFT_DEFAULT_BUCKET;
}

export interface UseAttachmentDraftResult {
  /** 当前暂存的附件（未发送）。 */
  attachments: Attachment[];
  /**
   * 变更附件（新增 / 移除 / 清空）。
   *
   * 形状与 `useState` 的 setter 一致（支持函数式更新），
   * 差别只在于**每次变更都会顺手落盘** ⇒ 调用方不需要关心持久化。
   */
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
}

export function useAttachmentDraft(
  scope: string | null | undefined,
): UseAttachmentDraftResult {
  const bucket = bucketOf(scope);

  const [state, setState] = useState<AttachmentDraftState>({ bucket, items: [] });

  // 挂载 / 换桶 ⇒ 复原这一桶的附件（异步读盘；文字草稿也是这个语义：不串桶）。
  useEffect(() => {
    let cancelled = false;
    setState((prev) => {
      if (prev.bucket === bucket) return prev;
      // ⭐ 「还不知道会话 id 时」暂下的附件 ⇒ 落到真实会话桶里，**别弄丢**。
      //   （老板页的会话 id 是从磁盘异步恢复的 ⇒ 存在「先暂存、后拿到 id」的窗口。）
      const fromUnscoped =
        (prev.bucket === null || prev.bucket === ATTACHMENT_DRAFT_DEFAULT_BUCKET) &&
        bucket !== null &&
        bucket !== ATTACHMENT_DRAFT_DEFAULT_BUCKET;
      if (fromUnscoped && prev.items.length > 0) {
        void writeAttachmentDraft(bucket, prev.items);
        return { bucket, items: prev.items };
      }
      // 普通换桶 ⇒ 先清空，随后读新桶（换会话不带上一个会话的附件）。
      return { bucket, items: [] };
    });

    if (bucket === null) return () => { cancelled = true; };
    void readAttachmentDraft(bucket).then((items) => {
      if (cancelled) return;
      setState((prev) => {
        // 期间桶又变了（或用户已经动了附件）⇒ 不覆盖用户的操作。
        if (prev.bucket !== bucket || prev.items.length > 0) return prev;
        return { bucket, items };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [bucket]);

  const setAttachments = useCallback<React.Dispatch<React.SetStateAction<Attachment[]>>>(
    (updater) => {
      setState((prev) => {
        const next = typeof updater === 'function' ? updater(prev.items) : updater;
        // 落盘永远落在**当前**桶里（用 prev.bucket，不闭包捕获旧的）。
        if (prev.bucket) void writeAttachmentDraft(prev.bucket, next);
        return { ...prev, items: next };
      });
    },
    [],
  );

  return { attachments: state.items, setAttachments };
}

export default useAttachmentDraft;
