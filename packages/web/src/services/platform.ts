/**
 * 平台运行环境检测与抽象层（PlatformAbstractions）
 *
 * 提供运行时环境检测（Tauri / Browser / Electron）以及跨平台的文件/对话框抽象，
 * 使得核心基础设施层在 Tauri 和浏览器环境中均可运行。
 *
 * @module platform
 */
// ⭐ v1.0.35 / plan 131 —— 确认弹窗的唯一入口（应用内弹窗兜底）。
import { safeConfirm } from './confirmService';

export type RuntimeEnv = 'tauri' | 'browser' | 'electron' | 'unknown';

/**
 * 检测当前运行环境。
 * 优先检测 Tauri（window.__TAURI__），然后检测 Electron，最后 fallback 到 browser。
 */
export function detectRuntime(): RuntimeEnv {
  try {
    if (typeof window !== 'undefined' && (window as any).__TAURI__ !== undefined) {
      return 'tauri';
    }
  } catch {
    // no-op
  }
  try {
    if (typeof process !== 'undefined' && process.versions?.electron) {
      return 'electron';
    }
  } catch {
    // no-op
  }
  return 'browser';
}

/** 是否当前运行在 Tauri 环境中 */
export const isTauri = (): boolean => detectRuntime() === 'tauri';

/** 是否当前运行在浏览器环境中 */
export const isBrowser = (): boolean => detectRuntime() === 'browser';

// ---------------------------------------------------------------------------
// PlatformDialog — 文件选择/保存对话框抽象
// ---------------------------------------------------------------------------

export interface DialogOpenOptions {
  multiple?: boolean;
  filters?: Array<{ name: string; extensions: string[] }>;
  defaultPath?: string;
}

export interface DialogSaveOptions {
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

/**
 * 浏览器环境下的文件打开实现：创建隐藏的 <input type=file> 并返回选中路径。
 * 注意：浏览器环境下返回的是 Blob URL 而非真实文件系统路径。
 */
function browserFileOpen(options?: DialogOpenOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = options?.multiple ?? false;
    if (options?.filters?.length) {
      input.accept = options.filters
        .flatMap((f) => f.extensions)
        .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
        .join(',');
    }
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) {
        resolve(file.name);
      } else {
        resolve(null);
      }
    };
    input.click();
  });
}

/** 浏览器环境下的文件保存实现（目前仅返回默认路径） */
function browserFileSave(_options?: DialogSaveOptions): Promise<string | null> {
  // 浏览器环境下无法直接写入文件系统，返回 null 表示由调用方 fallback
  return Promise.resolve(null);
}

export const platformDialog = {
  /**
   * 打开文件选择对话框。
   * - Tauri 环境：使用 @tauri-apps/plugin-dialog
   * - 浏览器环境：创建隐藏的 <input type=file>
   */
  async open(options?: DialogOpenOptions): Promise<string | null> {
    if (isTauri()) {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        return await open({
          multiple: options?.multiple,
          filters: options?.filters,
          defaultPath: options?.defaultPath,
        });
      } catch {
        return browserFileOpen(options);
      }
    }
    return browserFileOpen(options);
  },

  /**
   * 打开文件保存对话框。
   * - Tauri 环境：使用 @tauri-apps/plugin-dialog
   * - 浏览器环境：返回 null
   */
  async save(options?: DialogSaveOptions): Promise<string | null> {
    if (isTauri()) {
      try {
        const { save } = await import('@tauri-apps/plugin-dialog');
        return await save({
          defaultPath: options?.defaultPath,
          filters: options?.filters,
        });
      } catch {
        return browserFileSave(options);
      }
    }
    return browserFileSave(options);
  },

  /**
   * 显示确认对话框。
   * - Tauri 环境：使用 @tauri-apps/plugin-dialog
   * - 浏览器环境：使用 window.confirm
   *
   * ⭐ v1.0.35 / plan 131 —— 统一走 `safeConfirm`：
   *   原实现的两条退路都**在桌面端失效**：
   *   · `ask` 会被 Tauri 的 ACL 拒绝（`plugin:dialog|ask not allowed by ACL`）
   *     ⇒ catch 里掉到 `window.confirm`；
   *   · 而桌面端 WKWebView **不实现** JS 确认面板（wry 0.55）⇒
   *     `window.confirm` 直接返回 false ⇒ 用户看到「点了没反应」。
   */
  async ask(title: string, message: string): Promise<boolean> {
    return safeConfirm(message, { title });
  },
};

// ---------------------------------------------------------------------------
// PlatformFs — 文件读写抽象
// ---------------------------------------------------------------------------

export const platformFs = {
  /**
   * 读取文本文件。
   * - Tauri 环境：使用 @tauri-apps/plugin-fs
   * - 浏览器环境：使用 fetch + Blob
   */
  async readTextFile(path: string): Promise<string> {
    if (isTauri()) {
      const { readTextFile } = await import('@tauri-apps/plugin-fs');
      return readTextFile(path);
    }
    // 浏览器环境：通过 fetch 读取
    const response = await fetch(path);
    if (!response.ok) {
      throw new Error(`Failed to read file: ${response.statusText}`);
    }
    return response.text();
  },

  /**
   * 写入文本文件。
   * - Tauri 环境：使用 @tauri-apps/plugin-fs
   * - 浏览器环境：创建 Blob URL（不实际写入文件系统）
   */
  async writeTextFile(path: string, content: string): Promise<void> {
    if (isTauri()) {
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');
      return writeTextFile(path, content);
    }
    // 浏览器环境：仅 console.warn，不实际写入
    console.warn(`[PlatformFs] Browser mode: writeTextFile('${path}') not persisted`);
  },
};

// ---------------------------------------------------------------------------
// 「在 … 中显示」菜单文案 —— 按 OS 的原生文件管理器命名
// ---------------------------------------------------------------------------

/**
 * 菜单项「在 Finder / 资源管理器 / 文件管理器中显示」的文案。
 *
 * 为什么按平台取名（2026-12-13 用户批注）：Windows 用户看到「在 Finder 中显示」
 * 找不到 Finder；macOS 用户看到「资源管理器」也不知道指的是哪个东西。
 * 平台在运行期不会变，所以调用方可以取一次缓存。
 *
 * ⭐ 单一机制：所有「在 … 中显示」的菜单项都走这里（文件右键菜单 / 应用分组 ⋯ 菜单），
 *   不要在组件里各写一份判断。
 */
export function showInShellLabel(): string {
  if (typeof navigator === 'undefined') return '在文件管理器中显示';
  const ua = navigator.userAgent;
  if (/Mac/i.test(ua)) return '在 Finder 中显示';
  if (/Windows/i.test(ua)) return '在资源管理器中显示';
  return '在文件管理器中显示';
}
