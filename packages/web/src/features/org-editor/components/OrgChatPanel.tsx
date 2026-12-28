import React, { useState, useMemo, useRef, useEffect } from 'react';
import { XMarkIcon, PaperAirplaneIcon } from '@heroicons/react/24/solid';
import { useAppDispatch, useAppSelector } from '../../../store/hooks';
import { selectAllEmployees } from '../../../store/slices/employee.slice';
import { selectTeamActivities, pushActivity } from '../../../store/slices/teamRuntime.slice';
import { enqueueTask } from '../../../store/slices/taskQueue.slice';
import { isImeEnter } from '../../../utils/ime';

interface OrgChatPanelProps {
  isOpen: boolean;
  onClose: () => void;
}

export const OrgChatPanel: React.FC<OrgChatPanelProps> = ({ isOpen, onClose }) => {
  const dispatch = useAppDispatch();
  const employees = useAppSelector(selectAllEmployees);
  const activities = useAppSelector(selectTeamActivities);
  const [input, setInput] = useState('');
  const [targetId, setTargetId] = useState<string>('org');
  const listRef = useRef<HTMLDivElement>(null);

  // ADR-034 Stage 3c — `subscribeChatMessages` removed: the module bus
  // round-trip for `org:chat:message` was dead (Rust has no
  // `app.emit("dao:bus:event", …)` bridge, see Stage 3a audit). The
  // bus receive side never fired, so this effect was a no-op. Org
  // chat messages still flow via local Redux (`pushActivity` below).

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [activities.length]);

  const handleSend = () => {
    const text = input.trim();
    if (!text) return;

    const activityId = `chat-${targetId}-${Date.now()}`;

    // 始终走 Redux 本地存储（保证即时 UI反馈）
    if (targetId === 'org') {
      dispatch(
        pushActivity({
          id: activityId,
          title: `广播消息：${text.slice(0, 80)}`,
          detail: text,
          level: 'info',
        }),
      );
    } else {
      const emp = employees.find((e: { id: string }) => e.id === targetId);
      dispatch(
        pushActivity({
          id: activityId,
          title: `→ ${emp?.name ?? targetId}：${text.slice(0, 60)}`,
          detail: text,
          level: 'info',
          nodeId: targetId,
        }),
      );
      dispatch(
        enqueueTask({
          content: text,
          assignerId: 'user',
          assigneeId: targetId,
          priority: 'normal',
          dependsOn: [],
          source: 'direct',
          delegationChain: [targetId],
        }),
      );
    }

    // ADR-034 Stage 3c — `sendChatMessage` removed: the module bus
    // round-trip was dead (see useEffect comment above). UI already
    // dispatches `pushActivity` locally for immediate feedback.

    setInput('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // ponytail: skip IME composition Enter (中文输入法选词), align with ChatShell.tsx
    if (e.key === 'Enter' && !e.shiftKey && !isImeEnter(e)) {
      e.preventDefault();
      handleSend();
    }
  };

  const targetName = useMemo(() => {
    if (targetId === 'org') return '全体成员';
    return employees.find((e: { id: string }) => e.id === targetId)?.name ?? targetId;
  }, [targetId, employees]);

  if (!isOpen) return null;

  return (
    <aside className="absolute bottom-4 right-4 z-10 w-[360px] max-h-[55vh] bg-white border border-claude-border rounded-2xl shadow-lg flex flex-col overflow-hidden">
      <header className="px-4 py-3 border-b border-claude-border flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-claude-text">组织聊天</h3>
          <p className="text-xs text-claude-textSecondary">发送消息给：{targetName}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
        >
          <XMarkIcon className="w-4 h-4" />
        </button>
      </header>

      {/* Target selector */}
      <div className="px-4 py-2 border-b border-claude-border flex items-center gap-2 overflow-auto">
        <button
          type="button"
          onClick={() => setTargetId('org')}
          className={`text-xs px-2 py-1 rounded-full transition-colors ${
            targetId === 'org'
              ? 'bg-claude-accent text-white'
              : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          📢 全体
        </button>
        {employees
          .filter((e: { id: string; name: string }) => e.id !== targetId || targetId === 'org')
          .slice(0, 12)
          .map((emp: { id: string; name: string; icon?: string }) => (
            <button
              key={emp.id}
              type="button"
              onClick={() => setTargetId(emp.id)}
              className={`text-xs px-2 py-1 rounded-full transition-colors flex items-center gap-1 ${
                targetId === emp.id
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              {emp.icon ?? '👤'} {emp.name}
            </button>
          ))}
      </div>

      {/* Message list */}
      <div ref={listRef} className="flex-1 overflow-auto p-3 space-y-2">
        {activities.length === 0 ? (
          <div className="text-xs text-claude-textSecondary text-center py-8">
            暂无消息。发送消息将会创建一个任务发给目标员工。
          </div>
        ) : (
          activities.slice(0, 50).map((a: { id: string; title: string; detail?: string; level?: string; nodeId?: string; at: string }) => {
            const emp = a.nodeId ? employees.find((e: { id: string; name: string }) => e.id === a.nodeId) : undefined;
            return (
              <div
                key={a.id}
                className={`border border-claude-border rounded-xl px-3 py-2 text-xs ${
                  a.level === 'error'
                    ? 'border-red-200 bg-red-50'
                    : a.level === 'success'
                      ? 'border-green-200 bg-green-50'
                      : 'bg-white'
                }`}
              >
                <div className="flex items-center gap-2">
                  {emp && (
                    <span className="w-5 h-5 rounded flex items-center justify-center text-sm">
                      {emp.icon ?? '👤'}
                    </span>
                  )}
                  <span className="font-medium text-claude-text truncate">
                    {a.title}
                  </span>
                  <span className="ml-auto text-[10px] text-claude-textSecondary shrink-0">
                    {new Date(a.at).toLocaleTimeString()}
                  </span>
                </div>
                {a.detail && (
                  <p className="mt-1 text-claude-textSecondary">{a.detail}</p>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Input bar */}
      <div className="border-t border-claude-border px-3 py-2 flex items-end gap-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          placeholder={`给 ${targetName} 发送消息...`}
          className="flex-1 resize-none px-3 py-2 text-sm border border-claude-border rounded-xl focus:outline-none focus:border-claude-accent"
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={!input.trim()}
          className="w-9 h-9 rounded-xl bg-claude-accent text-white flex items-center justify-center hover:bg-claude-accentHover disabled:opacity-40 shrink-0"
        >
          <PaperAirplaneIcon className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
};

export default OrgChatPanel;
