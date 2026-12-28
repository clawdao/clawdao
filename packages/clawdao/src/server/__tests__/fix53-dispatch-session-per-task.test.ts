/**
 * fix-53 守卫 —— **派工 = 独立会话（每次新建）+ 按应用分组**。
 *
 * 用户 2026-10-31 截图批注两条：
 *   ① 「该会话没有自动分组，该会话应该放在 clawdao 的应用分组之下才对」
 *   ② 「每次派工都应该是新会话，显示这是在旧会话里执行的」
 *
 * 真机取证（只读）：`employee:20d4bf00-….jsonl`（Jason，726KB）里 6 条 user
 * 消息横跨 **3 天 / 3 个应用**（运营管理 → ddn-hub → clawdao）
 * ⇒ 员工的**唯一**会话被所有任务反复复用。
 *
 * 守卫清单：
 *   G1  key 构造：`employeeSessionKeyOf`（三段形态 / 历史行为不变）
 *   G2  派工两次 ⇒ 两个**不同**的 sessionId（不再复用员工唯一会话）
 *   G3  任务 cwd 能反查到应用 ⇒ 新会话写绑定（侧栏分组）
 *   G4  cwd 反查不到、且与发起会话的 projectPath 不同 ⇒ **不**继承
 *   G5  会话行的应用绑定补全（员工会话不再是恒 null）
 *   G6  绑定表的路径逆查（逐字比较，不做前缀匹配）
 *
 * @see docs/plans/v1/v1.0.33/fix-53-dispatch-session-per-task.md
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetMainDbForTests, getMainDb } from '../db';
import {
  employeeSessionKeyOf,
  legacySessionKeyOf,
  legacySessionFileFor,
  normalizeSessionRef,
  taskSessionIdOf,
} from '../session-identity';
import { ensureSessionFileWithId, readSessionFileHeader } from '../session-file';
import {
  applyProjectBindings,
  findProjectBindingByPath,
  normalizeBindingPath,
} from '../session-project-binding';
import {
  createDispatchToEmployeeExtension,
  DISPATCH_TO_EMPLOYEE_TOOL_NAME,
  type DispatchPromptRequest,
  type DispatchPromptResponse,
} from '../extensions/dispatch-to-employee';
import { resetDispatchState, __resetAllDispatchStates } from '../extensions/dispatch-state';

/* ------------------------------------------------------------------ 工具 */

function fakePi() {
  const tools = new Map<string, { execute: Function }>();
  return {
    api: {
      registerTool(def: { name: string; execute: Function }) {
        tools.set(def.name, def);
      },
      on() {
        /* 闸门扩展用不到 */
      },
    },
    tool(name: string) {
      const t = tools.get(name);
      if (!t) throw new Error(`tool not registered: ${name}`);
      return t;
    },
  };
}

const CEO_KEY = 'clawdao:ceo:ceo-fix53';
const CEO_ID = 'ceo-fix53';
const JASON_ID = 'jason-fix53';
const PROJECT_PATH = '/Users/someone/projects/clawdao';

/* --------------------------------------------------------------- G1 key */

describe('fix-53 G1 —— 任务级会话 key（唯一构造入口）', () => {
  test('带 sessionId ⇒ 三段形态；不带 ⇒ 历史 key 一字不变', () => {
    expect(employeeSessionKeyOf('jason', 's1')).toBe('clawdao:employee:jason:s1');
    expect(employeeSessionKeyOf('jason')).toBe('clawdao:employee:jason');
    // 历史构造函数的输出必须**逐字相同**（回归）
    expect(employeeSessionKeyOf('jason')).toBe(legacySessionKeyOf('jason'));
    expect(employeeSessionKeyOf('ceo:ceo-1')).toBe(legacySessionKeyOf('ceo:ceo-1'));
  });

  test('CEO 的 per-session 形态**忽略** sessionId（否则成四段 key）', () => {
    expect(employeeSessionKeyOf('ceo:ceo-1', 's1')).toBe('clawdao:ceo:ceo-1');
  });

  test('三段 key 能被 normalizeSessionRef 正确拆成 owner + sessionId', () => {
    const ref = normalizeSessionRef(employeeSessionKeyOf('jason', 's1'));
    expect(ref?.ownerId).toBe('jason');
    expect(ref?.sessionId).toBe('s1');
    expect(ref?.role).toBe('employee');
  });

  test('taskSessionIdOf：只有三段形态才有「显式 sessionId」', () => {
    expect(taskSessionIdOf('clawdao:employee:jason:s1')).toBe('s1');
    expect(taskSessionIdOf('clawdao:employee:jason')).toBeNull();
    expect(taskSessionIdOf('clawdao:ceo:ceo-1')).toBeNull();
  });
});

/* ------------------------------------------------- 派工工具（行为级） */

