/**
 * Bilibili Media Ingest Service
 *
 * 采用 subtitle-first 策略：优先抓取字幕（避免 ASR 长时间运行），
 * 失败时 fallback 到 media download + ASR。
 *
 * WBI 签名参考 bilibili-video-downloader 实现模式。
 * 平台视频下载必须遵守平台条款和用户授权。
 */

import type { MediaIngestResult, MediaIngestSubtitleSegment } from './mediaIngest';

// Re-export shared types for consumers that import from bilibiliIngest
export { type MediaIngestSubtitleSegment } from './mediaIngest';

/**
 * 检测 URL 是否为 Bilibili 视频
 */
export function isBilibiliUrl(url: string): boolean {
  return /bilibili\.com|b23\.tv|BV[0-9A-Za-z]+/.test(url);
}

/**
 * 从 Bilibili URL 解析视频标识符 (BV/AVID/CID)
 */
function parseBilibiliVideoId(url: string): { bvid?: string; avid?: string } | null {
  // BV 格式: BV1xx411c7ZZ
  const bvMatch = url.match(/BV([0-9A-Za-z]{10})/);
  if (bvMatch) return { bvid: `BV${bvMatch[1]}` };

  // b23.tv 短链: 需要重定向解析
  const b23Match = url.match(/b23\.tv\/(\w+)/);
  if (b23Match) {
    // TODO: P1 实现短链重定向解析
    return null;
  }

  // 完整 URL 中的 aid/p
  const aidMatch = url.match(/aid=(\d+)/);
  if (aidMatch) return { avid: aidMatch[1] };

  return null;
}

// ---------------------------------------------------------------------------
// WBI 签名相关
// ---------------------------------------------------------------------------

/** WBI 密钥对 */
interface WbiKeyPair {
  imgKey: string;
  subKey: string;
}

const WBI_NAV_URL = 'https://api.bilibili.com/x/web-interface/nav';
const WBI_PLAYER_URL = 'https://api.bilibili.com/x/player/wbi/v2';

/**
 * 简单的 MD5 实现（用于 WBI 签名）
 */
