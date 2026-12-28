/**
 * employee-roster —— 侧写侧的「员工花名册」。
 *
 * ⭐ v1.0.32 / plan 071 —— CEO 之所以**从不派工**，根因之一是它
 * **根本不知道组织里有哪些人**（系统提示词在 sidecar 被丢弃）。
 * 而花名册的**唯一事实来源**必须是数据库（`employees` 表），
 * 不能是前端的 Redux（前端那份在 sidecar 侧拿不到，且会漂移）。
 *
 * ## 为什么放在 extensions/ 而不是 commands/
 *
 * `commands/` 里的是**命令**（对外 RPC 契约）；本模块是**派工工具的内部依赖**
 * （读库 + 渲染），不对外暴露命令 ⇒ 不进 registry。
 *
 * ## 三条硬约束（来自 052 §0.2.2 的字段哲学）
 *
 * 1. **语义在 prompt**：匹配依据是 `system_prompt` 原文，
 *    `capabilities` 只作**次要信号**（用户 2026-10-11 明确否决了受控词表方案）。
 * 2. **权限要结构化**：`is_fallback` / `tool_access` / `can_delegate` /
 *    `max_concurrent_tasks` 是**机器必须判定**的字段 ⇒ 走 DB 列。
 * 3. **应用是引用**：`app_links` 只存 `projectId` + `path`，
 *    连接信息由应用自己管（plan 052 D-4）。
 *
 * @module server/extensions/employee-roster
 */

import { getMainDb } from '../db';

/** 员工的「已安装应用关联」（只存引用）。 */
export interface RosterAppLink {
  projectId: string;
  name?: string;
  path?: string;
}

/** 花名册里的一名员工（**只含派工要用的字段**）。 */
export interface RosterEmployee {
  id: string;
  name: string;
  title: string | null;
  role: string;
  status: string;
  orgId: string;
  roleTitle: string | null;
  roleGoal: string | null;
  roleBackstory: string | null;
  systemPrompt: string | null;
  personality: string | null;
  capabilities: string[];
  skills: string[];
  tools: string[];
  modelProvider: string | null;
  modelName: string | null;
  canDelegate: boolean | null;
  canEscalate: boolean | null;
  isFallback: boolean;
  toolAccess: string | null;
  maxConcurrentTasks: number | null;
  canRequestScaling: boolean | null;
  appLinks: RosterAppLink[];
}

/** 组织画布上的一条边（hierarchy / collaborate / consult / escalate）。 */
export interface CanvasEdge {
  sourceId: string;
  targetId: string;
  edgeType: string;
}

/** 组织画布：员工 ↔ 节点 ↔ 边。 */
export interface CanvasGraph {
  /** employeeId → canvas node id */
  nodeByEmployee: Map<string, string>;
  /** canvas node id → employeeId */
  employeeByNode: Map<string, string>;
  edges: CanvasEdge[];
}

function asString(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v);
  return s.length > 0 ? s : null;
}

function asBool(v: unknown): boolean | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v;
  const n = Number(v);
  if (Number.isFinite(n)) return n !== 0;
  const s = String(v).toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return null;
}

function asNumber(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (typeof v === 'string') {
    try {
      const parsed: unknown = JSON.parse(v);
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      /* 容忍「不是 JSON」的历史值 */
    }
  }
  return [];
}

function asAppLinks(v: unknown): RosterAppLink[] {
  const raw = asStringArray(v);
  const out: RosterAppLink[] = [];
  for (const item of raw) {
    try {
      const parsed: unknown = JSON.parse(item);
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as { projectId?: unknown; name?: unknown; path?: unknown };
        if (typeof obj.projectId === 'string' && obj.projectId.length > 0) {
          out.push({
            projectId: obj.projectId,
            name: asString(obj.name) ?? undefined,
            path: asString(obj.path) ?? undefined,
          });
        }
      }
    } catch {
      /* 非法项跳过，不让一条脏数据炸掉整份花名册 */
    }
  }
  return out;
}

/**
 * ⭐ **幽灵员工**判定：这一行**没有任何可用信息**（没名字、没职位、没角色、
 * 没提示词、没能力）⇒ 它不是一个人，是一个残留行。
 *
 * 判定口径刻意保守：**name 为空**就是不可用的（任何有名字的行都保留）。
 */
export function isGhostEmployeeRow(row: Record<string, unknown>): boolean {
  const name = String(row.name ?? '').trim();
  if (name.length > 0) return false;
  const title = String(row.title ?? '').trim();
  const role = String(row.role ?? '').trim();
  const prompt = String(row.system_prompt ?? '').trim();
  const caps = asStringArray(row.capabilities);
  return title.length === 0 && role.length === 0 && prompt.length === 0 && caps.length === 0;
}

/**
 * 读花名册。
 *
 * ⚠️ **老库可能还没有新列**（`app_links` / `max_concurrent_tasks` 是
 * 165_schema.sql 才加的）⇒ 逐列 try/catch 读，缺列就当没配。
 */
