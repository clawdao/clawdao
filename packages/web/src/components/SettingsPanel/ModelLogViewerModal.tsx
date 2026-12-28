/**
 * Model Log Viewer Modal（v2.11 stage 3）
 *
 * Extracted from ModelTab.tsx — independent component with no coupling.
 * Polls `fetchModelLogs` every 2s while open.
 */
import React, { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '../../store';
import { fetchModelLogs } from '../../store/aigcSlice';

export interface ModelLogViewerModalProps {
  entryId: string;
  onClose: () => void;
}

export const ModelLogViewerModal: React.FC<ModelLogViewerModalProps> = ({ entryId, onClose }) => {
  const dispatch = useDispatch<AppDispatch>();
  const logs = useSelector((state: RootState) => state.aigc.logs[entryId] || []);
  const [lineCount, setLineCount] = useState(100);

  useEffect(() => {
    dispatch(fetchModelLogs({ id: entryId, lines: lineCount }));
    const interval = setInterval(() => {
      dispatch(fetchModelLogs({ id: entryId, lines: lineCount }));
    }, 2000);
    return () => clearInterval(interval);
  }, [entryId, lineCount, dispatch]);

  const logText = logs.map((l) => l.msg || JSON.stringify(l)).join('\n');

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-xl shadow-xl w-[800px] max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <h3 className="text-lg font-medium">模型日志</h3>
          <div className="flex items-center gap-3">
            <select
              value={lineCount}
              onChange={(e) => setLineCount(Number(e.target.value))}
              className="text-sm border border-claude-border rounded px-2 py-1"
            >
              <option value={100}>100 行</option>
              <option value={500}>500 行</option>
              <option value={1000}>1000 行</option>
            </select>
            <button onClick={onClose} className="text-claude-textSecondary hover:text-claude-text">
              ✕
            </button>
          </div>
        </div>
        <div className="flex-1 p-4 overflow-auto">
          <pre className="text-xs font-mono text-claude-textSecondary whitespace-pre-wrap">
            {logText || '暂无日志...'}
          </pre>
        </div>
      </div>
    </div>
  );
};

export default ModelLogViewerModal;
