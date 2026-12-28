/**
 * components/chat/MentionMenu.tsx — `@` 资源选择器（v1.0.32）
 *
 * 在会话输入框里打 `@` 唤起；选中的条目**拼成纯文本 token**插回输入框，
 * LLM 拿它自己调 read/ls 工具去读 —— 不新增消息 schema、不动 sidecar、
 * 不动 wire format。
 *
 * token 一律是「属性 + 路径」：
 *   文件/文件夹 `@docs/guides/x.md`  —— 裸相对路径（root = 会话 cwd）
 *   技能       `@skill:视频生成`
 *   MCP 服务   `@mcp:视频生成`
 *   应用       `@app:/abs/path/to/app`
 * 文件不加前缀（路径本身唯一，且裸 `@路径` 是 pi/codex 的既有约定）；
 * 其余三类光有名字 LLM 分辨不出是技能还是应用，所以要带类型。
 *
 * 这一条是 pi 和 codex 的共同结论：
 *   - pi  `packages/tui/src/autocomplete.ts` `applyCompletion()` 插的就是
 *     字面量 `@relative/path ` 字符串，agent-session 那边只是
 *     `{type:'text', text}`，没有结构化 context item。
 *   - codex `mentions_v2` 多了个隐藏 binding，但有 text-only fallback
 *     （`collect_tool_mentions` 从正文里正则捞 `@slug`）。
 * 所以纯文本是两家的最小公约数，也是这里唯一需要实现的东西。
 *
 * 分组（对齐用户给的参考图，按 ClawDao 实际有的东西落地）：
 *   项目文件  — 会话 cwd 下的文件/文件夹（有 query 走 search_files 递归搜，
 *               空 query 走 list_directory 列顶层）
 *   应用      — Redux project slice 的活跃项目，插入绝对路径
 *   技能      — ~/.clawdao/skills/*\/SKILL.md（userSkillService）
 *   MCP 服务  — 已启用的 MCP server（mcpRegistry）
 *   本地资源  — 「添加本地文件 / 添加本地文件夹」两个动作项，调宿主的
 *               useAttachmentPicker.pickFiles / pickFolder
 *
 * ponytail: 不做 fuzzy 排序。codex 用 nucleo 做模糊打分 + 类型权重，pi 用
 * 一个独立 fd 进程 —— 我们只有 `search_files`（Rust 侧 name-contains 子串
 * 匹配，已经够快），本地过滤项目/技能/MCP 用 `includes`。真觉得不够再加。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import {
  CubeIcon,
  DocumentIcon,
  FolderIcon,
  PlusIcon,
  ServerStackIcon,
  SparklesIcon,
  UserGroupIcon,
} from '@heroicons/react/24/outline';
import { invoke } from '../../services/tauri';
import type { RootState } from '../../store';
import { getWorkspacePath } from '../../services/workspace';
import { mcpRegistry } from '../../services/mcp';
import { userSkillService } from '../../services/skills/userSkillService';
import { selectActiveProjects } from '../../store/slices/project.slice';
import type { FsEntry } from '../../store/slices/file.slice';
import { isImeEnter } from '../../utils/ime';

// ── token 解析 / 拼接（纯函数，见 __tests__/mention.test.ts）──────────────

/** 光标处 `@xxx` token 的位置。`@` 必须在行首或空白之后（挡掉 a@b.com）。 */
export function activeMentionRange(
  text: string,
  caret: number,
  allowEmpty = true,
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(^|\s)@([^\s@]*)$/);
  if (!m) return null;
  const query = m[2];
  if (!allowEmpty && query === '') return null;
  return { start: before.length - query.length - 1, query };
}

/** 路径含空格 → `@"a b"`（pi 的 quoted mention 约定）。 */
export function quoteIfSpaced(p: string): string {
  return /\s/.test(p) ? `"${p}"` : p;
}

/**
 * 独立生成一个 `@xxx ` token。拖拽落点用 —— 那里没有已键入的 `@`
 * 可以替换，只能直接往光标处插。
 */
export function makeMentionToken(insert: string): string {
  return `@${quoteIfSpaced(insert)} `;
}

/** 把光标处的 `@query` 换成 `@insert `，返回新文本 + 新光标。 */
export function applyMention(
  text: string,
  caret: number,
  insert: string,
): { text: string; caret: number } {
  const range = activeMentionRange(text, caret);
  if (!range) return { text, caret };
  const token = makeMentionToken(insert);
  return {
    text: text.slice(0, range.start) + token + text.slice(caret),
    caret: range.start + token.length,
  };
}

