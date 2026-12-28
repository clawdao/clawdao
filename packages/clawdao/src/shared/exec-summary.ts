/**
 * shared/exec-summary.ts — v1.0.33 / plan 077
 *
 * ⭐ **人话层 · 唯一真相源**。
 *
 * 把一次工具调用翻译成「人话」：**做了什么 · 对谁做的 · 结果如何**。
 *
 * ── 为什么放在这里（而不是各写一份）──────────────────────────────────
 *   桌面端（`packages/web`）和 CLI（`packages/clawdao`）都要显示同一批
 *   工具调用。两侧各写一份 ⇒ 必然漂移（web 说「查看文件」、CLI 说「bash」）。
 *   ⇒ 本模块住在**唯一发布出去的包**里（`@clawdao/clawdao`）：
 *     • CLI 直接 `import`（同包内）
 *     • web 通过 `@clawdao/clawdao/shared/exec-summary` 引（vite / vitest /
 *       tsconfig 三处都已有这条 alias）
 *   ⇒ **一份实现，两个消费者**，不可能漂移。
 *
 * ── 纪律 ────────────────────────────────────────────────────────────
 *   ① 纯函数、零 IO、零 DOM、零 Bun API（web 与 CLI 都要能跑）。
 *   ② **不猜**：认不出来的命令退化成「运行命令」+ 原命令首 60 字，
 *      绝不编造一个听起来合理但错误的动作。
 *   ③ 原文永远保留在别处（web 的「原始命令 / 原始输出」折叠里）——
 *      本模块只负责**摘要**，不负责**丢弃**。
 *
 * @module shared/exec-summary
 */

// ── 类型 ────────────────────────────────────────────────────────────

/** 工具归类 —— 决定圆点颜色 / 图标 / 摘要量词。 */
export type ExecStepKind =
  | 'bash'
  | 'read'
  | 'list'
  | 'search'
  | 'plan'
  | 'write'
  | 'edit'
  | 'dispatch'
  | 'other';

export type ExecStepStatus = 'running' | 'completed' | 'failed';

/**
 * ⭐ fix-32 W1 —— 计划项的归一化实现（与 sidecar 的 `update_plan` 扩展同源）。
 *
 * 本模块此前**零依赖**（纯 TS、无 DOM、无 Bun API）⇒ 这里引入的是同目录下的
 * 纯函数模块，同样零依赖 ⇒ 契约不变。
 */
import { coercePlanItems } from './plan-normalize';

/** 一次工具调用的输入（两侧都能凑出来的最小形状）。 */
export interface ToolCallDescriptor {
  /** 工具名：`bash` / `read` / `write` / `edit` / `update_plan` … */
  name: string;
  /** 已知归类则直接用（不重新猜）。缺省时按 `name` 推导。 */
  kind?: ExecStepKind;
  /** 参数：对象、JSON 字符串，或 undefined。 */
  args?: unknown;
  /** 输出文本（可选）。 */
  output?: string;
  /** 是否失败。 */
  isError?: boolean;
}

/** 一次工具调用的「人话」摘要。 */
export interface ToolDescription {
  /** 动作短语，例：「读取文件」「列出目录」「更新计划」。 */
  title: string;
  /** 动作对象，例：`schema.md`、`clawdao-image-factory`。 */
  target?: string;
  /** 副信息，例：`120 行 · 4.2 KB`。 */
  note?: string;
  kind: ExecStepKind;
  status: ExecStepStatus;
}

/** 一步在摘要行里的计数所需信息。 */
export interface StepSummaryInput {
  kind: ExecStepKind;
  status: ExecStepStatus;
  durationMs?: number;
}

// ── 归类 ────────────────────────────────────────────────────────────

/**
 * 工具名 → 归类。
 *
 * ⚠️ 顺序要紧：`list` 的判定含子串 `ls`，`search` 含 `find` ——
 *    所以更具体的 write / edit 先判，免得被后面吃掉。
 */
