#!/usr/bin/env bun
/**
 * 063 的「产品链路」只读验证 —— 把**真实**会话里的**真实** tool_call
 * 喂给**真实**派生函数，看能不能出产物。
 *
 * ⭐ 为什么必须这么做：063 的自动覆盖（`artifactDerivation.test.ts` 13 例 +
 *   `SessionArtifactPill.test.tsx` 8 例）用的都是**合成**的 tool call
 *   ⇒ 它们证明「派生规则对」与「胶囊渲染对」，
 *   但**没有**证明「真实 agent 产出的 tool call 形状能被这套规则接住」。
 *   ⇒ 这里用**用户真实的 200+ 个会话**（10,000+ 次真实工具调用）来补这一段。
 *
 * ⭐ **只读**：只读会话文件，不写任何东西、不碰运行中的实例。
 */
import { readFileSync } from 'node:fs';
import { globSync } from 'node:fs';

import { deriveArtifactsFromToolCalls } from '../src/services/chat/artifactDerivation';

const SESSION_DIR = '/Users/devuser/ClawDao/sessions';

type WirePart = { type?: string; name?: string; id?: string; arguments?: Record<string, unknown> };
type WireMsg = { role?: string; content?: unknown };

/** 把 wire 格式的 toolCall 映射成前端 `ToolCallEntry`（status='done' = 已完成）。 */
function toEntry(part: WirePart, index: number) {
  return {
    id: part.id ?? `c${index}`,
    name: part.name ?? '',
    status: 'done' as const,
    args: part.arguments ?? {},
  };
}

let files: string[] = [];
for (const dir of [SESSION_DIR, `${SESSION_DIR}/ceo`]) {
  try {
    files = files.concat(globSync(`${dir}/*.jsonl`));
  } catch {
    /* 目录不存在就跳过 */
  }
}

let totalCalls = 0;
let totalArtifacts = 0;
const byName = new Map<string, { calls: number; artifacts: number }>();
const samples: string[] = [];

for (const f of files) {
  let lines: string[];
  try {
    lines = readFileSync(f, 'utf-8').split('\n');
  } catch {
    continue;
  }
  for (const ln of lines) {
    const s = ln.trim();
    if (!s) continue;
    let o: { message?: WireMsg };
    try {
      o = JSON.parse(s);
    } catch {
      continue;
    }
    const content = o.message?.content;
    if (!Array.isArray(content)) continue;
    const calls = content.filter(
      (p): p is WirePart => typeof p === 'object' && p !== null && p.type === 'toolCall',
    );
    if (calls.length === 0) continue;

    const entries = calls.map(toEntry);
    totalCalls += entries.length;
    const refs = deriveArtifactsFromToolCalls(entries);
    totalArtifacts += refs.length;

    for (const e of entries) {
      const stat = byName.get(e.name) ?? { calls: 0, artifacts: 0 };
      stat.calls += 1;
      byName.set(e.name, stat);
    }
    if (refs.length > 0 && samples.length < 8) {
      samples.push(
        `${f.split('/').pop()}: ${calls.map((c) => c.name).join(',')} → 产物 ${refs.length} 个：` +
          refs.map((r) => r.artifactId).slice(0, 3).join(' | '),
      );
    }
  }
}

console.log(`扫了 ${files.length} 个真实会话文件、${totalCalls} 次真实工具调用`);
console.log(`⇒ 派生函数从真实调用里产出 **${totalArtifacts} 个产物**\n`);
console.log('按工具名统计（calls = 出现次数）：');
for (const [name, st] of [...byName.entries()].sort((a, b) => b[1].calls - a[1].calls)) {
  console.log(`   ${name.padEnd(18)} ${String(st.calls).padStart(6)}`);
}
console.log('\n样本：');
for (const s of samples) console.log('  ' + s);
