/**
 * AskUserQuestionModal.tsx — Plan 047 W10（v1.0.32 视觉改版，图1）
 *
 * 渲染 askQuestion.slice 的 active question。v1.0.32 起不再全屏深色居中，
 * 改为**悬浮在聊天输入框上方**的半透明浅灰毛玻璃面板（InputAnchorPopover
 * 底座，底部贴输入框上边框），每项选项前带单选圆点 / 多选方框指示。
 *
 * 交互（Plan 047 §7 + v1.0.32）：
 *   - 单选/多选都先点选（radio 圆点 / checkbox 方框），再按「提交」生效，
 *     用户有改选机会（v1.0.32 前单选点一下就提交，用户反悔来不及）；
 *   - 两者都带 "Other…" 自定义输入；
 *   - ⭐ v1.0.35 / plan 131：Esc / 点遮罩**不再**取消（误点空白 = 误跳过 =
 *     白等一轮）⇒ 只有「跳过这个问题」或右上角的显式 × 会提交
 *     `kind: 'cancelled'`；sidecar 超时兜底不变。
 *
 * v1.0.33 — 倒计时不再硬编码。sidecar 在事件里下发 `timeoutMs`，UI
 * 用同一个数字倒数，两端不可能再错位（v1.0.32 是两个文件各写死 60s，
 * 靠"恰好相等"维系）。倒计时归零提交 `kind: 'timeout'` —— sidecar
 * 采纳推荐项，与它自己的 timer 是同一套解析，先到先得、幂等。
 *
 * `timeoutMs === 0` 时**不倒数、不自动提交**：模型声明了这个决策不能
 * 替用户做（不可逆 / 破坏性 / 花钱），会话就停在这里等。
 *
 * Reads `selectActiveQuestion`. Submits via
 * `submitAskUserQuestionAnswer` (W9 bridge)。排队（上限 3）只渲染 active，
 * 解决后自动显示下一条。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { InputAnchorPopover } from '../../components/common/InputAnchorPopover';
import {
  selectActiveQuestion,
  type AskUserQuestion,
  type AskUserQuestionOption,
  type RootStateLike,
} from '../../store/slices/askQuestion.slice';
import { submitAskUserQuestionAnswer } from '../../services/bus/askUserQuestionBridge';

const MULTI_SELECT_MAX = 4;

/** v1.0.33 — 仅当 sidecar 没在事件里带 `timeoutMs` 时使用（旧版
 *  sidecar）。新版由 sidecar 下发，两端同一个数字，不会再错位。 */
const UI_FALLBACK_TIMEOUT_MS = 60 * 1000;
/** 倒计时颜色告警阈值 — 还剩这么多秒时 footer 颜色由中性转橙，
 *  提醒用户再不选就自动采纳推荐项了。 */
const UI_WARN_MS = 30 * 1000;

interface AskUserQuestionModalProps {
  /** Optional override — tests inject a fixed question; production
   *  uses the redux selector. */
  question?: AskUserQuestion | null;
}

