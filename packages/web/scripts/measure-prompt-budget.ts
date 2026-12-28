/**
 * scripts/measure-prompt-budget.ts — plan 074 W0 基线测量
 *
 * 目的：把「上下文预算被浪费在哪」量成**数字**，作为 W1~W4 改动的对照基准。
 * 没有基线，后面的「省了多少」都是感觉。
 *
 * 只读：⭕ **不写任何运行时状态**（不动 `~/.clawdao/`、不动会话文件）。
 * 产出：`docs/plans/v1/v1.0.33/074-baseline.md`（用 `--out` 指定其它路径亦可）。
 *
 * 用法（需要 bun —— 脚本直接 import FE 的 TS 模块）：
 * ```bash
 * cd apps/desktop
 * bun run scripts/measure-prompt-budget.ts
 * ```
 *
 * 采集项（与 plan 074 §3.2 一一对应）：
 *   1. 技能目录规模（scanned / 磁盘 / 默认启用）+ 生成的目录字符数
 *   2. 每轮真实 prompt tokens（provider 口径 = assistant usage.totalTokens）
 *   3. 静默停止次数（stopReason='length' 且 content 为空）
 *   4. 会话文件增速（大小 / 条目数 / 最后修改）
 *   5. sidecar 日志：systemPromptChars 分布 / 自动压缩触发次数 / 护栏截断次数
 *   6. 工具结果大小分布（P50/P95/max）—— 支撑 W1 的 L1 阈值决策
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { SCANNED_SKILLS } from '../src/services/skills/scannedSkills';
import { buildSkillCatalog } from '../src/services/skills/scannedCatalog';

const REPO = resolve(import.meta.dir, '..', '..', '..'); // scripts → desktop → apps → 仓库根
const CLAWDAO_HOME = process.env.CLAWDAO_HOME ?? join(homedir(), 'ClawDao');
const CONFIG_HOME = process.env.CLAWDAO_CONFIG_HOME ?? join(homedir(), '.clawdao');
const SESSION_DIR = join(CLAWDAO_HOME, 'sessions', 'ceo');
const LOG_DIR = join(CONFIG_HOME, 'logs');

/** 百分位（线性插值）。 */
function pct(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round(s[lo] + (s[hi] - s[lo]) * (idx - lo));
}
const fmt = (n: number) => n.toLocaleString('en-US');

// ── 1. 技能目录 ────────────────────────────────────────────────────────
function measureSkillCatalog() {
  const all = buildSkillCatalog(); // ⭐ 不传 skills ⇒ 用 SCANNED_SKILLS 全量
  const defaultEnabled = SCANNED_SKILLS.filter((s) => (s as { enabled?: boolean }).enabled !== false);
  const enabledCatalog = buildSkillCatalog(defaultEnabled as never);
  let diskCount = 0;
  const skillsRoot = join(REPO, 'apps', 'desktop', 'src', 'skills');
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'SKILL.md') diskCount++;
    }
  };
  walk(skillsRoot);
  return {
    scanned: SCANNED_SKILLS.length,
    defaultEnabled: defaultEnabled.length,
    diskSkillFiles: diskCount,
    catalogChars: all.length,
    enabledCatalogChars: enabledCatalog.length,
    catalogTokens: Math.ceil(all.length / 4),
  };
}

// ── 2/3/6. 会话文件 ─────────────────────────────────────────────────────
interface SessionStat {
  file: string;
  sizeMB: number;
  entries: number;
  mtime: string;
  contextTokens: number[];
  silentStops: number;
  lengthStops: number;
  toolResultChars: number[];
  /** 按 provider/modelId 统计的上下文占用。 */
  byModel: Record<string, number[]>;
}

