/**
 * `space_ai_proposal_apply` —— **接受提案之后**才落盘（plan 166 W2-6 / D12）。
 *
 * ## 为什么单独一个模块
 *
 * `space-ai-organize.ts` 的硬约束是「**只出提案，不落盘**」—— 校验、入库、列表都在那边，
 * 一旦把「写文件」也塞进去，那条约束就名存实亡（同一模块里既能出提案又能改文件）。
 * 这里只做一件事：**用户点了「接受」之后**，把**已经校验过、已经入库**的那一条提案应用掉。
 *
 * ## ⭐ 四条硬约束
 *
 * 1. **只应用 `actionable = 1` 的提案**（`add-tags` / `create-topic-page` / `trash-files`）。仅提示的 kind
 *    （断链修复 / 归并 / 重复 / 孤立主题）**一律拒绝** —— 点了没反应就是假能力，所以宁可报错。
 * 2. **成稿只读在应用时再查一遍**：入库时查过一次，但用户可能在这期间把文件标成成稿。
 * 3. **全有或全无**：先把所有新内容算出来、全部算得通才写；任何一步算不通 ⇒ 一个字节都不写。
 * 4. **只经 `resolvePath` 落盘**（越界一律抛错），写完**触发一次索引扫描**
 *    （否则图谱 / 反向链接 / 检索会继续用旧索引）。
 *
 * ## ⚠️ `trash-files` 的语义（v1.0.38，用户 2026-12-08 拍板）
 *
 * **不是永久删除**：走 `deleteEntry({ root, path })` ⇒ 移入 `.trash/` + 记 `trash_entries`，
 * 30 天内可还原；删的若是**目录**则拒绝（只收普通文件，避免一次误操作端掉一整棵树）。
 *
 * ## ⚠️ `add-tags` 的能力边界（如实，不假装）
 *
 * 只自动改写这两种形态，其余**明确拒绝**并给出原因（宁可让用户手动加，也不冒险改坏 YAML）：
 * · 没有 frontmatter ⇒ 在文件头**新加**一段 `---\ntags: [...]\n---`（正文逐字不动）；
 * · 有 frontmatter 且含**行内数组** `tags: [a, b]` ⇒ 合并进去；
 * · 有 frontmatter 但 `tags:` 是**块状列表** / 标量 / frontmatter 未闭合 ⇒ **拒绝**。
 *
 * @module server/commands/space-ai-apply
 */

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname } from 'path';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
// ⭐ 单一删除机制：带 root ⇒ 移入 `.trash/`（30 天可还原），与 space_trash 工具同一条路
import { deleteEntry } from './fs';
import { resolvePath } from './fs-path';
import { resolveSpaceRoot } from './space';
import { loadSpaceIndexRows } from './space-links';
import { deriveSpaceMaturity } from './space-rating';
import { readProposal, toProposalRow, type SpaceAiProposalRow } from './space-ai-organize';

export interface SpaceAiApplyResult {
  proposalId: string;
  status: 'applied';
  /** 真的被创建 / 改写的文件（相对空间根）。 */
  changed: string[];
  result: string;
  proposal: SpaceAiProposalRow;
}

/**
 * 把标签并进正文内容。
 *
 * @returns `{ ok: true, next }` 或 `{ ok: false, reason }`（拒绝时**不返回**任何内容 ⇒ 调用方不会误写）
 */
