/**
 * DreamingTab/FrequencySelect.tsx — 频率设置（v1.0.28 U6）。
 *
 * 5 档预设 select + 总开关，挂在场景子视图底部（计划：不做独立第四视图）。
 * 写现有 settings 持久化（AppSettings.dreaming），语义为「过点补跑」。
 */

import React, { useState } from 'react';
import {
  DREAM_FREQUENCIES,
  type DreamFrequency,
  type DreamingSettings,
} from '../../../../services/memory/dreaming/types';

const FREQUENCY_LABELS: Record<DreamFrequency, string> = {
  'nightly-3am': '每晚 3 点（默认）',
  midnight: '每天午夜',
  'twice-daily': '每天两次（3 点 / 15 点）',
  'every-6h': '每 6 小时',
  'weekly-sunday': '每周日凌晨 3 点',
};

export interface FrequencySelectProps {
  settings: DreamingSettings;
  onUpdateSettings: (patch: Partial<DreamingSettings>) => Promise<void>;
}

export const FrequencySelect: React.FC<FrequencySelectProps> = ({
  settings,
  onUpdateSettings,
}) => {
  const [saving, setSaving] = useState(false);

  const apply = async (patch: Partial<DreamingSettings>) => {
    setSaving(true);
    try {
      await onUpdateSettings(patch);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border border-claude-border bg-claude-surface px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-claude-text">梦境运行</div>
          <div className="mt-0.5 text-xs text-claude-textSecondary">
            睡眠时巩固记忆；过点补跑——应用未打开错过的时点，下次打开补跑
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={settings.enabled}
          aria-label="启用梦境"
          disabled={saving}
          onClick={() => void apply({ enabled: !settings.enabled })}
          className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
            settings.enabled ? 'bg-claude-accent' : 'bg-gray-300 dark:bg-gray-600'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              settings.enabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <label
          htmlFor="dreaming-frequency"
          className="text-xs font-medium text-claude-textSecondary"
        >
          运行频率
        </label>
        <select
          id="dreaming-frequency"
          value={settings.frequency}
          disabled={saving || !settings.enabled}
          onChange={(e) => void apply({ frequency: e.target.value as DreamFrequency })}
          className="rounded-lg border border-claude-border bg-claude-bg px-3 py-1.5 text-sm text-claude-text outline-none transition-colors focus:border-claude-accent disabled:opacity-50"
        >
          {DREAM_FREQUENCIES.map((f) => (
            <option key={f} value={f}>
              {FREQUENCY_LABELS[f]}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};
