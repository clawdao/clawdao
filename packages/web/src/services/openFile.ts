/**
 * openFile.ts
 *
 * 使用系统能力打开本地文件/文件夹。
 *
 * 参考 bilibili-video-downloader 项目：不依赖 `convertFileSrc` 或 `assetProtocol`，
 * 而是调用 `tauri-plugin-opener` 在系统层面打开文件。
 */
import { revealItemInDir, openPath } from '@tauri-apps/plugin-opener';

/**
 * 在系统文件管理器中定位并高亮指定文件/文件夹。
 */
export async function openInFolder(filePath: string): Promise<void> {
  await revealItemInDir(filePath);
}

/**
 * 使用系统默认程序打开文件（如用视频播放器打开 .mp4）。
 */
export async function openWithDefaultApp(filePath: string): Promise<void> {
  await openPath(filePath);
}
