/**
 * resolveLocalImages.ts
 *
 * 将 HTML 字符串中的本地图片引用（相对/绝对路径）解析为 blob URL，
 * 供 RichEditor 预览 / 对照模式（dangerouslySetInnerHTML）使用。
 *
 * 背景：marked 渲染出的 `<img src="images/x.png">` 在 Tauri webview 里无法
 * 按本地文件解析（会命中应用 origin 的 SPA fallback 返回 404），必须先读取
 * 本地文件并替换为 blob URL。与 useAssetUrl / InlineImage 同一套机制。
 */
import { readFileToBlobUrl } from '../fileBlobUrl';

const imageBlobCache = new Map<string, string>();

function isRemoteOrEmbedded(src: string): boolean {
  return /^(https?:|blob:|data:|asset:)/i.test(src);
}

function isAbsoluteLocalPath(src: string): boolean {
  return src.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(src);
}

/** 计算 markdown 文件所在目录，作为相对路径基准。 */
function resolveBaseDir(rootPath: string, filePath?: string): string {
  const root = rootPath.replace(/\/+$/, '');
  if (!filePath) return root;
  const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
  return dir ? `${root}/${dir}` : root;
}

async function resolveLocalImageUrl(
  src: string,
  rootPath: string,
  filePath?: string,
): Promise<string> {
  if (!src || isRemoteOrEmbedded(src)) return src;

  // v1.0.x: marked 默认对 <img> src 做 percent-encoding (防 XSS + RFC 3986),
  // 把 `001-第一种安装方式.png` 编码成 `001-%E7%AC%AC%E4%B8%80...png`。
  // 磁盘上的文件是中文 UTF-8 字节,encoded 路径根本不存在,Rust 读不到 → 破图。
  // 客户端先 decode 一次,让路径回到磁盘上的真实文件名。
  let decodedSrc = src;
  try {
    decodedSrc = decodeURIComponent(src);
  } catch {
    // src 不是合法 percent-encoded 字符串,保持原值
  }

  const fullPath = isAbsoluteLocalPath(decodedSrc)
    ? decodedSrc
    : `${resolveBaseDir(rootPath, filePath)}/${decodedSrc.replace(/^\.\//, '')}`;

  const cached = imageBlobCache.get(fullPath);
  if (cached) return cached;

  try {
    const blobUrl = await readFileToBlobUrl(fullPath);
    imageBlobCache.set(fullPath, blobUrl);
    return blobUrl;
  } catch (err) {
    console.warn('[resolveLocalImageUrl] 图片读取失败:', fullPath, err);
    return src;
  }
}

/**
 * 将 html 中的本地图片 src 替换为 blob URL（模块级缓存，避免预览反复读盘）。
 * 返回处理后的 HTML；无本地图片时原样返回。
 */
export async function resolveHtmlLocalImages(
  html: string,
  rootPath: string,
  filePath?: string,
): Promise<string> {
  if (!rootPath || !html || !html.includes('<img')) return html;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const imgs = Array.from(doc.querySelectorAll('img[src]'));
  if (!imgs.length) return html;

  await Promise.all(imgs.map(async (img) => {
    const src = img.getAttribute('src') || '';
    if (!src) return;
    const resolved = await resolveLocalImageUrl(src, rootPath, filePath);
    if (resolved !== src) img.setAttribute('src', resolved);
  }));

  return doc.body.innerHTML;
}
