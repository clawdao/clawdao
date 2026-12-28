/**
 * useLocalFileUrl.ts
 *
 * React Hook：将本地文件路径转换为可安全访问的 blob URL。
 *
 * 针对 Tauri v2 `convertFileSrc` + `assetProtocol` 在 macOS 上返回 403 的问题，
 * 使用 `@tauri-apps/plugin-fs` 读取文件后创建 blob URL，完全绕过 asset 协议限制。
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { readFileToBlobUrl, revokeBlobUrl } from '../services/fileBlobUrl';

interface UseLocalFileUrlResult {
  /** blob URL 或 undefined（加载中/失败） */
  url: string | undefined;
  /** 是否正在读取文件 */
  loading: boolean;
  /** 错误信息 */
  error: string | null;
  /** 手动刷新（释放旧 URL 后重新读取） */
  refresh: () => void;
}

/**
 * @param filePath 本地绝对路径，为 null/undefined/空字符串时不执行任何操作
 * @param enabled 是否启用读取，默认 true（可用于条件加载）
 */
export function useLocalFileUrl(
  filePath: string | null | undefined,
  enabled: boolean = true
): UseLocalFileUrlResult {
  const [url, setUrl] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentUrlRef = useRef<string | undefined>(undefined);

  const load = useCallback(async () => {
    if (!filePath || !enabled) {
      // 清理旧 URL
      if (currentUrlRef.current) {
        revokeBlobUrl(currentUrlRef.current);
        currentUrlRef.current = undefined;
      }
      setUrl(undefined);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const newUrl = await readFileToBlobUrl(filePath);
      // 释放之前的 URL
      if (currentUrlRef.current) {
        revokeBlobUrl(currentUrlRef.current);
      }
      currentUrlRef.current = newUrl;
      setUrl(newUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      setUrl(undefined);
    } finally {
      setLoading(false);
    }
  }, [filePath, enabled]);

  useEffect(() => {
    load();
    // 组件卸载或依赖变化时释放 URL
    return () => {
      if (currentUrlRef.current) {
        revokeBlobUrl(currentUrlRef.current);
        currentUrlRef.current = undefined;
      }
    };
  }, [load]);

  const refresh = useCallback(() => {
    load();
  }, [load]);

  return { url, loading, error, refresh };
}
