/**
 * installSource — 「这个源码链接能怎么下载」的查询封装
 *
 * v1.0.33 / fix-09
 *
 * ## 为什么不在前端自己推导直链
 *
 * 推导规则（gitee / github / gitlab 各不相同，还要问托管方的
 * default_branch API）**只在 Rust 侧有一份实现**
 * （`src-tauri/src/commands/marketplace_install.rs`）。
 * 前端再写一份 = 两套规则必然漂移，而漂移出来的后果是
 * 「点下载链接 404」——用户看到的仍然是坏体验。
 *
 * ⇒ 前端只负责**问**，并把答案渲染出来。
 */

import { invoke } from '../tauri';

export interface InstallSourceInfo {
  /** `zip` | `git` | `unknown` */
  kind: string;
  /** 规范化的源码地址（去掉 .git / 查询串） */
  sourceUrl: string;
  /** 仓库名 */
  repoName: string;
  /** 可用的源码包直链（第一个是「推荐」） */
  downloadUrls: string[];
  /** 是否能推导出源码包直链（自建 gitlab 等为 false） */
  supportsArchive: boolean;
}

/** 兜底：Rust 不可用（web 模式 / 命令缺失）时至少把原地址给用户。 */
function fallback(sourceUrl: string): InstallSourceInfo {
  return {
    kind: 'unknown',
    sourceUrl,
    repoName: '',
    downloadUrls: [],
    supportsArchive: false,
  };
}

/**
 * 查询源码信息。**永不抛错** —— 拿不到就退回「只显示原地址」，
 * 不能因为一个辅助信息把整个安装弹窗卡住。
 */
export async function loadInstallSourceInfo(url: string): Promise<InstallSourceInfo> {
  const trimmed = (url || '').trim();
  if (!trimmed) return fallback('');
  try {
    const info = await invoke<{
      kind?: string;
      sourceUrl?: string;
      repoName?: string;
      downloadUrls?: string[];
      supportsArchive?: boolean;
    }>('install_source_info', { url: trimmed });
    return {
      kind: info?.kind ?? 'unknown',
      sourceUrl: info?.sourceUrl || trimmed,
      repoName: info?.repoName ?? '',
      downloadUrls: Array.isArray(info?.downloadUrls) ? info.downloadUrls : [],
      supportsArchive: info?.supportsArchive === true,
    };
  } catch (err) {
    console.warn('[install-source] 查询源码信息失败，回退到原地址:', err);
    return fallback(trimmed);
  }
}
