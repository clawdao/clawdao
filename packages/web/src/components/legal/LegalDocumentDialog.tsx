/**
 * components/legal/LegalDocumentDialog.tsx —— 法律文本查看器（隐私政策 / 用户协议）。
 *
 * ⭐ 批注（2026-12-13 十五次）—— 用户决定**取消首启同意弹窗**：
 *   「很多客户端软件不需要弹出隐私协议，只要在关于页面链接隐私政策和用户协议，
 *    用户可查即可……默认下载使用就是同意用户协议」。
 *   ⇒ 原来那套「首启弹窗 + 同意/不同意」整个撤掉；全文改成**按需查看**：
 *   入口在「关于」里（两个文字链接），点开就是这份对话框。
 *
 * 文本真相源仍是 `docs/legal/*.md`（经 `features/legal/legalTexts` 的 `?raw` 打进
 * bundle）—— 这里只负责渲染，不存任何副本（单一机制）。
 *
 * @module components/legal/LegalDocumentDialog
 */
import React from 'react';

import {
  PRIVACY_POLICY,
  TERMS_OF_SERVICE,
  toBlocks,
  type LegalDocument,
} from '../../features/legal/legalTexts';
import { DIALOG_LAYERS } from '../common/dialog-layers';

export type LegalDocumentKind = 'privacy' | 'terms';

export interface LegalDocumentDialogProps {
  kind: LegalDocumentKind;
  onClose: () => void;
}

const TITLES: Record<LegalDocumentKind, string> = {
  privacy: '隐私政策',
  terms: '用户协议',
};

/**
 * 行内格式：`**粗体**` 与 `` `代码` ``。
 *
 * ⭐ 首启图（2026-12-13 十六次）截出来才发现：原来这些标记是**原样显示**的
 *   （「**版本**：v1」整段裸露）—— 法律文本里粗体/代码用得很多，看着像没渲染。
 *   这里只支持**这两种**行内语法（故意的：不支持链接/图片/HTML，避免注入面）。
 */
function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`\n]+`|<br\s*\/?>)/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const token = m[0];
    if (/^<br/i.test(token)) {
      out.push(<br key={`${keyPrefix}-br${i}`} />);
    } else if (token.startsWith('**')) {
      out.push(
        <strong key={`${keyPrefix}-b${i}`} className="font-semibold text-claude-text">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      out.push(
        <code key={`${keyPrefix}-c${i}`} className="rounded bg-claude-surfaceInset px-1 py-0.5 text-[11px]">
          {token.slice(1, -1)}
        </code>,
      );
    }
    i += 1;
    last = m.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** 把 md 正文渲染成弹窗里可读的块（标题 / 列表 / 引用 / 表格 / 段落）。 */
function MarkdownView({ doc }: { doc: LegalDocument }) {
  // 去掉 `---` 水平分隔线（纯排版符号，对话框里是噪音；且 toBlocks 会把它并进
  // 相邻段落，出现「……数据。 ---」这种尾巴）。
  const blocks = toBlocks(doc.markdown.replace(/^\s*---\s*$/gm, ''));
  return (
    <div className="space-y-2" data-testid={`legal-fulltext-${doc.kind}`}>
      {blocks.map((block, index) => {
        const key = `${doc.kind}-${index}`;
        // `---` 这类分隔线 toBlocks 会当成普通段落 ⇒ 跳过（对话框里不需要）。
        // 空块（md 里 `---` 成对出现、或空引用）⇒ 不渲染，避免一条灰色空条。
        if (block.lines.join('').replace(/\s+/g, '') === '') return null;
        // 正文第一个 H1 就是标题（对话框头部已显示）⇒ 跳过，避免同一行标题出现两次。
        if (block.kind === 'h1' && (block.lines[0] ?? '').trim() === doc.title) {
          return null;
        }
        if (block.kind === 'h1') {
          return <h2 key={key} className="pt-2 text-sm font-semibold text-claude-text">{block.lines[0]}</h2>;
        }
        if (block.kind === 'h2') {
          return <h3 key={key} className="pt-3 text-[13px] font-semibold text-claude-text">{block.lines[0]}</h3>;
        }
        if (block.kind === 'h3') {
          return <h4 key={key} className="pt-2 text-xs font-semibold text-claude-textSecondary">{block.lines[0]}</h4>;
        }
        if (block.kind === 'list') {
          return (
            <ul key={key} className="list-disc space-y-1 pl-5 text-xs leading-5 text-claude-textSecondary">
              {block.lines.map((line, i) => <li key={`${key}-${i}`}>{renderInline(line, `${key}-${i}`)}</li>)}
            </ul>
          );
        }
        if (block.kind === 'quote') {
          return (
            <blockquote
              key={key}
              className="border-l-2 border-claude-border bg-claude-surfaceInset px-3 py-1.5 text-xs leading-5 text-claude-textSecondary"
            >
              {block.lines.map((line, i) => <div key={`${key}-${i}`}>{renderInline(line, `${key}-${i}`)}</div>)}
            </blockquote>
          );
        }
        if (block.kind === 'table') {
          return (
            <div key={key} className="overflow-x-auto">
              <table className="w-full border-collapse text-[11px] text-claude-textSecondary">
                <tbody>
                  {block.lines.map((line, i) => {
                    const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|');
                    if (cells.every(cell => /^[\s:-]+$/.test(cell))) return null;
                    return (
                      <tr key={`${key}-${i}`} className="border-b border-claude-border/40">
                        {cells.map((cell, j) => (
                          <td key={`${key}-${i}-${j}`} className="px-2 py-1 align-top">
                            {renderInline(cell.trim(), `${key}-${i}-${j}`)}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={key} className="text-xs leading-5 text-claude-textSecondary">
            {block.lines.map((line, i) => (
              <span key={`${key}-${i}`}>
                {renderInline(line, `${key}-${i}`)}
                {i < block.lines.length - 1 ? ' ' : ''}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export const LegalDocumentDialog: React.FC<LegalDocumentDialogProps> = ({ kind, onClose }) => {
  const doc = kind === 'privacy' ? PRIVACY_POLICY : TERMS_OF_SERVICE;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={doc.title}
      data-testid={`legal-doc-dialog-${kind}`}
      className="fixed inset-0 flex items-center justify-center bg-black/45 p-4"
      style={{ zIndex: DIALOG_LAYERS.system }}
    >
      {/* 点遮罩关闭：这里只是「看文档」，不需要强制选择。 */}
      <div className="absolute inset-0" aria-hidden="true" onClick={onClose} />
      <div className="relative flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-modal">
        <header className="flex items-start justify-between gap-3 border-b border-claude-border px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-claude-text">{doc.title}</h2>
            <p className="mt-1 text-[11px] leading-5 text-claude-textSecondary">
              版本 v{doc.version}{doc.effectiveDate ? ` · 生效日期 ${doc.effectiveDate}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs text-claude-textSecondary hover:bg-claude-surfaceHover"
            data-testid={`legal-doc-close-${kind}`}
          >
            关闭
          </button>
        </header>
        <div
          className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
          data-testid={`legal-doc-body-${kind}`}
        >
          <MarkdownView doc={doc} />
        </div>
      </div>
    </div>
  );
};

export default LegalDocumentDialog;