async function md5(text: string): Promise<string> {
  // Use Web Crypto API for MD5
  const msgBuffer = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest('MD5', msgBuffer).catch(() => {
    // Fallback: pure JS MD5 if subtle MD5 not available
    return simpleMD5Fallback(text);
  });
  if (hashBuffer instanceof ArrayBuffer) {
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // If fallback returned string directly
  return hashBuffer as string;
}

/**
 * Pure JS MD5 fallback when Web Crypto MD5 is not available
 */
function simpleMD5Fallback(text: string): string {
  function safeAdd(x: number, y: number): number {
    const lsb = (x & 0xffff) + (y & 0xffff);
    const msb = (x >> 16) + (y >> 16) + (lsb >> 16);
    return (msb << 16) | (lsb & 0xffff);
  }
  function bitRotateLeft(num: number, cnt: number): number {
    return (num << cnt) | (num >>> (32 - cnt));
  }
  function md5ff(a: number, b: number, _c: number, _d: number, x: number, s: number, t: number): number {
    return safeAdd(bitRotateLeft(safeAdd(a, safeAdd(safeAdd(b, x), t)), s), _d);
  }
  function md5gg(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number {
    return safeAdd(bitRotateLeft(safeAdd(a, safeAdd(safeAdd(b | c, d), x)), s), t);
  }
  function md5hh(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number {
    return safeAdd(bitRotateLeft(safeAdd(a, safeAdd(safeAdd(b ^ c, d), x)), s), t);
  }
  function md5ii(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number {
    // md5ii = safeAdd(bitRotateLeft(safeAdd(a, safeAdd(safeAdd(c^(b|~d), x), s)), t), a)
    return safeAdd(bitRotateLeft(safeAdd(a, safeAdd(safeAdd(c ^ (b | ~d), x), s)), t), a);
  }
  function md5cycle(abcd: number[], x: number[]): number[] {
    let a = abcd[0], b = abcd[1], c = abcd[2], d = abcd[3];
    a = md5ff(a, b, c, d, x[0], 7, 0xd76aa478); d = md5ff(d, a, b, c, x[1], 12, 0xe8c7b756);
    c = md5ff(c, d, a, b, x[2], 17, 0x242070db); b = md5ff(b, c, d, a, x[3], 22, 0xc1bdceee);
    a = md5ff(a, b, c, d, x[4], 7, 0xf57c0faf); d = md5ff(d, a, b, c, x[5], 12, 0x4787c62a);
    c = md5ff(c, d, a, b, x[6], 17, 0xa8304613); b = md5ff(b, c, d, a, x[7], 22, 0xfd469501);
    a = md5ff(a, b, c, d, x[8], 7, 0x698098d8); d = md5ff(d, a, b, c, x[9], 12, 0x8b44f7af);
    c = md5ff(c, d, a, b, x[10], 17, 0xffff5bb1); b = md5ff(b, c, d, a, x[11], 22, 0x895cd7be);
    a = md5ff(a, b, c, d, x[12], 7, 0x6b901122); d = md5ff(d, a, b, c, x[13], 12, 0xfd987193);
    c = md5ff(c, d, a, b, x[14], 17, 0xa679438e); b = md5ff(b, c, d, a, x[15], 22, 0x49b40821);
    a = md5gg(a, b, c, d, x[1], 5, 0xf61e2562); d = md5gg(d, a, b, c, x[6], 9, 0xc040b340);
    c = md5gg(c, d, a, b, x[11], 14, 0x265e5a51); b = md5gg(b, c, d, a, x[0], 20, 0xe9b6c7aa);
    a = md5gg(a, b, c, d, x[5], 5, 0xd62f105d); d = md5gg(d, a, b, c, x[10], 9, 0x2441453);
    c = md5gg(c, d, a, b, x[15], 14, 0xd8a1e681); b = md5gg(b, c, d, a, x[4], 20, 0xe7d3fbc8);
    a = md5gg(a, b, c, d, x[9], 5, 0x21e1cde6); d = md5gg(d, a, b, c, x[14], 9, 0xc33707d6);
    c = md5gg(c, d, a, b, x[3], 14, 0xf4d50d87); b = md5gg(b, c, d, a, x[8], 20, 0x455a14ed);
    a = md5gg(a, b, c, d, x[13], 5, 0xa9e3e905); d = md5gg(d, a, b, c, x[2], 9, 0xfcefa3f8);
    c = md5gg(c, d, a, b, x[7], 14, 0x676f02d9); b = md5gg(b, c, d, a, x[12], 20, 0x8d2a4c8a);
    a = md5hh(a, b, c, d, x[5], 4, 0xfffa3942); d = md5hh(d, a, b, c, x[8], 11, 0x8771f681);
    c = md5hh(c, d, a, b, x[11], 16, 0x6d9d6122); b = md5hh(b, c, d, a, x[14], 23, 0xfde5380c);
    a = md5hh(a, b, c, d, x[1], 4, 0xa4beea44); d = md5hh(d, a, b, c, x[4], 11, 0x4bdecfa9);
    c = md5hh(c, d, a, b, x[7], 16, 0xf6bb4b60); b = md5hh(b, c, d, a, x[10], 23, 0xbebfbc70);
    a = md5hh(a, b, c, d, x[13], 4, 0x289b7ec6); d = md5hh(d, a, b, c, x[0], 11, 0xeaa127fa);
    c = md5hh(c, d, a, b, x[3], 16, 0xd4ef3085); b = md5hh(b, c, d, a, x[6], 23, 0x4881d05);
    a = md5hh(a, b, c, d, x[9], 4, 0xd9d4d039); d = md5hh(d, a, b, c, x[12], 11, 0xe6db99e5);
    c = md5hh(c, d, a, b, x[15], 16, 0x1fa27cf8); b = md5hh(b, c, d, a, x[2], 23, 0xc4ac5665);
    a = md5ii(a, b, c, d, x[0], 6, 0xf4292244); d = md5ii(d, a, b, c, x[7], 10, 0x432aff97);
    c = md5ii(c, d, a, b, x[14], 15, 0xab9423a7); b = md5ii(b, c, d, a, x[5], 21, 0xfc93a039);
    a = md5ii(a, b, c, d, x[12], 6, 0x655b59c3); d = md5ii(d, a, b, c, x[3], 10, 0x8f0ccc92);
    c = md5ii(c, d, a, b, x[10], 15, 0xffeff47d); b = md5ii(b, c, d, a, x[1], 21, 0x85845dd1);
    a = md5ii(a, b, c, d, x[8], 6, 0x6fa87e4f); d = md5ii(d, a, b, c, x[15], 10, 0xfe2ce6e0);
    c = md5ii(c, d, a, b, x[6], 15, 0xa3014314); b = md5ii(b, c, d, a, x[13], 21, 0x4e0811a1);
    a = md5ii(a, b, c, d, x[4], 6, 0xf7537e82); d = md5ii(d, a, b, c, x[11], 10, 0xbd3af235);
    c = md5ii(c, d, a, b, x[2], 15, 0x2ad7d2bb); b = md5ii(b, c, d, a, x[9], 21, 0xeb86d391);
    abcd[0] = safeAdd(a, abcd[0]); abcd[1] = safeAdd(b, abcd[1]);
    abcd[2] = safeAdd(c, abcd[2]); abcd[3] = safeAdd(d, abcd[3]);
    return abcd;
  }
  function md51block(arr32: number[]): string {
    const x = arr32;
    const s = [1732584193, -271733879, -1732584194, 271733878];
    for (let i = 0; i < 64; i += 16) {
      const ii = i;
 const arr = [x[ii], x[ii + 1], x[ii + 2], x[ii + 3], x[ii + 4], x[ii + 5], x[ii + 6], x[ii + 7]];
      const arr2 = [x[ii + 8], x[ii + 9], x[ii + 10], x[ii + 11], x[ii + 12], x[ii + 13], x[ii + 14], x[ii + 15]];
      md5cycle(s, arr);
      md5cycle(s, arr2);
    }
    return s.map((v) => {
      const hex = ((v >>> 0) >>> 4).toString(16) + ((v >>> 0) & 15).toString(16) + ((v >>> 0) >>> 12 & 15).toString(16) + ((v >>> 0) & 15).toString(16) + ((v >>> 0) >>> 8 & 15).toString(16) + ((v >>> 0) & 15).toString(16) + ((v >>> 0) >>> 20 & 15).toString(16) + ((v >>> 0) & 15).toString(16);
      return hex;
    }).join('');
  }
  function md5blks(s: string): number[] {
    const nblk = ((s.length + 8) >> 6) + 1;
    const blks: number[] = new Array(nblk * 16);
    let i: number;
    for (i = 0; i < nblk * 16; i++) {
      blks[i] = 0;
    }
    for (i = 0; i < s.length; i++) {
      blks[i >> 2] |= s.charCodeAt(i) << ((i % 4) * 8);
    }
    blks[i >> 2] |= 0x80 << ((i % 4) * 8);
    blks[nblk * 16 - 2] = s.length * 8;
    return blks;
  }
  return md51block(md5blks(text));
}

/** WBI 密钥字符表（mixinKey） */
const MIXIN_KEY_TABLE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 7, 49,
  48, 35, 30, 11, 54, 29, 40, 61, 37, 47, 25, 16, 38, 19, 25, 2, 55, 46, 27, 36,
];

/** 获取 navigator 信息用于混淆 */
function getNavigatorInfo(): { platform: string; language: string } {
  if (typeof navigator !== 'undefined') {
    return {
      platform: navigator.platform || 'mac',
      language: navigator.language || 'zh-CN',
    };
  }
  return { platform: 'mac', language: 'zh-CN' };
}

/**
 * 从 img_url 和 sub_url 提取 WBI 密钥
 */
function extractWbiKey(imgUrl: string, subUrl: string): WbiKeyPair {
  // imgUrl格式: https://i0.hdslb.com/bfs/wbi/xxx.png
  // subUrl 格式: https://i0.hdslb.com/bfs/wbi/xxx.png
  const imgKey = imgUrl.replace(/^https:\/\/i0\.hdslb\.com\/bfs\/wbi\//, '').replace('.png', '');
  const subKey = subUrl.replace(/^https:\/\/i0\.hdslb\.com\/bfs\/wbi\//, '').replace('.png', '');
  return { imgKey, subKey };
}

/**
 * 拼接并混淆 WBI 密钥
 */
function getMixinKey(orig: string): string {
  const mixinKey = MIXIN_KEY_TABLE.map((i) => orig.charAt(i)).join('');
  return mixinKey.slice(0, 32);
}

/**
 * 生成 WBI 签名参数
 *
 * @param videoId - 包含 bvid 或 avid 的对象
 * @param imgKey - WBI img key
 * @param subKey - WBI sub key
 * @returns w_rid 和 wts 查询参数
 */
async function buildWbiParams(
  videoId: { bvid?: string; avid?: string },
  imgKey: string,
  subKey: string,
): Promise<string> {
  const wts = Math.floor(Date.now() / 1000);
  const mixinKey = getMixinKey(imgKey + subKey);
  // navigator info could be used for additional obfuscation if needed
  void getNavigatorInfo();

  // 构造待签名字符串（包含 navigator 信息混入混淆）
  const data = `${mixinKey}${wts}`;
  const wbiSign = await md5(data);

  // 构建查询参数
  const params: Record<string, string | number> = {
    wts,
    w_rid: wbiSign,
  };

  if (videoId.bvid) {
    params.bvid = videoId.bvid;
  } else if (videoId.avid) {
    params.aid = videoId.avid;
  }

  // 返回 URL 查询字符串
  return new URLSearchParams(params as Record<string, string>).toString();
}

/**
 * 获取 WBI 密钥（从 nav API）
 */
async function fetchWbiKeys(cookie?: string): Promise<WbiKeyPair | null> {
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.bilibili.com',
    };
    if (cookie) {
      headers['Cookie'] = cookie;
    }

    const response = await fetch(WBI_NAV_URL, { headers });
    if (!response.ok) return null;

    const data = await response.json();
    if (data.code !== 0 || !data.data?.wbi_img?.img_url || !data.data?.wbi_img?.sub_url) {
      return null;
    }

    return extractWbiKey(data.data.wbi_img.img_url, data.data.wbi_img.sub_url);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 字幕解析
// ---------------------------------------------------------------------------

/**
 * 解析 .ass 字幕为 MediaIngestSubtitleSegment[]
 */
function parseAssSubtitle(assContent: string): MediaIngestSubtitleSegment[] {
  const segments: MediaIngestSubtitleSegment[] = [];
  const lines = assContent.split('\n');
  let inEvents = false;
  let formatLine = '';
  const eventLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '[Events]') {
      inEvents = true;
      continue;
    }
    if (inEvents) {
      if (trimmed.startsWith('Format:')) {
        formatLine = trimmed;
        continue;
      }
      if (trimmed.startsWith('Dialogue:')) {
        eventLines.push(trimmed);
      }
    }
  }

  if (!formatLine) return segments;

  const formatParts = formatLine.replace('Format:', '').split(',').map((p) => p.trim());
  const startIdx = formatParts.indexOf('Start');
  const endIdx = formatParts.indexOf('End');
  const textIdx = formatParts.indexOf('Text');

  if (startIdx === -1 || endIdx === -1 || textIdx === -1) return segments;

  for (const eventLine of eventLines) {
    const parts = eventLine.replace('Dialogue:', '').split(',');
    if (parts.length <= textIdx) continue;

    const startStr = (parts[startIdx] || '').trim();
    const endStr = (parts[endIdx] || '').trim();
    const text = parts.slice(textIdx).join(',').trim();

    // 清理 ASS 格式控制符
    const cleanText = text
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/<[^>]+>/g, '')
      .trim();

    if (!cleanText) continue;

    const start = parseAssTime(startStr);
    const end = parseAssTime(endStr);

    if (start !== null && end !== null) {
      segments.push({ start, end, text: cleanText });
    }
  }

  return segments;
}

/**
 * 解析 .srt 字幕为 MediaIngestSubtitleSegment[]
 */
function parseSrtSubtitle(srtContent: string): MediaIngestSubtitleSegment[] {
  const segments: MediaIngestSubtitleSegment[] = [];
  const blocks = srtContent.trim().split(/\n\n+/);

  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.length < 3) continue;

    const timeLine = lines[1];
    const textLines = lines.slice(2);
    const text = textLines.join('\n').trim();

    if (!text) continue;

    const timeMatch = timeLine.match(/(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/);
    if (!timeMatch) continue;

    const start =
      parseInt(timeMatch[1]) * 3600 +
      parseInt(timeMatch[2]) * 60 +
      parseInt(timeMatch[3]) +
      parseInt(timeMatch[4]) / 1000;

    const end =
      parseInt(timeMatch[5]) * 3600 +
      parseInt(timeMatch[6]) * 60 +
      parseInt(timeMatch[7]) +
      parseInt(timeMatch[8]) / 1000;

    segments.push({ start, end, text });
  }

  return segments;
}

/**
 * 解析 ASS 时间字符串为秒数
 */
function parseAssTime(timeStr: string): number | null {
  // 格式: HH:MM:SS.cc (centiseconds)
  const match = timeStr.match(/^(\d+):(\d{2}):(\d{2})\.(\d{2})$/);
  if (!match) return null;
  return (
    parseInt(match[1]) * 3600 +
    parseInt(match[2]) * 60 +
    parseInt(match[3]) +
    parseInt(match[4]) / 100
  );
}

/**
 * 下载并解析字幕文件
 */
async function downloadAndParseSubtitle(subtitleUrl: string, cookie?: string): Promise<MediaIngestSubtitleSegment[]> {
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.bilibili.com',
    };
    if (cookie) {
      headers['Cookie'] = cookie;
    }

    const response = await fetch(subtitleUrl, { headers });
    if (!response.ok) return [];

    const arrayBuffer = await response.arrayBuffer();
    //尝试 UTF-8 解码，失败则尝试 GBK（中文编码）
    let text: string;
    try {
      text = new TextDecoder('utf-8').decode(arrayBuffer);
    } catch {
      text = new TextDecoder('gbk').decode(arrayBuffer);
    }

    const url = subtitleUrl.toLowerCase();
    if (url.endsWith('.ass') || url.includes('format=ass')) {
      return parseAssSubtitle(text);
    } else if (url.endsWith('.srt') || url.includes('format=srt')) {
      return parseSrtSubtitle(text);
    }

    // 尝试根据内容判断
    if (text.includes('[Script Info]') || text.includes('[Events]')) {
      return parseAssSubtitle(text);
    } else if (/^\d+\n\n\d{2}:\d{2}/.test(text)) {
      return parseSrtSubtitle(text);
    }

    return [];
  } catch (error) {
    console.warn('[bilibiliIngest] subtitle download failed:', error);
    return [];
  }
}

