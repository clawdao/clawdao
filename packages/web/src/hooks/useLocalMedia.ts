/**
 * useLocalMedia.ts — 把**本地文件**变成浏览器能内联播放的东西（blob URL）。
 *
 * ⭐ 为什么要有这个 hook（而不是直接用 `components/common/InlineImage.tsx`）：
 *   聊天里的内联预览需要**同时**拿到三样东西 ——
 *   ① blob URL（`<img src>` / `<video src>` / `<audio src>`）
 *   ② 命中的**真实路径**（相对路径要逐个候选探测，见 mediaArtifacts.ts）
 *   ③ **体积**（超上限就不能内联，否则整文件 base64 会打爆渲染进程内存）
 *   而 `InlineImage/InlineVideo/InlineAudio` 是 FileManager 面向的包装：
 *   它们只吃一个已知绝对路径，也不把 URL 交回给调用方（灯箱要用）。
 *   ⇒ 这里**复用同一条读取链路**（`services/fileBlobUrl.ts` ⇒
 *   `invoke('read_file_bytes_unrestricted')`），但把状态摊开给调用方。
 *   ⚠️ 同一个文件**只读一次**（不出现「显示一份 + 灯箱再读一份」）。
 */

import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@/services/tauri';
import { readFileToBlobUrl, revokeBlobUrl } from '../services/fileBlobUrl';
import { canInlineMedia, type MediaKind } from '../services/chat/mediaArtifacts';

export interface LocalMediaState {
  /** 命中的 blob URL（可安全地放进 `<img src>` / `<video src>`）。 */
  url?: string;
  /** 命中的真实磁盘路径（相对路径探测后的结果）。 */
  path?: string;
  /** 文件字节数（拿不到时 undefined）。 */
  size?: number;
  loading: boolean;
  /** 读不到（文件不存在 / 无权限 / 全部候选都没命中）。 */
  error: string | null;
  /** 超过内联体积上限 ⇒ 不内联，调用方渲染「在 Dock 打开」。 */
  tooLarge: boolean;
}

const EMPTY: LocalMediaState = { loading: false, error: null, tooLarge: false };

/**
 * 依次尝试候选路径，返回第一个「能读、且体积允许内联」的结果。
 *
 * @param candidates 候选绝对路径（通常长度 1；相对路径时 > 1）
 * @param kind       媒体类型（决定体积上限）
 */
export function useLocalMedia(candidates: string[], kind: MediaKind): LocalMediaState {
  const [state, setState] = useState<LocalMediaState>(EMPTY);

  // 候选数组每次渲染都是新引用 ⇒ 用拼接后的字符串做依赖键
  const key = useMemo(() => candidates.join('\u0000'), [candidates]);

  useEffect(() => {
    if (!candidates.length) {
      setState(EMPTY);
      return;
    }
    let cancelled = false;
    let createdUrl: string | undefined;

    (async () => {
      setState({ loading: true, error: null, tooLarge: false });
      for (const candidate of candidates) {
        // ① 体积闸门 —— 拿不到 metadata 不阻塞（老 sidecar / 文件已删）
        let size: number | undefined;
        try {
          const meta = await invoke<{ size?: number }>('get_metadata', { path: candidate });
          const raw = Number(meta?.size ?? 0);
          if (cancelled) return;
          if (!canInlineMedia(kind, raw)) {
            setState({
              loading: false,
              error: null,
              tooLarge: true,
              size: raw,
              path: candidate,
            });
            return;
          }
          size = raw;
        } catch {
          // metadata 不可用 ⇒ 继续尝试读盘（宁可内联，也不给不出预览）
        }

        // ② 读文件 → blob URL
        try {
          const url = await readFileToBlobUrl(candidate);
          if (cancelled) {
            revokeBlobUrl(url);
            return;
          }
          createdUrl = url;
          setState({
            url,
            path: candidate,
            size,
            loading: false,
            error: null,
            tooLarge: false,
          });
          return;
        } catch {
          // 这个候选不存在 / 读不到 ⇒ 试下一个
        }
      }
      if (!cancelled) {
        setState({ loading: false, error: '文件不可读', tooLarge: false });
      }
    })();

    return () => {
      cancelled = true;
      if (createdUrl) revokeBlobUrl(createdUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, kind]);

  return state;
}
