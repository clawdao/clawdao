/**
 * AppearanceTab — Plan 28 Stage 7 + v1.0.27 redesign.
 *
 * Surfaces theme + accent color preferences:
 *   - Theme mode (浅色 / 深色 / 跟随系统) with a small preview tile
 *     for each option, so the user can see what they're picking.
 *   - Accent color (主题色): 6 presets + custom color picker. Writes
 *     straight to AppSettings.accentColor; the useAccentColor hook
 *     subscribes to the store and applies the CSS variable live
 *     (no 5s polling).
 *
 * The selected mode is mirrored into `settingsSlice.settings.theme`
 * so it persists across reloads via the same path as the rest of
 * the user's preferences.
 */
import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch, useSelector } from 'react-redux';
import { useTheme, type ThemeMode } from '../../hooks/useTheme';
import { setAccentColor, setTheme } from '../../store/settingsSlice';
import type { RootState, AppDispatch } from '../../store';
import {
  SunIcon,
  MoonIcon,
  ComputerDesktopIcon,
  PaintBrushIcon,
} from '@heroicons/react/24/outline';
import { defaultSettings } from '../../services/settings';
import { FilePreviewPrefsSection } from './FilePreviewPrefsSection';

interface ThemeOption {
  value: ThemeMode;
  labelKey: string;
  descriptionKey: string;
  icon: React.ComponentType<{ className?: string }>;
  preview: 'light' | 'dark' | 'system';
}

const THEME_OPTIONS: ThemeOption[] = [
  {
    value: 'system',
    labelKey: 'settingsAppearance.themeSystem',
    descriptionKey: 'settingsAppearance.themeSystemDesc',
    icon: ComputerDesktopIcon,
    preview: 'system',
  },
  {
    value: 'light',
    labelKey: 'settingsAppearance.themeLight',
    descriptionKey: 'settingsAppearance.themeLightDesc',
    icon: SunIcon,
    preview: 'light',
  },
  {
    value: 'dark',
    labelKey: 'settingsAppearance.themeDark',
    descriptionKey: 'settingsAppearance.themeDarkDesc',
    icon: MoonIcon,
    preview: 'dark',
  },
];

// 6 preset accent colors — chosen to play nicely with both light and
// dark surfaces. The default matches AppSettings.defaultSettings.
const ACCENT_PRESETS: { name: string; value: string }[] = [
  { name: 'Indigo', value: '#6366f1' },
  { name: 'Violet', value: '#a855f7' },
  { name: 'Rose', value: '#ec4899' },
  { name: 'Amber', value: '#f59e0b' },
  { name: 'Emerald', value: '#10b981' },
  { name: 'Slate', value: '#64748b' },
];

const ThemePreview: React.FC<{ mode: 'light' | 'dark' | 'system' }> = ({ mode }) => {
  // Split the preview into two halves when "system" so the user can see
  // both day + night; solid otherwise.
  const isSplit = mode === 'system';
  return (
    <div
      className="w-full h-12 rounded-md overflow-hidden border border-claude-border/60 flex"
      aria-hidden
    >
      <div
        className={`flex-1 flex flex-col gap-1 p-1.5 ${
          isSplit || mode === 'light' ? 'bg-white' : 'bg-claude-bg'
        }`}
      >
        <div className="h-1.5 w-3/4 rounded-sm bg-slate-200" />
        <div className="h-1.5 w-1/2 rounded-sm bg-slate-200" />
        <div className="h-1.5 w-2/3 rounded-sm bg-claude-accent/70" />
      </div>
      {isSplit && (
        <div className="flex-1 flex flex-col gap-1 p-1.5 bg-slate-900">
          <div className="h-1.5 w-3/4 rounded-sm bg-slate-700" />
          <div className="h-1.5 w-1/2 rounded-sm bg-slate-700" />
          <div className="h-1.5 w-2/3 rounded-sm bg-claude-accent/70" />
        </div>
      )}
    </div>
  );
};

