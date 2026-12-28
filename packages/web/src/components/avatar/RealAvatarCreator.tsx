/**
 * RealAvatarCreator
 * 6-step wizard for creating a real avatar: select type → upload → info → train → preview → save
 */

import React, { useState, useCallback } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { startTraining, updateTrainingProgress, finishTraining } from '../../store/realAvatarSlice';
import { trainRealAvatarModel } from '../../services/realAvatarService';
import { RealAvatarUploader } from './RealAvatarUploader';
import { RealAvatarPreview } from './RealAvatarPreview';

export type CreatorStep =
  | 'type'
  | 'upload'
  | 'info'
  | 'train'
  | 'preview'
  | 'save';

interface RealAvatarCreatorProps {
  onComplete?: () => void;
  onCancel?: () => void;
}

const STEPS: { key: CreatorStep; label: string }[] = [
  { key: 'type', label: '选择方式' },
  { key: 'upload', label: '上传素材' },
  { key: 'info', label: '填写信息' },
  { key: 'train', label: '训练模型' },
  { key: 'preview', label: '预览效果' },
  { key: 'save', label: '保存使用' },
];

export const RealAvatarCreator: React.FC<RealAvatarCreatorProps> = ({
  onComplete,
  onCancel,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const [step, setStep] = useState<CreatorStep>('type');
  const [sourceType, setSourceType] = useState<'photo' | 'video'>('photo');
  const [filePath, setFilePath] = useState<string>('');
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [name, setName] = useState('');
  const [training, setTraining] = useState(false);
  const [trainError, setTrainError] = useState<string | null>(null);
  const [trainedModelId, setTrainedModelId] = useState<string>('');

  const currentStepIndex = STEPS.findIndex((s) => s.key === step);

  const canProceed = useCallback(() => {
    switch (step) {
      case 'type':
        return true;
      case 'upload':
        return !!filePath;
      case 'info':
        return name.trim().length > 0;
      case 'train':
        return !training;
      case 'preview':
        return !!trainedModelId;
      case 'save':
        return true;
      default:
        return false;
    }
  }, [step, filePath, name, training, trainedModelId]);

  const handleNext = useCallback(async () => {
    if (!canProceed()) return;

    const nextSteps: Record<CreatorStep, CreatorStep | null> = {
      type: 'upload',
      upload: 'info',
      info: 'train',
      train: 'preview',
      preview: 'save',
      save: null,
    };

    const next = nextSteps[step];
    if (!next) {
      onComplete?.();
      return;
    }

    if (step === 'train') {
      setTraining(true);
      setTrainError(null);
      dispatch(startTraining(''));

      try {
        const result = await trainRealAvatarModel({
          name: name.trim(),
          sourceType,
          sourceFilePath: filePath,
        });

        if (result.status === 'success') {
          setTrainedModelId(result.modelId);
          dispatch(updateTrainingProgress(100));
          dispatch(finishTraining({ success: true }));
          setStep('preview');
        } else {
          throw new Error(result.message || '训练失败');
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setTrainError(msg);
        dispatch(finishTraining({ success: false, error: msg }));
      } finally {
        setTraining(false);
      }
      return;
    }

    setStep(next);
  }, [step, canProceed, onComplete, dispatch, name, sourceType, filePath]);

  const handleBack = useCallback(() => {
    const prevSteps: Record<CreatorStep, CreatorStep | null> = {
      type: null,
      upload: 'type',
      info: 'upload',
      train: 'info',
      preview: 'train',
      save: 'preview',
    };
    const prev = prevSteps[step];
    if (prev) setStep(prev);
  }, [step]);

  const handleFileSelected = useCallback((path: string, url: string) => {
    setFilePath(path);
    setPreviewUrl(url);
  }, []);

  return (
    <div className="space-y-4">
      {/* Step indicator */}
      <div className="flex items-center gap-1">
        {STEPS.map((s, i) => (
          <React.Fragment key={s.key}>
            <div
              className={`flex-1 h-1.5 rounded-full transition-colors ${
                i <= currentStepIndex ? 'bg-claude-accent' : 'bg-claude-border'
              }`}
            />
            {i < STEPS.length - 1 && (
              <div
                className={`w-2 h-0.5 ${
                  i < currentStepIndex ? 'bg-claude-accent' : 'bg-claude-border'
                }`}
              />
            )}
          </React.Fragment>
        ))}
      </div>
      <div className="flex justify-between text-[10px] text-claude-textSecondary">
        {STEPS.map((s, i) => (
          <span
            key={s.key}
            className={i === currentStepIndex ? 'text-claude-accent font-medium' : ''}
          >
            {i + 1}. {s.label}
          </span>
        ))}
      </div>

      {/* Step content */}
      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border min-h-[200px]">
        {step === 'type' && (
          <div className="space-y-4">
            <h5 className="text-sm font-medium text-claude-text">选择创建方式</h5>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => setSourceType('photo')}
                className={`p-4 rounded-xl border text-center transition-all ${
                  sourceType === 'photo'
                    ? 'border-claude-accent bg-claude-accent/5'
                    : 'border-claude-border bg-claude-surface hover:border-claude-accent/50'
                }`}
              >
                <div className="text-3xl mb-2">📷</div>
                <p className="text-sm font-medium text-claude-text">照片驱动</p>
                <p className="text-xs text-claude-textSecondary mt-1">
                  上传正面高清照片生成静态形象
                </p>
              </button>
              <button
                onClick={() => setSourceType('video')}
                className={`p-4 rounded-xl border text-center transition-all ${
                  sourceType === 'video'
                    ? 'border-claude-accent bg-claude-accent/5'
                    : 'border-claude-border bg-claude-surface hover:border-claude-accent/50'
                }`}
              >
                <div className="text-3xl mb-2">🎥</div>
                <p className="text-sm font-medium text-claude-text">视频驱动</p>
                <p className="text-xs text-claude-textSecondary mt-1">
                  上传正脸视频生成动态形象
                </p>
              </button>
            </div>
          </div>
        )}

        {step === 'upload' && (
          <div className="space-y-4">
            <h5 className="text-sm font-medium text-claude-text">
              上传{sourceType === 'photo' ? '照片' : '视频'}素材
            </h5>
            <RealAvatarUploader
              sourceType={sourceType}
              onFileSelected={handleFileSelected}
            />
          </div>
        )}

        {step === 'info' && (
          <div className="space-y-4">
            <h5 className="text-sm font-medium text-claude-text">填写模型信息</h5>
            <div>
              <label className="block text-xs text-claude-textSecondary mb-1">
                形象名称 <span className="text-red-400">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：我的数字分身"
                className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
              />
            </div>
            <div className="p-3 rounded-lg bg-claude-surfaceInset text-xs text-claude-textSecondary space-y-1">
              <p>📄 素材文件：{filePath.split('/').pop()}</p>
              <p>📝 类型：{sourceType === 'photo' ? '照片驱动' : '视频驱动'}</p>
            </div>
          </div>
        )}

        {step === 'train' && (
          <div className="space-y-4 text-center">
            <h5 className="text-sm font-medium text-claude-text">训练模型</h5>
            {training ? (
              <div className="py-8">
                <div className="animate-spin inline-block w-8 h-8 border-3 border-claude-accent border-t-transparent rounded-full mb-4" />
                <p className="text-sm text-claude-text">正在训练模型，请稍候...</p>
                <p className="text-xs text-claude-textSecondary mt-2">
                  首次训练大约需要 30 秒至 2 分钟
                </p>
              </div>
            ) : trainError ? (
              <div className="py-4">
                <div className="text-3xl mb-2">❌</div>
                <p className="text-sm text-red-400">训练失败</p>
                <p className="text-xs text-claude-textSecondary mt-1">{trainError}</p>
              </div>
            ) : (
              <div className="py-4">
                <div className="text-3xl mb-2">🚀</div>
                <p className="text-sm text-claude-text">准备开始训练</p>
                <p className="text-xs text-claude-textSecondary mt-1">
                  点击「下一步」提交训练任务
                </p>
              </div>
            )}
          </div>
        )}

        {step === 'preview' && (
          <div className="space-y-4">
            <h5 className="text-sm font-medium text-claude-text">预览效果</h5>
            <RealAvatarPreview
              modelId={trainedModelId}
              sourceType={sourceType}
              previewUrl={previewUrl}
            />
          </div>
        )}

        {step === 'save' && (
          <div className="space-y-4 text-center py-4">
            <div className="text-4xl mb-3">🎉</div>
            <h5 className="text-sm font-medium text-claude-text">真人形象创建成功！</h5>
            <p className="text-xs text-claude-textSecondary">
              模型「{name}」已保存，可以在形象设置中选择使用
            </p>
          </div>
        )}
      </div>

      {/* Navigation */}
      <div className="flex gap-2">
        {step !== 'type' && step !== 'save' && (
          <button
            onClick={handleBack}
            disabled={training}
            className="flex-1 px-3 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors border border-claude-border disabled:opacity-50"
          >
            上一步
          </button>
        )}
        {step === 'save' ? (
          <button
            onClick={onComplete}
            className="flex-1 px-3 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
          >
            完成
          </button>
        ) : (
          <button
            onClick={handleNext}
            disabled={!canProceed() || training}
            className="flex-1 px-3 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50"
          >
            {step === 'train' && !trainError ? '开始训练' : '下一步'}
          </button>
        )}
        {onCancel && step !== 'save' && (
          <button
            onClick={onCancel}
            disabled={training}
            className="px-3 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors border border-claude-border disabled:opacity-50"
          >
            取消
          </button>
        )}
      </div>
    </div>
  );
};