describe('fix-53 G2~G4 —— 派工一单一会话 + 应用归属', () => {
  const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'clawdao-fix53-'));
    process.env.CLAWDAO_APP_DATA_DIR = dir;
    _resetMainDbForTests();
    __resetAllDispatchStates();
    resetDispatchState(CEO_KEY);
    const db = getMainDb();
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO employees
         (id, name, role, org_id, status, avatar_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(CEO_ID, 'Alex', 'director', 'org-fix53', 'created', 'none', now, now);
    insert.run(JASON_ID, 'Jason', 'member', 'org-fix53', 'created', 'none', now, now);
  });

  afterEach(() => {
    if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
    else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  interface MountOpts {
    sessionProject?: { projectId?: string; projectPath?: string } | null;
    resolveProjectByPath?: (path: string) => { projectId?: string; projectPath?: string } | null;
  }

  function mountDispatch(opts: MountOpts = {}) {
    const pi = fakePi();
    const captured: DispatchPromptRequest[] = [];
    const bound: Array<{ sessionKey: string; project: { projectId?: string; projectPath?: string } }> = [];
    createDispatchToEmployeeExtension({
      // ⭐⭐ v1.0.34 / plan 093 —— per-session：扩展闭包持有自己的 sessionKey。
      sessionKey: CEO_KEY,
      getSessionContext: () => ({
        sessionKey: CEO_KEY,
        ownerId: CEO_ID,
        cwd: PROJECT_PATH,
        project: opts.sessionProject ?? null,
      }),
      promptEmployee: async (_employeeId, req) => {
        captured.push(req);
        return { success: true, reply: '' } as DispatchPromptResponse;
      },
      resolveProjectByPath: opts.resolveProjectByPath,
      bindSessionProject: async (sessionKey, project) => {
        bound.push({ sessionKey, project });
        return true;
      },
    })(pi.api as never);
    return { pi, captured, bound };
  }

  async function runDispatch(pi: ReturnType<typeof fakePi>, task: string) {
    return (await pi
      .tool(DISPATCH_TO_EMPLOYEE_TOOL_NAME)
      .execute('tc-fix53', { employeeId: JASON_ID, task }, undefined)) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
  }

  test('⭐⭐⭐ G2 —— 派工两次 ⇒ 两个**不同**的 sessionId（不再复用员工唯一会话）', async () => {
    const { pi, captured } = mountDispatch();
    await runDispatch(pi, '任务一：写发布说明');
    await runDispatch(pi, '任务二：改 deck');

    expect(captured.length).toBe(2);
    const sids = captured.map((c) => c.sessionId);
    expect(sids[0]).toBeTruthy();
    expect(sids[1]).toBeTruthy();
    expect(sids[0]).not.toBe(sids[1]);

    // ⭐ 关键：**不是**员工的历史 key（那正是「在旧会话里执行」的物理原因）
    for (const sid of sids) {
      const key = employeeSessionKeyOf(JASON_ID, sid);
      expect(key).not.toBe(legacySessionKeyOf(JASON_ID));
      expect(key.startsWith(`clawdao:employee:${JASON_ID}:`)).toBe(true);
      expect(normalizeSessionRef(key)?.role).toBe('employee');
    }
  });

  test('⭐⭐⭐ G3 —— 任务 cwd 能反查到应用 ⇒ 新会话写绑定', async () => {
    const { pi, captured, bound } = mountDispatch({
      resolveProjectByPath: (path) =>
        normalizeBindingPath(path) === normalizeBindingPath(PROJECT_PATH)
          ? { projectId: 'proj-clawdao', projectPath: PROJECT_PATH }
          : null,
    });
    await runDispatch(pi, '任务：写发布说明');

    expect(bound.length).toBe(1);
    expect(bound[0]!.sessionKey).toBe(employeeSessionKeyOf(JASON_ID, captured[0]!.sessionId!));
    expect(bound[0]!.project).toEqual({ projectId: 'proj-clawdao', projectPath: PROJECT_PATH });
  });

  test('G3b —— cwd 反查不到，但发起会话的 projectPath == cwd ⇒ 继承发起方', async () => {
    const { pi, bound } = mountDispatch({
      sessionProject: { projectId: 'proj-source', projectPath: PROJECT_PATH },
    });
    await runDispatch(pi, '任务：写发布说明');
    expect(bound.length).toBe(1);
    expect(bound[0]!.project.projectId).toBe('proj-source');
  });

  test('⭐⭐ G4 —— cwd 与发起会话的应用**不是同一个目录** ⇒ 不继承（挂错应用更糟）', async () => {
    const { pi, bound } = mountDispatch({
      sessionProject: { projectId: 'proj-source', projectPath: '/Users/someone/projects/other' },
    });
    await runDispatch(pi, '任务：在员工自己的应用里跑');
    expect(bound.length).toBe(0);
  });

  test('G4b —— 完全没有项目归属 ⇒ 不写绑定（前端仍有 cwd 兜底）', async () => {
    const { pi, bound } = mountDispatch();
    await runDispatch(pi, '任务：随便');
    expect(bound.length).toBe(0);
  });
});

/* ------------------------------------------------- G5/G6 会话行绑定补全 */