// ---------------------------------------------------------------------------
// 主逻辑
// ---------------------------------------------------------------------------

/**
 * 尝试从 Bilibili 字幕接口获取字幕
 *
 * 流程：
 * 1. 获取 WBI 密钥
 * 2. 生成 WBI 签名参数
 * 3. 调用 x/player/wbi/v2 获取字幕列表
 * 4. 下载并解析 ASS/SRT 字幕文件
 */
async function tryFetchBilibiliSubtitles(
  url: string,
  cookie?: string,
): Promise<MediaIngestSubtitleSegment[] | null> {
  const videoId = parseBilibiliVideoId(url);
  if (!videoId) return null;

  //1. 获取 WBI 密钥
  const keys = await fetchWbiKeys(cookie);
  if (!keys) {
    console.warn('[bilibiliIngest] failed to fetch WBI keys');
    return null;
  }

  // 2. 生成 WBI 签名参数
  const wbiParams = await buildWbiParams(videoId, keys.imgKey, keys.subKey);

  // 3. 调用字幕接口
  const apiUrl = `${WBI_PLAYER_URL}?${wbiParams}`;
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.bilibili.com',
    };
    if (cookie) {
      headers['Cookie'] = cookie;
    }

    const response = await fetch(apiUrl, { headers });
    if (!response.ok) return null;

    const data = await response.json();
    if (data.code !== 0 || !data.data?.subtitle?.subtitles?.length) {
      return null;
    }

    // 4. 下载并解析第一个字幕
    const subtitleInfo = data.data.subtitle.subtitles[0];
    if (!subtitleInfo.subtitle_url) {
      return null;
    }

    const segments = await downloadAndParseSubtitle(subtitleInfo.subtitle_url, cookie);
    return segments.length > 0 ? segments : null;
  } catch (error) {
    console.warn('[bilibiliIngest] subtitle API call failed:', error);
    return null;
  }
}

