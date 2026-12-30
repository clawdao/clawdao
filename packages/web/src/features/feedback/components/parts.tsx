/**
 * features/feedback/components/parts.tsx —— 反馈工作台的小块 UI（plan 099 / §22 W-C）
 *
 * 设计稿用了一套 HTML 原语（`.tag` / `.btn` / `.panel` / `.alert` / `.empty`），
 * 这里逐个映射成 ClawDao 的 Tailwind 令牌，**不引入第二套样式系统**。
 *
 * @module features/feedback/components/parts
 */
import React from 'react';

import { TONE_CLASS } from '../constants';

/** 徽章（设计稿 `.tag`）。 */
export function Tag({
  tone = 'gray',
  children,
  title,
  testId,
}: {
  tone?: string;
  children: React.ReactNode;
  title?: string;
  /** ⭐ 守卫用（行为级断言要能稳定定位到某个徽章）。 */
  testId?: string;
}) {
  return (
    <span
      title={title}
      data-testid={testId}
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] border whitespace-nowrap ${TONE_CLASS[tone] || TONE_CLASS.gray}`}
    >
      {children}
    </span>
  );
}

/** 次要按钮（设计稿 `.btn`）。 */
export function SecondaryButton({
  children,
  onClick,
  disabled,
  title,
  tone = 'default',
  testId,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  tone?: 'default' | 'primary';
  testId?: string;
}) {
  const primary = tone === 'primary';
  return (
    <button
      type="button"
      data-testid={testId}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`h-7 px-2.5 rounded-md text-[12px] inline-flex items-center gap-1 border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
        primary
          ? 'bg-claude-accent border-claude-accent text-white hover:bg-claude-accent/90'
          : 'bg-claude-surface border-claude-border text-claude-textSecondary hover:border-claude-accent hover:text-claude-accent'
      }`}
    >
      {children}
    </button>
  );
}

/**
 * 分段切换（设计稿 `.seg`）。
 *
 * ⚠️ 值统一用 **string**（不用泛型）：JSX 里的泛型实参推导在多站点时会退化成约束
 *   （`string | number`）⇒ 回调类型对不上。数值语义由调用方自己转换。
 */
export function Segmented({
  options,
  value,
  onChange,
  testId,
}: {
  options: Array<{ value: string; label: string }>;
  value: string;
  onChange: (next: string) => void;
  testId?: string;
}) {
  return (
    <span data-testid={testId} className="inline-flex bg-claude-surfaceInset rounded-md p-0.5 gap-0.5">
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-selected={option.value === value}
          className={`px-2.5 py-1 rounded text-[11.5px] transition-colors ${
            option.value === value
              ? 'bg-claude-surface text-claude-text shadow-sm font-medium'
              : 'text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          {option.label}
        </button>
      ))}
    </span>
  );
}

/** 提示条（设计稿 `.alert`）。 */
export function Alert({
  tone = 'info',
  title,
  children,
  testId,
}: {
  tone?: 'info' | 'warn' | 'error';
  title: string;
  children?: React.ReactNode;
  testId?: string;
}) {
  const map = {
    info: 'bg-claude-accent/10 border-claude-accent/30 text-claude-text',
    warn: 'bg-claude-warning/10 border-claude-warning/30 text-claude-text',
    error: 'bg-claude-error/10 border-claude-error/30 text-claude-text',
  } as const;
  return (
    <div
      data-testid={testId}
      className={`flex gap-2 items-start rounded-md border px-3 py-2 text-[12px] leading-relaxed ${map[tone]}`}
    >
      <span className="font-bold shrink-0">{tone === 'error' ? '!' : tone === 'warn' ? '!' : 'i'}</span>
      <div className="min-w-0">
        <div className="font-medium">{title}</div>
        {children ? <div className="text-claude-textSecondary mt-1">{children}</div> : null}
      </div>
    </div>
  );
}

/** 空态（设计稿 `.empty`）。 */
export function EmptyState({ icon = '🗂', title, hint }: { icon?: string; title: string; hint?: string }) {
  return (
    <div className="py-10 text-center text-claude-textSecondary">
      <div className="text-2xl mb-2">{icon}</div>
      <div className="text-[12.5px]">{title}</div>
      {hint ? <div className="text-[11.5px] text-claude-textTertiary mt-1">{hint}</div> : null}
    </div>
  );
}

/** 小节标题（设计稿 `.sec h4`）。 */
export function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="text-[12.5px] font-semibold text-claude-textSecondary mb-2 flex items-center gap-1.5">
      <span className="w-[3px] h-3 bg-claude-accent rounded-sm" />
      {children}
    </h4>
  );
}

/** 键值行（设计稿 `.kv`）。 */
export function KeyValue({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-[12px]">
      <span className="text-claude-textTertiary w-[74px] shrink-0">{label}</span>
      <span className="text-claude-textSecondary break-all min-w-0">{children}</span>
    </div>
  );
}