export function readRoster(opts?: { orgId?: string }): RosterEmployee[] {
  let rows: Record<string, unknown>[] = [];
  try {
    const sql = opts?.orgId
      ? 'SELECT * FROM employees WHERE org_id = ? ORDER BY created_at DESC'
      : 'SELECT * FROM employees ORDER BY created_at DESC';
    rows = getMainDb()
      .prepare(sql)
      .all(...(opts?.orgId ? [opts.orgId] : [])) as Record<string, unknown>[];
  } catch (err) {
    console.warn('[employee-roster] failed to read employees:', err);
    return [];
  }
  // ⭐⭐ **幽灵员工过滤**（plan 071 A6）：
  //   生产库真实存在一条**全空**的员工行（name/title/role/system_prompt/capabilities 全空），
  //   它会污染每一份花名册 ⇒ CEO 看到「一个没名字的员工」⇒ 匹配与派工都被干扰。
  //   ⛔ 这里**只过滤、不删**（删用户数据要用户自己执行 `employee_prune_ghosts`）。
  const live = rows.filter((r) => !isGhostEmployeeRow(r));
  if (live.length !== rows.length) {
    console.warn(
      `[employee-roster] filtered ${rows.length - live.length} ghost employee row(s) ` +
        `(no name / title / role / prompt / capabilities) — 用 employee_prune_ghosts 可真删`,
    );
  }
  return live.map((r) => ({
    id: String(r.id ?? ''),
    name: String(r.name ?? ''),
    title: asString(r.title),
    role: String(r.role ?? 'member'),
    status: String(r.status ?? 'created'),
    orgId: String(r.org_id ?? ''),
    roleTitle: asString(r.role_title),
    roleGoal: asString(r.role_goal),
    roleBackstory: asString(r.role_backstory),
    systemPrompt: asString(r.system_prompt),
    personality: asString(r.personality),
    capabilities: asStringArray(r.capabilities),
    skills: asStringArray(r.skills),
    tools: asStringArray(r.tools),
    modelProvider: asString(r.model_provider),
    modelName: asString(r.model_name),
    // ⭐⭐ can_delegate **兜底**（plan 071 A9）：
    //   生产库 6 名员工的 can_delegate **全为 NULL**（历史数据从没写过这一列）
    //   ⇒ 派工闸门读到的永远是 undefined ⇒ 闸门形同虚设。
    //   ⇒ 这里按**角色**兜底：director ⇒ 可派工；其余 ⇒ 不可再派工。
    //      （显式值优先 ⇒ 用户自己设过就不被兜底覆盖。）
    canDelegate:
      asBool(r.can_delegate) ?? String(r.role ?? 'member') === 'director',
    canEscalate: asBool(r.can_escalate) ?? true,
    isFallback: asBool(r.is_fallback) === true,
    toolAccess: asString(r.tool_access),
    maxConcurrentTasks: asNumber(r.max_concurrent_tasks),
    canRequestScaling: asBool(r.can_request_scaling),
    appLinks: asAppLinks(r.app_links),
  }));
}

/**
 * 员工「常驻的应用」（= 第一条关联）。
 *
 * ⭐ 这是**兜底**用的：用户明确选了应用时以用户为准；
 * 只有用户**没选**时，才用员工的常驻应用兜底。
 */
export function homeProjectOf(employee: RosterEmployee): RosterAppLink | undefined {
  return employee.appLinks[0];
}

/**
 * 读组织画布（节点 + 边）。
 *
 * ⚠️ 表可能不存在（老库 / 没建过画布）⇒ 返回空图而不是抛。
 */
export function readCanvasGraph(): CanvasGraph {
  const nodeByEmployee = new Map<string, string>();
  const employeeByNode = new Map<string, string>();
  const edges: CanvasEdge[] = [];
  try {
    const nodes = getMainDb()
      .prepare('SELECT id, employee_id FROM org_canvas_nodes')
      .all() as Array<{ id?: string; employee_id?: string | null }>;
    for (const n of nodes) {
      if (!n.id) continue;
      if (n.employee_id) {
        nodeByEmployee.set(n.employee_id, n.id);
        employeeByNode.set(n.id, n.employee_id);
      }
    }
    const rows = getMainDb()
      .prepare('SELECT source_id, target_id, edge_type FROM org_canvas_edges')
      .all() as Array<{ source_id?: string; target_id?: string; edge_type?: string | null }>;
    for (const r of rows) {
      if (!r.source_id || !r.target_id) continue;
      edges.push({
        sourceId: r.source_id,
        targetId: r.target_id,
        edgeType: String(r.edge_type ?? ''),
      });
    }
  } catch (err) {
    console.warn('[employee-roster] canvas graph unavailable:', err);
  }
  return { nodeByEmployee, employeeByNode, edges };
}

