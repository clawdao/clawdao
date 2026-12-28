/**
 * features/legal/legalTexts.ts —— 法律文本（**唯一来源 = `docs/legal/*.md`**）
 *
 * ⭐⭐ v1.0.39 / P0-3 —— 为什么用 `?raw` 直接吃仓库里的 md，而不是在 TS 里再抄一份：
 *
 *   法律文本最怕**两份副本漂移**（改了一份、漏了另一份，而两边都"看起来对"）。
 *   用户与律师审阅的是 `docs/legal/*.md`；首启弹窗里「查看全文」显示的必须
 *   **逐字同一份**。⇒ 构建期把它打进 bundle（Vite `?raw`），而不是运行时读盘
 *   （渲染进程没有 fs 权限，也不该有）。
 *
 * ⚠️ 代价：改 md 需要重新构建前端才会生效（dev 下 HMR 会重建）。
 *   这比"两份文本慢慢漂移"便宜得多。
 *
 * ⚠️ 政策版本号也**只有一个真相源**：md frontmatter 的 `policyVersion`。
 *   sidecar 侧的 `TELEMETRY_CONSENT_VERSION` 必须与之相等 —— 有测试盯着
 *   （`features/legal/__tests__/firstRunConsent.test.tsx`）。
 *
 * @module features/legal/legalTexts
 */

import privacyPolicyMarkdown from '../../../../../docs/legal/privacy-policy.md?raw';
import termsOfServiceMarkdown from '../../../../../docs/legal/terms-of-service.md?raw';

export type LegalDocumentKind = 'privacy' | 'terms';

export interface LegalDocument {
  kind: LegalDocumentKind;
  title: string;
  /** frontmatter 里的 `policyVersion`（解析失败时为 0 ⇒ 会让测试红）。 */
  version: number;
  /** frontmatter 里的 `effectiveDate`。 */
  effectiveDate: string;
  /** 去掉 frontmatter 后的正文 markdown（供「查看全文」显示）。 */
  markdown: string;
}

/** 解析 `---\nkey: value\n---` 形式的前置元数据（只取本模块需要的两个键）。 */
function splitFrontMatter(raw: string): { meta: Record<string, string>; body: string } {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { meta: {}, body: text };
  const end = text.indexOf('\n---', 4);
  if (end < 0) return { meta: {}, body: text };
  const head = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n+/, '');
  const meta: Record<string, string> = {};
  for (const line of head.split('\n')) {
    const match = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!match) continue;
    meta[match[1]] = match[2].trim().replace(/^["'](.*)["']$/, '$1');
  }
  return { meta, body };
}

function build(kind: LegalDocumentKind, title: string, raw: string): LegalDocument {
  const { meta, body } = splitFrontMatter(raw);
  const parsed = Number(meta.policyVersion);
  return {
    kind,
    title: meta.title || title,
    version: Number.isFinite(parsed) ? parsed : 0,
    effectiveDate: meta.effectiveDate || '',
    markdown: body,
  };
}

export const PRIVACY_POLICY: LegalDocument = build('privacy', '亿检智能体隐私政策', privacyPolicyMarkdown);
export const TERMS_OF_SERVICE: LegalDocument = build('terms', '亿检智能体用户协议', termsOfServiceMarkdown);

export const LEGAL_DOCUMENTS: LegalDocument[] = [PRIVACY_POLICY, TERMS_OF_SERVICE];

/** 客户端**会**实施的政策版本（取两份文本里较高者，异常时退回隐私政策的版本）。 */
export function currentPolicyVersion(): number {
  return Math.max(PRIVACY_POLICY.version, TERMS_OF_SERVICE.version);
}

/**
 * 把 markdown 拆成「块」用于朴素渲染（不引第三方 markdown 库）。
 *
 * ⚠️ 只支持法律文本里实际用到的语法：`#`/`##`/`###` 标题、`-` 列表、`>` 引用、
 *   `|` 表格（按行原样显示）、其余段落。刻意**不支持**行内 HTML ⇒
 *   不存在注入面（文本是我们自己的静态资源，但仍不给渲染路径留口子）。
 */
export interface LegalBlock {
  kind: 'h1' | 'h2' | 'h3' | 'list' | 'quote' | 'table' | 'text';
  lines: string[];
}

export function toBlocks(markdown: string): LegalBlock[] {
  const blocks: LegalBlock[] = [];
  for (const rawLine of String(markdown || '').split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    let kind: LegalBlock['kind'] = 'text';
    if (/^#\s+/.test(line)) kind = 'h1';
    else if (/^##\s+/.test(line)) kind = 'h2';
    else if (/^###\s+/.test(line)) kind = 'h3';
    else if (/^[-*]\s+/.test(line)) kind = 'list';
    else if (/^>\s?/.test(line)) kind = 'quote';
    else if (/^\|/.test(line)) kind = 'table';

    const prev = blocks[blocks.length - 1];
    if (prev && prev.kind === kind && (kind === 'list' || kind === 'table' || kind === 'text')) {
      prev.lines.push(line.replace(/^[-*]\s+/, '').replace(/^>\s?/, ''));
      continue;
    }
    blocks.push({
      kind,
      lines: [line.replace(/^#{1,3}\s+/, '').replace(/^[-*]\s+/, '').replace(/^>\s?/, '')],
    });
  }
  return blocks;
}
