import React from 'react';
import { ArrowsRightLeftIcon } from '@heroicons/react/24/outline';
import { useStageVoice } from '../context/StageVoiceContext';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { toggleChatExpanded } from '../../store/slices/stage.slice';
import { selectAllEmployees } from '../../store/slices/employee.slice';
import { selectTurn } from '../../store/slices/turn.slice';
import { selectRunningTasks, selectPendingTasks } from '../../store/slices/taskQueue.slice';

export const ControlBar: React.FC = () => {
  const dispatch = useAppDispatch();
  const voice = useStageVoice();
  const employees = useAppSelector(selectAllEmployees);
  const runningTasks = useAppSelector(selectRunningTasks);
  const pendingTasks = useAppSelector(selectPendingTasks);
  const isTakeover = !!voice.takeoverTarget;
  const spotlightTurn = useAppSelector(
    voice.voiceTarget ? selectTurn(voice.voiceTarget) : () => null
  );

  const onlineCount = employees.filter(
    (e) => e.status === 'ready' || e.status === 'working'
  ).length;

  return (
    <div className="flex items-center gap-3 px-4 py-2 border-t border-claude-border bg-claude-surface text-xs text-claude-textSecondary">
      {/* Status: employee online count */}
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-green-500" />
        {employees.length} 员工 · {onlineCount} 在线
      </span>

      {/* Voice state indicator */}
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        {voice.isVoiceActive ? (
          <>
            <span className={`w-2 h-2 rounded-full ${
              voice.isSpeaking ? 'bg-blue-500' :
              voice.interimTranscript ? 'bg-purple-500' : 'bg-red-500'
            } animate-pulse`} />
            {voice.isSpeaking ? '语音回复中' :
             voice.interimTranscript ? '识别中...' : '聆听中'}
          </>
        ) : voice.isWakeWordListening ? (
          <>
            <span className="w-2 h-2 rounded-full bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.6)] animate-pulse" />
            唤醒词监听中
          </>
        ) : (
          <>
            <span className="w-2 h-2 rounded-full bg-gray-400" />
            语音待命
          </>
        )}
      </span>

      {/* ─── 语音麦克风按钮 ──────────────────────────────────────────
          ⭐ v1.0.37 / plan 152 —— 此前 `startVoiceInput` **没有任何 UI 调用者**
          （唯一调用者是唤醒词回调）⇒ 用户既无法开始、也无法停止语音会话，
          只能靠唤醒词「乱触发」。
          ⇒ 现在给一个明确的入口：点一次开始录，再点一次停止。
             停止后识别文字会进 CEO 输入框（**不自动发送**）。 */}
      <button
        type="button"
        onClick={() => {
          if (voice.isVoiceActive) voice.stopVoiceInput();
          else void voice.startVoiceInput();
        }}
        className={`flex items-center gap-1 px-2 py-0.5 rounded transition-colors ${
          voice.isVoiceActive
            ? 'bg-red-500/20 text-red-400'
            : 'text-claude-textSecondary hover:text-claude-text'
        }`}
        title={voice.isVoiceActive ? '停止语音输入' : '开始语音输入'}
        aria-label={voice.isVoiceActive ? '停止语音输入' : '开始语音输入'}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className={`w-3.5 h-3.5 ${voice.isVoiceActive ? 'animate-pulse' : ''}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" y1="19" x2="12" y2="23" />
          <line x1="8" y1="23" x2="16" y2="23" />
        </svg>
        {voice.isVoiceActive ? '停止语音' : '语音输入'}
      </button>

      {/* Task queue indicator */}
      {(runningTasks.length > 0 || pendingTasks.length > 0) && (
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="w-0.5 h-3 bg-claude-border" />
          {runningTasks.length > 0 ? (
            <>
              <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
              {runningTasks.length} 个任务执行中
            </>
          ) : (
            <>
              <span className="w-2 h-2 rounded-full bg-yellow-500" />
              {pendingTasks.length} 个任务等待中
            </>
          )}
        </span>
      )}

      {/* Spotlight turn state */}
      {voice.voiceTarget && spotlightTurn && (
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="w-0.5 h-3 bg-claude-border" />
          {voice.voiceTarget} · {spotlightTurn.state}
        </span>
      )}

      {/* Spacer */}
      <div className="flex-1" />

      {/* UI 改版 —— 批注2：舞台切换按钮（⇄）从顶栏下移到底部「AI 控制中」左侧。
          dispatch(toggleChatExpanded()) 逻辑与顶栏原按钮完全一致，只是换了位置。 */}
      <button
        type="button"
        onClick={() => dispatch(toggleChatExpanded())}
        className="inline-flex items-center justify-center rounded p-1 text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors"
        title="显示/隐藏舞台（中间主舞台）"
        aria-label="显示/隐藏舞台"
        data-testid="stage-toggle-stage"
      >
        <ArrowsRightLeftIcon className="w-3.5 h-3.5" />
      </button>

      {/* Human Takeover */}
      {isTakeover ? (
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1 text-red-500">
            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            已接管 {voice.takeoverTarget}
          </span>
          <button
            onClick={voice.releaseTakeover}
            className="bg-claude-surfaceInset border border-claude-border rounded px-2 py-0.5 text-claude-text hover:text-claude-text transition-colors"
          >
            释放
          </button>
        </div>
      ) : (
        <span className="text-claude-textSecondary">AI 控制中</span>
      )}
    </div>
  );
};
