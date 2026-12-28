/**
 * components/SettingsPanel/VoiceVadSection.tsx —— 语音活动检测 (VAD) 设置
 * （v1.0.37 / plan 153；plan 197 §28 改版）。
 *
 * ⭐ 为什么单独成文件：`VoiceTab.tsx` 在 plan 153 之后超过了 800 行的硬阈值
 *   （coding-standards §1）⇒ 把「VAD 相关的两个滑块」抽出来是**按功能职责**
 *   的切分，不是「切一段出去」。
 *
 * ## 两项设置的关系
 *
 * - **灵敏度阈值（vadThreshold）**：多小的音量算「有人在说话」⇒ 决定**切段**
 *   会不会被环境噪音误触发；
 * - **出字节奏（sttSegmentSilenceMs）**：安静多久算「这句说完了」⇒ 决定
 *   **出字速度**（本地模型不是流式模型，只能靠静音切段来模拟实时）。
 *
 * ⭐ 后者是用户 2026-11-26 明确要求「能在设置页面进行设置」的。
 *
 * ## plan 197 §28 改动（2026-12-26 用户真机截图）
 *
 * - `embedded` 模式：收进「高级设置」折叠卡内部（去外框、标题降级为小节名）；
 * - ⭐ **修 i18n 缺 key 漏出原始 key**：截图里滑块标签显示成了
 *   `settings.voice.segmentSilence` —— 根因是 i18next 对缺失 key **返回 key
 *   本身**（truthy）⇒ `t?.('...') || 兜底文案` 的兜底**永远不触发**。
 *   ⇒ `tr()` 帮手：返回值等于 key 本身时视为缺失，用中文兜底。
 */
import React from 'react';

export interface VoiceVadSectionProps {
  /** 灵敏度阈值（0.001 ~ 0.1）。 */
  vadThreshold: number;
  /** 出字节奏：静音多少毫秒算一句说完（500 ~ 5000）。 */
  segmentSilenceMs: number;
  /** 更新设置（局部更新即可）。 */
  updateVoice: (patch: Record<string, unknown>) => void;
  /** 翻译函数（可选；缺省用中文兜底）。 */
  t?: (key: string, params?: Record<string, unknown>) => string;
  /** ⭐ plan 197 §28 —— 嵌入「高级设置」卡内部（去外框、标题降级）。 */
  embedded?: boolean;
}

export const VoiceVadSection: React.FC<VoiceVadSectionProps> = ({
  vadThreshold,
  segmentSilenceMs,
  updateVoice,
  t,
  embedded = false,
}) => {
  const silenceSeconds = Math.round(segmentSilenceMs / 100) / 10;
  // ⭐ i18next 缺 key 时**返回 key 本身**（truthy）⇒ 直接 `||` 兜不住；
  //   返回值等于 key 时视为缺失，走中文兜底。
  const tr = (key: string, fallback: string, params?: Record<string, unknown>): string => {
    const v = t?.(key, params);
    return v && v !== key ? v : fallback;
  };
  return (
    <div className={embedded ? '' : 'bg-claude-surface rounded-lg border border-claude-border p-4'}>
      {embedded ? (
        <div className="text-sm font-medium text-claude-text mb-2">识别节奏（VAD）</div>
      ) : (
        <h3 className="text-lg font-medium text-claude-text mb-4">
          {tr('settings.voice.vadTitle', '语音活动检测 (VAD)')}
        </h3>
      )}
      <div>
        <label className="block text-sm font-medium text-claude-text mb-1">
          {tr('settings.voice.vadThreshold', `灵敏度阈值 (${vadThreshold})`, { value: vadThreshold })}
        </label>
        <input
          type="range"
          min="0.001"
          max="0.1"
          step="0.001"
          value={vadThreshold}
          onChange={(e) => updateVoice({ vadThreshold: parseFloat(e.target.value) })}
          className="w-full"
        />
        <p className="text-xs text-claude-textSecondary mt-1">
          {tr('settings.voice.vadThresholdHint', '越低越敏感（更容易检测到语音），越高越严格（减少误触发）')}
        </p>
      </div>

      {/* ⭐ v1.0.37 / plan 153 —— **切段节奏**（用户 2026-11-26 要求可调）。 */}
      <div className="mt-4">
        <label className="block text-sm font-medium text-claude-text mb-1">
          {tr(
            'settings.voice.segmentSilence',
            `出字节奏（安静 ${silenceSeconds} 秒算一句说完）`,
            { value: silenceSeconds },
          )}
        </label>
        <input
          type="range"
          min="500"
          max="5000"
          step="100"
          value={segmentSilenceMs}
          onChange={(e) => updateVoice({ sttSegmentSilenceMs: parseInt(e.target.value, 10) })}
          className="w-full"
        />
        <p className="text-xs text-claude-textSecondary mt-1">
          {tr('settings.voice.segmentSilenceHint', '数值越小出字越快（但一句话更容易被切开）；越大越稳、出字越慢。停止录音时会用整段音频重新识别一次，最终文字不受切分影响。')}
        </p>
      </div>
    </div>
  );
};

export default VoiceVadSection;
