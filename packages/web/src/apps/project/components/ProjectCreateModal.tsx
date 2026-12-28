/**
 * ProjectCreateModal — 创建项目向导
 *
 * 用户输入项目名称和选择/输入路径来创建新项目。
 * 支持选择已有文件夹或输入新目录名。
 *
 * Plan 24 — 新增 metadata 字段（标签 / 作者 / 兼容版本）+ AI 自动推断开关。
 * Modal 不再写 Redux 上的 description / tags；新元数据落到 `.clawdao/project.json`。
 */

import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  XMarkIcon,
  FolderOpenIcon,
  DocumentTextIcon,
  PlusIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/solid';
import type { CreateProjectInput } from '../types';
import { getDefaultProjectsDir } from '../services/projectDiscovery';
import { pickDirectory, joinDirectoryPath } from '../../../services/fs/directoryPicker';
import { showAppToast } from '../../../services/toast';
import { sniffManifests, buildProjectMeta } from '../services/manifestSniffer';
import { generateMetadata } from '../services/metadataGenerator';
import { writeProjectMeta } from '../services/projectMeta';

export interface ProjectCreateModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (input: CreateProjectInput) => void;
  /** 预设路径（从发现安装时传入） */
  defaultPath?: string;
  /** 预设名称 */
  defaultName?: string;
}

