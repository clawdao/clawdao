import React, { useState, useEffect, useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  selectActiveScene,
  updateScene,
  createScene,
  setActiveScene,
} from '../../store/slices/scene.slice';
import type { SceneGalleryItem, Scene } from '@clawdao/shared-types';
import { useAssetUrl } from '../../hooks/useAssetUrl';
import {
  chat,
  toProviderConfig,
} from '../../services/llm';

interface Props {
  onClose: () => void;
}

const LIGHTING_OPTIONS = [
  { value: 'default', label: '默认' },
  { value: 'warm', label: '暖光' },
  { value: 'cold', label: '冷光' },
  { value: 'spotlight', label: '聚光灯' },
];

export const SceneSettings: React.FC<Props> = ({ onClose }) => {
  const dispatch = useAppDispatch();
  const activeScene = useAppSelector(selectActiveScene);

  // Form state
  const [name, setName] = useState('');
  const [lighting, setLighting] = useState('default');
  const [galleryItems, setGalleryItems] = useState<SceneGalleryItem[]>([]);
  const [activeSceneItemId, setActiveSceneItemId] = useState<string | null>(null);

  // Rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingValue, setRenamingValue] = useState('');

  // AI generation state
  const [showAiModal, setShowAiModal] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);

  // Resolve default LLM config for AI scene generation
  const modelEntries = useAppSelector((state) => state.model.entries);
  const activeLlmId = useAppSelector((state) => state.model.activeModelIds.llm);
  const llmEntry = React.useMemo(() => {
    return modelEntries.find((e: typeof modelEntries[0]) => e.id === activeLlmId && e.type === 'llm' && e.enabled)
      || modelEntries.find((e: typeof modelEntries[0]) => e.type === 'llm' && e.enabled)
      || null;
  }, [modelEntries, activeLlmId]);

  // Sync local state from active scene
  useEffect(() => {
    if (activeScene) {
      setName(activeScene.name || '');
      setLighting(activeScene.lighting || 'default');
      // 修复：如果 gallery item 有 filePath 但 imageUrl 缺失/失效，重新生成 imageUrl
      const syncGallery = async () => {
        const restoredGallery = (activeScene.sceneGallery || []).map((item: SceneGalleryItem) => {
          if (item.filePath && !item.imageUrl) {
            return { ...item, imageUrl: item.filePath };
          }
          return item;
        });
        setGalleryItems(restoredGallery);
      };
      syncGallery();
      setActiveSceneItemId(activeScene.activeSceneItemId || null);
    }
  }, [activeScene]);

  const handleSave = () => {
    const items = galleryItems;
    let activeId = activeSceneItemId;

    // Fallback: if gallery has items but none is marked active, default to first
    if (!activeId && items.length > 0) {
      activeId = items[0].id;
    }

    const activeItem = items.find((item) => item.id === activeId);
    // 优先保存 filePath，避免临时 URL 失效
    const background = activeItem?.filePath || activeItem?.imageUrl;

    if (activeScene?.id) {
      dispatch(updateScene({
        id: activeScene.id,
        name: name || undefined,
        background: background || undefined,
        lighting: lighting !== 'default' ? lighting : undefined,
        sceneGallery: items.length > 0 ? items as any : undefined,
        activeSceneItemId: activeId || undefined,
      }));
    } else {
      dispatch(createScene({
        name: name || '默认场景',
        background: background || undefined,
        lighting: lighting !== 'default' ? lighting : undefined,
        sceneGallery: items.length > 0 ? (items as any) : undefined,
        activeSceneItemId: activeId || undefined,
      })).unwrap().then((scene: Scene) => {
        dispatch(setActiveScene(scene.id));
      }).catch((err: unknown) => {
        console.error('[SceneSettings] Failed to create scene:', err);
      });
    }
    onClose();
  };

  /** Upload a file via Tauri dialog and return a SceneGalleryItem */
  const uploadImageItem = useCallback(async (): Promise<SceneGalleryItem | null> => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        multiple: false,
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }],
      });
      if (selected && typeof selected === 'string') {
        const url = selected;
        return {
          id: `scene-item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: selected.split('/').pop()?.split('.').shift() || '新场景',
          imageUrl: url,
          filePath: selected,
        };
      }
    } catch (e) {
      console.error('[SceneSettings] File upload failed:', e);
    }
    return null;
  }, []);

  /** Add an item to the gallery and auto-activate it */
  const handleAddGalleryItem = useCallback(async () => {
    const item = await uploadImageItem();
    if (!item) return;
    setGalleryItems((prev) => [...prev, item]);
    setActiveSceneItemId(item.id);
  }, [uploadImageItem]);

  /** Set a gallery item as the active background */
  const handleActivateGalleryItem = useCallback((item: SceneGalleryItem) => {
    setActiveSceneItemId(item.id);
  }, []);

  const handleDeleteGalleryItem = useCallback((itemId: string) => {
    setGalleryItems((prev) => prev.filter((item) => item.id !== itemId));
    if (activeSceneItemId === itemId) {
      setActiveSceneItemId(null);
    }
  }, [activeSceneItemId]);

  const handleStartRename = useCallback((itemId: string, currentName: string) => {
    setRenamingId(itemId);
    setRenamingValue(currentName);
  }, []);

  const handleFinishRename = useCallback(() => {
    if (renamingId && renamingValue.trim()) {
      setGalleryItems((prev) =>
        prev.map((item) =>
          item.id === renamingId ? { ...item, name: renamingValue.trim() } : item
        )
      );
    }
    setRenamingId(null);
    setRenamingValue('');
  }, [renamingId, renamingValue]);

  /** AI generate an interactive HTML scene */
  const handleAiGenerate = useCallback(async () => {
    const prompt = aiPrompt.trim();
    if (!prompt) {
      alert('请输入场景描述');
      return;
    }
    if (!llmEntry) {
      alert('请先在「设置 → 模型管理」中配置 LLM 提供商');
      return;
    }
    const model = llmEntry.defaultModel || llmEntry.models[0];
    if (!model) {
      alert('当前 LLM 提供商未配置可用模型，请先在「设置 → 模型管理」中选择默认模型');
      return;
    }
    setAiGenerating(true);
    try {
      const provider = toProviderConfig(llmEntry);
      const systemPrompt = `你是一位专业的视觉场景生成专家。用户会描述一个他们想要的舞台背景场景。
你的任务是生成一个完整的、独立的 HTML 文件（包含内联 CSS 和 JavaScript），实现用户描述的场景视觉效果。
要求：
1. 使用 HTML5 + Canvas 或 CSS 动画实现
2. 必须自适应全屏（width: 100vw; height: 100vh）
3. 背景色建议使用深色（如 #0a0a0a 或 #000000），以便舞台角色能清晰显示
4. 动画要流畅，不要使用外部资源（图片、字体等）
5. 输出必须是完整的、可直接保存为 .html 文件的代码
6. 不要包含任何解释文字，只输出纯 HTML 代码`;

      const result = await chat({
        provider,
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `请生成一个场景：${prompt}` },
        ],
      });

      let html = result.text;
      // Extract HTML if wrapped in markdown code block
      const codeBlockMatch = html.match(/```(?:html)?\s*([\s\S]*?)```/);
      if (codeBlockMatch) {
        html = codeBlockMatch[1].trim();
      }

      // Save to appDataDir/scenes/
      const { appDataDir } = await import('@tauri-apps/api/path');
      const { writeTextFile, mkdir } = await import('@tauri-apps/plugin-fs');
      const dir = await appDataDir();
      const scenesDir = `${dir}/scenes`;
      await mkdir(scenesDir, { recursive: true });
      const fileName = `ai-scene-${Date.now()}.html`;
      const filePath = `${scenesDir}/${fileName}`;
      await writeTextFile(filePath, html);

      const url = filePath;
      const item: SceneGalleryItem = {
        id: `scene-ai-${Date.now()}`,
        name: prompt.slice(0, 20) + (prompt.length > 20 ? '…' : ''),
        imageUrl: url,
        filePath: filePath,
      };
      setGalleryItems((prev) => [...prev, item]);
      setActiveSceneItemId(item.id);
      setShowAiModal(false);
      setAiPrompt('');
    } catch (err: any) {
      console.error('[SceneSettings] AI generation failed:', err);
      alert(`生成失败: ${err?.message || '未知错误'}`);
    } finally {
      setAiGenerating(false);
    }
  }, [aiPrompt, llmEntry]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        className="bg-claude-surface rounded-xl shadow-2xl border border-claude-border w-[640px] max-w-[90vw] max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-claude-border">
          <h3 className="text-base font-semibold text-claude-text">场景设置</h3>
          <button
            onClick={onClose}
            className="w-7 h-7 rounded flex items-center justify-center text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
          >
            ✕
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Scene Name */}
          <div>
            <label className="block text-xs text-claude-textSecondary mb-1">场景名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="默认场景"
              className="w-full px-3 py-2 bg-claude-bg border border-claude-border rounded-lg text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
            />
          </div>

          {/* Lighting */}
          <div>
            <label className="block text-xs text-claude-textSecondary mb-1">舞台灯光</label>
            <select
              value={lighting}
              onChange={(e) => setLighting(e.target.value)}
              className="w-full px-3 py-2 bg-claude-bg border border-claude-border rounded-lg text-sm text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent"
            >
              {LIGHTING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Scene Gallery — the single source of truth for backgrounds */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div>
                <label className="text-xs text-claude-textSecondary font-medium">场景画廊</label>
                <p className="text-[10px] text-claude-textSecondary mt-0.5">
                  收藏背景预设，点击 ★ 设为当前背景
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowAiModal(true)}
                  className="px-3 py-1 text-xs text-claude-accent bg-claude-accent/10 border border-claude-accent/30 rounded-lg hover:bg-claude-accent/20 transition-colors"
                >
                  ✨ AI生成
                </button>
                <button
                  onClick={handleAddGalleryItem}
                  className="px-3 py-1 text-xs text-white bg-claude-accent rounded-lg hover:opacity-90 transition-opacity"
                >
                  + 添加
                </button>
              </div>
            </div>

            {galleryItems.length === 0 ? (
              <div className="p-6 rounded-lg bg-claude-bg border border-dashed border-claude-border text-center">
                <p className="text-sm text-claude-textSecondary">暂无背景，点击上方按钮添加</p>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-3">
                {galleryItems.map((item) => (
                  <GalleryCard
                    key={item.id}
                    item={item}
                    isActive={item.id === activeSceneItemId}
                    renamingId={renamingId}
                    renamingValue={renamingValue}
                    onActivate={() => handleActivateGalleryItem(item)}
                    onRename={() => handleStartRename(item.id, item.name)}
                    onDelete={() => handleDeleteGalleryItem(item.id)}
                    onFinishRename={handleFinishRename}
                    onRenamingValueChange={setRenamingValue}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-claude-border">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-claude-textSecondary hover:text-claude-text bg-claude-surfaceInset border border-claude-border rounded-lg transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            className="px-4 py-2 text-sm text-white bg-claude-accent rounded-lg hover:opacity-90 transition-opacity"
          >
            保存
          </button>
        </div>

        {/* AI Generation Modal */}
        {showAiModal && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/40 rounded-xl">
            <div className="bg-claude-surface rounded-xl shadow-xl border border-claude-border w-[480px] max-w-[90%] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-claude-text">✨ AI 生成场景</h4>
                <button
                  onClick={() => { setShowAiModal(false); setAiPrompt(''); }}
                  className="w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
                >
                  ✕
                </button>
              </div>
              <p className="text-xs text-claude-textSecondary">
                描述你想要的舞台背景场景，AI 将为你生成一个全屏动态视觉效果。
              </p>
              <textarea
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="例如：夜晚的城市烟花大会，星空下闪烁的霓虹灯，赛博朋克风格的未来都市..."
                rows={3}
                className="w-full px-3 py-2 bg-claude-bg border border-claude-border rounded-lg text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={() => { setShowAiModal(false); setAiPrompt(''); }}
                  className="px-3 py-1.5 text-xs text-claude-textSecondary hover:text-claude-text bg-claude-surfaceInset border border-claude-border rounded-lg transition-colors"
                >
                  取消
                </button>
                <button
                  onClick={handleAiGenerate}
                  disabled={aiGenerating || !aiPrompt.trim()}
                  className="px-3 py-1.5 text-xs text-white bg-claude-accent rounded-lg hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  {aiGenerating && (
                    <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  )}
                  {aiGenerating ? '生成中...' : '开始生成'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/* ─── Sub-components ─── */

interface GalleryCardProps {
  item: SceneGalleryItem;
  isActive: boolean;
  renamingId: string | null;
  renamingValue: string;
  onActivate: () => void;
  onRename: () => void;
  onDelete: () => void;
  onFinishRename: () => void;
  onRenamingValueChange: (value: string) => void;
}

const GalleryCard: React.FC<GalleryCardProps> = ({
  item,
  isActive,
  renamingId,
  renamingValue,
  onActivate,
  onRename,
  onDelete,
  onFinishRename,
  onRenamingValueChange,
}) => {
  const resolvedImageUrl = useAssetUrl(item.imageUrl);
  const isRenaming = renamingId === item.id;

  return (
    <div
      className={`relative group rounded-xl border overflow-hidden transition-all ${
        isActive
          ? 'border-claude-accent ring-2 ring-claude-accent/30'
          : 'border-claude-border hover:border-claude-accent/50'
      }`}
    >
      {/* Thumbnail */}
      <div className="aspect-[4/3] bg-claude-surfaceInset cursor-pointer" onClick={onActivate}>
        {resolvedImageUrl ? (
          <img
            src={resolvedImageUrl}
            alt={item.name}
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-claude-textSecondary text-xs">
            无预览
          </div>
        )}
      </div>

      {/* Name / Rename */}
      <div className="p-2">
        {isRenaming ? (
          <input
            type="text"
            value={renamingValue}
            onChange={(e) => onRenamingValueChange(e.target.value)}
            onBlur={onFinishRename}
            onKeyDown={(e) => e.key === 'Enter' && onFinishRename()}
            className="w-full px-1 py-0.5 bg-claude-bg border border-claude-border rounded text-xs text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent"
            autoFocus
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <p className="text-xs text-claude-text truncate">{item.name}</p>
        )}
      </div>

      {/* Hover actions */}
      <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        {!isActive && (
          <button
            onClick={onActivate}
            className="w-6 h-6 rounded bg-black/60 hover:bg-black/80 flex items-center justify-center text-white text-xs"
            title="设为当前背景"
          >
            ★
          </button>
        )}
        <button
          onClick={onRename}
          className="w-6 h-6 rounded bg-black/60 hover:bg-black/80 flex items-center justify-center text-white text-xs"
          title="重命名"
        >
          ✎
        </button>
        <button
          onClick={onDelete}
          className="w-6 h-6 rounded bg-black/60 hover:bg-red-500/80 flex items-center justify-center text-white text-xs"
          title="删除"
        >
          ✕
        </button>
      </div>

      {/* Active badge */}
      {isActive && (
        <div className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-claude-accent text-white text-[10px] font-medium">
          当前
        </div>
      )}
    </div>
  );
};
