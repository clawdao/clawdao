/**
 * InstallSkillModal — 「安装技能」弹窗（本地文件夹 / .zip 技能包 / Git 仓库·URL）。
 *
 * ## 它与「创建新技能」的区别
 *
 * · 「创建新技能」= 从模板写一份新的 `SKILL.md`（`SkillEditorModal`）；
 * · 「安装技能」= 把**已有的**技能（文件夹 / 技能包 / 仓库）整份搬进用户技能目录，
 *   可能带 `scripts/`、`references/` 等附属文件 ⇒ 走多文件安装命令。
 *
 * ## 单一机制（coding-standards §10）
 *
 * 本组件**不含**任何「怎么读、怎么写、怎么刷新」的知识 —— 那三件事分别是：
 * · `services/skills/skillSourceReader.ts`（读文件夹，gateway 托管命令）
 * · `services/skills/skillZipReader.ts`（解 zip）
 * · `services/skills/installSkillFromSource.ts`（编排 + 冲突判定）
 * · `services/marketplace/installSkillAsset.ts`（**唯一**的「写盘 + 刷新注册表」）
 *
 * 它只负责：选来源 → 展示将要装什么 → 冲突时**必须**由用户点「覆盖」→ 调安装。
 *
 * ## 冲突为什么不能静默覆盖
 *
 * `~/.clawdao/skills/<id>/` 是**用户自己的数据**（可能手改过）。
 * 静默覆盖 = 删数据。所以：目标 id 已存在时弹窗停下来，
 * 明确给出「覆盖 / 取消」两个按钮，用户点「覆盖」才继续。
 */

import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDownTrayIcon,
  FolderOpenIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { isAbsolutePath } from '../../../services/fs/pathUtils';
import { pickDirectory } from '../../../services/fs/directoryPicker';
import { platformDialog } from '../../../services/platform';
import {
  commitSkillInstall,
  describeSource,
  isSkillIdTaken,
  prepareSkillFromSource,
  type SkillInstallSourceKind,
} from '../../../services/skills/installSkillFromSource';
import {
  isValidSkillId,
  skillConflictText,
  type SkillInstallPrepared,
} from '../../../services/skills/skillInstallPlan';

export interface InstallSkillModalProps {
  onClose: () => void;
  /** 安装成功（文件已落盘、注册表已刷新）。父组件据此重读列表 + 弹提示。 */
  onInstalled: (info: {
    id: string;
    written: number;
    failed: string[];
    /** 注册表是否已刷新（false ⇒ 文件已落盘但列表没更新，要让用户知道）。 */
    registryRefreshed: boolean;
  }) => void;
}

const SOURCE_TABS: Array<{ value: SkillInstallSourceKind; label: string; hint: string }> = [
  {
    value: 'folder',
    label: '本地文件夹',
    hint: '选一个含有 SKILL.md 的文件夹（可带 scripts/、references/）',
  },
  { value: 'zip', label: '技能包 .zip', hint: '选一个 .zip；包内取含 SKILL.md 的最浅那层目录' },
  {
    value: 'url',
    label: 'Git 仓库 / 网址',
    hint: '填仓库地址或 SKILL.md 直链；走已有的下载通道（本机没装 Git 会改下源码包）',
  },
];