export const ProjectCreateModal: React.FC<ProjectCreateModalProps> = ({
  open,
  onClose,
  onCreate,
  defaultPath,
  defaultName,
}) => {
  const { t } = useTranslation();
  const [name, setName] = useState(defaultName || '');
  const [description, setDescription] = useState('');
  const [path, setPath] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [author, setAuthor] = useState('');
  const [minClawdaoVersion, setMinClawdaoVersion] = useState('');
  const [aiInfer, setAiInfer] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    if (open) {
      setName(defaultName || '');
      setDescription('');
      setPath('');

      setTags([]);
      setTagInput('');
      setAuthor('');
      setMinClawdaoVersion('');
      setAiInfer(true);
      setError(null);
      setSubmitting(false);
      getDefaultProjectsDir()
        .then((dir) => {
          setPath(defaultPath || dir);
        })
        .catch((err) => {
          // ⭐ v1.0.33 fix-15 —— 以前这里是**裸的 .then()**：默认目录取不到时
          //   promise 直接 reject（浏览器形态恒发生，因为 `@tauri-apps/api/path`
          //   在浏览器里抛错）⇒ **无人接的 rejection** ⇒ 路径框恒为空
          //   （实测显示成 `/应用名称`）⇒ 弹窗打开即残废，而且**毫无提示**。
          console.warn('[ProjectCreateModal] default projects dir failed:', err);
          setPath(defaultPath || '');
          showAppToast(
            `无法确定默认存放目录：${err instanceof Error ? err.message : String(err)}`,
            'error',
          );
        });
    }
  }, [open, defaultName, defaultPath]);

  const addTag = () => {
    const t = tagInput.trim();
    if (!t || tags.includes(t) || tags.length >= 8) return;
    setTags([...tags, t]);
    setTagInput('');
  };

  const removeTag = (t: string) => setTags(tags.filter((x) => x !== t));

  const handleCreate = async () => {
    if (submitting) return;
    if (!name.trim()) {
      setError(t('project.create.nameRequired'));
      return;
    }
    if (!path.trim()) {
      setError(t('project.create.pathRequired'));
      return;
    }

    // ⭐⭐⭐ v1.0.33 fix-17 —— **分隔符必须跟基路径一致**（跨平台）。
    //
    // 旧实现：`finalPath.replace(/\/$/, '') + '/' + name`
    //   ⇒ Windows 上得到 `C:\Users\devuser\ClawDao\projects/测试应用`
    //   —— 基路径是反斜杠、末段是正斜杠的**混合串**。
    //   用户实测（2026-10-23）：弹窗里显示成 `projects/测试应用`，
    //   而且**这个混合串被存进了应用卡片**（路径字段原样落库）。
    //   ⇒ 混用分隔符的路径被当成**字面目录名**传给 `git clone` / 解压时，
    //   会多出一层目录（见 `services/appInstallTask.ts` 里同一类问题的记录）。
    //
    // ⇒ 统一走 `joinDirectoryPath()`：按**基路径的形态**选分隔符
    //   （Windows 盘符 ⇒ `\`，POSIX ⇒ `/`），两种形态都对。
    const finalPath = joinDirectoryPath(path.trim(), name.trim().replace(/\s+/g, '-'));

    setSubmitting(true);
    setError(null);

    // ① 主流程：Redux 立即创建，UI 不阻塞
    onCreate({
      name: name.trim(),
      description: description.trim(),
      path: finalPath,
      tags: [],
      version: '1.0.0',
    });
    onClose();

    // ② 后台：sniff + 可选 LLM + 写 .clawdao/project.json
    try {
      const sniff = await sniffManifests(finalPath);
      let llm: Awaited<ReturnType<typeof generateMetadata>> = null;
      if (aiInfer) {
        llm = await generateMetadata(name.trim(), sniff, tags, author || undefined);
      }
      const meta = buildProjectMeta(
        sniff,
        {
          description:
            description.trim() || llm?.description || sniff.meta.description,
          tags: tags.length ? tags : llm?.tags,
          author: author.trim() || sniff.meta.author,
          version: sniff.meta.version,
          minClawdaoVersion: minClawdaoVersion.trim() || undefined,
        },
      );
      await writeProjectMeta(finalPath, meta);
    } catch (err) {
      // ponytail: never block create on metadata pipeline failure.
      console.warn('[ProjectCreateModal] metadata pipeline failed:', err);
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white dark:bg-claude-surface rounded-2xl border border-claude-border shadow-xl w-full max-w-lg mx-4">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-claude-border">
          <h2 className="text-lg font-semibold text-claude-text">{t('project.create.title')}</h2>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-claude-bg flex items-center justify-center text-claude-textSecondary"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-4 space-y-4 max-h-[70vh] overflow-y-auto">
          {/* 项目名称 */}
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              {t('project.create.nameLabel')} <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('project.create.namePlaceholder')}
              className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
              autoFocus
            />
          </div>



          {/* 项目路径（只读展示 + 选择文件夹按钮） */}
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              {t('project.create.pathLabel')} <span className="text-red-500">*</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                // ⭐ v1.0.33 fix-17 —— 显示值与**真正存进去的路径**必须同源，
                //   且分隔符跟基路径一致（Windows ⇒ `\`，POSIX ⇒ `/`）。
                //   旧实现硬拼 `'/'` ⇒ Windows 上显示成 `projects/测试应用`（用户实测）。
                value={joinDirectoryPath(
                  path,
                  name.trim() ? name.trim().replace(/\s+/g, '-') : t('project.create.nameLabel'),
                )}
                readOnly
                className="flex-1 bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text font-mono focus:outline-none cursor-default"
              />
              <button
                type="button"
                onClick={async () => {
                  // ⭐ v1.0.33 fix-15 —— 走**单一出口** `pickDirectory()`：
                  //   桌面端 = Tauri 原生 dialog；浏览器形态 = 走 gateway 的
                  //   目录浏览器（sidecar 与浏览器同机 ⇒ 能拿到绝对路径）。
                  //   旧实现直接 import 原生插件 ⇒ 浏览器形态抛错且被
                  //   console.error 吞掉 ⇒ 「点了没反应」。
                  const selected = await pickDirectory({ title: '选择项目存放目录' });
                  if (selected) {
                    setPath(selected);
                  }
                }}
                className="shrink-0 px-3 py-2 text-sm border border-claude-border rounded-lg hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text flex items-center gap-1.5 transition-colors"
              >
                <FolderOpenIcon className="w-4 h-4" />
                选择文件夹
              </button>
            </div>
            <p className="text-xs text-claude-textSecondary mt-1">
              项目将创建在所选文件夹下
            </p>
          </div>

          {/* 展开/折叠高级选项 */}
          <div className="border-t border-claude-borderLight pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="flex items-center gap-2 text-sm font-medium text-claude-textSecondary hover:text-claude-text transition-colors w-full text-left"
            >
              <ChevronDownIcon
                className={`w-4 h-4 transition-transform ${showAdvanced ? '' : '-rotate-90'}`}
              />
              高级选项（标签 / 作者 / 描述等）
            </button>
            {showAdvanced && (
              <div className="mt-3 space-y-4">
                {/* 描述 */}
                <div>
                  <label className="block text-sm font-medium text-claude-text mb-1">
                    {t('project.create.descriptionLabel')}
                  </label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={2}
                    placeholder={t('project.create.descriptionPlaceholder')}
                    className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
                  />
                </div>

                {/* 标签 (chips) */}
                <div>
                  <label className="block text-sm font-medium text-claude-text mb-1">标签</label>
                  <div className="flex flex-wrap gap-1 mb-1">
                    {tags.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 text-xs px-2 py-0.5 bg-claude-bg rounded-md text-claude-textSecondary border border-claude-borderLight"
                      >
                        {t}
                        <button
                          type="button"
                          onClick={() => removeTag(t)}
                          className="text-claude-textTertiary hover:text-red-500"
                        >
                          <XMarkIcon className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addTag();
                      }
                    }}
                    onBlur={addTag}
                    placeholder="输入后回车，例如：TTS, 语音合成"
                    className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
                  />
                </div>

                {/* 作者 */}
                <div>
                  <label className="block text-sm font-medium text-claude-text mb-1">作者</label>
                  <input
                    type="text"
                    value={author}
                    onChange={(e) => setAuthor(e.target.value)}
                    placeholder="例如 ClawDao Lab（默认读 manifest）"
                    className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
                  />
                </div>

                {/* 兼容 ClawDao 版本 */}
                <div>
                  <label className="block text-sm font-medium text-claude-text mb-1">
                    兼容 ClawDao 版本
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-claude-textSecondary shrink-0">需 ClawDao ≥</span>
                    <input
                      type="text"
                      value={minClawdaoVersion}
                      onChange={(e) => setMinClawdaoVersion(e.target.value)}
                      placeholder="1.0.23"
                      className="flex-1 bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary font-mono focus:outline-none focus:ring-1 focus:ring-claude-accent"
                    />
                  </div>
                </div>

                {/* AI 自动推断 */}
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={aiInfer}
                    onChange={(e) => setAiInfer(e.target.checked)}
                    className="w-4 h-4 rounded border-claude-border text-claude-accent focus:ring-claude-accent"
                  />
                  <span className="text-sm text-claude-text">{t('project.create.aiInfer')}</span>
                </label>
              </div>
            )}
          </div>

          {/* 错误信息 */}
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600 flex items-start gap-2">
              <DocumentTextIcon className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-claude-border">
          <button
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-sm text-claude-textSecondary hover:text-claude-text rounded-lg hover:bg-claude-bg transition-colors disabled:opacity-50"
          >
            取消
          </button>
          <button
            onClick={handleCreate}
            disabled={submitting}
            className="px-6 py-2 text-sm bg-claude-accent text-white rounded-lg hover:opacity-90 transition-opacity font-medium disabled:opacity-50 flex items-center gap-1.5"
          >
            <PlusIcon className="w-4 h-4" />
            {t('project.create.submit')}
          </button>
        </div>
      </div>
    </div>
  );
};