/**
 * src/server/__tests__/session-identity.test.ts
 *
 * v1.0.32 / plan 070 W0 —— **会话身份的唯一来源**。
 *
 * ## W0 做什么 / 不做什么
 *
 * ✅ 做：建立 `session-identity.ts` 作为**唯一**的解析 / 构造 / 映射来源，
 *   并把「CEO 前缀的判断」与「key ⇄ 文件路径的映射」全部收敛到它
 *   （原先 `pi-runtime.getSessionFile`、`token-count.resolveSessionFile`、
 *   `pi-runtime.sessionKeyToEmployeeId` 三处各写各的）。
 * ❌ **不做**：不切换任何调用方（后端切 W2、前端切 W3）⇒ **行为零变化**。
 *
 * ## 守卫为什么长这样
 *
 * ⭐ **G-S6 是「基线快照」而不是「要求归零」**：
 * 身份统一要动 100+ 处调用点，W0 阶段不可能归零 ⇒ 守卫先把**当前特判点数量**
 * 冻住（不许增长），等 W3/W4 再逐步降到 0。
 * ⇒ 否则守卫要么长期红（无法判定），要么一上来就要求大改（W0 就越界了）。
 *
 * ⭐ **剥注释**：静态计数必须先剥注释，否则「注释里解释为什么要消除拼接」
 *   那几行会被算进去 ⇒ 计数失真（fix-26 G7 假红、fix-27 G16 的同族坑）。
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildSessionKey,
  isCanonicalSessionKey,
  legacySessionFileCandidates,
  legacySessionFileFor,
  legacySessionKeyFromFileName,
  pickExistingSessionFile,
  legacySessionKeyOf,
  legacyEmployeeIdOf,
  normalizeSessionRef,
  parseSessionKey,
  sessionFileFor,
  SESSION_KEY_PREFIX,
} from '../session-identity';
import { stripComments } from './helpers/strip-comments';

const SERVER_DIR = join(import.meta.dir, '..');

function readServerSource(rel: string): string {
  return readFileSync(join(SERVER_DIR, rel), 'utf-8');
}

/** 递归列出 sidecar 源文件里「剥注释后仍命中 needle」的文件。 */
function scanServerSources(needle: string): string[] {
  const offenders: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        walk(join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
        continue;
      }
      if (!entry.name.endsWith('.ts')) continue;
      const src = stripComments(readFileSync(join(dir, entry.name), 'utf-8'));
      if (src.includes(needle)) offenders.push(rel ? `${rel}/${entry.name}` : entry.name);
    }
  };
  walk(SERVER_DIR, '');
  return offenders;
}

/* ──────────────────────────────────────────────────────────────────────
 * G-S1：身份解析 / 映射**只有一处**
 * ────────────────────────────────────────────────────────────────────── */

