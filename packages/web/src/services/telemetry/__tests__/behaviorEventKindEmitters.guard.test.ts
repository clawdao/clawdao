/**
 * 守卫：**行为事件类型联合里不许出现「零发射」的僵尸类型**（plan 164 死代码收口）。
 *
 * ── 它守的是哪一种坏 ─────────────────────────────────────────────────────
 * `packages/web/src/services/telemetry/behavior.ts` 的 `BehaviorEventType`
 * 曾经有 **13** 个成员，但其中 **8 个在生产代码里一个发射点都没有**：
 *   `app_open` / `app_close` / `agent_invoked` / `tool_called` /
 *   `feature_used` / `error_occurred` / `update_available` / `interaction`
 *
 * ⇒ 「声明了 ≠ 实现了」：读代码的人会以为「功能使用」在采集，
 *   平台侧也会以为 `client_activity_daily.feature_counts` 有数据（其实恒空）。
 *   ⇒ 这 8 个类型已从联合里删掉（v1.0.37）。
 *
 * ⚠️ **光删一次不够** —— 下一个人加类型时照样能加出僵尸 ⇒ 这里钉住判据：
 *   **联合里的每一个类型，都必须在生产代码里有一个真实发射点。**
 *
 * ⭐ 变异验证（ABAB）：
 *   往联合里加一个 `'never_emitted_kind'` ⇒ 本守卫必须红。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
const BEHAVIOR_FILE = path.join(
  REPO_ROOT,
  'packages/web/src/services/telemetry/behavior.ts',
);

/** 生产代码扫描根（不含测试目录）。 */
const SOURCE_ROOTS = [
  path.join(REPO_ROOT, 'packages/web/src'),
  path.join(REPO_ROOT, 'packages/clawdao/src'),
];

/** 递归收集源码文件（跳过测试与构建产物）。 */
function* walk(dir: string): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist') {
        continue;
      }
      yield* walk(full);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      yield full;
    }
  }
}

/** 取出 `export type BehaviorEventType = ...;` 里的成员。 */
function readUnionMembers(): string[] {
  const source = fs.readFileSync(BEHAVIOR_FILE, 'utf8');
  const match = source.match(
    /export type BehaviorEventType\s*=([\s\S]*?);/,
  );
  expect(match, 'behavior.ts 里找不到 BehaviorEventType 联合').toBeTruthy();
  const body = (match as RegExpMatchArray)[1];
  const members: string[] = [];
  const re = /'([^']+)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    members.push(m[1]);
  }
  return members;
}

/**
 * 统计某个事件类型在生产代码里的发射点数量。
 *
 * ⚠️ **判据必须是「真的在发事件」的写法**，不能只判 `type: 'xxx'`：
 *   `const _x = { type: 'interaction' };` 这种**普通对象字面量**也会命中
 *   ⇒ 守卫会给一个「其实没人发」的类型发通行证。
 *   ⇒ 只认 `track({ type: 'xxx' … })` 这条**真实调用形状**。
 */
function countEmitters(kind: string, excludeFile?: string): number {
  let total = 0;
  const re = new RegExp(`track\\(\\s*\\{\\s*type:\\s*'${kind}'`);
  for (const root of SOURCE_ROOTS) {
    for (const file of walk(root)) {
      if (excludeFile && file === excludeFile) continue;
      const content = fs.readFileSync(file, 'utf8');
      total += (content.match(re) || []).length;
    }
  }
  return total;
}

describe('行为事件类型联合（behaviorEventKindEmitters.guard）', () => {
  it('联合非空（判据本身没坏）', () => {
    expect(readUnionMembers().length).toBeGreaterThan(0);
  });

  it('⭐ 联合里的每个类型都必须有真实发射点（不许有僵尸类型）', () => {
    const members = readUnionMembers();
    const zombies = members
      .map((kind) => ({ kind, count: countEmitters(kind, BEHAVIOR_FILE) }))
      .filter((item) => item.count === 0)
      .map((item) => item.kind);

    expect(
      zombies,
      `这些事件类型在联合里声明了，却**零发射点** ⇒ 假能力：` +
        `${zombies.join(', ')}。` +
        '要么接上发射点（track({ type: … })），要么从 BehaviorEventType 里删掉。',
    ).toEqual([]);
  });

  it('⭐ 删掉的那几个僵尸类型不得被偷偷加回来', () => {
    const removed = [
      'app_open',
      'app_close',
      'agent_invoked',
      'tool_called',
      'feature_used',
      'error_occurred',
      'update_available',
      'interaction',
    ];
    const members = readUnionMembers();
    const back = removed.filter((kind) => members.includes(kind));
    expect(
      back,
      `这些类型在 v1.0.37 已因「零发射」被删除：${back.join(', ')}。` +
        '要恢复必须**先接上发射点**（并同步服务端 feature_counts 的露出）。',
    ).toEqual([]);
  });

  it('⭐ sidecar 的活动映射不得保留死分支（feature_used / interaction）', () => {
    const mapFile = path.join(
      REPO_ROOT,
      'packages/clawdao/src/server/telemetry/map.ts',
    );
    const source = fs.readFileSync(mapFile, 'utf8');
    const dead = [ 'feature_used', 'interaction' ].filter((kind) =>
      new RegExp(`case\\s+'${kind}'`).test(source),
    );
    expect(
      dead,
      `map.ts 里还留着 ${dead.join(', ')} 的死分支 ⇒ 客户端零发射 ⇒ 永远走不到。`,
    ).toEqual([]);
  });
});
