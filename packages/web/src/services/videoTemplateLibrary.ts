/**
 * 视频模板库服务
 *
 * 参考 aigcpanel 的 VideoTemplateService 设计：
 * - 支持上传视频作为形象预设
 * - 自动转码为标准格式（H.264）
 * - 存储视频元信息（时长、分辨率等）
 *
 * 用途：
 * - 数字人视频生成时使用录制的视频作为形象参考
 * - MuseTalk/Wav2Lip 等模型支持 video_reference 模式
 */

import { localStore } from './store';

export interface VideoTemplateEntry {
  id: string;
  name: string;
  videoPath: string;
  thumbnailPath?: string;
  /** 视频元信息 */
  info?: {
    duration?: number;
    width?: number;
    height?: number;
    codec?: string;
    fps?: number;
  };
  /** 标签 */
  tags?: string[];
  source: 'upload' | 'preset' | 'cloud';
  createdAt: string;
  updatedAt: string;
}

const STORE_KEY = 'video_template_library_v1';

/**
 * 加载所有视频模板
 */
export async function listVideoTemplates(): Promise<VideoTemplateEntry[]> {
  const stored = await localStore.getItem<VideoTemplateEntry[]>(STORE_KEY);
  return stored ?? [];
}

/**
 * 保存视频模板
 */
export async function saveVideoTemplate(entry: VideoTemplateEntry): Promise<void> {
  const all = await listVideoTemplates();
  const filtered = all.filter((e) => e.id !== entry.id);
  await localStore.setItem(STORE_KEY, [...filtered, entry]);
}

/**
 * 获取单个视频模板
 */
export async function getVideoTemplate(id: string): Promise<VideoTemplateEntry | undefined> {
  const all = await listVideoTemplates();
  return all.find((e) => e.id === id);
}

/**
 * 删除视频模板
 */
export async function deleteVideoTemplate(id: string): Promise<void> {
  const all = await listVideoTemplates();
  await localStore.setItem(STORE_KEY, all.filter((e) => e.id !== id));
}

/**
 * 按名称查找视频模板
 */
export async function findVideoTemplateByName(name: string): Promise<VideoTemplateEntry | undefined> {
  const all = await listVideoTemplates();
  return all.find((e) => e.name === name);
}

/**
 * 更新视频模板
 */
export async function updateVideoTemplate(id: string, patch: Partial<VideoTemplateEntry>): Promise<void> {
  const all = await listVideoTemplates();
  const idx = all.findIndex((e) => e.id === id);
  if (idx !== -1) {
    all[idx] = { ...all[idx], ...patch, updatedAt: new Date().toISOString() };
    await localStore.setItem(STORE_KEY, all);
  }
}

export const videoTemplateLibrary = {
  list: listVideoTemplates,
  save: saveVideoTemplate,
  get: getVideoTemplate,
  delete: deleteVideoTemplate,
  findByName: findVideoTemplateByName,
  update: updateVideoTemplate,
};
