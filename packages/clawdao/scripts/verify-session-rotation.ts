/**
 * scripts/verify-session-rotation.ts — v1.0.33 / plan 074 W3
 *
 * 对**真实会话文件**验证轮转的正确性 —— 单元测试用的是合成数据，
 * 验证不了「真会话里有 28 个 compaction、15 个在活动链上」这种复杂度。
 *
 * 用法：
 *   bun scripts/verify-session-rotation.ts <会话文件路径> [阈值字节]
 *
 * 做三件事：
 *   1. 用 SDK 自己的 `buildContextEntries()` 取**轮转前**的上下文
 *   2. 在**副本**上执行轮转（绝不碰原文件）
 *   3. 再取一次上下文，对比：叶节点是否不变、compaction 摘要是否还在、
 *      上下文掉了多少、文件省了多少
 *
 * ⚠️ 只读原文件 + 只写副本 ⇒ 可以放心对着用户真实数据跑。
 */
import { copyFileSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { rotateSessionFile } from '../src/session-rotation';

const SRC = process.argv[2];
const MAX_BYTES = Number(process.argv[3] ?? 32 * 1024 * 1024);

if (!SRC) {
  console.error('用法: bun scripts/verify-session-rotation.ts <会话文件> [阈值字节]');
  process.exit(1);
}

const tmpDir = mkdtempSync(join(tmpdir(), 'clawdao-rot-verify-'));
const tmpFile = join(tmpDir, 'session.jsonl');
copyFileSync(SRC, tmpFile);
const before = statSync(tmpFile).size;

function contextOf(file: string) {
  const mgr = SessionManager.open(file);
  const ctx = mgr.buildContextEntries();
  const msgs = mgr.buildSessionContext().messages ?? [];
  return {
    entries: mgr.getEntries().length,
    ctxEntries: ctx.length,
    compactions: ctx.filter((e: { type: string }) => e.type === 'compaction').length,
    msgCount: msgs.length,
    msgChars: JSON.stringify(msgs).length,
    leaf: mgr.getLeafId(),
  };
}

console.log('=== 轮转前 ===');
const beforeCtx = contextOf(tmpFile);
console.log(`  文件: ${(before / 1e6).toFixed(2)} MB  条目: ${beforeCtx.entries}`);
console.log(`  上下文: ${beforeCtx.msgCount} 条消息 / ${beforeCtx.msgChars} 字符 / ${beforeCtx.compactions} 个摘要`);

const res = rotateSessionFile(tmpFile, { maxBytes: MAX_BYTES, now: Date.now() });
const after = statSync(tmpFile).size;

console.log('\n=== 轮转 ===');
console.log(`  ok=${res.ok} action=${res.action} reason=${res.reason}`);
console.log(`  切掉 ${res.cutCount} 条，保留 ${res.keepCount} 条`);
console.log(`  文件: ${(before / 1e6).toFixed(2)} MB → ${(after / 1e6).toFixed(2)} MB（省 ${(100 - (after / before) * 100).toFixed(1)}%）`);
console.log(`  归档: ${res.archivePath ?? '(无)'}`);

console.log('\n=== 轮转后 ===');
const afterCtx = contextOf(tmpFile);
console.log(`  条目: ${afterCtx.entries}`);
console.log(`  上下文: ${afterCtx.msgCount} 条消息 / ${afterCtx.msgChars} 字符 / ${afterCtx.compactions} 个摘要`);
console.log(`  叶节点不变: ${beforeCtx.leaf === afterCtx.leaf}`);

console.log('\n=== 判定 ===');
// 低于阈值 ⇒ 不该轮转 ⇒ 「没变」是**正确**结果，不算失败
const belowThreshold = before <= MAX_BYTES;
const checks: Array<[string, boolean]> = [
  [belowThreshold ? '低于阈值 ⇒ 未轮转（正确）' : '文件变小', belowThreshold ? after === before : after < before],
  ['叶节点不变', beforeCtx.leaf === afterCtx.leaf],
  ['⭐ compaction 摘要仍在上下文里', afterCtx.compactions >= beforeCtx.compactions && beforeCtx.compactions > 0 ? afterCtx.compactions > 0 : afterCtx.compactions === beforeCtx.compactions],
  ['上下文没有断崖式丢失（掉 <50%）', afterCtx.msgChars >= beforeCtx.msgChars * 0.5],
];
for (const [name, ok] of checks) console.log(`  ${ok ? '✅' : '❌'} ${name}`);

rmSync(tmpDir, { recursive: true, force: true });
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
