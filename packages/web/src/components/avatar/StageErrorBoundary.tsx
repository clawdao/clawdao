import React, { Component, type ReactNode } from 'react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/solid';

interface Props {
  children: ReactNode;
  stageName: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * Stage 错误边界 — 隔离 avatar rendering 渲染层的崩溃，防止整个 CharacterPanel 白屏。
 */
class StageErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error(`[StageErrorBoundary][${this.props.stageName}]`, error, errorInfo.componentStack);
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center h-full">
          <div className="text-center p-6 max-w-sm">
            <ExclamationTriangleIcon className="w-10 h-10 text-amber-400 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-claude-text mb-1">
              {this.props.stageName} 加载失败
            </h3>
            <p className="text-xs text-claude-textSecondary mb-4">
              {this.state.error?.message || '渲染引擎遇到错误'}
            </p>
            <button
              onClick={this.handleRetry}
              className="px-3 py-1.5 rounded-lg bg-claude-accent text-white text-xs font-medium hover:bg-claude-accent/90 transition-colors"
            >
              重试
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default StageErrorBoundary;
