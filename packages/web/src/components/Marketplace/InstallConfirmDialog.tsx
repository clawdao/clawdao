/**
 * InstallConfirmDialog — 「安装应用到本地」的确认弹窗（展示层，两个入口共用）
 *
 *  - 发现页「安装」（MarketplaceInstallHandler）
 *  - 应用页「导入 → 从 URL 导入」（ProjectsPage）
 *
 * 纯展示组件：路径计算 / 目录选择 / 任务派发逻辑都在 caller 或
 * services/appInstallTask.ts，这里只渲染 + 回调。
 *
 * v1.0.33 / fix-09 —— Windows 兼容 + 手动下载兜底：
 *  1. 路径由调用方用 Tauri `join()` 拼好（Windows 是 `\`），这里只显示；
 *  2. 新增「直接下载」区块：自动安装失败时，用户可以自己下载 ZIP 解压到安装路径；
 *  3. 文案改成「桌面端原生安装（没装 Git 也能装）」，不再暗示需要命令行。
 */

import React from 'react';
import { XMarkIcon, FolderOpenIcon, ArrowDownTrayIcon, LinkIcon } from '@heroicons/react/24/solid';

export interface InstallConfirmDialogProps {
  /** 弹窗标题，如「确认安装应用」/「确认从 URL 导入」 */
  title: string;
  /** 应用名 */
  name: string;
  /** 来源 URL */
  sourceUrl: string;
  /** 价格标签（免费/积分/付费）；URL 导入不传则不显示 */
  priceLabel?: string;
  /** 安装目标路径（完整路径，含应用目录名） */
  targetDir: string;
  /**
   * 可手动下载的源码包直链（由 Rust `install_source_info` 推导）。
   * 空数组 ⇒ 只展示仓库页面链接。
   */
  downloadUrls?: string[];
  /** 派发中（禁用按钮 + 文案） */
  dispatching: boolean;
  onChangeDir: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 打开外部链接（系统浏览器）。失败只记日志 —— 不该因为打不开链接而中断安装流程。 */
async function openExternal(url: string): Promise<void> {
  try {
    const { open } = await import('@tauri-apps/plugin-shell');
    await open(url);
  } catch (err) {
    console.warn('[install-dialog] 打开链接失败:', err);
  }
}

/** 复制到剪贴板。 */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    console.warn('[install-dialog] 复制失败:', err);
  }
}

const InstallConfirmDialog: React.FC<InstallConfirmDialogProps> = ({
  title,
  name,
  sourceUrl,
  priceLabel,
  targetDir,
  downloadUrls = [],
  dispatching,
  onChangeDir,
  onConfirm,
  onCancel,
}) => {
  const links: Array<{ label: string; url: string }> = [];
  if (downloadUrls.length > 0) {
    downloadUrls.forEach((url, i) => {
      links.push({ label: i === 0 ? '源码包（ZIP，推荐）' : `源码包（ZIP，备选 ${i}）`, url });
    });
  }
  if (sourceUrl) {
    links.push({ label: '仓库页面', url: sourceUrl });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white dark:bg-claude-surface rounded-2xl border border-claude-border shadow-xl w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-claude-border">
          <h2 className="text-lg font-semibold text-claude-text">{title}</h2>
          <button
            onClick={onCancel}
            className="w-8 h-8 rounded-lg hover:bg-claude-bg flex items-center justify-center text-claude-textSecondary"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-4 space-y-3">
          <div className="text-sm text-claude-text">
            即将安装应用 <span className="font-semibold">「{name}」</span>
            {priceLabel && (
              <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-green-100 text-green-700">
                {priceLabel}
              </span>
            )}
          </div>
          <div className="text-xs text-claude-textSecondary break-all">
            来源：{sourceUrl}
          </div>

          {/* 安装路径（可更改） */}
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">安装路径</label>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-xs text-claude-text">
                {targetDir}
              </code>
              <button
                onClick={onChangeDir}
                className="shrink-0 flex items-center gap-1 px-2.5 py-2 text-xs rounded-lg border border-claude-border text-claude-textSecondary hover:bg-claude-bg"
              >
                <FolderOpenIcon className="w-4 h-4" />
                更改…
              </button>
            </div>
          </div>

          {/* 直接下载（自动安装失败时的兜底） */}
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              直接下载
              <span className="ml-1 text-xs font-normal text-claude-textSecondary">
                （也可以自己下载后解压到上面的安装路径）
              </span>
            </label>
            <div className="space-y-1.5">
              {links.map((link, i) => (
                <div
                  key={`${i}-${link.url}`}
                  className="flex items-center gap-2 bg-claude-surfaceInset border border-claude-border rounded-lg px-2.5 py-2"
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium text-claude-text">{link.label}</div>
                    <div className="text-[11px] text-claude-textSecondary truncate" title={link.url}>
                      {link.url}
                    </div>
                  </div>
                  <button
                    onClick={() => void openExternal(link.url)}
                    title="用系统浏览器打开"
                    className="shrink-0 flex items-center gap-1 px-2 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-bg"
                  >
                    <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                    打开
                  </button>
                  <button
                    onClick={() => void copyText(link.url)}
                    title="复制链接"
                    className="shrink-0 flex items-center gap-1 px-2 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-bg"
                  >
                    <LinkIcon className="w-3.5 h-3.5" />
                    复制
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 提示 */}
          <div className="text-xs text-claude-textSecondary bg-claude-surfaceInset rounded-lg px-3 py-2 space-y-1">
            <p>· 下载安装由桌面端原生完成：**电脑没装 Git 也没关系**，会自动改用「下载源码包」方式。</p>
            <p>· 下载完成后，AI 员工会继续完成依赖安装与初始化，可能消耗一定的 token。</p>
            <p>· 任务一旦开始无法中途取消，可在「任务」页查看执行进度。</p>
            <p>· 若自动安装失败，可用上面的链接手动下载，解压到安装路径后重新发起安装。</p>
            <p>· 安装完成后会自动注册到「应用」列表。</p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 px-6 py-4 border-t border-claude-border">
          <button
            onClick={onCancel}
            disabled={dispatching}
            className="px-4 py-2 text-sm rounded-lg border border-claude-border text-claude-text hover:bg-claude-bg disabled:opacity-50"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={dispatching}
            className="px-4 py-2 text-sm rounded-lg bg-claude-accent text-white hover:opacity-90 disabled:opacity-50"
          >
            {dispatching ? '正在派发…' : '确认安装'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default InstallConfirmDialog;