export const AskUserQuestionModal: React.FC<AskUserQuestionModalProps> = ({
  question: questionOverride,
}) => {
  const reduxQuestion = useSelector((s: RootStateLike) => selectActiveQuestion(s));
  const question = questionOverride !== undefined ? questionOverride : reduxQuestion;

  // Multi-select: store label set as state (UI-only).
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // "Other" custom reply
  const [otherOpen, setOtherOpen] = useState(false);
  const [otherText, setOtherText] = useState('');
  // v1.0.32 (hotfix) — UI 侧 60s auto-dismiss 倒计时。`null` 表示当前
  // 没有 active question（timer 暂停）；`0..UI_AUTO_DISMISS_MS` 渲染到
  // footer。1s tick 节流，窗口失焦 / 后台 tab 仍正常推进。
  const [msLeft, setMsLeft] = useState<number | null>(null);
  // 防 double-submit：resolve 既有用户显式触发（Esc / 遮罩 / 提交），
  // 也有倒计时归零的自动触发；用 ref 锁住，第二次调用直接 no-op。
  const cancelInFlightRef = useRef(false);

  // Reset local UI when a new question arrives.
  useEffect(() => {
    setSelected(new Set());
    setOtherOpen(false);
    setOtherText('');
    cancelInFlightRef.current = false;
  }, [question?.callId]);

  // v1.0.32 (hotfix) — UI 侧 60s auto-dismiss 倒计时。问题到来即
  // 启动；问题解决（queue[0] 变化）或卸载时清掉。timer 在 0s 触发
  // cancel() —— bridge 收到 kind:'cancelled' 后清同 session 队列，
  // sidecar 同步 60s timeout 兜底（同时 resolve，重复解决被
  // Map.delete 拦住，幂等）。
  useEffect(() => {
    if (!question) {
      setMsLeft(null);
      return;
    }
    const budget = question.timeoutMs ?? UI_FALLBACK_TIMEOUT_MS;
    // v1.0.33 — `timeoutMs: 0` means the sidecar blocks indefinitely
    // (the model declared this decision must not be made without the
    // user). No countdown, no auto-submit: the modal waits as long as
    // it takes.
    if (budget <= 0) {
      setMsLeft(null);
      return;
    }
    setMsLeft(budget);
    const start = Date.now();
    const tick = window.setInterval(() => {
      const remaining = Math.max(0, budget - (Date.now() - start));
      setMsLeft(remaining);
      if (remaining === 0) {
        window.clearInterval(tick);
      }
    }, 1000);
    return () => {
      window.clearInterval(tick);
    };
  }, [question?.callId, question?.timeoutMs]);

  // v1.0.32 (hotfix) — 倒计时归零时自动 cancel。独立 effect 避免
  // 在 timer effect 里嵌套 submit 副作用（closure 陷阱 + 测试难写）。
  useEffect(() => {
    if (msLeft !== 0) return;
    if (!question) return;
    if (cancelInFlightRef.current) return;
    cancelInFlightRef.current = true;
    // v1.0.33 — `timeout`, NOT `cancelled`. The sidecar adopts the
    // recommended option, which is the same resolution its own timer
    // produces, so the two paths are idempotent and either may win.
    // It also deliberately does not drop the session's other pending
    // questions: the user is away, not telling us to stop asking.
    void submitAskUserQuestionAnswer(question.callId, { kind: 'timeout' });
  }, [msLeft, question]);

  const cancel = () => {
    if (!question) return;
    // 防 double-submit：倒计时 effect 和用户显式 Esc 都会到这里；
    // 后者先到时，前者被 `cancelInFlightRef` 拦住，不再发第二次 HTTP。
    if (cancelInFlightRef.current) return;
    cancelInFlightRef.current = true;
    void submitAskUserQuestionAnswer(question.callId, {
      kind: 'cancelled',
      at: new Date().toISOString(),
    });
  };

  if (!question) return null;

  // v1.0.32 — 单选也先点选、再按「提交」：用户有反悔/改选的机会，
  // 不再「点一下就提交」。
  const onSelectOption = (label: string) => {
    if (question.multiSelect) {
      const next = new Set(selected);
      if (next.has(label)) next.delete(label);
      else if (next.size < MULTI_SELECT_MAX) next.add(label);
      setSelected(next);
      return;
    }
    // 单选 radio 语义：重复点击保持选中，点别的替换。
    setSelected(new Set([label]));
  };

  const onSubmitOptions = () => {
    if (selected.size === 0) return;
    void submitAskUserQuestionAnswer(question.callId, {
      kind: 'options',
      labels: [...selected],
    });
  };

  const onSubmitOther = () => {
    const text = otherText.trim();
    if (text.length === 0) return;
    void submitAskUserQuestionAnswer(question.callId, {
      kind: 'custom',
      text,
    });
  };

  return (
    <InputAnchorPopover
      open={!!question}
      onDismiss={cancel}
      ariaLabel="Ask user question"
      maxWidth={560}
      layer="question"
      // ⭐ v1.0.35 / plan 131 —— **决策类弹窗**：点空白 / Esc **都不关**
      //   （误点空白 = 误跳过问题 = 白等一轮）。
      //   ⇒ 只有「提交 / Other 提交 / 跳过」或右上角的显式 × 能结束它。
      dismissPolicy="explicit"
      showCloseButton
      closeLabel="跳过这个问题"
    >
      <div className="px-5 py-4">
        {question.header && (
          <div
            className="pop-faint"
            style={{
              fontSize: 11,
              letterSpacing: 0.5,
              textTransform: 'uppercase',
              marginBottom: 6,
            }}
          >
            {question.header}
          </div>
        )}
        <div
          className="pop-text pr-8"
          id={`askq-${question.callId}-q`}
          style={{ fontSize: 16, fontWeight: 600, marginBottom: 12, lineHeight: 1.4 }}
        >
          {question.question}
        </div>

        <div className="flex flex-col gap-1.5" role={question.multiSelect ? 'group' : 'radiogroup'}>
          {question.options.map((opt, i) => (
            <OptionButton
              key={`${question.callId}-${i}-${opt.label}`}
              option={opt}
              multiSelect={question.multiSelect}
              selected={selected.has(opt.label)}
              onClick={() => onSelectOption(opt.label)}
            />
          ))}
        </div>

        {/* v1.0.32 — 单选/多选统一先点选再「提交」，给用户改选机会 */}
        <button
          type="button"
          disabled={selected.size === 0}
          onClick={onSubmitOptions}
          className="mt-2.5 w-full rounded-lg py-2 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed"
          style={{
            border: 'none',
            background:
              selected.size === 0
                ? 'var(--pop-inset)'
                : 'var(--claude-accent, #D97757)',
            color: selected.size === 0 ? 'var(--pop-faint)' : '#fff',
          }}
        >
          提交{selected.size > 0 ? `（${selected.size}）` : ''}
        </button>

        <div className="pop-rule" style={{ marginTop: 12, borderTopWidth: 1, borderTopStyle: 'solid', paddingTop: 10 }}>
          {!otherOpen ? (
            <button
              type="button"
              onClick={() => setOtherOpen(true)}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--claude-accent, #D97757)',
                cursor: 'pointer',
                fontSize: 13,
                padding: 0,
              }}
            >
              Other…
            </button>
          ) : (
            <div style={{ display: 'flex', gap: 6 }}>
              <textarea
                autoFocus
                value={otherText}
                onChange={(e) => setOtherText(e.target.value)}
                rows={3}
                placeholder="写下你的答案…"
                className="pop-inset pop-text flex-1 resize-y border-0 rounded-lg px-3 py-2 text-[13px] outline-none"
              />
              <button
                type="button"
                onClick={onSubmitOther}
                disabled={otherText.trim().length === 0}
                style={{
                  padding: '0 14px',
                  borderRadius: 8,
                  border: 'none',
                  background:
                    otherText.trim().length === 0
                      ? 'var(--pop-inset)'
                      : 'var(--claude-accent, #D97757)',
                  color: otherText.trim().length === 0 ? 'var(--pop-faint)' : '#fff',
                  cursor: otherText.trim().length === 0 ? 'not-allowed' : 'pointer',
                  fontWeight: 600,
                }}
              >
                提交
              </button>
            </div>
          )}
        </div>

        <div
          className="pop-faint"
          style={{
            marginTop: 8,
            fontSize: 11,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={cancel}
            data-testid="askq-skip"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--claude-accent, #D97757)',
              cursor: 'pointer',
              fontSize: 11,
              padding: 0,
            }}
          >
            跳过这个问题
          </button>
          {/* v1.0.33 — 倒计时由 sidecar 下发的 timeoutMs 驱动（不再硬编码
              60s）。msLeft === null 有两种情况：没有 active question，或者
              该问题 timeoutMs=0 —— 模型声明了这个决策不能替用户做，
              会一直等下去。 */}
          {msLeft !== null ? (
            <span
              aria-live="polite"
              style={{
                fontVariantNumeric: 'tabular-nums',
                color: msLeft <= UI_WARN_MS ? '#D97706' : 'var(--pop-faint)',
                fontWeight: msLeft <= UI_WARN_MS ? 600 : 400,
              }}
            >
              {Math.ceil(msLeft / 1000)}s 后自动采纳推荐项
            </span>
          ) : question.timeoutMs === 0 ? (
            <span style={{ color: 'var(--pop-faint)' }}>会一直等待你的回答</span>
          ) : null}
        </div>
      </div>
    </InputAnchorPopover>
  );
};

