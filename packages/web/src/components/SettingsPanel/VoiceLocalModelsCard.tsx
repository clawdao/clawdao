/**
 * `components/SettingsPanel/VoiceLocalModelsCard.tsx` —— 「本地语音模型」卡片。
 *
 * ## 为什么单独成组件（coding-standards §1）
 *
 * `VoiceTab.tsx` 加完「真实状态 + 启停 + 一键安装」之后到了 847 行 ⇒ 撞 **800 行硬阻断**。
 * ⇒ 这张卡片（列表 + 状态 + 启停 + 安装按钮）是**独立的一块职责** ⇒ 拆出来。
 *
 * ## 这张卡片要解决的用户困惑（2026-11-26 截图）
 *
 * 用户看到的是**互相矛盾**的两句话：
 *
 * ```
 *   已装引擎：SenseVoiceSmall v1.0.0        本地 · 当前使用中
 *   当前实际生效：浏览器语音识别
 *   ⚠️ 你配置的「本地语音识别」当前不可用：本地语音识别服务未启动…
 * ```
 *
 * ⇒ 「当前使用中」之前只看**配置**（选了谁），而「实际生效」看的是**服务跑没跑**。
 * ⇒ 这里统一用「**服务跑没跑**」这一个判据（`isRunning`）⇒ 两句话不会再打架。
 */

import React from 'react';
import type { ModelEntry } from '../../services/llm';
import type { ModelInstance } from '../../services/aigc';

export interface VoiceLocalModelsCardProps {
  /** 本地语音引擎条目（`type === 'stt'` 且 enabled）。 */
  engines: ModelEntry[];
  /** 运行中的 aigc 实例。 */
  instances: ModelInstance[];
  /** 当前选中的引擎 id。 */
  selectedEngineId: string | undefined;
  /** 「当前实际生效」是不是就是本地模型（决定徽标怎么写）。 */
  localIsEffective: boolean;
  /** SenseVoice 那个条目装好了没（决定按钮文案）。 */
  senseVoiceInstalled: boolean;
  /** 一键安装进行中。 */
  installing: boolean;
  /** 安装结果文案。 */
  installMessage: string | null;
  /** 点「下载并准备」/「重新下载并修复」。 */
  onInstall: () => void;
  /** 启停某个本地引擎。 */
  onToggle: (entry: ModelEntry, running: boolean) => void;
  /** ⭐ 启动失败的人话原因（之前被吞了 ⇒ 用户只看到「未运行」）。 */
  errorMessage?: string | null;
  /**
   * ⭐ plan 197 §28 —— 嵌入「语音输入」卡内部（去外框、标题降级为小节名）。
   * 用户批注「样式不统一 / 相同功能没有选择性配置」⇒ 本地服务管理不再是
   * 一张独立卡片，而是识别方案选择下面的一小块管理区。
   */
  embedded?: boolean;
}

/**
 * 这个引擎是不是**真的在跑**（有端口 + 状态正常）。
 *
 * ⭐ 判据与 `services/stt-endpoint.ts` 的 `isUsableInstance` 同源 ⇒
 *   界面显示的「运行中」与运行时真正会连的那个端口**是同一份判断**。
 */
export function isLocalEngineRunning(entryId: string, instances: ModelInstance[]): boolean {
  const inst = instances.find((i) => i.id === entryId);
  if (!inst) return false;
  if (!inst.port || !(inst.port > 0)) return false;
  return inst.status !== 'stopped' && inst.status !== 'error' && inst.status !== 'stopping';
}

export const VoiceLocalModelsCard: React.FC<VoiceLocalModelsCardProps> = ({
  engines,
  instances,
  selectedEngineId,
  localIsEffective,
  senseVoiceInstalled,
  installing,
  installMessage,
  onInstall,
  onToggle,
  errorMessage,
  embedded = false,
}) => {
  return (
    <div
      className={
        embedded
          ? 'bg-claude-surfaceInset rounded-lg p-3'
          : 'bg-claude-surface rounded-lg border border-claude-border p-4'
      }
      data-testid="stt-local-models-card"
    >
      {embedded ? (
        <div className="text-sm font-medium text-claude-text mb-2">本地语音服务</div>
      ) : (
        <h3 className="text-lg font-medium text-claude-text mb-4">本地语音模型</h3>
      )}

      <div className="space-y-3">
        <div
          className={`rounded-lg text-xs text-claude-textSecondary space-y-1 ${embedded ? '' : 'bg-claude-surfaceInset p-3'}`}
        >
          <div className="font-medium text-claude-text">已装引擎（{engines.length}）</div>
          {engines.length === 0 ? (
            <div>还没有本地语音引擎，点下面的「下载并准备」即可一键装好。</div>
          ) : (
            engines.map((entry) => {
              const running = isLocalEngineRunning(entry.id, instances);
              // ⭐ 徽标反映的是「**实际生效**」而不是「配置里选了谁」。
              const inEffect = localIsEffective && running && entry.id === selectedEngineId;
              return (
                <div key={entry.id} className="flex items-center justify-between gap-2 py-0.5">
                  <span>
                    {entry.name}
                    {entry.version ? ` v${entry.version}` : ''}
                  </span>
                  <span className="flex items-center gap-2">
                    <span data-testid={`stt-engine-state-${entry.id}`}>
                      {entry.category === 'local' ? '本地' : entry.category === 'api' ? 'API' : '云端'}
                      {running ? ' · 运行中' : entry.category === 'local' ? ' · 未运行' : ''}
                      {inEffect ? ' · 当前使用中' : ''}
                    </span>
                    {entry.category === 'local' && (
                      <button
                        type="button"
                        data-testid={`stt-toggle-${entry.id}`}
                        onClick={() => onToggle(entry, running)}
                        className="px-2 py-0.5 rounded border border-claude-border text-claude-textSecondary hover:text-claude-text"
                      >
                        {running ? '停止' : '启动'}
                      </button>
                    )}
                  </span>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onInstall}
            disabled={installing}
            data-testid="stt-install-button"
            className="px-3 py-1.5 rounded text-sm font-medium bg-claude-accent/20 text-claude-accent hover:bg-claude-accent/30 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {installing ? '正在下载并准备…' : senseVoiceInstalled ? '重新下载并修复' : '下载并准备'}
          </button>
          <span className="text-xs text-claude-textSecondary">
            {senseVoiceInstalled
              ? '已装好 SenseVoiceSmall（ONNX）+ VAD。点上面可重新下载修复。'
              : '一键装好 SenseVoiceSmall（ONNX，自带标点）+ VAD：ClawDao 自己管运行时与模型，不需要你先装任何模型包。'}
          </span>
        </div>

        {errorMessage && (
          <div
            data-testid="stt-engine-error"
            className="text-sm p-2 rounded text-red-400 bg-red-400/10"
          >
            ⚠️ {errorMessage}
          </div>
        )}

        {installMessage && (
          <div
            data-testid="stt-install-message"
            className={`text-sm p-2 rounded ${
              installing ? 'text-claude-textSecondary' : 'text-claude-text bg-claude-surfaceInset'
            }`}
          >
            {installMessage}
          </div>
        )}
      </div>
    </div>
  );
};

export default VoiceLocalModelsCard;