describe('G-S1 — 会话 key ⇄ 文件路径的映射只能有一份实现', () => {
  test('⭐ pi-runtime.getSessionFile 必须委托 identity（不得自带映射分支）', () => {
    const src = stripComments(readServerSource('pi-runtime.ts'));
    const start = src.indexOf('export function getSessionFile');
    expect(start, '没找到 getSessionFile —— 实现搬家了？').toBeGreaterThan(-1);
    const body = src.slice(start, start + 1200);

    // ⭐⭐ CL-3 —— 现在委托 `legacySessionFileCandidates`（canonical + 老名字双读），
    //   最终仍落到 `legacySessionFileFor` ⇒ 两者都算「委托了 identity」。
    expect(
      body,
      'getSessionFile 没有委托 legacySessionFileFor/Candidates ⇒ 映射又变成第二份副本',
    ).toMatch(/legacySessionFile(Candidates|For)\(/);
    expect(
      body,
      'getSessionFile 里还有手抄的 `clawdao:ceo:` 分支 ⇒ 映射又变成第二份副本',
    ).not.toContain("startsWith('clawdao:ceo:')");
  });

  test('⭐ token-count.resolveSessionFile 必须委托 identity（副本的源头）', () => {
    const src = stripComments(readServerSource('token-count.ts'));
    const start = src.indexOf('export function resolveSessionFile');
    expect(start, '没找到 resolveSessionFile —— 实现搬家了？').toBeGreaterThan(-1);
    const body = src.slice(start, start + 1200);

    expect(body, 'resolveSessionFile 没有委托 legacySessionFileFor').toContain(
      'legacySessionFileFor(',
    );
    expect(
      body,
      'resolveSessionFile 里还有手抄的 `clawdao:ceo:` 分支 ⇒ 又变成第二份副本',
    ).not.toContain("startsWith('clawdao:ceo:')");
  });

  test('⭐ 全仓不得再出现「手抄 CEO 映射 / CEO 前缀判断」的其它副本', () => {
    // 除 identity 模块本身外，任何源文件都不该再自己判断 `clawdao:ceo:` 前缀。
    const offenders = scanServerSources("startsWith('clawdao:ceo:')").filter(
      (f) => f !== 'session-identity.ts',
    );
    expect(
      offenders,
      `这些文件还在自己判断 CEO 前缀（映射/解析必须走 identity）:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G-S1b：legacy 映射**行为一字不变**
 * ────────────────────────────────────────────────────────────────────── */

describe('G-S1b — legacy 布局的映射行为必须与改动前逐字一致', () => {
  const dir = '/tmp/sessions';

  test('⭐ CEO key → <dir>/ceo/<id>.jsonl', () => {
    expect(legacySessionFileFor('clawdao:ceo:ceo-1792840261794-1', dir)).toBe(
      `${dir}/ceo/ceo-1792840261794-1.jsonl`,
    );
  });

  // ⭐⭐ CL-3（v1.0.40 修复）—— 员工文件名的冒号**必须转义**：
  //   `employee:<owner>.jsonl` 在 Windows 上是 ADS 语法 ⇒ open 必 ENOENT
  //   （真机：派工通道 100% 失败）。转义是**可逆**的（`%3A`），
  //   反解入口是 `legacySessionKeyFromFileName()`。
  test('⭐ 员工 key → <dir>/employee%3A<id>.jsonl（老式 1:1，冒号已转义）', () => {
    expect(legacySessionFileFor('clawdao:employee:3549661b-a699', dir)).toBe(
      `${dir}/employee%3A3549661b-a699.jsonl`,
    );
  });

  test('⭐ 员工 per-session key → <dir>/employee%3A<owner>%3A<sid>.jsonl（053 形态，转义）', () => {
    expect(legacySessionFileFor('clawdao:employee:alex:sub-1', dir)).toBe(
      `${dir}/employee%3Aalex%3Asub-1.jsonl`,
    );
  });

  test('⭐⭐ CL-3 — 文件名反解回 key 必须逐字相同（列表/前端/绑定表零改动）', () => {
    expect(legacySessionKeyFromFileName('employee%3Aalex%3Asub-1.jsonl')).toBe(
      'clawdao:employee:alex:sub-1',
    );
    // 老名字（含冒号）也要能反解 —— macOS/Linux 上的历史文件仍在磁盘上。
    expect(legacySessionKeyFromFileName('employee:alex:sub-1.jsonl')).toBe(
      'clawdao:employee:alex:sub-1',
    );
  });

  test('⭐ 裸 id → <dir>/<id>.jsonl', () => {
    expect(legacySessionFileFor('some-bare-id', dir)).toBe(`${dir}/some-bare-id.jsonl`);
  });

  test('⭐ 旧形态 `clawdao:ceo`（无 id 段）→ <dir>/ceo.jsonl', () => {
    expect(legacySessionFileFor('clawdao:ceo', dir)).toBe(`${dir}/ceo.jsonl`);
  });

  test('⭐ 剥前缀语义也必须逐字不变（兼容期不可与结构化解析混用）', () => {
    expect(legacySessionKeyOf('ceo:1792840261794-1')).toBe('clawdao:ceo:1792840261794-1');
    expect(legacySessionKeyOf('alex')).toBe('clawdao:employee:alex');
    expect(legacyEmployeeIdOf('clawdao:ceo:1792840261794-1')).toBe('ceo:1792840261794-1');
    expect(legacyEmployeeIdOf('clawdao:employee:alex')).toBe('alex');
    // ⭐ 兼容期语义：只整体剥前缀，**不**拆 sessionId 段。
    expect(legacyEmployeeIdOf('clawdao:employee:alex:sub-1')).toBe('alex:sub-1');
    expect(legacyEmployeeIdOf('bare')).toBe('bare');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G-S3'：旧形态解析出来的 sessionId 必须与新体系对得上
 * ────────────────────────────────────────────────────────────────────── */

describe('G-S3 — 旧形态必须能归一化成同一个 sessionId', () => {
  test('⭐ `clawdao:ceo:<id>` ⇒ sessionId=<id> / owner=ceo', () => {
    const ref = normalizeSessionRef('clawdao:ceo:ceo-1792840261794-1');
    expect(ref).not.toBeNull();
    expect(ref!.sessionId).toBe('ceo-1792840261794-1');
    expect(ref!.ownerId).toBe('ceo');
    expect(ref!.role).toBe('ceo');
  });

  test('⭐ `clawdao:employee:ceo:<id>` ⇒ 同一个 sessionId（CEO 的员工形态）', () => {
    const ref = normalizeSessionRef('clawdao:employee:ceo:ceo-1792840261794-1');
    expect(ref).not.toBeNull();
    expect(ref!.sessionId).toBe('ceo-1792840261794-1');
    expect(ref!.ownerId).toBe('ceo');
  });

  test('⭐ `clawdao:employee:<owner>` ⇒ sessionId=owner（历史整体承接为一个会话）', () => {
    const ref = normalizeSessionRef('clawdao:employee:alex');
    expect(ref!.sessionId).toBe('alex');
    expect(ref!.ownerId).toBe('alex');
    expect(ref!.role).toBe('employee');
  });

  test('⭐ `clawdao:employee:<owner>:<sid>` ⇒ owner 含 ":" 时按**第一个**冒号切', () => {
    const ref = normalizeSessionRef('clawdao:employee:ceo:ceo-1792458656569-15');
    expect(ref!.ownerId).toBe('ceo');
    expect(ref!.sessionId).toBe('ceo-1792458656569-15');
  });

  test('⭐ 裸 `ceo:<x>` / `ceo-<x>` 都能还原成 CEO 的 sessionId', () => {
    expect(normalizeSessionRef('ceo:1792840261794-1')!.sessionId).toBe('ceo-1792840261794-1');
    expect(normalizeSessionRef('ceo-1792840261794-1')!.sessionId).toBe('ceo-1792840261794-1');
    expect(normalizeSessionRef('ceo-1792840261794-1')!.role).toBe('ceo');
  });

  test('⭐ 空 / null 一律解析失败（不许返回半个 ref）', () => {
    expect(normalizeSessionRef('')).toBeNull();
    expect(normalizeSessionRef(null)).toBeNull();
    expect(normalizeSessionRef(undefined)).toBeNull();
    expect(normalizeSessionRef('   ')).toBeNull();
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G-S4：新形态的 key **不含 owner**
 * ────────────────────────────────────────────────────────────────────── */

describe('G-S4 — 新形态 sessionKey 必须是「不含 owner」的薄壳', () => {
  test('⭐ buildSessionKey 只拼 sessionId', () => {
    const key = buildSessionKey('01a16d9c-2fc1-735d-b676-1bdb943ebf82');
    expect(key).toBe(`${SESSION_KEY_PREFIX}01a16d9c-2fc1-735d-b676-1bdb943ebf82`);
    expect(key, 'key 里不许出现 owner（owner 变了 key 不能变）').not.toContain('ceo');
  });

  test('⭐ 新形态解析出的 ownerId 为 null（要从索引反查，不许猜）', () => {
    const ref = normalizeSessionRef(buildSessionKey('abc'));
    expect(ref!.sessionId).toBe('abc');
    expect(ref!.ownerId, '薄壳里没有 owner ⇒ 必须留空等索引反查').toBeNull();
    expect(ref!.role).toBeNull();
  });

  test('⭐ parseSessionKey 只认新形态（认不出返回 null，不许静默通过）', () => {
    expect(parseSessionKey(buildSessionKey('abc'))).toEqual({ sessionId: 'abc' });
    expect(parseSessionKey('clawdao:ceo:abc')).toBeNull();
    expect(parseSessionKey('clawdao:employee:abc')).toBeNull();
    expect(parseSessionKey('clawdao:session:')).toBeNull();
    expect(isCanonicalSessionKey(buildSessionKey('abc'))).toBe(true);
    expect(isCanonicalSessionKey('clawdao:ceo:abc')).toBe(false);
  });

  test('⭐ 新布局路径 = <dir>/<ownerId>/<sessionId>.jsonl', () => {
    const file = sessionFileFor({ sessionId: 'sess-1', ownerId: 'ceo' }, '/tmp/sessions');
    expect(file).toBe('/tmp/sessions/ceo/sess-1.jsonl');
    // owner 未知时**不许瞎猜**路径。
    expect(sessionFileFor({ sessionId: 'sess-1', ownerId: null }, '/tmp/sessions')).toBeNull();
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G-S6：sidecar 侧 CEO 特判点**基线**（W0 冻结，不许增长；W4 目标 0）
 * ────────────────────────────────────────────────────────────────────── */

describe('G-S6 — sidecar 侧 CEO 特判点不许增长（plan 070 §6）', () => {
  /**
   * 基线值 = W0 完成时的真实特判点数量（剥注释后统计）。
   * ⭐ W3/W4 会把它逐步降到 0 —— 每次降下来都**下调**这个数字，
   *   让「不许增长」始终是**紧贴现状**的断言。
   */
  const BASELINE_CEO_SPECIAL_CASES = 3;

  test('⭐ CEO 特判点数量不得超过基线', () => {
    const offenders = scanServerSources('clawdao:ceo');
    expect(
      offenders.length,
      `CEO 特判点涨到 ${offenders.length} 个（基线 ${BASELINE_CEO_SPECIAL_CASES}）:\n` +
        offenders.join('\n') +
        '\n⇒ plan 070：新增 CEO 特判必须先问「这是身份问题还是能力问题？」',
    ).toBeLessThanOrEqual(BASELINE_CEO_SPECIAL_CASES);
  });
});
