/**
 * HtmlVisualEditor —— HTML 产物的**可视化编辑器**（检视面板）。
 *
 * ## 用户诉求（2026-10-30 截图）
 *
 * 「这个 html 页面，希望添加可视化编辑器：比如，文本编辑和缩放；
 *   图片、视频添加链接和缩放；背景颜色修改等」
 *
 * ⇒ 逐条对应：
 *   | 诉求            | 本面板的实现                                  |
 *   |-----------------|-----------------------------------------------|
 *   | 文本编辑        | 文本块清单 → 正文 textarea                    |
 *   | 文本缩放        | 字号（px）+ 缩放百分比滑杆                   |
 *   | 图片/视频加链接 | 链接输入框（已有 `<a>` 就改它，否则包一层）  |
 *   | 图片/视频缩放   | 宽/高（px）+ 缩放百分比滑杆                  |
 *   | 背景颜色修改    | 页面 → 背景色 / 文字色取色器                 |
 *
 * ## 它**不是**什么
 *
 * ❌ 不是「在预览画布上直接点元素」的所见即所得编辑器 ——
 *    预览页是 sidecar 的**跨源文档**，宿主 CSP 是 `script-src 'self'`
 *    ⇒ 前端**无法**往预览页注入脚本（`srcDoc` / `blob:` 都会被 CSP 拦）。
 *    ⇒ 只能走「解析源码 → 改模型 → 回写源码 → 预览刷新」这条路。
 *
 * ## 保存语义
 *
 * 编辑后 **600ms 防抖自动写盘**（与 RichEditor 的自动保存同一套语义），
 * 写完通知外层刷新预览。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';

import { invoke } from '../../services/tauri';
import {
  buildModel,
  parseHtml,
  serializeHtml,
  setElementAttribute,
  setElementLink,
  setElementSize,
  setElementStyle,
  setElementText,
  setPageStyle,
  type HtmlEditableItem,
  type HtmlParseResult,
} from './htmlModel';

export interface HtmlVisualEditorProps {
  rootPath: string;
  filePath: string;
  /** 内容写盘后通知外层（预览需要重新加载）。 */
  onContentChanged?: () => void;
  /** 关闭面板。 */
  onClose?: () => void;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const SECTION_LABELS: Record<string, string> = {
  text: '文本',
  image: '图片',
  video: '视频',
};

/** 缩放滑杆的档位。 */
const SCALE_MIN = 25;
const SCALE_MAX = 300;

