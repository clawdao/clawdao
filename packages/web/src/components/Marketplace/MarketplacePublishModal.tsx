/**
 * MarketplacePublishModal — 把本地导出**直接发布到「发现」市场**（v1.0.32 / plan 069）
 *
 * ## ⚠️ v1.0.41 / plan 204 后的定位：**只剩「组织模板（template）」在用**
 *
 * 员工 / 技能 / MCP / 应用 四类已迁到客户端独立发布页 `UnifiedPublishPage`
 * （`/publish`，源文件解析 + 提交自动打包 + 直连用户资产 API；不走 iframe）。
 * 组织模板（`template`）不在四类里 ⇒ 保留本弹窗供 `OrgEditorCanvas` 使用，
 * 并修好 plan 204 §1.3 的 B2（origin 白名单）与 B3（prefill ack）。
 *
 * ## 为什么用 iframe 而不是直接调 API
 *
 * · 发布要走 ddn-hub 的草稿 → AI 审计 → 提审状态机，
 *   绕开表单直接 POST 等于替用户做了「怎么定价、要不要收费」的决定；
 * · iframe 是既有的、已验证的通道（见 ddn-hub-marketplace.tsx 的 origin 白名单），
 *   不新增第二条跨域通道，也就不用新增一份白名单；
 * · 用户看得见自己填的每一个字段 —— 发布是**公开可见**的动作，不该黑箱。
 *
 * ## 正文怎么过去的
 *
 * postMessage `{type:'clawdao-publish-prefill', snapshot, label}` →
 * ddn-hub `PublishEdit.tsx` 接收后预填表单，并把 snapshot 作为
 * `configSnapshot` 随草稿提交（服务端存进 marketplace_asset.configSnapshot）。
 *
 * ⚠️ 桌面端手里只有一段内存 JSON，**没有 CDN 也没有 git 仓库**可指 ——
 * 这正是服务端必须支持 inline configSnapshot 的原因。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DdnHubMarketplaceView } from '../../apps/marketplace/ddn-hub-marketplace';
import { getDdnHubAdminBaseUrl } from '../../services/ddnHubConfig';
import {
  ASSET_SPECS,
  type MarketplaceAssetType,
  type MarketplaceSnapshot,
} from '../../services/marketplace/marketplaceTransfer';

/** ddn-hub admin 页面的精确 origin（iframe 与 postMessage 的 targetOrigin）。 */
function resolveDdnHubOrigin(): string {
  try {
    return new URL(getDdnHubAdminBaseUrl()).origin;
  } catch {
    return '';
  }
}

export interface MarketplacePublishModalProps {
  open: boolean;
  onClose: () => void;
  /** 要发布的正文（已由 marketplaceTransfer 构造并校验过） */
  snapshot: MarketplaceSnapshot | null;
  /** 弹窗上给用户看的来源描述，例如「组织编排 · AI 开发团队」 */
  sourceLabel?: string;
}

const ASSET_COLOR: Record<MarketplaceAssetType, string> = {
  app: '#1677ff',
  skill: '#722ed1',
  mcp: '#13c2c2',
  prompt: '#fa8c16',
  employee: '#c41d7f',
  template: '#d48806',
};

