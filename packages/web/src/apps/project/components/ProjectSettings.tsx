/**
 * ProjectSettings — 项目设置弹窗
 *
 * 允许用户编辑项目名称、描述、标签、运行模式、端口等。
 * 项目名称/描述/标签和协议配置（运行模式/端口/Base URL）为同层表单字段，
 * 均写入 .clawdao/project.json。
 */

import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  XMarkIcon,
  TagIcon,
} from '@heroicons/react/24/solid';
import type { Project, UpdateProjectInput } from '../types';
import { readProjectMeta, writeProjectMeta } from '../services/projectMeta';

export interface ProjectSettingsProps {
  project: Project | null;
  open: boolean;
  onClose: () => void;
  onSave: (input: UpdateProjectInput) => void;
}

export const ProjectSettings: React.FC<ProjectSettingsProps> = ({
  project,
  open,
  onClose,
  onSave,
}) => {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tagsStr, setTagsStr] = useState('');
  const [error, setError] = useState<string | null>(null);

  // 协议配置字段（与 name/description/tags 同层）
  const [runMode, setRunMode] = useState<'http' | 'cli'>('http');
  const [port, setPort] = useState<number>(3000);
  const [baseUrl, setBaseUrl] = useState('');

  useEffect(() => {
    if (project && open) {
      setName(project.name);
      setDescription(project.description);
      setTagsStr(project.tags.join(', '));
      setError(null);
      readProjectMeta(project.path).then((result) => {
        if (result.status === 'ok') {
          const p = result.meta.protocol;
          // 端口以 ports.web 为准（canonical）；protocol.port 仅为旧数据兼容读取
          const declaredPort =
            result.meta.ports?.web ?? (p?.port as number | undefined) ?? 3000;
          if (p) {
            setRunMode((p.runMode as 'http' | 'cli') || 'http');
            setBaseUrl(p.baseUrl || '');
          } else {
            setRunMode(result.meta.ports?.web ? 'http' : 'http');
            setBaseUrl('');
          }
          setPort(declaredPort);
        } else {
          setRunMode('http');
          setPort(3000);
          setBaseUrl('');
        }
      });
    }
  }, [project, open]);

  const handleSave = () => {
    if (!project) return;
    if (!name.trim()) {
      setError(t('project.settings.nameRequired'));
      return;
    }

    const tags = tagsStr
      .split(/[,，、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    onSave({
      id: project.id,
      name: name.trim(),
      description: description.trim(),
      tags,
    });

    // 异步写入协议配置到 .clawdao/project.json
    writeProjectProtocol();
  };

  async function writeProjectProtocol() {
    if (!project) return;
    const metaResult = await readProjectMeta(project.path);
    const existingMeta = metaResult.status === 'ok' ? metaResult.meta : undefined;

    const protocol = {
      runMode,
      baseUrl: runMode === 'http' ? baseUrl : undefined,
      version: existingMeta?.protocol?.version || 1,
      actions: existingMeta?.protocol?.actions || {},
      configKeys: existingMeta?.protocol?.configKeys || [],
    };

    // 端口写入 canonical 字段 ports.web（§10 单一机制：
    // protocol.port 是历史字段，读取端一律以 ports.web 为准）
    const ports =
      runMode === 'http'
        ? { ...(existingMeta?.ports ?? {}), web: port }
        : existingMeta?.ports;

    await writeProjectMeta(project.path, {
      schemaVersion: 1,
      description: existingMeta?.description || project.description,
      tags: existingMeta?.tags || project.tags,
      version: existingMeta?.version || project.version,
      kind: existingMeta?.kind || 'unknown',
      sourceManifests: existingMeta?.sourceManifests || [],
      generatedAt: existingMeta?.generatedAt || new Date().toISOString(),
      generatorVersion: existingMeta?.generatorVersion || '1.0.0',
      ports,
      protocol,
    });
  }

  if (!open || !project) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white dark:bg-claude-surface rounded-2xl border border-claude-border shadow-xl w-full max-w-lg mx-4">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-claude-border">
          <h2 className="text-lg font-semibold text-claude-text">{t('project.settings.title')}</h2>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-claude-bg flex items-center justify-center text-claude-textSecondary"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-4 space-y-4 max-h-[60vh] overflow-y-auto">
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              {t('project.settings.nameLabel')}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              描述
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              标签（用逗号分隔）
            </label>
            <div className="relative">
              <TagIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
              <input
                type="text"
                value={tagsStr}
                onChange={(e) => setTagsStr(e.target.value)}
                placeholder="直播, 数字人, 工具"
                className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg pl-9 pr-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
              />
            </div>
          </div>

          {/* ---------- 协议配置（与名称/描述/标签同层） ---------- */}
          <div className="border-t border-claude-borderLight pt-4 space-y-4">
            <h3 className="text-sm font-semibold text-claude-text">运行配置</h3>

            {/* 运行模式 */}
            <div>
              <label className="block text-sm font-medium text-claude-text mb-2">
                运行模式
              </label>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="runMode"
                    value="http"
                    checked={runMode === 'http'}
                    onChange={() => setRunMode('http')}
                    className="w-4 h-4 text-claude-accent border-claude-border focus:ring-claude-accent"
                  />
                  <span className="text-sm text-claude-text">HTTP 服务</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="runMode"
                    value="cli"
                    checked={runMode === 'cli'}
                    onChange={() => setRunMode('cli')}
                    className="w-4 h-4 text-claude-accent border-claude-border focus:ring-claude-accent"
                  />
                  <span className="text-sm text-claude-text">命令行工具</span>
                </label>
              </div>
              <p className="text-xs text-claude-textSecondary mt-1">
                {runMode === 'http'
                  ? '项目以 HTTP 服务方式运行，ClawDao 可通过端口访问'
                  : '项目通过 CLI 命令行调用，ClawDao 将会话传递给应用'}
              </p>
            </div>

            {/* 端口（仅 HTTP 模式） */}
            {runMode === 'http' && (
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  端口号
                </label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value) || 3000)}
                  min={1024}
                  max={65535}
                  className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text font-mono focus:outline-none focus:ring-1 focus:ring-claude-accent"
                />
              </div>
            )}

            {/* Base URL（仅 HTTP 模式） */}
            {runMode === 'http' && (
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">
                  Base URL
                </label>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://localhost:3000"
                  className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text font-mono placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
                />
                <p className="text-xs text-claude-textSecondary mt-1">
                  如不填写，默认使用 http://localhost:{port}
                </p>
              </div>
            )}
          </div>

          {/* 项目信息（只读） */}
          <div className="pt-4 border-t border-claude-borderLight">
            <h3 className="text-sm font-semibold text-claude-text mb-2">项目信息</h3>
            <div className="text-xs text-claude-textSecondary space-y-1">
              <div className="flex justify-between">
                <span>路径</span>
                <span className="font-mono text-claude-text truncate ml-4 max-w-[300px]">{project.path}</span>
              </div>
              <div className="flex justify-between">
                <span>来源</span>
                <span>{project.sourceType === 'git' ? 'Git 仓库' : project.sourceType === 'downloaded' ? '已下载' : '本地'}</span>
              </div>
              {project.sourceUrl && (
                <div className="flex justify-between">
                  <span>来源 URL</span>
                  <span className="font-mono text-claude-text truncate ml-4 max-w-[300px]">{project.sourceUrl}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>版本</span>
                <span>{project.version}</span>
              </div>
              <div className="flex justify-between">
                <span>创建时间</span>
                <span>{new Date(project.createdAt).toLocaleString('zh-CN')}</span>
              </div>
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-claude-border">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-claude-textSecondary hover:text-claude-text rounded-lg hover:bg-claude-bg transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            className="px-6 py-2 text-sm bg-claude-accent text-white rounded-lg hover:opacity-90 transition-opacity font-medium"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
};
