/**
 * useTidyPrepare —— 整理面板的 **AI 整理入口**（plan 166 §4.29）。
 *
 * ⭐ v1.0.38（用户 2026-12-08 拍板）：点「AI 整理 / 深度整理」**不再直接开干** ——
 * ① sidecar 建运行 + 组装任务说明（**不派工**）；
 * ② 跳到整理员的固定会话；
 * ③ 把说明写进会话输入框 ⇒ **用户可以改完再发**，跑起来后随时可点会话里的「停止」。
 *
 * 从 `SpaceTidyPanel.tsx` 拆出（面板 800 行硬阈值）。
 * ⚠️ 定时链路（weekly / monthly）没有人在场，仍然走派工，不在这里。
 */

import { useCallback, useState } from 'react';

import {
  entryToDispatchModel,
  openTidySession,
  prepareSpaceAiOrganize,
} from '../../services/space/spaceAiDispatch';
import { writeChatDraft } from '../../hooks/useChatDraft';
import {
  setAiFrequency,
  type SpaceAiFrequency,
  type SpaceAiTrigger,
} from '../../services/space/spaceAiOrganize';
import type { ModelEntry } from '../../services/llm/catalog';

interface Options {
  /** 面板下拉显式选中的 LLM 条目（undefined = 跟随整理员/CEO 配置）。 */
  selectedEntry?: ModelEntry;
  /** 面板让位给会话窗口。 */
  onClose: () => void;
  /** 重新拉一遍（设置 / 提案 / 运行记录）。 */
  reload: () => Promise<void>;
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
  setFrequency: (f: SpaceAiFrequency) => void;
}

export interface TidyPrepareApi {
  /** 正在准备任务说明（建运行 + 组 prompt）；整理本身在整理员会话里跑。 */
  preparing: boolean;
  handleRun: (trigger: SpaceAiTrigger) => Promise<void>;
  handleFrequency: (next: SpaceAiFrequency) => Promise<void>;
}

export function useTidyPrepare({
  selectedEntry,
  onClose,
  reload,
  setError,
  setNotice,
  setFrequency,
}: Options): TidyPrepareApi {
  const [preparing, setPreparing] = useState(false);

  const handleRun = useCallback(
    async (trigger: SpaceAiTrigger) => {
      if (trigger !== 'manual' && trigger !== 'deep') return;
      setPreparing(true);
      setError(null);
      setNotice(null);
      try {
        const h = await prepareSpaceAiOrganize({
          trigger,
          model: selectedEntry ? entryToDispatchModel(selectedEntry) : null,
        });
        if (!h.ok) {
          setError(h.error ?? '准备整理失败');
          return;
        }
        if (h.skipped) {
          setNotice('没有候选文件（空间为空或没有可整理项），未发起整理');
          await reload();
          return;
        }
        if (!h.prompt || !h.employeeSessionKey || !h.runId) {
          setError('整理员会话不可用（没有拿到任务说明或会话 key）');
          return;
        }
        await openTidySession(h.employeeSessionKey);
        const wrote = writeChatDraft(h.employeeSessionKey, h.prompt);
        if (!wrote) {
          // 如实：预填失败就明说，别让用户以为输入框里有东西
          setError('任务说明没能写进输入框（浏览器存储不可用）——请到「整理员」会话里手动粘贴');
          return;
        }
        // 跳到会话窗口（面板让位；说明已经在输入框里，用户改完点发送）
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setPreparing(false);
      }
    },
    [selectedEntry, onClose, reload, setError, setNotice],
  );

  const handleFrequency = useCallback(
    async (next: SpaceAiFrequency) => {
      setError(null);
      try {
        const s = await setAiFrequency(next);
        setFrequency(s.frequency);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [setError, setFrequency],
  );

  return { preparing, handleRun, handleFrequency };
}