function measureSessions(): SessionStat[] {
  if (!existsSync(SESSION_DIR)) return [];
  const out: SessionStat[] = [];
  for (const name of readdirSync(SESSION_DIR).filter((f) => f.endsWith('.jsonl'))) {
    const file = join(SESSION_DIR, name);
    const st = statSync(file);
    const raw = readFileSync(file, 'utf-8');
    const contextTokens: number[] = [];
    const toolResultChars: number[] = [];
    const byModel: Record<string, number[]> = {};
    let entries = 0;
    let silentStops = 0;
    let lengthStops = 0;
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      entries++;
      let o: any;
      try {
        o = JSON.parse(t);
      } catch {
        continue;
      }
      const m = o?.message;
      if (!m) continue;
      if (m.role === 'assistant') {
        if (typeof m.usage?.totalTokens === 'number' && m.usage.totalTokens > 0) {
          contextTokens.push(m.usage.totalTokens);
          const key = `${m.provider ?? '?'}/${m.model ?? '?'}`;
          (byModel[key] ??= []).push(m.usage.totalTokens);
        }
        if (m.stopReason === 'length') {
          lengthStops++;
          const empty = !Array.isArray(m.content) || m.content.length === 0;
          if (empty) silentStops++;
        }
      }
      if (m.role === 'toolResult') {
        const blocks = Array.isArray(m.content) ? m.content : [];
        for (const b of blocks) {
          if (b && typeof b.text === 'string') toolResultChars.push(b.text.length);
        }
      }
    }
    out.push({
      file: name,
      sizeMB: Math.round((st.size / 1024 / 1024) * 100) / 100,
      entries,
      mtime: new Date(st.mtimeMs).toISOString().slice(0, 16).replace('T', ' '),
      contextTokens,
      silentStops,
      lengthStops,
      toolResultChars,
      byModel,
    });
  }
  return out.sort((a, b) => b.sizeMB - a.sizeMB);
}

// ── 5. sidecar 日志 ─────────────────────────────────────────────────────
interface LogStat {
  systemPromptChars: number[];
  autoCompactTriggers: number;
  guardTruncations: number;
  lines: number;
}

function measureLogs(): LogStat {
  const stat: LogStat = {
    systemPromptChars: [],
    autoCompactTriggers: 0,
    guardTruncations: 0,
    lines: 0,
  };
  const logFile = join(LOG_DIR, 'agent-server.log');
  if (!existsSync(logFile)) return stat;
  const raw = readFileSync(logFile, 'utf-8');
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    stat.lines++;
    const m = /"systemPromptChars":(\d+)/.exec(line);
    if (m) stat.systemPromptChars.push(Number(m[1]));
    if (line.includes('auto-compact trigger')) stat.autoCompactTriggers++;
    if (line.includes('[context-guard]')) stat.guardTruncations++;
  }
  return stat;
}

