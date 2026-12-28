/**
 * measure-production-prompt.ts —— **A8 的生产口径实测**（plan 071）。
 *
 * ## 为什么要有它
 *
 * ⚠️ 隔离实例量到的「2,450 字符」**不覆盖生产路径**：
 * 隔离实例里 **FE 完全没参与**（FE 传来的 prompt 只有 17 字符），
 * 而生产里 FE 会送来一整份 CEO 提示词（角色 + **花名册** + 技能恒定层 + MCP 目录 + model pin）。
 *
 * ⇒ 改造后（侧写把 FE 提示词**合并**进来）的真实规模必须**按生产口径**算：
 *
 * ```
 * 改造后 system sections 合计
 *   = 侧写角色段（角色 + 花名册 + 调度策略）
 *   + FE 提示词（角色 + 花名册 + 技能恒定层 + MCP 目录 + model pin + 任务质量要求）
 *   + project_context（项目的 AGENTS.md，SDK 注入）
 *   + skills 段（SDK 注入；改造后**只留核心技能** ⇒ 恒定层为空时是几字符）
 *   + cwd
 * ```
 *
 * ⭐ 本脚本用**生产库的真实数据**（5 名员工）+ **真实的技能目录**（185 条）测算。
 *
 * ## 用法
 *
 * ```bash
 * npx tsx packages/web/scripts/measure-production-prompt.ts
 * ```
 *
 * @see docs/plans/v1/v1.0.32/071-ceo-dispatch-activation.md
 */

import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SCANNED_SKILLS } from '../src/services/skills/scannedSkills';
// ⭐ v1.0.38 / plan 166 W1-8 —— 空间段**真调 sidecar 的实现**（不复制第二份、
//   不写死长度）：量具一旦复制实现就会与真值漂移（AGENTS.md 事故的同款病）。
import { buildSpaceSection } from '../../clawdao/src/server/prompt/space-section';

/** 本脚本所在目录（`packages/web/scripts`）⇒ 上溯两级到仓库根。 */
const REPO_ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');


const MAIN_DB = join(
  homedir(),
  'Library',
  'Application Support',
  'net.clawdao',
  'clawdao.db',
);

/** 真实生产库里的员工（只取提示词用得到的字段）。 */
interface ProdEmployee {
  id: string;
  name: string;
  title: string | null;
  role: string;
  roleTitle: string | null;
  roleGoal: string | null;
  roleBackstory: string | null;
  description: string | null;
  capabilities: string[];
  isFallback: boolean;
  agentId: string | null;
  modelProvider: string | null;
  modelName: string | null;
}

function readProdEmployees(): ProdEmployee[] {
  if (!existsSync(MAIN_DB)) return [];
  const db = new DatabaseSync(MAIN_DB, { readOnly: true });
  const rows = db
    .prepare(
      `SELECT id, name, title, role, role_title, role_goal, role_backstory, description,
              capabilities, is_fallback, agent_id, model_provider, model_name
         FROM employees ORDER BY created_at DESC`,
    )
    .all() as Array<Record<string, unknown>>;
  db.close();
  return rows.map((r) => ({
    id: String(r.id ?? ''),
    name: String(r.name ?? ''),
    title: (r.title as string) ?? null,
    role: String(r.role ?? 'member'),
    roleTitle: (r.role_title as string) ?? null,
    roleGoal: (r.role_goal as string) ?? null,
    roleBackstory: (r.role_backstory as string) ?? null,
    description: (r.description as string) ?? null,
    capabilities: (() => {
      try {
        const v = r.capabilities ? JSON.parse(String(r.capabilities)) : [];
        return Array.isArray(v) ? (v as string[]) : [];
      } catch {
        return [];
      }
    })(),
    isFallback: Number(r.is_fallback ?? 0) === 1,
    agentId: (r.agent_id as string) ?? null,
    modelProvider: (r.model_provider as string) ?? null,
    modelName: (r.model_name as string) ?? null,
  }));
}

/**
 * FE 的**技能恒定层**（`buildSkillCatalogShort` 的 `ids` 模式）。
 *
 * ⚠️ 这里**逐字复刻**而不是 import：`skillCatalogInjection.ts` 会拖进
 * `import.meta.env`（browser 专有）⇒ node/tsx 下跑不了。
 * 出处：`services/skills/scannedCatalog.ts:233-282`（`mode='ids'` 分支）。
 */