export function addTagsToContent(
  content: string,
  tags: readonly string[],
): { ok: true; next: string } | { ok: false; reason: string } {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalized = content.replace(/\r\n/g, '\n');

  if (!normalized.startsWith('---\n')) {
    // 没有 frontmatter ⇒ 新加一段（正文逐字不动）
    const block = ['---', `tags: [${tags.join(', ')}]`, '---', ''].join('\n');
    return { ok: true, next: (block + normalized).replace(/\n/g, eol) };
  }

  const lines = normalized.split('\n');
  // 找闭合的 `---`（第 0 行是开头）
  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() === '---') {
      close = i;
      break;
    }
  }
  if (close === -1) return { ok: false, reason: 'frontmatter 未闭合，暂不支持自动改写' };

  const tagLineIdx = lines.findIndex((l, i) => i > 0 && i < close && /^tags\s*:/.test(l));
  if (tagLineIdx === -1) {
    // frontmatter 里没有 tags ⇒ 在闭合前插一行
    lines.splice(close, 0, `tags: [${tags.join(', ')}]`);
    return { ok: true, next: lines.join('\n').replace(/\n/g, eol) };
  }

  const line = lines[tagLineIdx]!;
  const inline = /^tags\s*:\s*\[(.*)\]\s*$/.exec(line);
  if (!inline) {
    const isBlockList = lines
      .slice(tagLineIdx + 1, close)
      .some((l) => /^\s*-\s+/.test(l));
    return {
      ok: false,
      reason: isBlockList
        ? 'frontmatter 的 tags 是块状列表，暂不支持自动改写（请手动加）'
        : 'frontmatter 的 tags 不是行内数组，暂不支持自动改写（请手动加）',
    };
  }

  const existing = inline[1]!
    .split(',')
    .map((t) => t.trim().replace(/^['"]|['"]$/g, ''))
    .filter((t) => t.length > 0);
  const merged = [...existing];
  for (const t of tags) {
    if (!merged.includes(t)) merged.push(t);
  }
  lines[tagLineIdx] = `tags: [${merged.join(', ')}]`;
  return { ok: true, next: lines.join('\n').replace(/\n/g, eol) };
}

function markFailed(proposalId: string, reason: string): never {
  getMainDb()
    .prepare("UPDATE kb_ai_proposals SET status = 'failed', result = ?, decided_at = ? WHERE id = ?")
    .run(reason, nowRfc3339(), proposalId);
  throw new Error(`space_ai_proposal_apply: ${reason}`);
}

/**
 * `space_ai_proposal_apply` —— 应用一条**已入库、待处理、可一键应用**的提案。
 *
 * **不接 `root`**：永远只对 `resolveSpaceRoot()` 生效。
 */
export function spaceAiProposalApply(args: Record<string, unknown>): SpaceAiApplyResult {
  const proposalId = args.proposalId;
  if (typeof proposalId !== 'string' || !proposalId) {
    throw new Error('space_ai_proposal_apply: proposalId 必须是非空字符串');
  }
  const row = readProposal(proposalId);
  if (!row) throw new Error(`space_ai_proposal_apply: 找不到提案 ${proposalId}`);
  if (row.status !== 'pending') {
    throw new Error(`space_ai_proposal_apply: 提案 ${proposalId} 已是 ${row.status}`);
  }
  if (row.actionable !== 1) {
    // ⚠️ 仅提示的提案：拒绝并说明（点了没反应 = 假能力）
    throw new Error(
      `space_ai_proposal_apply: 提案 ${proposalId}（${row.kind}）仅提示，不能一键应用`,
    );
  }

  const root = resolveSpaceRoot();
  const proposal = toProposalRow(row);
  const changed: string[] = [];
  /** 先算后写：全部算通才落盘。 */
  const writes: Array<{ abs: string; rel: string; next: string }> = [];

  if (row.kind === 'add-tags') {
    const tags = Array.isArray(proposal.payload.tags)
      ? proposal.payload.tags.filter((t): t is string => typeof t === 'string')
      : [];
    if (tags.length === 0) markFailed(proposalId, '载荷里没有标签');

    // ⭐ 成稿只读在应用时**再查一遍**（用户可能刚标成成稿）
    const rows = loadSpaceIndexRows(root);
    const finals = new Set(
      rows
        .filter((r) => deriveSpaceMaturity(r.rating, r.frontmatterStatus) === 'final')
        .map((r) => r.filePath),
    );
    const known = new Set(rows.map((r) => r.filePath));

    for (const rel of proposal.files) {
      if (!known.has(rel)) markFailed(proposalId, `文件已不在索引里：${rel}`);
      if (finals.has(rel)) markFailed(proposalId, `成稿只读，拒绝改写：${rel}`);
      let abs: string;
      try {
        abs = resolvePath(root, rel);
      } catch {
        markFailed(proposalId, `路径越界：${rel}`);
      }
      let content: string;
      try {
        content = readFileSync(abs, 'utf-8');
      } catch {
        markFailed(proposalId, `读不到文件：${rel}`);
      }
      const merged = addTagsToContent(content, tags);
      if (!merged.ok) markFailed(proposalId, `${rel}：${merged.reason}`);
      writes.push({ abs, rel, next: merged.next });
    }
  } else if (row.kind === 'create-topic-page') {
    const path = typeof proposal.payload.path === 'string' ? proposal.payload.path : '';
    const title = typeof proposal.payload.title === 'string' ? proposal.payload.title : '';
    const body = typeof proposal.payload.body === 'string' ? proposal.payload.body : '';
    if (!path || !title) markFailed(proposalId, '载荷缺少 path / title');
    let abs: string;
    try {
      abs = resolvePath(root, path);
    } catch {
      markFailed(proposalId, `路径越界：${path}`);
    }
    // ⭐ 存在性检查**不能**把 `markFailed` 放在 try 里 —— 它抛出的错会被下面
    //    「不存在 ⇒ 正常」的 catch 吞掉，检查就成了死代码（变异验证抓到的真 bug）。
    let exists = true;
    try {
      readFileSync(abs, 'utf-8');
    } catch {
      exists = false; // 不存在 ⇒ 正常
    }
    if (exists) markFailed(proposalId, `文件已存在，拒绝覆盖：${path}`);
    const next = `# ${title}\n\n${body}\n`;
    writes.push({ abs, rel: path, next });
  } else if (row.kind === 'trash-files') {
    // ⭐ v1.0.38 —— 建议移入垃圾箱（**不是**永久删除：30 天内可还原）。
    //   ⭐ 单一机制：走既有的 `deleteEntry({ root, path })`（与 space_trash 工具同一条路），
    //   不在这里另写一份「移动到 .trash」的逻辑。
    //   ⭐ 先全部校验、再逐个移动：任何一条校验不过 ⇒ 一个字节都不动。
    const rows = loadSpaceIndexRows(root);
    const finals = new Set(
      rows
        .filter((r) => deriveSpaceMaturity(r.rating, r.frontmatterStatus) === 'final')
        .map((r) => r.filePath),
    );
    const known = new Set(rows.map((r) => r.filePath));
    const targets: string[] = [];
    for (const rel of proposal.files) {
      if (!known.has(rel)) markFailed(proposalId, `文件已不在索引里：${rel}`);
      // ⭐ 成稿只读在应用时**再查一遍**（用户可能刚把它标成成稿）
      if (finals.has(rel)) markFailed(proposalId, `成稿只读，拒绝移入垃圾箱：${rel}`);
      let abs: string;
      try {
        abs = resolvePath(root, rel);
      } catch {
        markFailed(proposalId, `路径越界：${rel}`);
      }
      try {
        if (!statSync(abs).isFile()) markFailed(proposalId, `不是普通文件，拒绝移动：${rel}`);
      } catch {
        markFailed(proposalId, `文件已不存在：${rel}`);
      }
      targets.push(rel);
    }
    const moved: string[] = [];
    try {
      for (const rel of targets) {
        deleteEntry({ root, path: rel });
        moved.push(rel);
      }
    } catch (err) {
      // 如实说明「已经移动了哪些」—— 垃圾箱可还原，但用户必须知道实际状态。
      markFailed(
        proposalId,
        `移入垃圾箱失败（已移动：${moved.join('、') || '无'}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    changed.push(...moved);
  } else {
    // 白名单之外的 kind 不该有 actionable=1；真出现了就是数据被改坏 ⇒ 拒绝
    markFailed(proposalId, `未知的可应用种类：${row.kind}`);
  }

  for (const w of writes) {
    mkdirSync(dirname(w.abs), { recursive: true });
    writeFileSync(w.abs, w.next, 'utf-8');
    changed.push(w.rel);
  }

  const result =
    row.kind === 'trash-files'
      ? `已移入垃圾箱（30 天内可还原）：${changed.join('、')}`
      : `已应用：${changed.join('、')}`;
  getMainDb()
    .prepare("UPDATE kb_ai_proposals SET status = 'applied', result = ?, decided_at = ? WHERE id = ?")
    .run(result, nowRfc3339(), proposalId);

  // 写完必须让索引跟上（否则图谱 / 反向链接 / 检索继续用旧索引）。
  // 动态 import：space-watcher 依赖 commands/*，与 memory-cron 同款理由。
  void import('../space-watcher')
    .then((m) => m.triggerSpaceIndexScan('ai-apply'))
    .catch(() => {
      /* 监听挂了也有 cron（每 10 分钟）兜底 */
    });

  return {
    proposalId,
    status: 'applied',
    changed,
    result,
    proposal: toProposalRow(readProposal(proposalId)!),
  };
}
