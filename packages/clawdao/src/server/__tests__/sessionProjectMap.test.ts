/**
 * sessionProjectMap.test.ts — 应用 ↔ 会话 1 对 1 绑定表的持久化。
 *
 * 为什么单独有这张表：SDK 的 `_persist`（session-manager.js:663-676）在
 * 会话里还没有 assistant 消息时会把 `appendCustomEntry` 的条目静默丢弃，
 * 而绑定恰好发生在「用户按下发送」那一刻 → 绑定写进 .jsonl 永远落不了盘，
 * reload 后全丢（2026-09-15 用户报的"两个会话锁到同一个应用"）。
 * 所以绑定表由 sidecar 自己维护在 `sessions/ceo/session-projects.json`。
 *
 * v1.0.35+：值从 `projectId`（UUID）升级为 `{ projectId, projectPath }`。
 * Path 是项目文件夹的真身 —— UUID 是 app handle，清 localStorage 就废，
 * path 仍是磁盘上稳定可定位的字符串。本测试覆盖新写格式 + 老格式兼容
 * 读 + path-only 写入（old `setSessionProject(key, projectId)` 仍可用）。
 *
 * 覆盖：写入 / 追加 / 重绑覆盖 / 解绑删除 / 非 CEO key 拒绝 / 损坏文件
 * 降级 / 老 UUID 字符串格式兼容读。
 *
 * Hermetic: HOME / CLAWDAO_HOME 指向临时目录，真实用户目录不动
 * （同 migrateLegacySessionsDir.test.ts 的写法）。
 *
 * Run: bun test src/__tests__/sessionProjectMap.test.ts
 *      （from apps/desktop/src-tauri/resources/embedded/agent-server）
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readSessionProjectMap, setSessionProject } from '../pi-runtime';

let tmpHome: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['HOME', 'CLAWDAO_HOME'] as const;

function mapFile(): string {
  return join(tmpHome, 'ClawDao', 'sessions', 'ceo', 'session-projects.json');
}

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-session-project-'));
  process.env.HOME = tmpHome;
  process.env.CLAWDAO_HOME = join(tmpHome, 'ClawDao');
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmpHome, { recursive: true, force: true });
});

describe('session-project map', () => {
  test('写入后读回；两个会话各存各的（本次事故的核心断言）', async () => {
    expect(readSessionProjectMap()).toEqual({});

    await setSessionProject('clawdao:ceo:session-a', 'proj-1', '/p/a');
    await setSessionProject('clawdao:ceo:session-b', 'proj-2', '/p/b');

    expect(readSessionProjectMap()).toEqual({
      'session-a': { projectId: 'proj-1', projectPath: '/p/a' },
      'session-b': { projectId: 'proj-2', projectPath: '/p/b' },
    });
  });

  test('重绑覆盖该会话、不动其它会话', async () => {
    await setSessionProject('clawdao:ceo:session-a', 'proj-1', '/p/a');
    await setSessionProject('clawdao:ceo:session-b', 'proj-2', '/p/b');

    await setSessionProject('clawdao:ceo:session-a', 'proj-9', '/p/a9');

    expect(readSessionProjectMap()).toEqual({
      'session-a': { projectId: 'proj-9', projectPath: '/p/a9' },
      'session-b': { projectId: 'proj-2', projectPath: '/p/b' },
    });
  });

  test('projectId=null 解绑，其余条目保留', async () => {
    await setSessionProject('clawdao:ceo:session-a', 'proj-1', '/p/a');
    await setSessionProject('clawdao:ceo:session-b', 'proj-2', '/p/b');

    await setSessionProject('clawdao:ceo:session-a', null);

    expect(readSessionProjectMap()).toEqual({
      'session-b': { projectId: 'proj-2', projectPath: '/p/b' },
    });
  });

  test('只写 projectId 不写 path → 仍能读回（旧调用兼容）', async () => {
    await setSessionProject('clawdao:ceo:session-a', 'proj-1');
    expect(readSessionProjectMap()).toEqual({
      'session-a': { projectId: 'proj-1' },
    });
  });

  test('老格式裸 UUID 字符串 → 读回自动包成 {projectId}', () => {
    // v1.0.30 时期落盘的格式（用户磁盘上仍然存在）。新代码必须兼容。
    // ⚠️ 这里原本写的是「v1.0.34」—— 但 v1.0.34 从未作为版本存在
    //（AGENTS.md 铁律：版本号唯一来源 = docs/plans/v1/ 下的目录名，
    //  没有 v1.0.34/ 目录）⇒ 按落盘代码所属的 v1.0.30 归位。
    mkdirSync(join(tmpHome, 'ClawDao', 'sessions', 'ceo'), { recursive: true });
    writeFileSync(
      mapFile(),
      JSON.stringify({ 'session-a': 'proj-1', 'session-b': 'proj-2' }),
      'utf-8',
    );
    expect(readSessionProjectMap()).toEqual({
      'session-a': { projectId: 'proj-1' },
      'session-b': { projectId: 'proj-2' },
    });
  });

  test('⭐ v1.0.32 / plan 070 W5 —— 项目绑定是**会话的通用能力**（不再是 CEO 的特权）', async () => {
    // ⭐ 契约变更（2026-10-24，plan 070 W5）：旧契约是「只接受 `clawdao:ceo:<id>`」
    // ⇒ **员工会话根本绑不了项目**。而「CEO 是员工」⇒ 项目绑定应是通用能力。
    // ⇒ 现在按 sessionId 解析，任何会话都能绑。
    expect(await setSessionProject('clawdao:employee:alice', 'proj-1', '/p/alice')).toBe(true);
    expect(readSessionProjectMap()['alice']).toEqual({
      projectId: 'proj-1',
      projectPath: '/p/alice',
    });

    // ⭐ 仍然拒绝**解析不出 sessionId** 的 key（空 id 段）。
    expect(await setSessionProject('clawdao:ceo:', 'proj-1', '/p/empty')).toBe(false);
  });

  test('文件损坏 → 读回空表，不抛（降级成"都没绑定"）', async () => {
    mkdirSync(join(tmpHome, 'ClawDao', 'sessions', 'ceo'), { recursive: true });
    writeFileSync(mapFile(), '{ not json', 'utf-8');
    expect(readSessionProjectMap()).toEqual({});
    // 损坏后仍能正常写入（覆盖成合法 JSON）
    await setSessionProject('clawdao:ceo:session-a', 'proj-1', '/p/a');
    expect(readSessionProjectMap()).toEqual({
      'session-a': { projectId: 'proj-1', projectPath: '/p/a' },
    });
  });
});
