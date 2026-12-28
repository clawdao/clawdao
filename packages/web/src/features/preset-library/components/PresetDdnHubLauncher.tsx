import React, { useState } from 'react';
import { Squares2X2Icon, ArrowTopRightOnSquareIcon } from '@heroicons/react/24/solid';
import { openDdnHubMarketplaceWindow } from '../../../apps/marketplace/ddn-hub-marketplace';

/**
 * PresetDdnHubLauncher — Preset Library 内的 DDN-Hub 完整市场入口
 *
 * ClawDao 项目里调用 DDN-Hub Marketplace 的统一入口。
 * 桌面端通过 Tauri WebviewWindow 打开独立窗口（WebView 模式）；
 * ddn-hub 内部 Marketplace 全程使用原生页面（mobile/src/pages/marketplace/*）。
 */
export const PresetDdnHubLauncher: React.FC<{
  className?: string;
}> = ({ className }) => {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpen = async () => {
    setOpening(true);
    setError(null);
    try {
      await openDdnHubMarketplaceWindow({
        windowTitle: '亿检链应用市场',
        width: 1180,
        height: 760,
      });
    } catch (e: any) {
      setError(e?.message || '打开亿检链应用市场失败');
    } finally {
      setOpening(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleOpen}
      disabled={opening}
      className={
        className ||
        'inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-claude-accent text-white text-sm font-medium hover:opacity-90 disabled:opacity-50 transition'
      }
    >
      <Squares2X2Icon className="w-4 h-4" />
      <span>{opening ? '打开中…' : '亿检链应用市场'}</span>
      <ArrowTopRightOnSquareIcon className="w-3.5 h-3.5 opacity-80" />
      {error && (
        <span className="ml-2 text-xs text-red-300" title={error}>
          ⚠
        </span>
      )}
    </button>
  );
};

export default PresetDdnHubLauncher;