export const AppearanceTab: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const { mode, setMode } = useTheme();
  // Read from settingsSlice so the radio reflects the persisted value
  // (matters when settings load asynchronously after mount).
  const persisted = useSelector(
    (state: RootState) => state.settings.settings?.theme,
  );
  const persistedAccent = useSelector(
    (state: RootState) => state.settings.settings?.accentColor,
  );
  const currentTheme: ThemeMode = (persisted as ThemeMode | undefined) ?? mode;
  const currentAccent: string =
    persistedAccent ?? defaultSettings.accentColor ?? '#6366f1';

  const handleSelectTheme = (next: ThemeMode) => {
    setMode(next);
    dispatch(setTheme(next));
  };

  const handleSelectAccent = useCallback(
    (color: string) => {
      // 1) Flip the store synchronously — useAccentColor subscribes to
      //    the store and applies the CSS variable in the same tick.
      // 2) ⭐ v1.0.37 / plan 150：**落盘交给统一机制**（store/settingsPersistence.ts）
      //    —— `setAccentColor` 改了设置切片 ⇒ 自动落盘（300ms 防抖）。
      //    这里原来自己调 `saveSettings({...fresh, accentColor})` ⇒ 一次全量写
      //    + 一次防抖写 = **双写**，而且写的是 render 期的快照。
      dispatch(setAccentColor(color));
    },
    [dispatch],
  );

  return (
    <div className="space-y-6 max-w-2xl">
      {/* ── 主题模式 ── */}
      <section>
        <div className="flex items-baseline justify-between mb-3">
          <h3 className="text-sm font-medium text-claude-text dark:text-claude-darkText">
            {t('settingsAppearance.theme', '主题')}
          </h3>
          <span className="text-[11px] text-claude-textTertiary">
            {t('settingsAppearance.themeHint', '深色模式需要重启部分页面以应用')}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = currentTheme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => handleSelectTheme(opt.value)}
                aria-pressed={active}
                className={`flex flex-col items-stretch gap-2 p-2 rounded-xl border transition-colors text-left ${
                  active
                    ? 'border-claude-accent bg-claude-accent/10'
                    : 'border-claude-border dark:border-claude-darkBorder hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                }`}
              >
                <ThemePreview mode={opt.preview} />
                <div className="flex items-center gap-1.5 px-1">
                  <Icon
                    className={`w-4 h-4 ${
                      active ? 'text-claude-accent' : 'text-claude-textSecondary'
                    }`}
                  />
                  <span
                    className={`text-xs font-medium ${
                      active ? 'text-claude-accent' : 'text-claude-text'
                    }`}
                  >
                    {t(opt.labelKey, opt.value === 'light' ? '浅色' : opt.value === 'dark' ? '深色' : '跟随系统')}
                  </span>
                </div>
                <p className="text-[11px] text-claude-textTertiary px-1 leading-snug">
                  {t(
                    opt.descriptionKey,
                    opt.value === 'light'
                      ? '始终使用浅色背景'
                      : opt.value === 'dark'
                        ? '始终使用深色背景'
                        : '跟随操作系统外观设置',
                  )}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* ── 主题色 ── */}
      <section>
        <div className="flex items-center gap-2 mb-3">
          <PaintBrushIcon className="w-4 h-4 text-claude-textSecondary" />
          <h3 className="text-sm font-medium text-claude-text dark:text-claude-darkText">
            {t('settingsAppearance.accent', '主题色')}
          </h3>
        </div>
        <p className="text-[11px] text-claude-textTertiary mb-3">
          {t(
            'settingsAppearance.accentHint',
            '应用于按钮、链接、激活态等强调元素',
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2.5">
          {ACCENT_PRESETS.map((preset) => {
            const active = currentAccent.toLowerCase() === preset.value.toLowerCase();
            return (
              <button
                key={preset.value}
                type="button"
                onClick={() => handleSelectAccent(preset.value)}
                title={preset.name}
                aria-pressed={active}
                aria-label={`主题色 ${preset.name}`}
                className={`relative w-8 h-8 rounded-full transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-claude-accent/40 ${
                  active ? 'ring-2 ring-offset-2 ring-claude-accent ring-offset-claude-bg' : ''
                }`}
                style={{ backgroundColor: preset.value }}
              >
                {active && (
                  <span className="absolute inset-0 flex items-center justify-center text-white text-[10px] font-bold">
                    ✓
                  </span>
                )}
              </button>
            );
          })}
          <label
            className="relative w-8 h-8 rounded-full border-2 border-dashed border-claude-border hover:border-claude-accent cursor-pointer flex items-center justify-center text-claude-textTertiary text-xs transition-colors"
            title={t('settingsAppearance.accentCustom', '自定义')}
          >
            +
            <input
              type="color"
              value={currentAccent}
              onChange={(e) => handleSelectAccent(e.target.value)}
              className="absolute inset-0 opacity-0 cursor-pointer"
              aria-label={t('settingsAppearance.accentCustom', '自定义主题色')}
            />
          </label>
          <div className="ml-1 flex items-center gap-1.5 text-[11px] text-claude-textTertiary font-mono">
            <span
              className="w-3 h-3 rounded-sm border border-claude-border"
              style={{ backgroundColor: currentAccent }}
            />
            {currentAccent}
          </div>
        </div>
      </section>

      {/* ── 文件预览（v1.0.33 / fix-51）── */}
      <FilePreviewPrefsSection />
    </div>
  );
};

export default AppearanceTab;
