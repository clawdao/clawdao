import { useEffect, useState } from 'react';
import { invoke } from '../services/tauri';

const blobUrlCache = new Map<string, string>();

/**
 * Extract a local filesystem path from a Tauri asset URL.
 *
 * Tauri's `convertFileSrc` may return:
 *   - macOS/Linux: `asset://localhost/%2Fpath%2Fto%2Ffile`
 *   - Windows:     `https://asset.localhost/path/to/file`
 *
 * This function decodes the embedded path so we can read the file via Tauri FS.
 */
function extractFilePath(url: string): string | null {
  // Already a native local path
  if (url.startsWith('/')) return url;

  if (url.startsWith('asset://localhost/')) {
    return decodeURIComponent(url.slice('asset://localhost/'.length));
  }
  if (url.startsWith('http://asset.localhost/')) {
    return decodeURIComponent(url.slice('http://asset.localhost'.length));
  }
  if (url.startsWith('https://asset.localhost/')) {
    return decodeURIComponent(url.slice('https://asset.localhost'.length));
  }
  return null;
}

/**
 * Resolve an asset URL to a webview-usable URL.
 *
 * `asset://` URLs fail in CSS `background-image` / `<img>` due to CORS restrictions
 * in the WebView. This hook reads the underlying file via Tauri's FS API and
 * creates a `blob:` URL that works everywhere.
 *
 * - `http://` / `https://` / `blob:` / `data:` → returned as-is
 * - `asset://` or raw local paths → read via `readFile()` → `blob:` URL
 * - Results are cached globally to avoid repeated reads
 */
export function useAssetUrl(url: string | null | undefined): string | null {
  const [resolved, setResolved] = useState<string | null>(() => {
    if (!url) return null;
    if (url.match(/^(https?:|blob:|data:)/)) return url;
    return blobUrlCache.get(url) || null;
  });

  useEffect(() => {
    if (!url) {
      setResolved(null);
      return;
    }

    if (url.match(/^(https?:|blob:|data:)/)) {
      setResolved(url);
      return;
    }

    const cached = blobUrlCache.get(url);
    if (cached) {
      setResolved(cached);
      return;
    }

    let cancelled = false;

    const load = async () => {
      try {
        const filePath = extractFilePath(url);
        if (!filePath) {
          setResolved(null);
          return;
        }

        const base64 = await invoke<string>('read_file_bytes_unrestricted', { path: filePath });
        const binaryString = atob(base64);
        const fileData = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          fileData[i] = binaryString.charCodeAt(i);
        }
        const blob = new Blob([fileData]);
        const blobUrl = URL.createObjectURL(blob);

        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return;
        }

        blobUrlCache.set(url, blobUrl);
        setResolved(blobUrl);
      } catch (err) {
        if (cancelled) return;
        console.warn('[useAssetUrl] Failed to read file:', url, err);
        setResolved(null);
      }
    };

    load();

    return () => {
      cancelled = true;
    };
  }, [url]);

  return resolved;
}