interface OptionButtonProps {
  option: AskUserQuestionOption;
  multiSelect: boolean;
  selected: boolean;
  onClick: () => void;
}

/** 选项行：单选前面是圆点 radio、多选是方框 checkbox（图1 要求 #2）。 */
const OptionButton: React.FC<OptionButtonProps> = ({
  option,
  multiSelect,
  selected,
  onClick,
}) => {
  const accent = 'var(--claude-accent, #D97757)';
  return (
    <button
      type="button"
      role={multiSelect ? 'checkbox' : 'radio'}
      aria-checked={selected}
      onClick={onClick}
      className="pop-hover w-full text-left transition-colors"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        padding: '9px 12px',
        borderRadius: 10,
        border: `1.5px solid ${selected ? accent : 'var(--pop-border)'}`,
        background: selected ? 'rgba(217, 119, 87, 0.08)' : 'transparent',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          flexShrink: 0,
          width: 18,
          height: 18,
          marginTop: 1,
          borderRadius: multiSelect ? 6 : 99,
          border: `1.5px solid ${selected ? accent : 'var(--pop-muted)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: selected && multiSelect ? accent : 'transparent',
        }}
      >
        {selected &&
          (multiSelect ? (
            <span style={{ color: '#fff', fontSize: 12, lineHeight: 1 }}>✓</span>
          ) : (
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 99,
                background: accent,
              }}
            />
          ))}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          className="pop-text"
          style={{
            fontWeight: 600,
            fontSize: 14,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          {option.label}
          {/* v1.0.33 — 标出"不回答会选这个"，让默认不再是黑箱。 */}
          {option.recommended && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: 0.3,
                padding: '1px 6px',
                borderRadius: 99,
                background: 'rgba(217, 119, 87, 0.12)',
                color: accent,
                flexShrink: 0,
              }}
            >
              推荐
            </span>
          )}
        </div>
        {option.description && (
          <div className="pop-muted" style={{ fontSize: 12, marginTop: 2 }}>
            {option.description}
          </div>
        )}
      </div>
      {option.preview && (
        <pre
          className="pop-inset pop-muted"
          style={{
            margin: 0,
            maxWidth: 200,
            maxHeight: 80,
            overflow: 'auto',
            fontSize: 11,
            padding: '6px 8px',
            borderRadius: 6,
            border: '1px solid rgba(15,20,30,0.08)',
          }}
        >
          {option.preview}
        </pre>
      )}
    </button>
  );
};

export default AskUserQuestionModal;
