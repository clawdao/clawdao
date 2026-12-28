// Obsidian 式源码编辑器：基于 CodeMirror 6（Obsidian 同款底层），
// 直接编辑 Markdown / HTML / JSON / JavaScript 文本，零「富文本 → 文本」往返损失。
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { search, openSearchPanel, highlightSelectionMatches } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { json } from '@codemirror/lang-json';
import { javascript } from '@codemirror/lang-javascript';
import { Compartment, EditorState, StateEffect } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import React, { useEffect, useRef } from 'react';

const externalChange = StateEffect.define<boolean>();

/** v1.0.x: CodeMirror 语言支持。`markdown` 用 @codemirror/lang-markdown,其他用各自
 *  官方 pack。`plain` 是无高亮的纯文本 fallback。HTML 内嵌 JS/CSS 也能高亮。 */
export type CodeMirrorLanguage = 'markdown' | 'html' | 'json' | 'javascript' | 'plain';

function languageExtension(lang: CodeMirrorLanguage) {
  switch (lang) {
    case 'markdown':   return markdown();
    case 'html':       return html();
    case 'json':       return json();
    case 'javascript': return javascript();
    case 'plain':      return [];
  }
}

const sourceTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '14px',
    backgroundColor: '#fafafa',
    color: '#262626',
  },
  '.cm-scroller': {
    fontFamily: 'Monaco, Menlo, "Ubuntu Mono", monospace',
    lineHeight: '1.5',
    overflow: 'auto',
  },
  '.cm-content': {
    padding: '16px 0',
    caretColor: '#262626',
  },
  '.cm-line': {
    padding: '0 16px',
  },
  '.cm-gutters': {
    backgroundColor: '#fafafa',
    borderRight: '1px solid #f0f0f0',
    color: '#bfbfbf',
  },
  '.cm-placeholder': {
    color: '#bfbfbf',
    fontStyle: 'normal',
  },
  '&.cm-focused': {
    outline: 'none',
  },
});

interface CodeMirrorSourceProps {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  placeholderText?: string;
  onScroll?: (info: { scrollTop: number; maxScrollTop: number }) => void;
  language?: CodeMirrorLanguage;
}

const CodeMirrorSource = React.forwardRef<EditorView | null, CodeMirrorSourceProps>(
  ({ value, onChange, readOnly = false, placeholderText, onScroll, language = 'markdown' }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const onChangeRef = useRef(onChange);
    const onScrollRef = useRef(onScroll);
    const readOnlyCompartment = useRef(new Compartment());
    const languageCompartment = useRef(new Compartment());

    onChangeRef.current = onChange;
    onScrollRef.current = onScroll;

    useEffect(() => {
      if (!containerRef.current) return;
      const readOnlyComp = readOnlyCompartment.current;
      const langComp = languageCompartment.current;
      const state = EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          // v1.0.x: 初始 language extension 走 Compartment,后续切语言时
          // 走 language effect 不重建 EditorView。
          langComp.of(languageExtension(language)),
          // v1.0.x: 内置 search 面板 (Ctrl+F 查找 / Ctrl+H 替换),
          // 通过 openSearchPanel effect 命令触发。
          // `top: true` 让搜索框固定在编辑器顶部,不被内容流遮挡。
          search({ top: true }),
          highlightSelectionMatches(),
          sourceTheme,
          EditorView.lineWrapping,
          readOnlyComp.of(EditorState.readOnly.of(readOnly)),
          placeholder(placeholderText || ''),
          keymap.of([indentWithTab]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((tr) =>
              tr.effects.some((effect) => effect.is(externalChange)),
            )) {
              return;
            }
            onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      });
      const view = new EditorView({ state, parent: containerRef.current });
      viewRef.current = view;
      view.scrollDOM.addEventListener('scroll', () => {
        onScrollRef.current?.({
          scrollTop: view.scrollDOM.scrollTop,
          maxScrollTop: Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight),
        });
      });
      if (typeof ref === 'function') ref(view);
      else if (ref) ref.current = view;
      return () => {
        view.destroy();
        viewRef.current = null;
        if (typeof ref === 'function') ref(null);
        else if (ref) ref.current = null;
      };
      // 仅挂载时创建一次 EditorView（受控值同步由下方 effect 负责）
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const current = view.state.doc.toString();
      if (current !== value) {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: value },
          effects: externalChange.of(true),
        });
      }
    }, [value]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: readOnlyCompartment.current.reconfigure(
          EditorState.readOnly.of(readOnly),
        ),
      });
    }, [readOnly]);

    // v1.0.x: 切换 language 通过 Compartment reconfigure,不重建 EditorView,
    // 保留光标位置 / undo history / 已展开的折叠等状态。
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: languageCompartment.current.reconfigure(
          languageExtension(language),
        ),
      });
    }, [language]);

    return <div ref={containerRef} className="codemirror-source" />;
  },
);

CodeMirrorSource.displayName = 'CodeMirrorSource';

export default CodeMirrorSource;