function feSkillConstantLayer(): string {
  const pool = SCANNED_SKILLS.filter((s) => s.enabled !== false);
  if (pool.length === 0) return '';
  const sorted = [...pool].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const grouped = new Map<string, typeof pool>();
  for (const skill of sorted) {
    const cat = skill.category || 'uncategorized';
    const list = grouped.get(cat) ?? [];
    list.push(skill);
    grouped.set(cat, list);
  }
  // 分类名表在 `scannedCatalog.ts:49`（模块内私有 ⇒ 这里按 id 排序即可，
  // 分类**顺序**只影响排版，不影响体积）。
  const knownRank = new Map<string, number>();
  const cats = [...grouped.keys()].sort((a, b) => {
    const ra = knownRank.get(a) ?? knownRank.size;
    const rb = knownRank.get(b) ?? knownRank.size;
    if (ra !== rb) return ra - rb;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const shortId = (id: string) => id.split('@').pop() ?? id;
  const lines: string[] = [
    '## 可用技能 (Skills)',
    '',
    '以下是系统技能的 id 清单（按分类）。',
    '需要某个技能的完整说明时：',
    '- 若它出现在本轮消息末尾的「技能详解」段，直接按那段做；',
    '- 否则调用 `load_skill` 工具传入技能 id 取完整说明。',
    '',
  ];
  for (const cat of cats) {
    lines.push(`### ${cat}`);
    lines.push(grouped.get(cat)!.map((s) => shortId(s.id)).join(', '));
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * FE 侧的花名册段（**照 `ceo-chat-service.ts:226-248` 的格式逐字重建**）。
 * ⚠️ 重建是为了让本脚本不依赖 redux / browser API；
 *    口径一旦那边改了，这里要跟着改（脚本里标注了出处行号）。
 */
function feRosterSection(employees: ProdEmployee[]): string {
  if (employees.length === 0) return '\n\n当前暂无其他团队成员。';
  return (
    `\n\n当前团队可调配的员工：\n${employees
      .filter((e) => e.role !== 'director')
      .filter((e) => e.agentId || (e.modelProvider && e.modelName))
      .map((e) => {
        const tags = e.capabilities.join(', ');
        const blurb = e.description?.trim() || e.roleBackstory?.trim() || (tags ? `擅长：${tags}` : '');
        const title = e.title || e.roleTitle || e.role || '员工';
        return [
          `- ${e.name} (ID: ${e.id})：${title}${blurb ? ` — ${blurb}` : ''}`,
          tags ? `  [标签: ${tags}]` : '',
          e.isFallback ? '  [兜底员工：无精确匹配时由它接单]' : '',
        ]
          .filter(Boolean)
          .join('');
      })
      .join('\n')}`
  );
}

/** 侧写侧的角色段（角色 + 花名册 + 调度策略）—— 与 `prompt/system-prompt.ts` 同结构。 */
function sidecarRoleSection(employees: ProdEmployee[]): string {
  const roster = employees
    .map((e) => {
      const who = e.roleTitle?.trim() || e.name || e.id;
      const goal = (e.roleGoal ?? '').trim();
      const brief = goal ? ` · ${goal.length > 42 ? goal.slice(0, 42) + '…' : goal}` : '';
      const caps = e.capabilities.length > 0 ? e.capabilities.slice(0, 6).join(', ') : '—';
      return `- ${e.id} | ${who}${brief} | 能力:${caps} | 常驻:未绑定应用 | 状态:created`;
    })
    .join('\n');
  return [
    `# 组织结构（**你的第一件事就是在这里选人**）\n组织共有 ${employees.length} 名员工。\n${roster}`,
    `# 角色\n你是 ClawDao 的 CEO（数字员工调度总指挥）。`,
    `## 调度策略（按顺序执行）\n0. 先派工，再自己动手。\n1. 用户点名优先。\n2. 先找匹配的员工。\n3. 派工时带上完整上下文。`,
  ].join('\n\n');
}

const employees = readProdEmployees();
console.log(`生产库员工：${employees.length} 名（${employees.map((e) => e.name || '(空)').join(', ')}）\n`);

// ① 侧写角色段
const roleSection = sidecarRoleSection(employees);

// ② FE 提示词（生产真实组法：角色 + model pin + 花名册 + 技能恒定层 + MCP 目录）
const modelPinSection = '\n\n## 🤖 当前运行模型（你**正在**用这个回答用户，请据此回答身份类问题）\n- Provider: minimax-cn\n- Model: MiniMax-M3.1-Flash\n';
const skillConstantLayer = feSkillConstantLayer();
const fePrompt = [
  `你是团队的CEO Alex，负责整体战略规划、任务分配和团队管理。\n你的职责包括：\n1. 理解用户意图并分解为可执行任务\n2. 分配合适的员工执行任务\n3. 监控任务进度并协调资源\n4. 向用户汇报工作进展`,
  modelPinSection,
  feRosterSection(employees),
  skillConstantLayer ? `\n\n${skillConstantLayer}` : '',
  // MCP 目录：未连接 MCP 时为空（生产按需接 ddn-hub 的 MCP 工具清单）
  '\n\n## 任务描述质量要求\n- 背景 / 任务 / 方法 / 质量标准 / 预期输出',
].join('');

// ③ SDK sections（真实生产 CEO 会话实测值）
//
// ⭐⭐⭐ v1.0.35 —— `SDK_PROJECT_CONTEXT` 改成**现读真实文件**，不再写死。
//
// 2026-11-17 真机事故的根因之一就是这个脚本自己失效了：
// 它把 `SDK_PROJECT_CONTEXT = 17_149` **写死**（某次历史实测值），
// 而仓库的 `AGENTS.md` 之后一路膨胀到 **232,993 字符**（366KB）⇒
// 脚本仍然报「✅ 生产口径合计 21,774 字符（判据 ≤30,000）」
// ⇒ **度量工具对真实膨胀完全失明** ⇒ 膨胀就这么一路溜过去了。
//
// ⚠️ 这是 AGENTS.md 铁律里反复出现的那类病：
//   「量具写死历史值 ⇒ 量具测不出漂移」。
// ⇒ 现在**直接读仓库根的 AGENTS.md** ⇒ 膨胀立刻可见。
//
// ⚠️ 口径与 SDK 一致：SDK 注入的是 `<project_instructions>` 包裹的**全文**
//   （含包裹开销，见 `context-file-gate.ts` 的取证）。
const REPO_ROOT = resolve(REPO_ROOT_DIR, '..');
const AGENTS_MD_PATH = join(REPO_ROOT, 'AGENTS.md');

/** 读真实 AGENTS.md 的字符数（含 SDK 的 `<project_instructions>` 包裹开销）。 */
function readRealProjectContextChars(): number {
  try {
    const raw = readFileSync(AGENTS_MD_PATH, 'utf-8');
    // SDK 的包装：`<project_instructions path="…">\n{content}\n</project_instructions>`
    // （实测包裹开销 = 192 字符，见 context-file-gate.ts）。
    return raw.length + 192;
  } catch {
    return 0;
  }
}

const SDK_PROJECT_CONTEXT = readRealProjectContextChars();
const SDK_SKILLS_AFTER = 4; // 恒定层只留核心技能（用户自建）；无 ⇒ 空块
const SDK_CWD = 73;

/**
 * ⭐ v1.0.38 / plan 166 W1-8 —— 空间段长度（**真调实现 + 真实空间根**）。
 *
 * 空间根从生产库的 `space_settings` 读（W0-8 的唯一真值）；表不存在 / 没配过
 * ⇒ 用 `~/ClawDao` 代表默认根（并如实标注），**不写死历史长度**。
 */
function readProdSpaceRoot(): { root: string; source: 'db' | 'default' } {
  try {
    if (!existsSync(MAIN_DB)) return { root: join(homedir(), 'ClawDao'), source: 'default' };
    const db = new DatabaseSync(MAIN_DB, { readOnly: true });
    const rows = db
      .prepare('SELECT root_path FROM space_settings WHERE id = 1')
      .all() as Array<{ root_path?: string }>;
    db.close();
    const p = rows[0]?.root_path;
    return p ? { root: String(p), source: 'db' } : { root: join(homedir(), 'ClawDao'), source: 'default' };
  } catch {
    return { root: join(homedir(), 'ClawDao'), source: 'default' };
  }
}

const prodSpace = readProdSpaceRoot();
const spaceSection = buildSpaceSection(prodSpace.root);
console.log(
  `空间根（${prodSpace.source === 'db' ? '生产库 space_settings' : '默认 ~/ClawDao'}）：${prodSpace.root}\n`,
);

// ④ 剥除：sidecar 会把 FE 的花名册段剥掉（避免两份名册）
const strippedFePrompt = fePrompt
  .split(/\n{2,}/)
  .filter((s) => !/^# 组织结构/.test(s) && !/当前团队可调配的员工/.test(s))
  .join('\n\n');

const rows: Array<[string, number]> = [
  ['侧写角色段（角色+花名册+调度策略）', roleSection.length],
  // ⭐ plan 166 W1-8 —— 空间段（真调实现；漏了它量具对新段失明）
  ['侧写空间段（plan 166 W1-8）', spaceSection.length],
  ['FE 提示词（剥花名册后：角色+技能恒定层+model pin+任务质量）', strippedFePrompt.length],
  ['  └ 其中：FE 技能恒定层（185 条 id）', skillConstantLayer.length],
  ['SDK project_context（项目 AGENTS.md）', SDK_PROJECT_CONTEXT],
  ['SDK skills 段（改造后：只留核心技能）', SDK_SKILLS_AFTER],
  ['SDK cwd', SDK_CWD],
];
console.log('【改造后 · 生产口径】');
for (const [k, v] of rows) console.log(`  ${k.padEnd(48, ' ')} ${v.toLocaleString().padStart(8)} 字符`);
const total = rows
  .filter(([k]) => !k.includes('其中'))
  .reduce((a, [, v]) => a + v, 0);
console.log(`  ${'合计'.padEnd(48, ' ')} ${total.toLocaleString().padStart(8)} 字符`);
console.log(
  `\n${total <= 30_000 ? '✅' : '⛔'} 生产口径合计 ${total.toLocaleString()} 字符 ` +
    `（判据 ≤30,000）${total <= 30_000 ? '' : ' ⇒ 需要继续收窄（FE 技能恒定层 / 角色段 / project_context）'}`,
);
