import { invoke } from './tauri';
import { localStore } from './store';

export type MediaAssetKind = 'avatarImage' | 'avatarVideo' | 'audio' | 'video' | 'cover' | 'bgm';
export type MediaAssetSource = 'upload' | 'generated' | 'url';
export type BgmStyle = 'upbeat' | 'calm' | 'dramatic' | 'inspiring' | 'sad' | 'happy' | 'custom';
export type MaterialSource = 'pexels' | 'pixabay' | 'local' | 'url';

export interface MediaAssetEntry {
  id: string;
  kind: MediaAssetKind;
  name: string;
  path: string;
  source: MediaAssetSource;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * BGM 相关扩展信息
 */
export interface BgmAssetEntry extends MediaAssetEntry {
  kind: 'bgm';
  bgmStyle?: BgmStyle;
  duration?: number; // 秒
  bpm?: number;
  /** 歌词文件路径（可选） */
  lyricsPath?: string;
  /** 是否可用于自动混音 */
  autoMixable?: boolean;
}

/**
 * BGM 混音配置
 */
export interface BgmMixConfig {
  /** BGM 文件路径 */
  bgmPath: string;
  /** BGM 音量 0-1 */
  bgmVolume?: number;
  /** 原音音量 0-1 */
  mainVolume?: number;
  /** 淡入时长（秒） */
  fadeInDuration?: number;
  /** 淡出时长（秒） */
  fadeOutDuration?: number;
  /** 混音开始时间（秒，相对最终视频） */
  mixStartTime?: number;
  /** 混音结束时间（秒，相对最终视频） */
  mixEndTime?: number;
  /** 循环播放直到视频结束 */
  loopUntilEnd?: boolean;
}

const STORE_KEY = 'aigc_media_asset_library_v1';

async function loadAll(): Promise<MediaAssetEntry[]> {
  return (await localStore.getItem<MediaAssetEntry[]>(STORE_KEY)) ?? [];
}

async function persistAll(entries: MediaAssetEntry[]): Promise<void> {
  await localStore.setItem(STORE_KEY, entries);
}

/**
 * 素材下载配置
 */
export interface MaterialDownloadConfig {
  /** 下载质量：high / medium / low */
  quality?: 'high' | 'medium' | 'low';
  /** 输出格式：mp4 / webm / mov / mp3 / wav */
  format?: 'mp4' | 'webm' | 'mov' | 'mp3' | 'wav' | 'jpg' | 'png' | 'webp';
  /** 期望尺寸（宽像素），自动选最接近的 */
  size?: number;
  /** 文件名（不含扩展名） */
  filename?: string;
  /** 保存目录（默认素材库目录） */
  saveDir?: string;
  /** 下载线程数（默认 4） */
  chunkSize?: number;
}

/**
 * 素材搜索结果项
 */
export interface MaterialSearchItem {
  id: string;
  source: MaterialSource;
  title: string;
  thumbnailUrl: string;
  downloadUrl?: string;
  duration?: number; // 秒，视频/音频
  width?: number;
  height?: number;
  /** 创作者/作者 */
  author?: string;
  /** 授权类型 */
  license?: string;
}

/**
 * Pexels 素材服务（存根）
 * TODO: 实现 Pexels API 集成
 * https://www.pexels.com/api/
 */
export const PexelsService = {
  /**
   * 搜索 Pexels 素材
   * @param query搜索关键词
   * @param page 页码
   * @param perPage 每页数量
   */
  async search(_query: string, _page = 1, _perPage = 20): Promise<MaterialSearchItem[]> {
    // TODO: 实现 Pexels API 调用
    // const response = await fetch(`https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&page=${page}&per_page=${perPage}`, {
    //   headers: { Authorization: 'YOUR_PEXELS_API_KEY' },
    // });
    console.warn('[PexelsService] search not implemented — API key required');
    return [];
  },

  /**
   * 下载 Pexels 素材
   * @param videoId Pexels 视频 ID
   * @param config 下载配置
   */
  async download(_videoId: string, _config?: MaterialDownloadConfig): Promise<string | null> {
    // TODO: 实现 Pexels 下载
    // const fileUrl = await getDownloadUrl(videoId);
    // return downloadFromUrl(fileUrl, config);
    console.warn('[PexelsService] download not implemented — API key required');
    return null;
  },
};

/**
 * Pixabay 素材服务（存根）
 * TODO: 实现 Pixabay API 集成
 * https://pixabay.com/api/
 */
export const PixabayService = {
  /**
   * 搜索 Pixabay 素材
   * @param query 搜索关键词
   * @param type 类型：video / photo / all
   * @param page 页码
   * @param perPage 每页数量
   */
  async search(_query: string, _type: 'video' | 'photo' | 'all' = 'all', _page = 1, _perPage = 20): Promise<MaterialSearchItem[]> {
    // TODO: 实现 Pixabay API 调用
    // const response = await fetch(`https://pixabay.com/api/?key=YOUR_KEY&q=${encodeURIComponent(query)}&video_type=${type}&page=${page}&per_page=${perPage}`);
    console.warn('[PixabayService] search not implemented — API key required');
    return [];
  },

  /**
   * 下载 Pixabay 素材
   * @param mediaId Pixabay 媒体 ID
   * @param config 下载配置
   */
  async download(_mediaId: string, _config?: MaterialDownloadConfig): Promise<string | null> {
    // TODO: 实现 Pixabay 下载
    // const fileUrl = await getDownloadUrl(mediaId);
    // return downloadFromUrl(fileUrl, config);
    console.warn('[PixabayService] download not implemented — API key required');
    return null;
  },
};

/**
 * 从 URL 下载二进制文件（支持断点续传）
 * 使用 Tauri proxy_http_request_binary 命令
 */
export async function downloadFromUrl(
  url: string,
  options?: {
    headers?: Record<string, string>;
    chunkSize?: number;
    savePath?: string;
  },
): Promise<string | null> {
  try {
    const savePath = await invoke<string>('proxy_http_request_binary', {
      // ⚠️ **故意不走** `withLocalEndpoint`：这里是**用户给的素材 URL**
      //   ⇒ 必须保持 SSRF 严格（loopback / 私网 / 云元数据一律拒）。
      url,
      headers: options?.headers ?? {},
      chunkSize: options?.chunkSize ?? 8192,
      savePath: options?.savePath,
    });
    return savePath;
  } catch (error) {
    console.error('[mediaAssetLibrary] downloadFromUrl failed:', error);
    return null;
  }
}

export const mediaAssetLibrary = {
  async list(kind?: MediaAssetKind): Promise<MediaAssetEntry[]> {
    const entries = await loadAll();
    return kind ? entries.filter((entry) => entry.kind === kind) : entries;
  },

  async save(entry: MediaAssetEntry): Promise<void> {
    const entries = await loadAll();
    const filtered = entries.filter((item) => item.id !== entry.id);
    await persistAll([entry, ...filtered]);
  },

  async saveMany(nextEntries: MediaAssetEntry[]): Promise<void> {
    const entries = await loadAll();
    const nextIds = new Set(nextEntries.map((entry) => entry.id));
    await persistAll([...nextEntries, ...entries.filter((entry) => !nextIds.has(entry.id))]);
  },

  async remove(id: string): Promise<void> {
    const entries = await loadAll();
    await persistAll(entries.filter((entry) => entry.id !== id));
  },

  async clear(): Promise<void> {
    await persistAll([]);
  },

  // BGM-specific methods
  async listBgm(): Promise<BgmAssetEntry[]> {
    const entries = await loadAll();
    return entries.filter((entry) => entry.kind === 'bgm') as BgmAssetEntry[];
  },

  async saveBgm(entry: BgmAssetEntry): Promise<void> {
    const entries = await loadAll();
    const filtered = entries.filter((item) => item.id !== entry.id);
    await persistAll([entry, ...filtered]);
  },

  async findBgmByStyle(style: BgmStyle): Promise<BgmAssetEntry[]> {
    const entries = await loadAll();
    return entries.filter(
      (entry) => entry.kind === 'bgm' && (entry as BgmAssetEntry).bgmStyle === style,
    ) as BgmAssetEntry[];
  },
};