// ── 候选模型 ─────────────────────────────────────────────────────────────

export type MentionKind = 'file' | 'dir' | 'project' | 'skill' | 'mcp' | 'employee' | 'action';

export interface MentionItem {
  id: string;
  kind: MentionKind;
  group: string;
  label: string;
  /** 右对齐的暗色副标题 —— 文件显示父目录，项目显示路径。 */
  hint?: string;
  /** 拼进 `@` 后面的文本。action 项没有。 */
  insert?: string;
  /** action 项（本地资源）直接执行，不插入文本。 */
  run?: () => void;
}

// ⭐ v1.0.32 / plan 071 W4 —— 新增「员工」分组（@员工）。
const GROUP_ORDER = ['项目文件', '应用', '员工', '技能', 'MCP 服务', '本地资源'];

const KIND_ICON: Record<MentionKind, React.ComponentType<{ className?: string }>> = {
  file: DocumentIcon,
  dir: FolderIcon,
  project: CubeIcon,
  skill: SparklesIcon,
  mcp: ServerStackIcon,
  employee: UserGroupIcon,
  action: PlusIcon,
};

/**
 * 非文件类条目的 token 前缀 —— 「属性 + 路径」里的属性。
 *
 * 文件/文件夹插的就是 root 相对路径本身（`docs/guides/x.md`），不加前缀：
 * 一是它本来就唯一，二是 pi/codex 的 `@路径` 约定就是裸路径，加了反而
 * 偏离生态。技能/MCP/应用没有可直接定位的文件路径，光一个名字 LLM 认不
 * 出来（「视频生成」既是技能名也可能是应用名），所以前缀补上类型。
 */
const SKILL_PREFIX = 'skill:';
const MCP_PREFIX = 'mcp:';
const APP_PREFIX = 'app:';
/**
 * ⭐ v1.0.32 / plan 071 W4 —— 员工的 token 前缀。
 *
 * 「员工」光有名字 LLM 分辨不出是员工还是应用 ⇒ 带类型前缀。
 * ⇒ CEO 看到 `@员工:<名字>` 时知道「用户**点名**了这位同事」⇒ 该指派**优先于一切**
 * （含员工的常驻应用冲突 —— 那属于「用户已授权」的信号）。
 */
const EMPLOYEE_PREFIX = '员工:';

/** codex 右侧那列类型标签（Plugin/Skill/File/Dir）的等价物。 */
const KIND_TAG: Record<MentionKind, string> = {
  file: '文件',
  dir: '文件夹',
  project: '应用',
  skill: '技能',
  mcp: 'MCP',
  employee: '员工',
  action: '动作',
};

/** 文件条目的副标题 = 父目录（参考图右侧的 `clawdao/docs/guides/`）。 */
function parentDir(relPath: string): string {
  const i = relPath.lastIndexOf('/');
  return i === -1 ? '' : relPath.slice(0, i + 1);
}

// ── 候选加载 ─────────────────────────────────────────────────────────────

/** 技能目录只在第一次开菜单时读一次，之后复用（不随每次按键重读盘）。 */
let skillsCache: Promise<Array<{ id: string; path: string }>> | null = null;
function loadSkills() {
  if (!skillsCache) {
    skillsCache = userSkillService
      .listAll()
      .then((files) => files.map((f) => ({ id: f.id, path: f.path })))
      .catch(() => [] as Array<{ id: string; path: string }>);
  }
  return skillsCache;
}