/**
 * ⭐ 冲突阶梯 ①：**在指定应用上的「中转节点」**。
 *
 * 判据 = **边 × 节点的应用归属**（编排边只说「谁向谁」，不含项目维度）：
 *   - 候选 X：X 的常驻应用里有 `projectPath`（⇒ X 在这个应用上）
 *   - 且画布上存在 X → target 的边（hierarchy / collaborate / consult）
 *   - 且 X 不是目标自己、也不是发起方自己
 *
 * 真机数据里 CEO 是所有节点的 hierarchy 父节点 ⇒ 绝大多数冲突都能在这里
 * 找到中转 ⇒ **不需要打扰用户**（=「A 汇报给 CEO，由 CEO 再次委派 B 执行」）。
 */
export function findRelayEmployee(
  roster: readonly RosterEmployee[],
  targetId: string,
  projectPath: string,
  graph: CanvasGraph,
  excludeIds: readonly string[] = [],
): RosterEmployee | undefined {
  const targetNode = graph.nodeByEmployee.get(targetId);
  if (!targetNode) return undefined;
  const excluded = new Set([targetId, ...excludeIds]);
  const downstream = new Set(
    graph.edges
      .filter((e) => e.targetId === targetNode)
      .map((e) => graph.employeeByNode.get(e.sourceId))
      .filter((id): id is string => typeof id === 'string'),
  );
  for (const emp of roster) {
    if (excluded.has(emp.id)) continue;
    if (!downstream.has(emp.id)) continue;
    const inProject = emp.appLinks.some((l) => l.path && samePath(l.path, projectPath));
    if (inProject) return emp;
  }
  return undefined;
}

/** 路径比较（大小写不敏感的 macOS/Windows + 分隔符归一）。 */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) =>
    p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/**
 * 渲染**精简名册**（给系统提示词用）。
 *
 * ⚠️ 预算纪律（074/075）：名册**不常驻**恒定层 ⇒ 这里只给「一行一人」的
 * 极简形态；真正要细节时用 `list_employees` 工具按需拉。
 */
export function renderCompactRoster(roster: readonly RosterEmployee[]): string {
  if (roster.length === 0) return '（当前组织里没有员工）';
  const lines = roster.map((e) => {
    const who = e.roleTitle?.trim() || e.name || e.id;
    // ⭐⭐ **语义摘要**（2026-10-25 真机实测加的）：
    //   真机里 CEO 在派工前**自己探索了 26 次**（bash/read）——因为花名册只给了
    //   `capabilities` 标签（live-script / copywriting…），
    //   **没告诉它这个人到底会做什么** ⇒ 它只能自己去项目里翻。
    //   ⇒ 这里把 `roleGoal`（一句话职责）也带上 ⇒ 派工不必先探索。
    const goal = (e.roleGoal ?? '').trim();
    const brief = goal ? ` · ${goal.length > 42 ? goal.slice(0, 42) + '…' : goal}` : '';
    const caps = e.capabilities.length > 0 ? e.capabilities.slice(0, 6).join(', ') : '—';
    const home = homeProjectOf(e)?.name ?? '未绑定应用';
    const delegable = e.canDelegate === true ? ' ·可再派工' : '';
    return `- ${e.id} | ${who}${brief} | 能力:${caps} | 常驻:${home} | 状态:${e.status}${delegable}`;
  });
  return lines.join('\n');
}

/**
 * 员工的**语义摘要**（派工给目标员工时拼进它的提示词）。
 *
 * ⭐ 052 §0.2.2：语义在 prompt ⇒ 这里把 roleTitle/roleGoal/backstory/
 * systemPrompt 原文带给目标员工 ⇒ 它**知道自己是谁、要做什么**。
 */
export function employeeRoleBrief(e: RosterEmployee): string {
  const parts: string[] = [];
  const who = e.roleTitle?.trim() || e.name || e.id;
  parts.push(`你是「${who}」（员工 id: ${e.id}）。`);
  if (e.roleGoal?.trim()) parts.push(`你的目标：${e.roleGoal.trim()}`);
  if (e.roleBackstory?.trim()) parts.push(`你的背景：${e.roleBackstory.trim()}`);
  if (e.personality?.trim()) parts.push(`你的性格：${e.personality.trim()}`);
  if (e.systemPrompt?.trim()) parts.push(e.systemPrompt.trim());
  if (e.skills.length > 0) parts.push(`可用技能：${e.skills.join(', ')}`);
  if (e.capabilities.length > 0) parts.push(`能力标签（仅作参考）：${e.capabilities.join(', ')}`);
  if (e.toolAccess) {
    parts.push(
      e.toolAccess === 'none'
        ? '权限：只能对话，不能读写文件或执行命令。'
        : e.toolAccess === 'read'
          ? '权限：只读（可读文件/检索），不能写文件或执行命令。'
          : '权限：可读写文件并执行命令。',
    );
  }
  return parts.join('\n');
}