// ── 汇总输出 ────────────────────────────────────────────────────────────
function main() {
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const outPath = outArg
    ? resolve(outArg.slice('--out='.length))
    : resolve(REPO, 'docs', 'plans', 'v1', 'v1.0.33', '074-baseline.md');

  const skills = measureSkillCatalog();
  const sessions = measureSessions();
  const logs = measureLogs();

  const allCtx = sessions.flatMap((s) => s.contextTokens);
  const allTool = sessions.flatMap((s) => s.toolResultChars);
  const totalSilent = sessions.reduce((n, s) => n + s.silentStops, 0);
  const totalLength = sessions.reduce((n, s) => n + s.lengthStops, 0);
  const totalMB = Math.round(sessions.reduce((n, s) => n + s.sizeMB, 0) * 100) / 100;
  const promptMedian = pct(logs.systemPromptChars, 0.5);
  const skillShare = promptMedian
    ? Math.round((skills.enabledCatalogChars / promptMedian) * 100)
    : 0;

  const lines: string[] = [];
  lines.push('# 074 基线测量（plan 074 W0 产出）');
  lines.push('');
  lines.push('> 由 `apps/desktop/scripts/measure-prompt-budget.ts` 生成（**只读**脚本）。');
  lines.push('> 复现：`cd apps/desktop && bun run scripts/measure-prompt-budget.ts`');
  lines.push(`> 生成时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`);
  lines.push('');
  lines.push('## 1. 技能目录（每轮固定开销）');
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 扫描到的技能数（\`scannedSkills.ts\`） | ${skills.scanned} |`);
  lines.push(`| 磁盘上的 \`SKILL.md\` 数 | ${skills.diskSkillFiles} |`);
  lines.push(`| 默认启用的技能数 | ${skills.defaultEnabled} |`);
  lines.push(`| **目录字符数（全量）** | **${fmt(skills.catalogChars)}** |`);
  lines.push(`| **目录字符数（默认启用）** | **${fmt(skills.enabledCatalogChars)}** |`);
  lines.push(`| 目录 token 估计（chars/4） | ${fmt(skills.catalogTokens)} |`);
  lines.push('');
  lines.push('## 2. 每轮真实 prompt tokens（provider 口径 = `usage.totalTokens`）');
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 采样轮数 | ${fmt(allCtx.length)} |`);
  lines.push(`| P50 | ${fmt(pct(allCtx, 0.5))} |`);
  lines.push(`| P95 | ${fmt(pct(allCtx, 0.95))} |`);
  lines.push(`| 最大 | ${fmt(Math.max(0, ...allCtx))} |`);
  lines.push('');
  lines.push('## 3. system prompt 实测（sidecar 日志 `systemPromptChars`）');
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 采样轮数 | ${fmt(logs.systemPromptChars.length)} |`);
  lines.push(`| P50 字符数 | ${fmt(promptMedian)} |`);
  lines.push(`| P95 字符数 | ${fmt(pct(logs.systemPromptChars, 0.95))} |`);
  lines.push(`| 最大字符数 | ${fmt(Math.max(0, ...logs.systemPromptChars))} |`);
  lines.push(`| ⭐ **技能目录占 system prompt 的比例** | **${skillShare}%** |`);
  lines.push('');
  lines.push("## 4. 静默停止（`stopReason='length'`）");
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('|---|---|');
  lines.push(`| length 停止总次数 | ${fmt(totalLength)} |`);
  lines.push(`| ⭐ 其中**空 body**（= 用户看到的「没有返回内容」） | **${fmt(totalSilent)}** |`);
  lines.push(`| 自动压缩触发次数（日志） | ${fmt(logs.autoCompactTriggers)} |`);
  lines.push(`| 护栏截断次数（日志） | ${fmt(logs.guardTruncations)} |`);
  lines.push('');
  lines.push('## 5. 会话文件（磁盘）');
  lines.push('');
  lines.push('| 文件 | MB | 条目 | 最后修改 |');
  lines.push('|---|---|---|---|');
  for (const s of sessions.slice(0, 12)) {
    lines.push(`| \`${s.file}\` | ${s.sizeMB} | ${fmt(s.entries)} | ${s.mtime} |`);
  }
  lines.push('');
  lines.push(`**合计 ${totalMB} MB**`);
  lines.push('');
  lines.push('## 6. 工具结果大小分布（决定 W1 的 L1 阈值）');
  lines.push('');
  lines.push('| 指标 | 字符数 |');
  lines.push('|---|---|');
  lines.push(`| 采样条数 | ${fmt(allTool.length)} |`);
  lines.push(`| P50 | ${fmt(pct(allTool, 0.5))} |`);
  lines.push(`| P95 | ${fmt(pct(allTool, 0.95))} |`);
  lines.push(`| P99 | ${fmt(pct(allTool, 0.99))} |`);
  lines.push(`| 最大 | ${fmt(Math.max(0, ...allTool))} |`);
  lines.push(`| ⭐ 超过 16KB（当前 L1 阈值）的条数占比 | ${allTool.length ? Math.round((allTool.filter((n) => n > 16384).length / allTool.length) * 100) : 0}% |`);
  lines.push(`| ⭐ 超过 32KB（W1 拟用的新阈值）的条数占比 | ${allTool.length ? Math.round((allTool.filter((n) => n > 32768).length / allTool.length) * 100) : 0}% |`);
  lines.push('');
  lines.push('## 7. 上下文占用按模型拆分（校验「窗口 = 128k」这个假设）');
  lines.push('');
  lines.push('| provider/model | 采样 | P50 | P95 | 最大 |');
  lines.push('|---|---|---|---|---|');
  const modelAgg: Record<string, number[]> = {};
  for (const s of sessions) {
    for (const [k, v] of Object.entries(s.byModel)) (modelAgg[k] ??= []).push(...v);
  }
  for (const [k, v] of Object.entries(modelAgg).sort((a, b) => b[1].length - a[1].length)) {
    lines.push(
      `| \`${k}\` | ${fmt(v.length)} | ${fmt(pct(v, 0.5))} | ${fmt(pct(v, 0.95))} | ${fmt(Math.max(...v))} |`,
    );
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 验收基线（plan 074 §9 的对照列）');
  lines.push('');
  lines.push('| 指标 | 基线 | 目标 |');
  lines.push('|---|---|---|');
  lines.push(`| system prompt 字符数（P50） | ${fmt(promptMedian)} | ≤ 25,000 |`);
  lines.push(`| 技能目录占比 | ${skillShare}% | ≤ 25% |`);
  lines.push(`| 每轮 prompt tokens（P95） | ${fmt(pct(allCtx, 0.95))} | -30% |`);
  lines.push(`| 会话文件合计 | ${totalMB} MB | 活跃文件 ≤ 32MB |`);
  lines.push(`| 空 body 的 length 停止 | ${fmt(totalSilent)} | 0 |`);
  lines.push(`| 技能调用分布 | 见 §2/§4 采样 | **不下降**（否决性） |`);
  lines.push(`| 前缀缓存命中 | 未采集 | **不下降**（否决性） |`);
  lines.push('');

  const text = lines.join('\n');
  writeFileSync(outPath, text, 'utf-8');
  console.log(text);
  console.log(`\n✅ 已写入 ${outPath}`);
}

main();
