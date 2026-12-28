import React, { useState, useCallback, useMemo } from 'react';
import {
  XMarkIcon,
  SparklesIcon,
  ArrowPathIcon,
  ChatBubbleLeftRightIcon,
} from '@heroicons/react/24/solid';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { RootState } from '../../store';
import type { ScreenshotResult } from '../../hooks/useNativeBridge';
import {
  chat,
  toProviderConfig,
  resolveModelConfig,
} from '../../services/llm';
import { getCeoEmployee } from '../../stage/services/ceo-chat-service';

interface VisionAnalysisModalProps {
  screenshot: ScreenshotResult;
  onClose: () => void;
  onSendToChat?: (text: string) => void;
}

const VisionAnalysisModal: React.FC<VisionAnalysisModalProps> = ({
  screenshot,
  onClose,
  onSendToChat,
}) => {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState(t('vision.defaultPrompt'));
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const modelState = useSelector((state: RootState) => state.model);
  const employees = useSelector((state: RootState) => state.employee.items);

  // Plan 037 N-3 follow-up — resolve through the unified chain
  // (CEO binding → employee binding → activeModelIds → first enabled)
  // instead of grabbing the first enabled llm entry. Vision analysis
  // prefers a dedicated 'vision' entry and falls back to 'llm'.
  const resolved = useMemo(() => {
    const ceo = getCeoEmployee(employees) ?? null;
    const context = { ceo, employees, modelState };
    return resolveModelConfig('vision', context) ?? resolveModelConfig('llm', context);
  }, [employees, modelState]);
  const activeProvider = resolved ? toProviderConfig(resolved.entry) : null;

  const handleAnalyze = useCallback(async () => {
    if (!activeProvider || !resolved) {
      setError(t('vision.noProvider'));
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const model = resolved.model || 'gpt-4o';

      const result = await chat({
        provider: activeProvider,
        model,
        // Forward the resolved entry so llmClient applies its api
        // protocol override + per-model chatParams (Plan 037-B).
        modelEntry: resolved.entry,
        // v1.0.30 — onion:`content` 用 `ContentBlock[]`（裸 base64 + mimeType）,
        // 不再用旧的 `{ type: 'image', image: data URL }` 形状。`flattenContent`
        // 已删除,wire 不再拍扁,vision 模型（如 MiniMax-M3）能直接看到图。
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image', data: screenshot.base64, mimeType: 'image/png' },
            ],
          },
        ],
        maxTokens: 2048,
      });

      setResult(result.text || t('vision.noContent'));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('vision.analysisFailed'));
    } finally {
      setLoading(false);
    }
  }, [activeProvider, resolved, prompt, screenshot.base64, t]);

  const imageUrl = `data:image/png;base64,${screenshot.base64}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="bg-claude-surface dark:bg-claude-darkSurface rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border dark:border-claude-darkBorder">
          <h3 className="text-sm font-medium text-claude-text dark:text-claude-darkText flex items-center gap-2">
            <SparklesIcon className="w-4 h-4 text-claude-accent" />
            {t('vision.title')} ({screenshot.width} × {screenshot.height})
          </h3>
          <button
            onClick={onClose}
            className="text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto p-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Image Preview */}
            <div>
              <p className="text-xs text-claude-textSecondary mb-2">{t('vision.preview')}</p>
              <img
                src={imageUrl}
                alt="Screenshot"
                className="w-full rounded-lg border border-claude-border dark:border-claude-darkBorder"
              />
            </div>

            {/* Analysis & Result */}
            <div className="space-y-3">
              {/* Prompt Input */}
              <div>
                <label className="block text-xs text-claude-textSecondary mb-1">
                  {t('vision.promptLabel')}
                </label>
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm placeholder:text-claude-textSecondary focus:outline-none focus:border-claude-accent resize-none"
                />
              </div>

              {/* Provider Info */}
              {activeProvider && resolved ? (
                <div className="text-xs text-claude-textSecondary">
                  {t('vision.usingModel')}: {activeProvider.name} / {resolved.model || 'default'}
                </div>
              ) : (
                <div className="text-xs text-red-400">
                  {t('vision.noProvider')}
                </div>
              )}

              {/* Analyze Button */}
              <button
                onClick={handleAnalyze}
                disabled={loading || !activeProvider}
                className="w-full px-4 py-2 rounded-lg bg-claude-accent text-white text-sm font-medium hover:bg-claude-accent/90 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <ArrowPathIcon className="w-4 h-4 animate-spin" />
                    {t('vision.analyzing')}
                  </>
                ) : (
                  <>
                    <SparklesIcon className="w-4 h-4" />
                    {t('vision.startAnalysis')}
                  </>
                )}
              </button>

              {/* Error */}
              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
                  {error}
                </div>
              )}

              {/* Result */}
              {result && (
                <div className="p-3 rounded-lg bg-claude-surfaceInset border border-claude-border">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-claude-text">{t('vision.result')}</span>
                    {onSendToChat && (
                      <button
                        onClick={() => {
                          onSendToChat(result);
                          onClose();
                        }}
                        className="text-xs text-claude-accent hover:underline flex items-center gap-1"
                      >
                        <ChatBubbleLeftRightIcon className="w-3 h-3" />
                        {t('vision.sendToChat')}
                      </button>
                    )}
                  </div>
                  <p className="text-sm text-claude-text whitespace-pre-wrap leading-relaxed">
                    {result}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VisionAnalysisModal;
