/**
 * v1.0.26 — 录制按钮（A4-2）。
 *
 * 薄壳：把「开始/停止手动录制」透传给 clawdao-live-studio；
 * 附「本会话禁用自动录制」开关（autoEvaluator 的服务端开关）。
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  listRecordings,
  startRecording,
  stopRecording,
  setAutoRecordingDisabled,
} from '../../services/livestudio/livestudioClient';
import { StopIcon, PlayIcon } from '@heroicons/react/24/solid';

interface RecordButtonProps {
  sessionId: string;
  employeeId?: string;
  attemptCount?: number;
}

export const RecordButton: React.FC<RecordButtonProps> = ({
  sessionId,
  employeeId,
  attemptCount,
}) => {
  const [activeRecordingId, setActiveRecordingId] = useState<string | null>(null);
  const [autoDisabled, setAutoDisabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 恢复进行中的手动录制（面板重挂载时）
  useEffect(() => {
    let cancelled = false;
    listRecordings()
      .then((r) => {
        if (cancelled) return;
        const active = r.recordings.find(
          (rec) => rec.session_id === sessionId && rec.status === 'recording',
        );
        if (active) setActiveRecordingId(active.recording_id);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const toggle = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      if (activeRecordingId) {
        await stopRecording(activeRecordingId);
        setActiveRecordingId(null);
      } else {
        const meta = await startRecording(sessionId, {
          employee_id: employeeId,
          attempt_count: attemptCount,
        });
        setActiveRecordingId(meta.recording_id);
      }
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }, [activeRecordingId, sessionId, employeeId, attemptCount]);

  const toggleAuto = useCallback(async () => {
    const next = !autoDisabled;
    try {
      const r = await setAutoRecordingDisabled(sessionId, next);
      setAutoDisabled(r.auto_disabled);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }, [autoDisabled, sessionId]);

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={toggle}
        disabled={busy}
        title={activeRecordingId ? '停止录制' : '开始录制'}
        className={`flex items-center gap-1 px-3 py-1.5 text-xs rounded-md text-white ${
          activeRecordingId
            ? 'bg-red-500 hover:bg-red-600'
            : 'bg-claude-accent hover:bg-claude-accent/90'
        } disabled:opacity-50`}
      >
        {activeRecordingId ? (
          <StopIcon className="w-3.5 h-3.5" />
        ) : (
          <PlayIcon className="w-3.5 h-3.5" />
        )}
        {activeRecordingId ? '停止录制' : '录制'}
      </button>
      <label className="flex items-center gap-1 text-xs text-claude-textSecondary cursor-pointer">
        <input type="checkbox" checked={autoDisabled} onChange={toggleAuto} />
        本会话禁用自动录制
      </label>
      {error && <span className="text-xs text-red-400">{error}</span>}
    </div>
  );
};

export default RecordButton;