export function deriveExecStepKind(toolName: string): ExecStepKind {
  const n = (toolName || '').toLowerCase();
  // ⭐ v1.0.33 / fix-44 —— **派工单独成一类**。
  //
  // 为什么必须单独一类：CEO 场景里「这轮派给了谁」是**头等信息**
  // （用户原话：「甚至根本不知道已经派工了」）。
  // 以前它落进 `other` ⇒ 摘要条上只显示「1 次其他操作」⇒ 一个字都不提。
  // ⇒ 判据放最前面：它绝不能被后面的 write/read/bash 抢走。
  if (n === 'dispatch_to_employee' || n.startsWith('dispatch')) return 'dispatch';
  if (n.includes('write') || n.includes('create_file')) return 'write';
  if (n.includes('edit') || n.includes('patch') || n.includes('replace')) return 'edit';
  if (n.includes('bash') || n.includes('shell') || n === 'exec' || n.includes('command')) return 'bash';
  if (n.includes('read') || n.includes('view') || n.includes('get_file')) return 'read';
  if (n.includes('list') || n.includes('ls') || n === 'glob') return 'list';
  if (n.includes('search') || n.includes('grep') || n.includes('find')) return 'search';
  if (n.includes('plan') || n.includes('todo')) return 'plan';
  return 'other';
}

// ── 参数解析 ────────────────────────────────────────────────────────

const SALVAGE_KEYS = ['command', 'path', 'question', 'pattern', 'query', 'content', 'plan'];

/**
 * 解析工具参数。
 *
 * 正常形态是对象或完整 JSON 字符串；**被截断的 JSON**（旧数据 / 预览截断）
 * 解析失败时退化成正则抠出已知键（`command` / `path` / …），
 * 再不行就返回 undefined（调用方走「工具名 + 首参数」兜底）。
 */
export function parseToolArgs(args: unknown): Record<string, unknown> | undefined {
  if (args == null) return undefined;
  if (typeof args === 'object' && !Array.isArray(args)) {
    return args as Record<string, unknown>;
  }
  if (typeof args !== 'string') return undefined;
  const raw = args.trim();
  if (!raw) return undefined;
  if (raw.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* 截断的 JSON → 走正则兜底 */
    }
  }
  return salvageArgs(raw);
}

/** 从「被截断的 JSON 片段」里抠出已知键的值。 */
function salvageArgs(raw: string): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  let hit = false;
  for (const key of SALVAGE_KEYS) {
    const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(raw);
    if (m) {
      out[key] = m[1].replace(/\\"/g, '"');
      hit = true;
    }
  }
  return hit ? out : undefined;
}

// ── 小工具 ──────────────────────────────────────────────────────────