function parsePx(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const m = /^(-?[\d.]+)px$/.exec(value.trim());
  if (!m) return undefined;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

export const HtmlVisualEditor: React.FC<HtmlVisualEditorProps> = ({
  rootPath,
  filePath,
  onContentChanged,
  onClose,
}) => {
  const [result, setResult] = useState<HtmlParseResult | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 缩放基准值：选中元素时的原始尺寸（滑杆按它换算，避免反复相乘）。 */
  const [scaleBase, setScaleBase] = useState<{ width?: number; height?: number; fontSize?: number }>(
    {},
  );
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 序列化结果缓存（写盘用）。 */
  const pendingRef = useRef<string | null>(null);
  /** 当前文档引用（页面级编辑要拿到 `body`）。 */
  const docRef = useRef<Document | null>(null);

  // ── 载入文件 ────────────────────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const html = await invoke<string>('read_text_file', { root: rootPath, path: filePath });
        if (!alive) return;
        if (typeof html !== 'string') {
          setError('无法读取文件内容（当前形态不支持原生文件读取）');
          setLoading(false);
          return;
        }
        const parsed = parseHtml(html);
        docRef.current = parsed.doc;
        setResult(parsed);
        setSelectedPath(null);
        setLoading(false);
      } catch (err) {
        if (!alive) return;
        setError(String(err));
        setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [rootPath, filePath]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const model = result?.model ?? null;
  const selectedItem = useMemo<HtmlEditableItem | null>(
    () => model?.items.find((i) => i.path === selectedPath) ?? null,
    [model, selectedPath],
  );

  // 选中变化 ⇒ 记录缩放基准（滑杆按它换算）。
  useEffect(() => {
    if (!selectedItem) {
      setScaleBase({});
      return;
    }
    setScaleBase({
      width: selectedItem.width,
      height: selectedItem.height,
      fontSize: parsePx(selectedItem.fontSize),
    });
  }, [selectedItem?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 写盘 ────────────────────────────────────────────────────────────
  const flush = useCallback(async () => {
    const content = pendingRef.current;
    pendingRef.current = null;
    if (content == null) return;
    setSaveState('saving');
    try {
      await invoke('write_text_file', { root: rootPath, path: filePath, content });
      setSaveState('saved');
      onContentChanged?.();
    } catch (err) {
      console.error('[HtmlVisualEditor] 写盘失败:', err);
      setSaveState('error');
      setError(String(err));
    }
  }, [rootPath, filePath, onContentChanged]);

  /**
   * 应用一次编辑 ⇒ 重建模型 ⇒ 序列化 ⇒ 防抖写盘。
   *
   * ⭐ 序列化**只在这里**发生 ⇒ 没动过的文件不会被 `DOMParser` 规范化。
   */
  const applyEdit = useCallback(
    (mutate: () => void) => {
      setResult((prev) => {
        if (!prev) return prev;
        mutate();
        docRef.current = prev.doc;
        const next: HtmlParseResult = {
          ...prev,
          model: buildModel(prev.doc),
        };
        pendingRef.current = serializeHtml(next);
        return next;
      });
      setSaveState('idle');
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void flush();
      }, 600);
    },
    [flush],
  );

  // ── 各字段的编辑动作 ────────────────────────────────────────────────
  // ⭐ 所有编辑都以**元素引用**为目标 —— 包一层 `<a>` 之后位置路径会失效，
  //   元素引用不会（见 `HtmlEditableItem.el` 的注释）。
  const editText = (el: Element, text: string) => applyEdit(() => setElementText(el, text));

  const editSrc = (el: Element, src: string) =>
    applyEdit(() => setElementAttribute(el, 'src', src));

  const editHref = (el: Element, href: string) => applyEdit(() => setElementLink(el, href));

  // ⭐ 空值 ⇒ **删掉属性**（回到自适应），不是「保持不变」。
  const editWidth = (el: Element, width: number | undefined) =>
    applyEdit(() => setElementSize(el, width === undefined ? null : width, undefined));

  const editHeight = (el: Element, height: number | undefined) =>
    applyEdit(() => setElementSize(el, undefined, height === undefined ? null : height));

  const editFontSize = (el: Element, size: string) =>
    applyEdit(() => setElementStyle(el, 'font-size', size));

  const editPageBackground = (color: string) =>
    applyEdit(() => setPageStyle(docRef.current?.body, 'background-color', color));

  const editPageColor = (color: string) =>
    applyEdit(() => setPageStyle(docRef.current?.body, 'color', color));

  const applyScale = (pct: number) => {
    if (!selectedItem) return;
    if (selectedItem.kind === 'text') {
      const base = scaleBase.fontSize;
      if (!base) return;
      editFontSize(selectedItem.el, `${Math.max(1, Math.round((base * pct) / 100))}px`);
      return;
    }
    if (selectedItem.kind === 'image' || selectedItem.kind === 'video') {
      const w = scaleBase.width ? Math.max(1, Math.round((scaleBase.width * pct) / 100)) : undefined;
      const h = scaleBase.height ? Math.max(1, Math.round((scaleBase.height * pct) / 100)) : undefined;
      if (w === undefined && h === undefined) return;
      applyEdit(() => setElementSize(selectedItem.el, w, h));
    }
  };

  // ── 渲染 ────────────────────────────────────────────────────────────
  const grouped = useMemo(() => {
    const out: Array<{ kind: string; items: HtmlEditableItem[] }> = [];
    if (!model) return out;
    for (const kind of ['text', 'image', 'video']) {
      const items = model.items.filter((i) => i.kind === kind);
      if (items.length > 0) out.push({ kind, items });
    }
    return out;
  }, [model]);

  return (
    <div
      className="h-full w-[340px] shrink-0 border-l border-claude-border bg-claude-surface flex flex-col"
      data-testid="html-visual-editor"
    >
      {/* 头部 */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-claude-border shrink-0">
        <span className="text-xs font-medium text-claude-text">可视化编辑</span>
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
          {model ? `${model.items.length} 个可编辑元素` : '—'}
        </span>
        <div className="flex-1" />
        <span
          className="text-[10px] text-claude-textSecondary"
          data-testid="html-visual-editor-save-state"
        >
          {saveState === 'saving'
            ? '保存中…'
            : saveState === 'saved'
              ? '已保存'
              : saveState === 'error'
                ? '保存失败'
                : ''}
        </span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭可视化编辑"
            data-testid="html-visual-editor-close"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center text-xs text-claude-textSecondary">
          加载中…
        </div>
      ) : error && !result ? (
        <div className="flex-1 p-3 text-xs text-red-500">{error}</div>
      ) : (
        <div className="flex-1 flex overflow-hidden">
          {/* 元素清单 */}
          <div className="w-40 shrink-0 overflow-y-auto border-r border-claude-border p-1">
            <button
              type="button"
              onClick={() => setSelectedPath(null)}
              className={`w-full text-left px-2 py-1.5 rounded text-xs transition-colors ${
                selectedPath === null
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset'
              }`}
              data-testid="html-visual-editor-page-item"
            >
              页面设置
            </button>
            {grouped.map((group) => (
              <div key={group.kind} className="mt-2">
                <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-claude-textTertiary">
                  {SECTION_LABELS[group.kind] ?? group.kind}（{group.items.length}）
                </div>
                {group.items.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => setSelectedPath(item.path)}
                    title={item.label}
                    className={`w-full text-left px-2 py-1 rounded text-xs truncate transition-colors ${
                      selectedPath === item.path
                        ? 'bg-claude-accent/10 text-claude-accent'
                        : 'text-claude-textSecondary hover:bg-claude-surfaceInset'
                    }`}
                    data-testid={`html-visual-editor-item-${item.path}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ))}
          </div>

          {/* 检视面板 */}
          <div className="flex-1 overflow-y-auto p-2 space-y-3">
            {selectedPath === null ? (
              <PageInspector
                background={model?.page.background ?? ''}
                color={model?.page.color ?? ''}
                onBackgroundChange={editPageBackground}
                onColorChange={editPageColor}
              />
            ) : selectedItem ? (
              selectedItem.kind === 'text' ? (
                <TextInspector
                  item={selectedItem}
                  scaleBase={scaleBase.fontSize}
                  onText={(v) => editText(selectedItem.el, v)}
                  onFontSize={(v) => editFontSize(selectedItem.el, v)}
                  onScale={applyScale}
                />
              ) : (
                <MediaInspector
                  item={selectedItem}
                  scaleBase={scaleBase}
                  onSrc={(v) => editSrc(selectedItem.el, v)}
                  onHref={(v) => editHref(selectedItem.el, v)}
                  onWidth={(v) => editWidth(selectedItem.el, v)}
                  onHeight={(v) => editHeight(selectedItem.el, v)}
                  onScale={applyScale}
                />
              )
            ) : (
              <div className="text-xs text-claude-textSecondary">该元素已不存在。</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// ── 子面板 ──────────────────────────────────────────────────────────────

const FieldLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="text-[10px] uppercase tracking-wider text-claude-textTertiary mb-1">
    {children}
  </div>
);

const PageInspector: React.FC<{
  background: string;
  color: string;
  onBackgroundChange: (v: string) => void;
  onColorChange: (v: string) => void;
}> = ({ background, color, onBackgroundChange, onColorChange }) => (
  <div className="space-y-3">
    <div>
      <FieldLabel>页面背景色</FieldLabel>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label="页面背景色"
          value={/^#[0-9a-f]{6}$/i.test(background) ? background : '#ffffff'}
          onChange={(e) => onBackgroundChange(e.target.value)}
          className="w-8 h-8 p-0 border border-claude-border rounded cursor-pointer bg-transparent"
        />
        <input
          type="text"
          aria-label="页面背景色值"
          value={background}
          placeholder="留空 = 不改"
          onChange={(e) => onBackgroundChange(e.target.value)}
          className="flex-1 min-w-0 px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs"
        />
      </div>
    </div>
    <div>
      <FieldLabel>页面文字色</FieldLabel>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label="页面文字色"
          value={/^#[0-9a-f]{6}$/i.test(color) ? color : '#111111'}
          onChange={(e) => onColorChange(e.target.value)}
          className="w-8 h-8 p-0 border border-claude-border rounded cursor-pointer bg-transparent"
        />
        <input
          type="text"
          aria-label="页面文字色值"
          value={color}
          placeholder="留空 = 不改"
          onChange={(e) => onColorChange(e.target.value)}
          className="flex-1 min-w-0 px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs"
        />
      </div>
    </div>
  </div>
);

const TextInspector: React.FC<{
  item: HtmlEditableItem;
  scaleBase?: number;
  onText: (v: string) => void;
  onFontSize: (v: string) => void;
  onScale: (pct: number) => void;
}> = ({ item, scaleBase, onText, onFontSize, onScale }) => {
  const fontPx = parsePx(item.fontSize);
  return (
    <div className="space-y-3">
      <div>
        <FieldLabel>文本内容（&lt;{item.tag}&gt;）</FieldLabel>
        <textarea
          aria-label="文本内容"
          value={item.text ?? ''}
          onChange={(e) => onText(e.target.value)}
          rows={5}
          className="w-full px-2 py-1.5 bg-claude-surfaceInset border border-claude-border rounded text-xs resize-y"
        />
      </div>
      <div>
        <FieldLabel>字号（px）</FieldLabel>
        <input
          type="number"
          aria-label="字号"
          value={fontPx ?? ''}
          placeholder={item.fontSize || '未设置'}
          min={1}
          onChange={(e) => onFontSize(e.target.value ? `${e.target.value}px` : '')}
          className="w-full px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs"
        />
      </div>
      <ScaleSlider
        disabled={!scaleBase}
        hint={scaleBase ? undefined : '先填一个 px 字号，才能按比例缩放'}
        onScale={onScale}
      />
    </div>
  );
};

const MediaInspector: React.FC<{
  item: HtmlEditableItem;
  scaleBase: { width?: number; height?: number };
  onSrc: (v: string) => void;
  onHref: (v: string) => void;
  onWidth: (v: number | undefined) => void;
  onHeight: (v: number | undefined) => void;
  onScale: (pct: number) => void;
}> = ({ item, scaleBase, onSrc, onHref, onWidth, onHeight, onScale }) => (
  <div className="space-y-3">
    <div>
      <FieldLabel>资源地址（src）</FieldLabel>
      <input
        type="text"
        aria-label="资源地址"
        value={item.src ?? ''}
        onChange={(e) => onSrc(e.target.value)}
        className="w-full px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs"
      />
    </div>
    <div>
      <FieldLabel>链接（href）</FieldLabel>
      <input
        type="text"
        aria-label="链接地址"
        value={item.href ?? ''}
        placeholder="留空 = 不加链接"
        onChange={(e) => onHref(e.target.value)}
        className="w-full px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs"
      />
    </div>
    <div className="grid grid-cols-2 gap-2">
      <div>
        <FieldLabel>宽度（px）</FieldLabel>
        <input
          type="number"
          aria-label="宽度"
          value={item.width ?? ''}
          placeholder="自动"
          min={1}
          onChange={(e) => onWidth(e.target.value ? Number(e.target.value) : undefined)}
          className="w-full px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs"
        />
      </div>
      <div>
        <FieldLabel>高度（px）</FieldLabel>
        <input
          type="number"
          aria-label="高度"
          value={item.height ?? ''}
          placeholder="自动"
          min={1}
          onChange={(e) => onHeight(e.target.value ? Number(e.target.value) : undefined)}
          className="w-full px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs"
        />
      </div>
    </div>
    <ScaleSlider
      disabled={!scaleBase.width && !scaleBase.height}
      hint={scaleBase.width || scaleBase.height ? undefined : '先填一个宽/高，才能按比例缩放'}
      onScale={onScale}
    />
  </div>
);

const ScaleSlider: React.FC<{
  disabled?: boolean;
  hint?: string;
  onScale: (pct: number) => void;
}> = ({ disabled, hint, onScale }) => (
  <div>
    <FieldLabel>缩放</FieldLabel>
    <input
      type="range"
      aria-label="缩放"
      min={SCALE_MIN}
      max={SCALE_MAX}
      step={5}
      defaultValue={100}
      disabled={disabled}
      onChange={(e) => onScale(Number(e.target.value))}
      className="w-full accent-claude-accent disabled:opacity-40"
    />
    {hint && <div className="text-[10px] text-claude-textTertiary mt-1">{hint}</div>}
  </div>
);

export default HtmlVisualEditor;
