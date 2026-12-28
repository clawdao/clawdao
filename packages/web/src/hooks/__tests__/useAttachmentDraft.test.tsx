// @vitest-environment jsdom
/**
 * useAttachmentDraft.test.tsx — 附件暂存守卫（plan 182 + v0.1.41 回归）
 *
 * 守的是用户 2026-12-11 / 2026-12-21 两条批注：
 *   「如果切换其他窗口，图片就丢失了，期望像文字那样始终保留」
 *   「挂了截图 → 切页面再回来 → 图没了（v1.0.40 回归）」
 *
 * 覆盖：
 *   G1 暂存的附件**落盘**（切窗口 / 重挂载后能复原）
 *   G2 换会话 ⇒ 换成那个会话自己的附件（不会串桶）
 *   G3 清空 ⇒ 落盘的副本也被删掉（发完即清）
 *   G4 ⭐ 大图（**超过旧的 2M 字符上限**）照样落盘 + 复原（v1.0.41 修的那个回归）
 *   G5 scope = undefined ⇒ 纯内存（不落盘，老行为不变）
 *   G6 「还没会话 id 时」暂下的附件 ⇒ 拿到会话 id 后**不丢**（落到真实桶里）
 *   G7 v1.0.40 的 localStorage 草稿 ⇒ 升版一次性迁移（不丢）
 *   G8 附件草稿与设置**分文件**（别把 `store.bin` 撑大）
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

/** 桌面形态的存储后端（`@tauri-apps/plugin-store`）—— 用内存 map 顶替。 */
const backing = new Map<string, unknown>();
let currentFile = '';
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async (fileName: string) => {
      currentFile = fileName;
      const k = (key: string) => `${currentFile}::${key}`;
      return {
        get: async (key: string) => (backing.has(k(key)) ? backing.get(k(key)) : null),
        set: async (key: string, value: unknown) => {
          backing.set(k(key), value);
        },
        save: async () => {},
        delete: async (key: string) => {
          backing.delete(k(key));
        },
      };
    },
  },
}));

import {
  useAttachmentDraft,
  attachmentDraftKey,
  ATTACHMENT_DRAFT_DEFAULT_BUCKET,
} from '../useAttachmentDraft';
import type { Attachment } from '../useAttachmentPicker';

/** 附件草稿文件里的内容（没存 ⇒ null）。 */
function draftForKey(scope: string): unknown {
  const key = attachmentDraftKey(scope);
  const file = [...backing.keys()].length
    ? [...backing.keys()][0].split('::')[0]
    : 'attachment-drafts.bin';
  return key === null ? null : (backing.get(`${file}::${key}`) ?? null);
}

function imageAttachment(id = 'att-1', name = 'image.png'): Attachment {
  return {
    id,
    name,
    mime: 'image/png',
    size: 1024,
    data: 'data:image/png;base64,AAAA',
    isImage: true,
  };
}

