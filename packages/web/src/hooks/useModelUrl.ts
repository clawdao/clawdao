/**
 * useModelUrl.ts
 *
 * React Hook：将本地媒体文件路径（视频 / 图像 / 字幕等）转换为可安全加载的 URL。
 *
 * 对 http / asset / blob / data URL 直接透传；
 * 对本地绝对路径使用 `readFileToBlobUrl` 创建 blob URL，绕过 `assetProtocol` 403 问题。
 */
import { useEffect, useState, useRef } from 'react';
import { readFileToBlobUrl, revokeBlobUrl } from '../services/fileBlobUrl';

function isRemoteUrl(url: string): boolean {
  return /^(https?:|asset:|blob:|data:)/.test(url);
}

/**
 * @param url 本地文件路径或 URL
 * @returns 可直接用于 video / image 的 URL
 */
export function useModelUrl(url: string | null | undefined): string | undefined {
  const [resolved, setResolved] = useState<string | undefined>(undefined);
  const currentUrlRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!url) {
      setResolved(undefined);
      return;
    }

    if (isRemoteUrl(url)) {
      setResolved(url);
      return;
    }

    let cancelled = false;
    readFileToBlobUrl(url)
      .then((blobUrl) => {
        if (!cancelled) {
          if (currentUrlRef.current) {
            revokeBlobUrl(currentUrlRef.current);
          }
          currentUrlRef.current = blobUrl;
          setResolved(blobUrl);
        }
      })
      .catch(() => {
        if (!cancelled) setResolved(undefined);
      });

    return () => {
      cancelled = true;
    };
  }, [url]);

  // 组件卸载时释放 blob URL
  useEffect(() => {
    return () => {
      if (currentUrlRef.current) {
        revokeBlobUrl(currentUrlRef.current);
        currentUrlRef.current = undefined;
      }
    };
  }, []);

  return resolved;
}