function useFileEntries(root: string | null, query: string): FsEntry[] {
  const [entries, setEntries] = useState<FsEntry[]>([]);
  useEffect(() => {
    if (!root) {
      setEntries([]);
      return;
    }
    let cancelled = false;
    const q = query.trim();
    // 空 query 立即列顶层（本地 IPC，够快）；有 query 才 debounce，
    // 避免每敲一个字符打一次递归遍历。
    const timer = setTimeout(
      () => {
        const p = q
          ? invoke<FsEntry[]>('search_files', { root, query: q, limit: 40 })
          : invoke<FsEntry[]>('list_directory', { root, path: '.' });
        // ponytail: list_directory 没有 limit 参数，大目录会一次甩回来
        // 几百条。这里在渲染前砍到 40 —— 要翻全量该用 FileManager。
        p.then((found) => !cancelled && setEntries((found ?? []).slice(0, 40))).catch(
          () => !cancelled && setEntries([]),
        );
      },
      q ? 150 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [root, query]);
  return entries;
}

function useSkills(): Array<{ id: string; path: string }> {
  const [skills, setSkills] = useState<Array<{ id: string; path: string }>>([]);
  useEffect(() => {
    let alive = true;
    void loadSkills().then((s) => alive && setSkills(s));
    return () => {
      alive = false;
    };
  }, []);
  return skills;
}

// ── 组件 ─────────────────────────────────────────────────────────────────

export interface MentionMenuProps {
  /** 会话工作目录 —— 文件/文件夹分组的根。null = 只显示应用/技能/MCP。 */
  root: string | null;
  /** 当前 `@` 后面的查询串。 */
  query: string;
  /** 定位（fixed 坐标，和 SlashCommandMenu 同一套）。 */
  anchor: { left: number; top: number };
  onPick: (item: MentionItem) => void;
  onClose: () => void;
  /** 「添加本地文件」—— 宿主传 useAttachmentPicker.pickFiles。 */
  onPickFiles?: () => void;
  /** 「添加本地文件夹」—— 宿主传 useAttachmentPicker.pickFolder。 */
  onPickFolder?: () => void;
}

export const MentionMenu: React.FC<MentionMenuProps> = ({
  root,
  query,
  anchor,
  onPick,
  onClose,
  onPickFiles,
  onPickFolder,
}) => {
  const [highlight, setHighlight] = useState(0);
  const ref = useRef<HTMLDivElement | null>(null);

  const entries = useFileEntries(root, query);
  const skills = useSkills();
  const projects = useSelector(selectActiveProjects);
  // ⭐ v1.0.32 / plan 071 W4 —— 「员工」分组的来源（组织里的数字员工）。
  //
  // ⚠️ 容忍 **employee slice 缺失**（部分宿主的 store 没有这一片）⇒ 不能直接用
  //   `selectAllEmployees`（它会读 `state.employee.items` ⇒ undefined 抛错）。
  //   用 useMemo 兜住空数组 ⇒ 引用稳定（不会每次渲染都造新数组）。
  const employeeItems = useSelector((state: RootState) => state.employee?.items);
  const employees = useMemo(() => employeeItems ?? [], [employeeItems]);

  const items = useMemo<MentionItem[]>(() => {
    const q = query.trim().toLowerCase();
    const hit = (s: string) => s.toLowerCase().includes(q);
    const out: MentionItem[] = [];

    for (const e of entries) {
      out.push({
        id: `fs:${e.path}`,
        kind: e.is_dir ? 'dir' : 'file',
        group: '项目文件',
        label: e.name,
        hint: parentDir(e.path),
        insert: e.path,
      });
    }

    for (const p of projects) {
      if (q && !hit(p.name)) continue;
      out.push({
        id: `proj:${p.id}`,
        kind: 'project',
        group: '应用',
        label: p.name,
        hint: p.path,
        insert: `${APP_PREFIX}${p.path}`,
      });
    }

    // ⭐ v1.0.32 / plan 071 W4 —— 员工条目（@员工:<名字>）。
    //   副标题给真人看「职位 · 状态」，正文 token 只带 `员工:名字`。
    for (const emp of employees) {
      const label = emp.name || emp.roleTitle || '';
      if (!label) continue;
      if (q && !hit(label) && !hit(emp.roleTitle ?? '')) continue;
      out.push({
        id: `emp:${emp.id}`,
        kind: 'employee',
        group: '员工',
        label,
        hint: [emp.roleTitle, emp.status].filter(Boolean).join(' · '),
        insert: `${EMPLOYEE_PREFIX}${label}`,
      });
    }

    for (const s of skills) {
      if (q && !hit(s.id)) continue;
      out.push({
        id: `skill:${s.id}`,
        kind: 'skill',
        group: '技能',
        label: s.id,
        // 副标题给真人看真实落点；正文 token 只带 `skill:名称`（见下）。
        hint: parentDir(s.path) || 'SKILL.md',
        insert: `${SKILL_PREFIX}${s.id}`,
      });
    }

    try {
      for (const m of mcpRegistry.getEnabledServers()) {
        const label = m.name_zh || m.name;
        if (q && !hit(label) && !hit(m.id)) continue;
        out.push({
          id: `mcp:${m.id}`,
          kind: 'mcp',
          group: 'MCP 服务',
          label,
          hint: m.category,
          insert: `${MCP_PREFIX}${label}`,
        });
      }
    } catch {
      /* registry 未初始化 —— 跳过 */
    }

    // 本地资源：动作项，只在空 query 时出现（它们是固定入口，
    // 不该参与关键词过滤，否则打字时它们会一直在列表里阴魂不散）。
    if (!q) {
      if (onPickFiles) {
        out.push({
          id: 'action:file',
          kind: 'action',
          group: '本地资源',
          label: '添加本地文件',
          run: onPickFiles,
        });
      }
      if (onPickFolder) {
        out.push({
          id: 'action:folder',
          kind: 'action',
          group: '本地资源',
          label: '添加本地文件夹',
          run: onPickFolder,
        });
      }
    }

    return out.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  }, [entries, projects, skills, query, onPickFiles, onPickFolder]);

  useEffect(() => setHighlight(0), [query]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  // 键盘导航挂在 document 的 **capture** 阶段：焦点一直在 textarea 上，
  // 菜单自身 div 的 onKeyDown 永远不会触发（SlashCommandMenu 就是这么写
  // 的，所以那个菜单实际只能鼠标点）。capture + stopPropagation 能抢在
  // ChatShell 的 Enter-发送 之前把事件吃掉。
  useEffect(() => {
    if (items.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      const eat = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (e.key === 'ArrowDown') {
        eat();
        setHighlight((h) => (h + 1) % items.length);
      } else if (e.key === 'ArrowUp') {
        eat();
        setHighlight((h) => (h - 1 + items.length) % items.length);
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        // 组字中的回车是输入法选词,不是选菜单项 —— 不 eat,原样留给 IME。
        if (isImeEnter(e)) return;
        eat();
        const item = items[highlight];
        if (item) onPick(item);
      } else if (e.key === 'Escape') {
        eat();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [items, highlight, onPick, onClose]);

  if (items.length === 0) return null;

  const pick = (i: number) => {
    const item = items[i];
    if (!item) return;
    onPick(item);
  };

  return (
    <div
      ref={ref}
      style={{ position: 'fixed', left: anchor.left, top: anchor.top }}
      className="z-50 w-96 max-h-80 overflow-y-auto bg-claude-surface border border-claude-border rounded-lg shadow-lg py-1 text-sm"
      tabIndex={-1}
    >
      {items.map((item, i) => {
        const Icon = KIND_ICON[item.kind];
        const isActive = i === highlight;
        const firstOfGroup = i === 0 || items[i - 1].group !== item.group;
        return (
          <React.Fragment key={item.id}>
            {firstOfGroup && (
              <div className="px-3 pt-2 pb-1 text-[11px] uppercase tracking-wide text-claude-textTertiary">
                {item.group}
              </div>
            )}
            <button
              type="button"
              onMouseEnter={() => setHighlight(i)}
              onClick={() => pick(i)}
              className={`w-full text-left px-3 py-1.5 flex items-center gap-2 ${
                isActive
                  ? 'bg-claude-accent/10 text-claude-text'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.hint && (
                <span className="text-[11px] text-claude-textTertiary truncate max-w-[45%]">
                  {item.hint}
                </span>
              )}
              <span className="text-[10px] text-claude-textTertiary shrink-0 w-8 text-right">
                {KIND_TAG[item.kind]}
              </span>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};

export default MentionMenu;

/**
 * 会话工作目录解析。**永不 reject** —— 这条链路是 fire-and-forget 的
 * useEffect（没有 .catch 落点），抛出去就是 unhandled rejection。
 * 全链路失败（浏览器模式 / 单测没有 Tauri host）→ null，文件组不渲染。
 *
 * `projectId` 必须由宿主传：`resolveSessionCwd` 的 sessionId 分支查的是
 * `state.session.sessions`，而 **CEO 会话不在那张表里**（它们住在
 * `ceoChat.sessions`）—— 只传 sessionId 的 CEO 输入框会一路落到 ⑤ 默认
 * 工作区 `~/ClawDao/`，于是「项目文件」列的是工作区根目录而不是当前应用。
 */
export async function resolveMentionRoot(opts?: {
  sessionId?: string;
  projectId?: string | null;
}): Promise<string | null> {
  try {
    const { resolveSessionCwd } = await import('../../services/project/resolveSessionCwd');
    const cwd = await resolveSessionCwd({
      sessionId: opts?.sessionId,
      projectId: opts?.projectId ?? undefined,
    });
    if (cwd) return cwd;
  } catch {
    /* Redux / workspace 都不可用 —— 落到下面的兜底 */
  }
  try {
    return await getWorkspacePath();
  } catch {
    return null;
  }
}