beforeEach(() => {
  backing.clear();
  window.localStorage.clear();
});
afterEach(() => {
  backing.clear();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('附件暂存随会话保留', () => {
  it('G1 变更即落盘 ⇒ 重挂载后能复原（切窗口不再丢图）', async () => {
    const { result, unmount } = renderHook(() => useAttachmentDraft('sess-A'));

    act(() => {
      result.current.setAttachments((prev) => [...prev, imageAttachment()]);
    });

    await waitFor(() => expect(draftForKey('sess-A')).toBeTruthy());
    expect(draftForKey('sess-A')).toHaveLength(1);

    // 卸载（模拟「切到别的窗口」）再挂载（切回来）⇒ 还在
    unmount();
    const { result: again } = renderHook(() => useAttachmentDraft('sess-A'));
    await waitFor(() => expect(again.current.attachments).toHaveLength(1));
    expect(again.current.attachments[0].name).toBe('image.png');
  });

  it('G2 换会话 ⇒ 换成那个会话自己的附件（不串桶）', async () => {
    const { result, rerender } = renderHook(
      ({ sid }: { sid: string }) => useAttachmentDraft(sid),
      { initialProps: { sid: 'sess-A' } },
    );

    act(() => {
      result.current.setAttachments([imageAttachment('a1', 'a.png')]);
    });
    await waitFor(() => expect(draftForKey('sess-A')).toBeTruthy());

    // 切到 B ⇒ B 自己的桶（空的）⇒ 不带上 A 的附件
    rerender({ sid: 'sess-B' });
    expect(result.current.attachments).toHaveLength(0);

    // 回到 A ⇒ A 的那份还在（异步读盘）
    rerender({ sid: 'sess-A' });
    await waitFor(() => expect(result.current.attachments.map((a) => a.name)).toEqual(['a.png']));
  });

  it('G3 清空 ⇒ 落盘副本被删（发完即清）', async () => {
    const { result } = renderHook(() => useAttachmentDraft('sess-A'));
    act(() => {
      result.current.setAttachments([imageAttachment()]);
    });
    await waitFor(() => expect(draftForKey('sess-A')).toBeTruthy());

    act(() => {
      result.current.setAttachments([]);
    });
    await waitFor(() => expect(draftForKey('sess-A')).toBeNull());
  });

  it('⭐⭐ G4 大图（超旧 2M 字符上限）照样落盘 + 复原 —— v1.0.41 修的那个回归', async () => {
    // 真机数据：一张 2.88 MB 的截图 ⇒ base64 data URL ≈ 3.84 M 字符
    const huge: Attachment = {
      ...imageAttachment('big', 'huge.png'),
      size: 2_880_000,
      data: `data:image/png;base64,${'A'.repeat(3_840_000)}`,
    };
    const { result, unmount } = renderHook(() => useAttachmentDraft('sess-A'));

    act(() => {
      result.current.setAttachments([huge]);
    });
    await waitFor(() => expect(draftForKey('sess-A')).toBeTruthy());

    unmount();
    const { result: again } = renderHook(() => useAttachmentDraft('sess-A'));
    await waitFor(() => expect(again.current.attachments).toHaveLength(1));
    expect(again.current.attachments[0].data.length).toBe(huge.data.length);
    expect(again.current.attachments[0].name).toBe('huge.png');
  });

  it('G5 scope = undefined ⇒ 纯内存（不落盘，老行为不变）', async () => {
    const { result } = renderHook(() => useAttachmentDraft(undefined));
    act(() => {
      result.current.setAttachments([imageAttachment()]);
    });
    expect(result.current.attachments).toHaveLength(1);
    // 等一拍：任何桶都不该出现
    await new Promise((r) => setTimeout(r, 10));
    expect(draftForKey(ATTACHMENT_DRAFT_DEFAULT_BUCKET)).toBeNull();
    expect(backing.size).toBe(0);
  });

  it('G6 「还没会话 id 时」暂下的附件 ⇒ 拿到会话 id 后不丢（落到真实桶里）', async () => {
    const { result, rerender } = renderHook(
      ({ sid }: { sid: string | null }) => useAttachmentDraft(sid),
      { initialProps: { sid: null as string | null } },
    );

    act(() => {
      result.current.setAttachments([imageAttachment('x', 'x.png')]);
    });
    await waitFor(() => expect(draftForKey(ATTACHMENT_DRAFT_DEFAULT_BUCKET)).toBeTruthy());

    // 会话 id 恢复出来 ⇒ 附件**跟着走**，不许被冲掉
    rerender({ sid: 'sess-A' });
    expect(result.current.attachments.map((a) => a.name)).toEqual(['x.png']);
    await waitFor(() => expect(draftForKey('sess-A')).toBeTruthy());
  });

  it('G7 v1.0.40 的 localStorage 草稿 ⇒ 升版迁移进来（不丢）', async () => {
    window.localStorage.setItem(
      'clawdao:ceo-chat:attachments:v1:sess-A',
      JSON.stringify([imageAttachment('old', 'old.png')]),
    );
    const { result } = renderHook(() => useAttachmentDraft('sess-A'));
    await waitFor(() => expect(result.current.attachments.map((a) => a.name)).toEqual(['old.png']));
    // 迁到新存储，并把旧键删掉
    expect(draftForKey('sess-A')).toBeTruthy();
    expect(window.localStorage.getItem('clawdao:ceo-chat:attachments:v1:sess-A')).toBeNull();
  });

  it('G8 附件草稿与设置分文件：写的是 attachment-drafts.bin，不是 store.bin', async () => {
    const { result } = renderHook(() => useAttachmentDraft('sess-A'));
    act(() => {
      result.current.setAttachments([imageAttachment()]);
    });
    await waitFor(() => expect(backing.size).toBeGreaterThan(0));
    const files = new Set([...backing.keys()].map((k) => k.split('::')[0]));
    expect([...files]).toEqual(['attachment-drafts.bin']);
  });
});