describe('fix-53 G5/G6 —— 会话 → 应用绑定的纯规则', () => {
  test('⭐⭐ G5 —— **员工会话**（顶层 employee:*.jsonl）也能带上 projectId', () => {
    // 旧实现在 `sessions/ceo/` 分支里才填 projectId ⇒ 员工行恒 null。
    const rows = [
      // 员工任务会话：header.id 与 key 的 sid 同源（fix-53 写 header 时指定）
      { key: 'clawdao:employee:jason:s1', sessionId: 's1', legacyId: 's1' },
      // 历史员工会话：header.id 是随机 uuid，只有 legacyId 能对上
      { key: 'clawdao:employee:jason', sessionId: 'uuid-x', legacyId: 'jason' },
      // 没绑定
      { key: 'clawdao:employee:lisa', sessionId: 'uuid-y', legacyId: 'lisa' },
    ];
    const map = {
      s1: { projectId: 'proj-1', projectPath: PROJECT_PATH },
      jason: { projectId: 'proj-2' },
    };
    const out = applyProjectBindings(rows as Array<Record<string, unknown> & {
      projectId?: string | null;
      projectPath?: string | null;
    }>, map);

    expect(out[0]!.projectId).toBe('proj-1');
    expect(out[0]!.projectPath).toBe(PROJECT_PATH);
    expect(out[1]!.projectId).toBe('proj-2');
    expect(out[2]!.projectId).toBeUndefined();
  });

  test('G5b —— 幂等：已有值的行一个字都不改（CEO 分支/索引分支的行为不变）', () => {
    const rows = [
      { sessionId: 's1', projectId: 'existing', projectPath: '/existing/path' },
    ];
    applyProjectBindings(rows, { s1: { projectId: 'overwrite', projectPath: '/other' } });
    expect(rows[0]!.projectId).toBe('existing');
    expect(rows[0]!.projectPath).toBe('/existing/path');
  });

  test('⭐⭐ G6 —— 路径逆查：逐字（归一后），不做前缀匹配', () => {
    const map = {
      a: { projectId: 'p1', projectPath: '/Users/x/Projects/ClawDao/' },
    };
    expect(findProjectBindingByPath(map, '/Users/x/Projects/ClawDao')?.projectId).toBe('p1');
    // 大小写 / 尾部斜杠 / 分隔符差异 ⇒ 视为同一目录
    expect(findProjectBindingByPath(map, '/users/x/projects/clawdao')?.projectId).toBe('p1');
    expect(findProjectBindingByPath(map, '\\Users\\x\\Projects\\ClawDao\\')?.projectId).toBe('p1');
    // ⚠️ 子目录**不算**这个应用
    expect(findProjectBindingByPath(map, '/Users/x/Projects/ClawDao/deck-src')).toBeNull();
    // 空路径 ⇒ null（不许把「没有目录」当成任意应用）
    expect(findProjectBindingByPath(map, '')).toBeNull();
  });
});

/* ------------------------------------------------ G7 落盘契约（文件级） */

describe('fix-53 G7 —— 任务会话真的落到**自己的文件**里', () => {
  test('⭐⭐ 三段 key ⇒ 独立 jsonl + header.id == sid（否则绑定表按 sessionId 查不到）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-fix53-file-'));
    try {
      const key = employeeSessionKeyOf('jason', 's1');
      const file = legacySessionFileFor(key, dir);
      // 每个任务一个文件（不再是员工那唯一一份）
      // ⭐⭐ CL-3 —— 文件名里的冒号**必须转义**（Windows 上 `:` 是 ADS 分隔符
      //   ⇒ `open` 必 ENOENT ⇒ 派工通道 100% 失败）。转义可逆，key 不变。
      expect(file.endsWith('employee%3Ajason%3As1.jsonl')).toBe(true);

      // createSession 的写入契约：header.id 用 key 里的 sid（与 SDK 物理同源）
      ensureSessionFileWithId(file, taskSessionIdOf(key) ?? undefined);
      expect(readSessionFileHeader(file)?.id).toBe('s1');

      // 历史 1:1 形态的文件名形状不变（仍是「一个员工一个文件」），
      //   ⭐⭐ CL-3 —— 只把冒号转义（老文件在 macOS/Linux 上照旧能读到，
      //   见 `legacySessionFileCandidates()` 的双读）。
      const legacyFile = legacySessionFileFor(employeeSessionKeyOf('jason'), dir);
      expect(legacyFile.endsWith('employee%3Ajason.jsonl')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('同一个员工的两次任务 ⇒ 两个文件（互不覆盖）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-fix53-file2-'));
    try {
      const a = legacySessionFileFor(employeeSessionKeyOf('jason', 'task-a'), dir);
      const b = legacySessionFileFor(employeeSessionKeyOf('jason', 'task-b'), dir);
      expect(a).not.toBe(b);
      ensureSessionFileWithId(a, 'task-a');
      ensureSessionFileWithId(b, 'task-b');
      expect(readSessionFileHeader(a)?.id).toBe('task-a');
      expect(readSessionFileHeader(b)?.id).toBe('task-b');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
