/**
 * DreamingTab/useDreaming.ts — 梦境 Tab 数据 hook（v1.0.28 U6）。
 *
 * 状态获取语义（计划硬性要求）：进入 Tab + 手动刷新按钮，**无轮询**。
 * 设置变更（开关 / 频率）落盘走现有 settings 持久化（loadSettings /
 * saveSettings），改完后重取一次状态让「下次运行」立即反映新频率。
 *
 * 确认队列的确认/拒绝经 confirm.ts 执行（含 promotion 安全闸），完成后
 * 重取状态刷新三列表与队列。
 */

import { useCallback, useEffect, useState } from 'react';
import { loadSettings, saveSettings } from '../../../../services/settings';
import {
  loadDreamingStatus,
  type DreamingStatusData,
} from '../../../../services/memory/dreaming/status';
import { readDreamsMd } from '../../../../services/memory/dreaming/diary';
import {
  confirmDreamPromotion,
  rejectDreamPromotion,
  type DreamDecisionResult,
} from '../../../../services/memory/dreaming/confirm';
import { resolveLlmCredentials } from '../../../../services/memory/llmCredentials';
import {
  DEFAULT_DREAMING_SETTINGS,
  type DreamingSettings,
} from '../../../../services/memory/dreaming/types';
import { useAppSelector } from '../../../../store/hooks';

export interface DreamDiaryState {
  /** DREAMS.md 原文；null = 文件不存在（空态） */
  content: string | null;
  /** 读取抛错（区别于「文件不存在」） */
  error: string | null;
}

export interface UseDreamingResult {
  settings: DreamingSettings;
  status: DreamingStatusData | null;
  diary: DreamDiaryState;
  loading: boolean;
  error: string | null;
  /** 正在裁决的队列条目 memoryId（按钮 busy 态） */
  confirmBusy: string | null;
  refresh: () => Promise<void>;
  updateSettings: (patch: Partial<DreamingSettings>) => Promise<void>;
  confirmItem: (runId: string, memoryId: string) => Promise<DreamDecisionResult>;
  rejectItem: (runId: string, memoryId: string) => Promise<DreamDecisionResult>;
}

export function useDreaming(): UseDreamingResult {
  const modelState = useAppSelector((s) => s.model);
  const [settings, setSettings] = useState<DreamingSettings>(DEFAULT_DREAMING_SETTINGS);
  const [status, setStatus] = useState<DreamingStatusData | null>(null);
  const [diary, setDiary] = useState<DreamDiaryState>({ content: null, error: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const s = await loadSettings();
      setSettings(s.dreaming ?? DEFAULT_DREAMING_SETTINGS);
      setStatus(await loadDreamingStatus());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    // 日记是次级内容：读取失败只影响日记视图，场景/信号照常可用
    try {
      const content = await readDreamsMd();
      setDiary({ content, error: null });
    } catch (err) {
      setDiary({ content: null, error: err instanceof Error ? err.message : String(err) });
    }
    setLoading(false);
  }, []);

  // 进入 Tab 时获取一次；之后只靠手动刷新按钮（无轮询）
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const updateSettings = useCallback(
    async (patch: Partial<DreamingSettings>) => {
      const s = await loadSettings();
      const next = { ...(s.dreaming ?? DEFAULT_DREAMING_SETTINGS), ...patch };
      await saveSettings({ ...s, dreaming: next });
      setSettings(next);
      // 频率/开关影响「下次运行」与三阶段卡片的 enabled——重取一次
      await refresh();
    },
    [refresh],
  );

  const confirmItem = useCallback(
    async (runId: string, memoryId: string): Promise<DreamDecisionResult> => {
      setConfirmBusy(memoryId);
      try {
        const result = await confirmDreamPromotion(runId, memoryId, {
          resolveLlm: () => resolveLlmCredentials(modelState),
        });
        return result;
      } finally {
        setConfirmBusy(null);
        await refresh();
      }
    },
    [modelState, refresh],
  );

  const rejectItem = useCallback(
    async (runId: string, memoryId: string): Promise<DreamDecisionResult> => {
      setConfirmBusy(memoryId);
      try {
        return await rejectDreamPromotion(runId, memoryId);
      } finally {
        setConfirmBusy(null);
        await refresh();
      }
    },
    [refresh],
  );

  return {
    settings,
    status,
    diary,
    loading,
    error,
    confirmBusy,
    refresh,
    updateSettings,
    confirmItem,
    rejectItem,
  };
}