/** 取路径的最后一段（文件名 / 目录名）。 */
export function basename(p: string): string {
  const clean = (p || '').replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/** 人性化字节数。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 文本行数（空文本 = 0 行）。 */
export function countLines(text: string): string {
  if (!text) return '';
  return `${text.split('\n').length} 行`;
}

/** 取第一行非空文本（错误摘要用）。 */
export function firstMeaningfulLine(text: string, max = 120): string {
  for (const line of (text || '').split('\n')) {
    const t = line.trim();
    if (t) return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  }
  return '';
}

function truncate(s: string, n: number): string {
  const t = (s || '').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// ── bash 动作推断 ───────────────────────────────────────────────────

interface BashRule {
  title: string;
  re: RegExp;
}

/**
 * 规则表。顺序 = 优先级。
 * ⚠️ 只覆盖「明确可判定」的命令；认不出来就返回 undefined（**不猜**）。
 */
const BASH_RULES: BashRule[] = [
  { title: '运行测试', re: /^(npm|yarn|pnpm|bun)\s+(run\s+)?test\b/ },
  { title: '运行测试', re: /^(vitest|jest|mocha|pytest|go\s+test|cargo\s+test)\b/ },
  { title: '运行测试', re: /^(bun|npm|yarn|pnpm)\s+(run\s+)?(check|test:e2e|e2e|lint)\b/ },
  { title: '运行脚本', re: /^(npm|yarn|pnpm|bun)\s+run\s+(\S+)/ },
  { title: '构建项目', re: /^(npm|yarn|pnpm|bun)\s+(run\s+)?build\b/ },
  { title: '安装依赖', re: /^(npm|yarn|pnpm|bun)\s+(install|add|i|ci)\b/ },
  { title: '查看 Git 状态', re: /^git\s+status\b/ },
  { title: '查看提交记录', re: /^git\s+log\b/ },
  { title: '查看代码差异', re: /^git\s+diff\b/ },
  { title: '执行 Git 操作', re: /^git\s+(commit|add|push|checkout|switch|merge|rebase|reset|stash)\b/ },
  { title: '列出目录', re: /^(ls|dir|ll|la)\b/ },
  { title: '查找文件', re: /^find\b/ },
  { title: '查看文件', re: /^(cat|head|tail|less|more|bat)\b/ },
  { title: '搜索内容', re: /^(rg|grep|ag)\b/ },
  { title: '创建目录', re: /^mkdir\b/ },
  { title: '删除文件', re: /^(rm|rmdir|trash|del)\b/ },
  { title: '移动文件', re: /^mv\b/ },
  { title: '复制文件', re: /^cp\b/ },
  { title: '运行脚本', re: /^(node|bun|tsx|deno|npx|python3?|ruby|sh|zsh)\b/ },
  { title: '输出内容', re: /^echo\b/ },
  { title: '统计文件', re: /^(wc|du|df)\b/ },
  { title: '同步代码', re: /^git\s+(pull|push|fetch|clone)\b/ },
  { title: '查看提交内容', re: /^git\s+show\b/ },
  { title: '暂存改动', re: /^git\s+stash\b/ },
  { title: '比较文件', re: /^(diff|cmp)\b/ },
  { title: '处理文本', re: /^(sed|awk|cut|sort|uniq|tr|jq|yq)\b/ },
  { title: '下载文件', re: /^(curl|wget)\b/ },
  { title: '打包解压', re: /^(tar|unzip|zip|gzip|gunzip)\b/ },
  { title: '运行容器', re: /^docker\b/ },
  { title: '查看进程', re: /^(ps|top|htop)\b/ },
  { title: '结束进程', re: /^(kill|pkill)\b/ },
  { title: '查找程序', re: /^(which|whereis|type)\b/ },
  { title: '设置环境变量', re: /^(export|source)\b/ },
  { title: '修改权限', re: /^chmod\b/ },
  { title: '创建文件', re: /^touch\b/ },
];

/**
 * bash 命令 → 人话动作。
 *
 * 真实会话里的命令长这样：
 *   `cd /path && ls -la && echo "=== package.json ===" && cat package.json`
 * ⇒ 取**最后一段有意义的命令**作为动作（用户看到的输出对应它），
 *   `cd` 段单独摘出来当上下文（目录名）。
 */
export function inferBashAction(command: string): { title: string; target?: string } {
  const raw = (command || '').trim();
  if (!raw) return { title: '运行命令' };

  const segments = raw
    .split(/\s*(?:&&|\|\||;|\n)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  let cwd: string | undefined;
  const meaningful: string[] = [];
  for (const seg of segments) {
    const cd = /^cd\s+(.+)$/.exec(seg);
    if (cd) {
      cwd = cd[1].replace(/^["']|["']$/g, '');
      continue;
    }
    meaningful.push(seg);
  }

  // 从最后一段往前找第一个能识别的动作
  for (let i = meaningful.length - 1; i >= 0; i -= 1) {
    const seg = meaningful[i];
    const hit = matchBashRule(seg);
    if (!hit) continue;
    return { title: hit.title, target: bashTarget(hit.title, seg, cwd) };
  }

  // 一个都认不出来 → 「运行命令」+ **最后一段**命令（不是开头！）
  // ⭐ 开头通常是 `cd /very/long/path &&` ⇒ 恰恰是**最没信息量**的那截。
  //   显示尾巴才能让人看出「这一步到底跑了什么」。
  const last = meaningful[meaningful.length - 1];
  if (last) return { title: '运行命令', target: truncate(last, 60) };
  // 连 `cd` 都没有 ⇒ 只能显示目录
  return { title: '运行命令', target: cwd ? basename(cwd) : truncate(raw, 60) };
}

function matchBashRule(segment: string): { title: string } | undefined {
  const seg = segment.trim();
  for (const rule of BASH_RULES) {
    if (rule.re.test(seg)) return { title: rule.title };
  }
  return undefined;
}

/** 从命令里抠出「对象」（文件名 / 目录名 / 搜索词）。 */
function bashTarget(title: string, segment: string, cwd?: string): string | undefined {
  const args = segment.split(/\s+/).slice(1);
  const first = args.find((a) => a && !a.startsWith('-'));
  switch (title) {
    case '查看文件':
      return first ? basename(first) : undefined;
    case '搜索内容':
      return first ? first.replace(/^["']|["']$/g, '') : undefined;
    case '列出目录':
    case '查找文件':
      if (first) return basename(first.replace(/[\\/]+$/, ''));
      return cwd ? basename(cwd) : undefined;
    case '创建目录':
    case '删除文件':
    case '移动文件':
    case '复制文件':
      return first ? basename(first) : undefined;
    case '运行脚本':
      return first ? basename(first) : undefined;
    default:
      return undefined;
  }
}

// ── 各 kind 的摘要 ──────────────────────────────────────────────────

/**
 * `update_plan` —— 取当前进行中的那一条 + 计数。
 *
 * ⭐ fix-32 W1 —— 计划项走 `coercePlanItems`（与 sidecar 的
 * `update_plan` 扩展**同一个**归一化实现）⇒ 消息流里的计划块与
 * 「计划清单」弹窗对同一份原始 args 渲染出**同一个**计划。
 * 修复前：消息流渲染**原始 args**（多个 in_progress 照原样显示），
 * 弹窗渲染**侧写 echo 的快照**（旧的）⇒ 两个面显示不同计划。
 */
export function summarizePlan(args: Record<string, unknown> | undefined): {
  target?: string;
  note?: string;
  plan?: Array<{ step: string; status: string }>;
} {
  const { items } = coercePlanItems(args?.plan);
  if (items.length === 0) return {};
  const doing = items.find((i) => i.status === 'in_progress');
  const done = items.filter((i) => i.status === 'completed').length;
  const todo = items.filter((i) => i.status !== 'completed' && i.status !== 'in_progress').length;
  const note =
    `${items.length} 项 · 已完成 ${done}` +
    (doing ? ` · 进行中 ${doing.step}` : '') +
    (todo ? ` · 待办 ${todo}` : '');
  return { target: doing?.step ?? items[0].step, note, plan: items };
}

/** 工具名 → 人话标题（`other` 归类的兜底）。 */
export function humanizeToolName(name: string): string {
  const n = (name || '').trim();
  if (!n) return '工具调用';
  if (n === 'ask_user_question' || n === 'ask_user') return '向你提问';
  if (n === 'update_plan') return '更新计划';
  if (n === 'memory_add') return '记住这件事';
  if (n === 'load_skill') return '加载技能';
  return n.replace(/[_-]+/g, ' ');
}

/**
 * 一次工具调用 → 人话摘要。
 *
 * ⭐ 只在**能确定**时给具体说法；不能确定时退化成「工具名 + 首个参数」，
 *   绝不编造（「不猜」是这一层的核心纪律）。
 */
/**
 * ⭐ v1.0.33 / fix-44 —— 从**派工工具的结果**里取员工名。
 *
 * 为什么要从结果里取（而不是从参数里）：派工的参数只有 `employeeId`
 * （uuid）⇒ 直接显示就是「派工给 d7940f7b-…」。
 * 而 sidecar 的派工结果里带 `employeeName`（真人名）⇒ 显示「派工给 Lisa」。
 *
 * ⚠️ 解析失败**不猜**：拿不到名字就退回 id 的前 8 位 ⇒ 宁可给个不那么好读的
 * 标识，也不编一个名字出来。
 */
function extractDispatchEmployeeName(output: string): string | undefined {
  if (!output) return undefined;
  try {
    const parsed = JSON.parse(output) as { employeeName?: unknown };
    if (typeof parsed.employeeName === 'string' && parsed.employeeName.trim()) {
      return parsed.employeeName.trim();
    }
  } catch {
    // 不是纯 JSON ⇒ 退化到正则（结果可能被包了一层）
  }
  const m = /"employeeName"\s*:\s*"([^"]+)"/.exec(output);
  return m && m[1].trim() ? m[1].trim() : undefined;
}

export function describeToolCall(call: ToolCallDescriptor): ToolDescription {
  const args = parseToolArgs(call.args);
  const kind = call.kind ?? deriveExecStepKind(call.name);
  const status: ExecStepStatus = call.isError ? 'failed' : 'completed';
  const output = call.output ?? '';

  switch (kind) {
    case 'plan': {
      const p = summarizePlan(args);
      return { title: '更新计划', target: p.target, note: p.note, kind, status };
    }
    case 'read': {
      const path = typeof args?.path === 'string' ? args.path : '';
      const lines = countLines(output);
      return {
        title: '查看文件',
        target: path ? basename(path) : undefined,
        note: lines || undefined,
        kind,
        status,
      };
    }
    case 'list': {
      const path = typeof args?.path === 'string' ? args.path : '';
      const entries = countEntries(output);
      return {
        title: '浏览目录',
        target: path ? basename(path) : undefined,
        note: entries || undefined,
        kind,
        status,
      };
    }
    case 'search': {
      const pat =
        (typeof args?.pattern === 'string' && args.pattern) ||
        (typeof args?.query === 'string' && args.query) ||
        '';
      const hits = countMatches(output);
      return {
        title: pat ? `搜索 “${truncate(pat, 40)}”` : '搜索内容',
        note: hits || undefined,
        kind,
        status,
      };
    }
    case 'bash': {
      const cmd = typeof args?.command === 'string' ? args.command : '';
      const action = inferBashAction(cmd);
      return {
        title: action.title,
        target: action.target,
        note: status === 'failed' ? firstMeaningfulLine(output) || '执行失败' : countLines(output) || undefined,
        kind,
        status,
      };
    }
    case 'write': {
      const path = typeof args?.path === 'string' ? args.path : '';
      const content = typeof args?.content === 'string' ? args.content : '';
      const bytes = formatBytes(content.length);
      const lines = countLines(content);
      return {
        title: '写入文件',
        target: path ? basename(path) : undefined,
        note: [lines, bytes].filter(Boolean).join(' · ') || undefined,
        kind,
        status,
      };
    }
    case 'edit': {
      const path = typeof args?.path === 'string' ? args.path : '';
      const edits = Array.isArray(args?.edits) ? args.edits.length : 0;
      const fromOut = /replaced\s+(\d+)\s+block/i.exec(output);
      const n = fromOut ? fromOut[1] : edits ? String(edits) : '';
      return {
        title: '编辑文件',
        target: path ? basename(path) : undefined,
        note: n ? `改动 ${n} 处` : undefined,
        kind,
        status,
      };
    }
    case 'dispatch': {
      // ⭐ v1.0.33 / fix-44 —— 「派工给谁」是 CEO 场景的头等信息
      // （用户原话：「甚至根本不知道已经派工了」）。
      const empId = typeof args?.employeeId === 'string' ? args.employeeId : '';
      const name = extractDispatchEmployeeName(output);
      const task = typeof args?.task === 'string' ? args.task : '';
      return {
        title: name ? `派工给 ${name}` : '派工',
        target: name ? undefined : empId ? `${empId.slice(0, 8)}…` : undefined,
        note: task ? truncate(firstMeaningfulLine(task) || task, 40) : undefined,
        kind,
        status,
      };
    }
    default: {
      const q = typeof args?.question === 'string' ? args.question : '';
      const path = typeof args?.path === 'string' ? args.path : '';
      return {
        title: humanizeToolName(call.name),
        target: q ? truncate(q, 60) : path ? basename(path) : undefined,
        note: status === 'failed' ? firstMeaningfulLine(output) || '执行失败' : undefined,
        kind,
        status,
      };
    }
  }
}

/** 目录列表输出的条目数（按非空行计）。 */
function countEntries(output: string): string {
  if (!output) return '';
  const lines = output.split('\n').filter((l) => l.trim());
  if (lines.length === 0) return '';
  return `${lines.length} 个条目`;
}

/** 搜索结果的命中数（粗略：按非空行计）。 */
function countMatches(output: string): string {
  if (!output) return '';
  const lines = output.split('\n').filter((l) => l.trim());
  if (lines.length === 0) return '';
  return `${lines.length} 行结果`;
}

// ── 摘要行 ──────────────────────────────────────────────────────────

/**
 * 摘要行的量词表。
 *
 * ⭐ 量词按**动作对象**选，不按工具名：
 *   「查看 4 个文件」比「read 4 次」更像人话，
 *   「执行 1 条命令」也比「bash 1 次」更贴切。
 * ⭐ 措辞对齐 Codex 的「编辑 N 个文件 / 思考 N 次 / 查看 N 个文件」口径
 *   （用户 2026-10-25 明确：「既有一句话描述要干什么，又有具体执行细节」）。
 */
const CHIP_NOUN: Record<ExecStepKind, string> = {
  read: '个文件',
  write: '个文件',
  edit: '个文件',
  list: '个目录',
  search: '次',
  bash: '条命令',
  plan: '次计划',
  // ⭐ v1.0.33 / fix-44 —— 派工单独成条（摘要条上必须看得见「派工了」）
  dispatch: '次',
  other: '次其他操作',
};

const CHIP_VERB: Record<ExecStepKind, string> = {
  read: '查看',
  write: '写入',
  edit: '编辑',
  list: '浏览',
  search: '搜索',
  bash: '执行',
  plan: '更新',
  // ⭐ v1.0.33 / fix-44 —— 「派工 1 次」＝ 摘要条上最该被看见的那一条
  dispatch: '派工',
  other: '',
};

/** 摘要行里的一个条目（渲染层要按类别配图标）。 */
export interface StepChip {
  /** 类别（`thinking` 是思考块，不是工具调用）。 */
  key: ExecStepKind | 'thinking';
  /** 人话标签，例：「查看 2 个文件」。 */
  label: string;
  count: number;
}

/** 摘要行（折叠态的一行）。 */
export interface StepSummaryLine {
  count: number;
  badge: '全部成功' | '有失败' | '进行中';
  chips: StepChip[];
  totalMs: number;
  running: boolean;
  failed: number;
}

/**
 * 把一组步骤压成一行摘要。
 *
 * ⭐ 计数按**人话动作**归类（读取 / 写入 / 修改 / 命令 / 计划…），
 *   而不是按工具名 —— 用户关心的是「读了多少个文件」，不是「调了几次 read」。
 * ⭐ chip 顺序固定 —— 摘要行每次长得一样，用户扫一眼就知道这轮干了什么。
 */
export function buildStepSummaryLine(
  steps: StepSummaryInput[],
  opts?: { thinkingCount?: number },
): StepSummaryLine {
  const count = steps.length;
  const failed = steps.filter((s) => s.status === 'failed').length;
  const running = steps.some((s) => s.status === 'running');
  const totalMs = steps.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);

  const tally = new Map<ExecStepKind, number>();
  for (const s of steps) {
    tally.set(s.kind, (tally.get(s.kind) ?? 0) + 1);
  }
  const order: ExecStepKind[] = ['dispatch', 'read', 'write', 'edit', 'list', 'search', 'bash', 'plan', 'other'];
  const chips: StepChip[] = order
    .filter((k) => tally.has(k))
    .map((k) => {
      const n = tally.get(k) ?? 0;
      const verb = CHIP_VERB[k];
      const noun = CHIP_NOUN[k];
      return { key: k, label: verb ? `${verb} ${n} ${noun}` : `${n} ${noun}`, count: n };
    });

  // ⭐ 思考块也算「过程」—— Codex 的摘要行里就有「思考 N 次」。
  //   （思考块挂在**消息**上，不在步骤里 ⇒ 由调用方传进来。）
  const thinking = Math.max(0, opts?.thinkingCount ?? 0);
  if (thinking > 0) {
    chips.unshift({ key: 'thinking', label: `思考 ${thinking} 次`, count: thinking });
  }

  return {
    count,
    badge: running ? '进行中' : failed > 0 ? '有失败' : '全部成功',
    chips,
    totalMs,
    running,
    failed,
  };
}

/**
 * 一行文本版摘要（CLI 用）。
 * 例：`执行了 6 步 · 全部成功 · 读取 3 个文件 · 运行 1 条命令 · 12.4s`
 */
export function formatSummaryLine(line: StepSummaryLine): string {
  const parts = [`执行了 ${line.count} 步`];
  // 徽章只在「有失败 / 进行中」时出现 —— 全部成功时不加噪（Codex 就没加）。
  if (line.badge !== '全部成功') parts.push(line.badge);
  if (line.chips.length > 0) parts.push(line.chips.map((c) => c.label).join('，'));
  if (line.totalMs > 0) parts.push(formatDuration(line.totalMs));
  return parts.join(' · ');
}

/** 毫秒 → 人话时长。 */
export function formatDuration(ms: number): string {
  if (!(ms > 0)) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return `${m}m ${rs}s`;
}

/**
 * 一次工具调用的单行文本（CLI 用）。
 * 例：`查看文件 package.json` / `运行测试`
 */
export function formatToolLine(desc: ToolDescription): string {
  const parts = [desc.title];
  if (desc.target) parts.push(desc.target);
  return parts.join(' ');
}
