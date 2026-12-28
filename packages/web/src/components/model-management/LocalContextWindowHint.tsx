/**
 * `components/model-management/LocalContextWindowHint.tsx` —— v1.0.39 / plan 171
 * D1③ + D4：**本地模型的上下文窗口来源标注**。
 *
 * ## 它解决什么（plan 171 §0 D1③ / §2 D4）
 *
 * ① **不许把保守值说成「模型支持 32k」**。
 *
 *    保守兜底（32768）**不是**这个模型的能力上限 —— 它是「系统探测不到真实
 *    窗口」时的**占位**。用户看到「模型支持 32k」会以为自己的模型被降级了
 *    （R1：体感回退）⇒ 必须写清「保守兜底：系统探测不到该模型的真实窗口」。
 *
 * ② **Ollama 的运行时窗口在它自己的 `db.sqlite` 里**（D4）。
 *
 *    只 `launchctl setenv` + 重启 app **不够** —— app spawn server 时会用
 *    自己的设置覆盖 ⇒ 下一个用户还会踩一遍 ⇒ 写进模型管理页。
 *
 * @module components/model-management/LocalContextWindowHint
 */

import React from 'react';
// ⭐ 保守值的**唯一出处**（sidecar 的 `server/context-window.ts`）——
//   UI 不许自己再写一份数字（§10 单一机制）。
import { CONSERVATIVE_LOCAL_CONTEXT_WINDOW } from '@clawdao/clawdao/server/context-window';

/** 窗口来源的两个态（UI 上只区分这两种）。 */
export type LocalContextWindowSource = 'declared' | 'conservative';

/**
 * ⭐ D4 —— Ollama 运行时窗口的提示文案（**字面量冻结**，守卫钉住）。
 *
 * 事实来源：`170 §4.1` —— ollama 运行时窗口的真值在 **Ollama.app 自己的
 * `db.sqlite`**（`settings.context_length`）；只 `launchctl setenv` + 重启 app
 * 不够（app spawn server 时会用自己的设置覆盖）。
 */
export const OLLAMA_RUNTIME_WINDOW_HINT =
  'Ollama 的运行时上下文窗口以 Ollama.app 自己的设置为准（在它的 db.sqlite 里，settings.context_length）。' +
  '只改环境变量再重启 app 不生效 —— app 启动 server 时会用它自己的设置覆盖。';

/** 「用户声明」时的文案。 */
export const DECLARED_WINDOW_COPY = '用户声明';

/** 「保守兜底」时的文案。 */
export const CONSERVATIVE_WINDOW_COPY = '保守兜底';

export interface LocalContextWindowHintProps {
  /** 模型 id（本地条目下的一个模型）。 */
  modelId: string;
  /**
   * 用户在模型管理页**显式声明**的窗口（tokens）。
   *
   * 缺省 = **没声明** ⇒ 显示「保守兜底」。
   */
  declaredContextWindow?: number;
  /** 这个 provider 是不是 Ollama 系（决定要不要显示运行时窗口提示）。 */
  isOllama?: boolean;
}

/**
 * 本地模型的窗口来源标注（渲染 + 简单事件委托，无业务逻辑）。
 */
export function LocalContextWindowHint({
  modelId,
  declaredContextWindow,
  isOllama,
}: LocalContextWindowHintProps): React.ReactElement {
  const declared =
    typeof declaredContextWindow === 'number' &&
    Number.isFinite(declaredContextWindow) &&
    declaredContextWindow > 0;

  const source: LocalContextWindowSource = declared ? 'declared' : 'conservative';
  const windowTokens = declared ? declaredContextWindow : CONSERVATIVE_LOCAL_CONTEXT_WINDOW;

  return (
    <div className="text-xs text-gray-500 space-y-1" data-testid="local-context-window-hint">
      <div data-testid="local-context-window-line">
        <span>{modelId}</span>
        <span className="mx-1">·</span>
        <span>上下文窗口:</span>
        <span className="mx-1 font-medium" data-testid="local-context-window-source">
          {source === 'declared' ? DECLARED_WINDOW_COPY : CONSERVATIVE_WINDOW_COPY}
        </span>
        <span className="mx-1">{windowTokens.toLocaleString()} tokens</span>
      </div>
      {source === 'conservative' && (
        <div data-testid="local-context-window-caveat">
          保守兜底：系统探测不到该模型的真实上下文窗口，先按一个偏小的值保护你；
          实际可用窗口可能更大（在模型管理页显式填写窗口即可改用你的值）。
        </div>
      )}
      {isOllama && (
        <div data-testid="local-context-window-ollama-hint">{OLLAMA_RUNTIME_WINDOW_HINT}</div>
      )}
    </div>
  );
}

export default LocalContextWindowHint;