export const MarketplacePublishModal: React.FC<MarketplacePublishModalProps> = ({
  open,
  onClose,
  snapshot,
  sourceLabel,
}) => {
  const [iframeReady, setIframeReady] = useState(false);
  // ⭐ plan 204 B3：只有收到子窗口 ack 才算「已带入」——发出即显示 ✓ 是误报成功
  const [acked, setAcked] = useState(false);
  const [sendSeq, setSendSeq] = useState(0);
  // 同一个 iframe 会因 token 变化重载；每次 onLoad 都要能再发一次
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const targetOrigin = resolveDdnHubOrigin();

  const sendPrefill = useCallback(() => {
    if (!snapshot) return;
    const frame = iframeRef.current;
    if (!frame?.contentWindow || !targetOrigin) return;
    try {
      frame.contentWindow.postMessage(
        {
          type: 'clawdao-publish-prefill',
          snapshot,
          label: sourceLabel || 'ClawDao',
        },
        // ⚠️ 必须给**精确 origin**（ddn-hub 的 origin，不是 ClawDao 自己的）：
        // '*' 会把组织结构（员工姓名/汇报关系）广播给任何能监听该窗口的页面。
        targetOrigin,
      );
      setSendSeq((n) => n + 1);
    } catch (err) {
      console.error('[marketplace-publish] prefill postMessage failed:', err);
    }
  }, [snapshot, sourceLabel, targetOrigin]);

  // 子 → 父 ack：`clawdao-publish-prefill-ack`
  useEffect(() => {
    if (!open) return;
    const onMessage = (e: MessageEvent) => {
      if (!targetOrigin || e.origin !== targetOrigin) return;
      const frame = iframeRef.current;
      if (frame?.contentWindow && e.source && e.source !== frame.contentWindow) return;
      const data = e.data as { type?: string } | null;
      if (data && data.type === 'clawdao-publish-prefill-ack') setAcked(true);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [open, targetOrigin]);

  // iframe 画完第一帧再发 —— 早发时子文档还没挂监听，会静默丢失
  useEffect(() => {
    if (!open) return;
    if (iframeReady && sendSeq === 0) sendPrefill();
  }, [open, iframeReady, sendSeq, sendPrefill]);

  // 换快照（连开两次发布不同资产）时重置已发标记
  useEffect(() => {
    setAcked(false);
    setIframeReady(false);
    setSendSeq(0);
  }, [snapshot]);

  if (!open) return null;

  const spec = snapshot ? ASSET_SPECS[snapshot.assetType] : null;
  const sizeKb = snapshot
    ? Math.round(JSON.stringify(snapshot).length / 1024)
    : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
        aria-label="关闭"
      />

      <div className="relative w-[1180px] max-w-[95vw] h-[760px] max-h-[92vh] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div>
              <h2 className="text-base font-semibold text-claude-text">
                发布到「发现」市场
              </h2>
              <p className="text-xs text-claude-textSecondary mt-0.5">
                正文已随草稿带过去 —— 补完下面的信息即可提交审核
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {spec && snapshot && (
              <span
                className="px-2 py-0.5 rounded text-xs font-medium text-white"
                style={{ background: ASSET_COLOR[snapshot.assetType] }}
              >
                {spec.label}
              </span>
            )}
            <span className="text-xs text-claude-textSecondary">
              {acked
                ? '✓ 正文已带入'
                : sendSeq > 0
                  ? '正在带入…（等待子页面确认）'
                  : iframeReady
                    ? '准备带入…'
                    : '加载中…'}
            </span>
            <button
              onClick={onClose}
              className="w-7 h-7 rounded-md text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
              aria-label="关闭"
            >
              ✕
            </button>
          </div>
        </div>

        {/* 来源说明条：让用户知道带过去的是什么、来自哪里 */}
        {snapshot && (
          <div className="px-5 py-2.5 bg-claude-surfaceInset border-b border-claude-border text-xs text-claude-textSecondary shrink-0 flex items-center gap-4">
            <span>
              来源：<b className="text-claude-text">{sourceLabel || 'ClawDao'}</b>
            </span>
            <span>
              正文大小：<b className="text-claude-text">{sizeKb} KB</b>
            </span>
            <span>
              落地为：<b className="text-claude-text">{spec?.landsAt}</b>
            </span>
            <span className="ml-auto">
              别人在市场点「{spec?.verb}」时，会按这个正文装进他们的 ClawDao
            </span>
          </div>
        )}

        <div className="flex-1 min-h-0 relative">
          <DdnHubMarketplaceView
            path="/user/marketplace/publish/new"
            className="absolute inset-0"
            frameRef={iframeRef}
            onFrameLoad={() => setIframeReady(true)}
          />
        </div>
      </div>
    </div>
  );
};

export default MarketplacePublishModal;