export const InstallSkillModal: React.FC<InstallSkillModalProps> = ({ onClose, onInstalled }) => {
  const { t } = useTranslation();

  const [kind, setKind] = useState<SkillInstallSourceKind>('folder');
  const [input, setInput] = useState('');
  const [prepared, setPrepared] = useState<SkillInstallPrepared | null>(null);
  const [skillId, setSkillId] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);

  const busy = preparing || installing;

  /** 换来源 / 换输入 ⇒ 之前准备好的结果全部作废（避免「看着 A 实际装 B」）。 */
  const resetPrepared = useCallback(() => {
    setPrepared(null);
    setSkillId('');
    setConflict(false);
    setOverwriteConfirmed(false);
    setError(null);
  }, []);

  const handleKindChange = (next: SkillInstallSourceKind) => {
    if (next === kind || busy) return;
    setKind(next);
    setInput('');
    resetPrepared();
  };

  /** 统一准备入口：读来源 → 拿到文件清单 + 建议 id。 */
  const prepare = useCallback(
    async (sourceKind: SkillInstallSourceKind, value: string) => {
      if (!value.trim()) return;
      setPreparing(true);
      setError(null);
      setPrepared(null);
      setConflict(false);
      setOverwriteConfirmed(false);
      try {
        const result = await prepareSkillFromSource(sourceKind, value.trim());
        setPrepared(result);
        setSkillId(result.suggestedId);
      } catch (err) {
        setError(`读取失败：${(err as Error)?.message ?? String(err)}`);
      } finally {
        setPreparing(false);
      }
    },
    [],
  );

  const handlePickFolder = async () => {
    const picked = await pickDirectory({ title: '选择技能文件夹' });
    if (!picked) return;
    setInput(picked);
    await prepare('folder', picked);
  };

  const handlePickZip = async () => {
    const picked = await platformDialog.open({
      multiple: false,
      filters: [{ name: '技能包', extensions: ['zip'] }],
    });
    if (!picked) return;
    if (!isAbsolutePath(picked)) {
      // ⚠️ 浏览器形态的 <input type=file> 只给文件名，拿不到磁盘路径 ⇒
      //   sidecar 的 read_file_binary 读不到它。如实说明，并给可行的替代。
      setError('浏览器形态拿不到文件的完整路径，请改用「本地文件夹」或「Git 仓库 / 网址」。');
      return;
    }
    setInput(picked);
    await prepare('zip', picked);
  };

  const idError = skillId && !isValidSkillId(skillId)
    ? 'ID 只能包含小写字母、数字、连字符、下划线；长度 1-64；不能以 - 或 . 开头'
    : null;

  const canInstall = !!prepared && !!skillId && !idError && !busy;

  /** id 改动 ⇒ 之前的「覆盖确认」作废（用户可能只是换个名字避开冲突）。 */
  const handleIdChange = (value: string) => {
    setSkillId(value.trim());
    setConflict(false);
    setOverwriteConfirmed(false);
    setError(null);
  };

  const runInstall = useCallback(async () => {
    if (!prepared || !skillId) return;
    setInstalling(true);
    setError(null);
    try {
      const report = await commitSkillInstall(prepared, skillId);
      onInstalled({
        id: skillId,
        written: report.written,
        failed: report.failed,
        registryRefreshed: report.registryRefreshed,
      });
    } catch (err) {
      setError(`安装失败：${(err as Error)?.message ?? String(err)}`);
    } finally {
      setInstalling(false);
    }
  }, [prepared, skillId, onInstalled]);

  /** 安装：先判冲突（落盘前问一次，绝不静默覆盖）。 */
  const handleInstall = async () => {
    if (!canInstall) return;
    setInstalling(true);
    setError(null);
    let taken = false;
    try {
      taken = await isSkillIdTaken(skillId);
    } catch (err) {
      setInstalling(false);
      setError(`检查同名技能失败：${(err as Error)?.message ?? String(err)}`);
      return;
    }
    if (taken && !overwriteConfirmed) {
      // 停下来交给用户决定（「覆盖 / 取消」），**不**继续写盘。
      setInstalling(false);
      setConflict(true);
      return;
    }
    await runInstall();
  };

  const handleOverwrite = async () => {
    setOverwriteConfirmed(true);
    setConflict(false);
    await runInstall();
  };

  const activeTab = SOURCE_TABS.find((tab) => tab.value === kind)!;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="安装技能"
      data-testid="skill-install-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="bg-claude-surface rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        {/* 标题 */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border">
          <h2 className="text-base font-semibold text-claude-text">
            {t('settings.capabilities.skills.installTitle') || '安装技能'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="p-1 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50"
            title="关闭"
            data-testid="skill-install-close"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* 主体 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* 来源切换（一个弹窗三个来源，不做三个弹窗） */}
          <div className="flex flex-wrap gap-2" role="tablist">
            {SOURCE_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={kind === tab.value}
                data-testid={`skill-install-tab-${tab.value}`}
                onClick={() => handleKindChange(tab.value)}
                disabled={busy}
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors disabled:opacity-50 ${
                  kind === tab.value
                    ? 'bg-claude-accent text-white'
                    : 'bg-claude-surface text-claude-textSecondary hover:text-claude-text border border-claude-border'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-claude-textSecondary">{activeTab.hint}</p>

          {/* 来源输入 */}
          {kind === 'url' ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  resetPrepared();
                }}
                placeholder="https://github.com/user/skill-repo 或 https://.../SKILL.md"
                data-testid="skill-install-input"
                className="flex-1 px-3 py-2 text-sm bg-claude-surface border border-claude-border rounded-md focus:outline-none focus:border-claude-accent font-mono"
              />
              <button
                type="button"
                onClick={() => void prepare('url', input)}
                disabled={busy || !input.trim()}
                data-testid="skill-install-prepare-btn"
                className="shrink-0 px-3 py-2 text-xs font-medium rounded-md border border-claude-border bg-claude-surface text-claude-text hover:bg-claude-surface/80 disabled:opacity-50"
              >
                {preparing ? '读取中…' : '读取地址'}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <div
                className="flex-1 px-3 py-2 text-sm bg-claude-surfaceInset border border-claude-border rounded-md text-claude-text truncate"
                title={input}
                data-testid="skill-install-path"
              >
                {input || (kind === 'folder' ? '未选择文件夹' : '未选择技能包')}
              </div>
              <button
                type="button"
                onClick={() => void (kind === 'folder' ? handlePickFolder() : handlePickZip())}
                disabled={busy}
                data-testid="skill-install-pick-btn"
                className="shrink-0 flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-claude-border bg-claude-surface text-claude-text hover:bg-claude-surface/80 disabled:opacity-50"
              >
                <FolderOpenIcon className="w-4 h-4" />
                {kind === 'folder' ? '选择文件夹' : '选择 .zip'}
              </button>
            </div>
          )}

          {/* 已准备好的内容 */}
          {prepared && (
            <div className="space-y-3 rounded-md border border-claude-border bg-claude-surfaceInset/40 p-3">
              <div>
                <label className="block text-xs font-medium text-claude-text mb-1">
                  技能 ID（写入用户技能目录下的同名文件夹）
                </label>
                <input
                  type="text"
                  value={skillId}
                  onChange={(e) => handleIdChange(e.target.value)}
                  data-testid="skill-install-id-input"
                  className="w-full px-3 py-2 text-sm bg-claude-surface border border-claude-border rounded-md focus:outline-none focus:border-claude-accent disabled:opacity-60 font-mono"
                />
                {idError ? (
                  <p className="mt-1 text-xs text-red-500">{idError}</p>
                ) : (
                  <p className="mt-1 text-[11px] text-claude-textSecondary">
                    来自 SKILL.md 的 name：{prepared.name || '（未声明）'}
                    {prepared.description ? ` · ${prepared.description}` : ''}
                  </p>
                )}
              </div>

              <p className="text-xs text-claude-textSecondary" data-testid="skill-install-summary">
                将安装 {prepared.files.length} 个文件
                {prepared.rootHint ? `（技能根：${prepared.rootHint}/）` : ''}
                {prepared.files.some((f) => f.path !== 'SKILL.md')
                  ? '，含附属文件'
                  : ''}
              </p>

              {prepared.skipped.length > 0 && (
                <details className="text-[11px] text-claude-textSecondary">
                  <summary className="cursor-pointer">
                    有 {prepared.skipped.length} 项未安装（点开看原因）
                  </summary>
                  <ul className="mt-1 space-y-0.5 max-h-32 overflow-y-auto list-disc pl-4">
                    {prepared.skipped.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {/* 冲突：不许静默覆盖 */}
          {conflict && (
            <div
              data-testid="skill-install-conflict"
              className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2"
            >
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {skillConflictText(skillId)}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleOverwrite()}
                  disabled={installing}
                  data-testid="skill-install-overwrite-btn"
                  className="px-3 py-1.5 text-xs font-medium rounded-md bg-red-500 text-white hover:bg-red-500/90 disabled:opacity-50"
                >
                  覆盖
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConflict(false);
                    setError('已取消覆盖，未做任何改动。');
                  }}
                  disabled={installing}
                  data-testid="skill-install-conflict-cancel-btn"
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-claude-border bg-claude-surface text-claude-text hover:bg-claude-surface/80 disabled:opacity-50"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="skill-install-error"
              className="px-3 py-2 text-xs rounded-md bg-red-500/10 border border-red-500/30 text-red-600"
            >
              {error}
            </div>
          )}

          {prepared && (
            <p className="text-[11px] text-claude-textSecondary">
              来源：{describeSource(kind, input)}
            </p>
          )}
        </div>

        {/* 底部 */}
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-claude-border">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            data-testid="skill-install-cancel-btn"
            className="px-4 py-1.5 text-xs font-medium rounded-md text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleInstall()}
            disabled={!canInstall || conflict}
            data-testid="skill-install-confirm-btn"
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-md bg-claude-accent text-white hover:opacity-90 disabled:opacity-50"
          >
            {installing ? (
              '安装中…'
            ) : (
              <>
                <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                安装
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default InstallSkillModal;
