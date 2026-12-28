import React, { Component, type ReactNode } from 'react';
import {
  ArrowPathIcon,
  HomeIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/solid';
// ⭐ v1.0.34 / plan 083 —— 崩溃信号（E1 / E2）落盘 + 通知条。
import { reportCrashSignal } from '../../services/telemetry/crashSignalReporter';
import { detectReactCrashSignal } from '../../services/telemetry/crashSignals';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
  /** Incremented on reset to force remount of children (for React.lazy retry) */
  retryKey: number;
}

/**
 * 全局错误边界 — v0.9.0
 *
 * 捕获 React 组件树中的未处理异常，防止整个应用白屏崩溃。
 * 提供错误信息展示和恢复机制。
 */
class GlobalErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null, retryKey: 0 };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error, errorInfo: null };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('[GlobalErrorBoundary] Caught error:', error);
    console.error('[GlobalErrorBoundary] Component stack:', errorInfo.componentStack);
    this.setState({ error, errorInfo });

    // ⭐ v1.0.34 / plan 083 W6-1 —— **崩溃落盘**（E1 / E2）。
    //
    // ⚠️ 以前这里只有一行**被注释掉的** telemetry 调用（`telemetry.reportError`）
    //   ⇒ 「前端崩了」这件事**从来没有落过盘** ⇒ 事后取证只能靠用户截图
    //   （080 那次事故的取证就是这么拼出来的）。
    //
    // ⭐ 判据：#185（渲染嵌套超限）是**同一个错误边界**接住的 ⇒
    //   先问「是不是 #185」（E2 / critical），否则记 E1（high）。
    //
    // ⚠️ 采集**不阻塞**、失败**不抛**（采集器内部吞掉）⇒ 崩溃处理路径
    //   不会被采集本身搞挂。
    try {
      void reportCrashSignal(detectReactCrashSignal(error), {
        name: error.name,
        message: error.message,
        stack: error.stack ?? '',
        componentStack: errorInfo.componentStack ?? '',
        // ⭐ v1.0.35 / plan 131 —— 来源（区分「同一处代码的三种触发路径」）。
        source: 'react-error-boundary',
      });
    } catch {
      // ignore telemetry errors
    }
  }

  handleReset = () => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      errorInfo: null,
      retryKey: prev.retryKey + 1,
    }));
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return <FallbackUI error={this.state.error} onReset={this.handleReset} onReload={this.handleReload} />;
    }

    // Use retryKey to force React to unmount/remount children when recovering from an error.
    // This ensures React.lazy retries its import() factory instead of using a stale rejected promise.
    return <div key={this.state.retryKey}>{this.props.children}</div>;
  }
}

interface FallbackUIProps {
  error: Error | null;
  onReset: () => void;
  onReload: () => void;
}

const FallbackUI: React.FC<FallbackUIProps> = ({ error, onReset, onReload }) => {
  return (
    <div className="min-h-screen bg-claude-bg flex items-center justify-center p-6">
      <div className="max-w-lg w-full bg-claude-surface rounded-2xl border border-claude-border shadow-xl p-8 text-center">
        <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-4">
          <ExclamationTriangleIcon className="w-8 h-8 text-red-400" />
        </div>

        <h1 className="text-xl font-semibold text-claude-text mb-2">
          应用发生错误
        </h1>
        <p className="text-sm text-claude-textSecondary mb-6">
          抱歉，ClawDao 遇到了意外问题。您可以选择恢复或重新加载应用。
        </p>

        {error && (
          <div className="mb-6 p-3 rounded-lg bg-claude-surfaceInset border border-claude-border text-left overflow-auto">
            <p className="text-xs font-mono text-red-400 mb-1">{error.name}</p>
            <p className="text-xs font-mono text-claude-textSecondary">{error.message}</p>
          </div>
        )}

        <div className="flex gap-3 justify-center">
          <button
            onClick={onReset}
            className="px-4 py-2 rounded-lg bg-claude-surfaceInset text-claude-text text-sm font-medium hover:bg-claude-surfaceInset/80 transition-colors flex items-center gap-2"
          >
            <HomeIcon className="w-4 h-4" />
            尝试恢复
          </button>
          <button
            onClick={onReload}
            className="px-4 py-2 rounded-lg bg-claude-accent text-white text-sm font-medium hover:bg-claude-accent/90 transition-colors flex items-center gap-2"
          >
            <ArrowPathIcon className="w-4 h-4" />
            重新加载
          </button>
        </div>
      </div>
    </div>
  );
};

export default GlobalErrorBoundary;
