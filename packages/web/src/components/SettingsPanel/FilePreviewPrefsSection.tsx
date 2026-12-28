/**
 * SettingsPanel/FilePreviewPrefsSection —— 文件预览（多标签页）偏好。
 *
 * v1.0.33 / fix-51，用户反馈：
 *   「在右侧栏的文件预览管理器里，一次性只能查看一个文件，期望添加 Tab 页功能，
 *     …如果用户可以通过配置关闭或开启等更多样性的设置就更好了。」
 *
 * 两个开关：
 *   1. 多文件标签页 开 / 关（默认开）—— 关掉即退回「一次只看一个文件」的旧行为；
 *   2. 标签页上限（3~30，默认 10）—— 超出后由 reducer 淘汰最久打开的那个。
 *
 * ## 持久化路径
 *
 * 写 `AppSettings.filePreview`（`services/settings.ts`）。
 * ⭐ v1.0.37 / plan 150：**落盘已交给统一机制**（`store/settingsPersistence.ts`）——
 *   dispatch `updateSettings` 之后由调度器防抖落盘，页面自己不再调 `saveSettings`。
 *   （旧实现只 dispatch `updateSettings` ⇒ 重启就丢；后来改成页面各自
 *   `saveSettings` ⇒ 双写 + 写 render 期快照 + 数字框每敲一键写一次盘。
 *   现在是唯一一份机制：谁改设置谁自动落盘。）
 *
 * ⚠️ 预览面板读的是**同一份** `settings.filePreview`（`usePreviewTabPrefs`），
 *   所以改完立即可见，不需要额外的同步 effect。
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch, useSelector } from 'react-redux';
import { DocumentDuplicateIcon } from '@heroicons/react/24/outline';
import type { RootState, AppDispatch } from '../../store';
import { updateSettings } from '../../store/settingsSlice';
import {
  PREVIEW_TABS_MAX,
  PREVIEW_TABS_MIN,
  clampPreviewMaxTabs,
  normalizeFilePreviewPrefs,
  type FilePreviewPrefs,
} from '../../services/filePreview/previewTabs';

const MAX_TABS_PRESETS = [5, 10, 20];

export const FilePreviewPrefsSection: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);

  // 旧持久化数据没有这个字段 ⇒ 归一成默认值（不会因为 undefined 渲染出空开关）。
  const cfg = normalizeFilePreviewPrefs(settings?.filePreview);

  const persist = (patch: Partial<FilePreviewPrefs>) => {
    const nextPrefs = normalizeFilePreviewPrefs({ ...cfg, ...patch });
    dispatch(updateSettings({ filePreview: nextPrefs }));
    // ⭐ v1.0.37 / plan 150：**落盘交给统一机制**（store/settingsPersistence.ts）。
    //   这里原来自己调 `saveSettings({...settings, filePreview})` ⇒
    //     ① 一次全量写 + 一次防抖写 = **双写**；
    //     ② 写的是 render 期的快照（不是 store 最新态）；
    //     ③ 数字框**每敲一个数字**就全量重写一次 store.bin。
    //   ⇒ 现在只需 dispatch（它同时触发自动落盘）。
  };

  const setMaxTabs = (value: number) => {
    persist({ maxTabs: clampPreviewMaxTabs(value) });
  };

  return (
    <section data-testid="file-preview-prefs-section">
      <div className="flex items-center gap-2 mb-3">
        <DocumentDuplicateIcon className="w-4 h-4 text-claude-textSecondary" />
        <h3 className="text-sm font-medium text-claude-text dark:text-claude-darkText">
          {t('settingsAppearance.filePreview', '文件预览')}
        </h3>
      </div>
      <p className="text-[11px] text-claude-textTertiary mb-3">
        {t('settingsAppearance.filePreviewHint', '控制右侧栏文件预览区的打开方式')}
      </p>

      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-4">
        {/* ── 开关：多文件标签页 ── */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h4 className="text-sm font-medium text-claude-text">
              {t('settingsAppearance.filePreviewTabs', '多文件标签页')}
            </h4>
            <p className="text-xs text-claude-textSecondary mt-1 leading-snug">
              {t(
                'settingsAppearance.filePreviewTabsDesc',
                '每打开一个文件就新建一个标签页，方便在多个文件之间切换。关闭后预览区一次只显示一个文件。',
              )}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={cfg.tabsEnabled}
            aria-label={t('settingsAppearance.filePreviewTabs', '多文件标签页')}
            data-testid="file-preview-tabs-toggle"
            onClick={() => persist({ tabsEnabled: !cfg.tabsEnabled })}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-claude-accent/40 ${
              cfg.tabsEnabled
                ? 'bg-claude-accent'
                : 'bg-claude-surfaceInset border border-claude-border'
            }`}
          >
            <span
              aria-hidden
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                cfg.tabsEnabled ? 'translate-x-[18px]' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* ── 标签页上限（仅开启时可用） ── */}
        <div className={`space-y-2 ${cfg.tabsEnabled ? '' : 'opacity-50'}`}>
          <div>
            <h4 className="text-sm font-medium text-claude-text">
              {t('settingsAppearance.filePreviewMaxTabs', '最多打开的标签页')}
            </h4>
            <p className="text-xs text-claude-textSecondary mt-1 leading-snug">
              {t(
                'settingsAppearance.filePreviewMaxTabsDesc',
                '超过上限时自动关闭最久打开的那个标签页（3–30）。',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {MAX_TABS_PRESETS.map((n) => {
              const active = cfg.maxTabs === n;
              return (
                <button
                  key={n}
                  type="button"
                  disabled={!cfg.tabsEnabled}
                  aria-pressed={active}
                  data-testid={`file-preview-max-tabs-${n}`}
                  onClick={() => setMaxTabs(n)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors disabled:cursor-not-allowed ${
                    active
                      ? 'bg-claude-accent text-white'
                      : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
                  }`}
                >
                  {n}
                </button>
              );
            })}
            <input
              type="number"
              min={PREVIEW_TABS_MIN}
              max={PREVIEW_TABS_MAX}
              value={cfg.maxTabs}
              disabled={!cfg.tabsEnabled}
              aria-label={t('settingsAppearance.filePreviewMaxTabs', '最多打开的标签页')}
              data-testid="file-preview-max-tabs-input"
              onChange={(e) => setMaxTabs(Number(e.target.value))}
              className="w-16 px-2 py-1 rounded bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent disabled:cursor-not-allowed"
            />
            <span className="text-[11px] text-claude-textTertiary">
              {PREVIEW_TABS_MIN}–{PREVIEW_TABS_MAX}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};

export default FilePreviewPrefsSection;