/**
 * Subtitle-first ingest 主入口
 *
 * @param url - Bilibili 视频 URL
 * @param options - 可选配置
 * @param options.cookie - 可选的 Cookie（用于需要登录的字幕）
 * @param options.forceAsr - 强制跳过字幕抓取，直接使用 ASR
 *
 * 流程：
 * 1. 尝试抓取字幕 -> 成功则返回字幕 + mediaUrl
 * 2. 失败则标记 needsDownload: true，由调用方处理下载 + ASR
 */
export async function ingestBilibiliSubtitleFirst(
  url: string,
  options?: { cookie?: string; forceAsr?: boolean },
): Promise<MediaIngestResult> {
  const result: MediaIngestResult = {
    sourceUrl: url,
    platform: 'bilibili',
    needsDownload: true,
  };

  // 如果强制 ASR，直接跳过字幕抓取
  if (options?.forceAsr) {
    return result;
  }

  // 尝试获取字幕
  try {
    const subtitles = await tryFetchBilibiliSubtitles(url, options?.cookie);
    if (subtitles && subtitles.length > 0) {
      result.subtitles = subtitles;
      result.subtitleText = subtitles.map((s) => s.text).join('\n');
      result.needsDownload = false;
      // TODO: P2 获取 mediaUrl（mp4 地址）
    }
  } catch (error) {
    // 字幕抓取失败，记录日志但不阻塞流程
    console.warn('[bilibiliIngest] subtitle fetch failed, fallback to download + ASR:', error);
  }

  return result;
}

/**
 * 获取默认的 ASR 输入配置（用于字幕抓取失败时的 fallback）
 */
export function getAsrFallbackConfig(): { language: string; maxChars: number } {
  return {
    language: 'auto',
    maxChars: 50,
  };
}