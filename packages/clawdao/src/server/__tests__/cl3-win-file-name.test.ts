/**
 * src/server/__tests__/cl3-win-file-name.test.ts
 *
 * ⭐⭐ CL-3（Windows 兼容性 · P0）—— **会话文件名的跨平台可落盘性**。
 *
 * ## 事故（真机反馈原文）
 *
 * ```
 * 【员工回报 · 铁手 · 失败】 ENOENT: no such file or directory,
 *   open 'E:\DAO\亿检智能体\sessions\employee:cb8d275c-…:05427f20-….jsonl'
 * ```
 *
 * ⇒ Windows 上派工 100% 失败：`:` 是 ADS 分隔符，这个文件名**根本创建不出来**。
 *   而 POSIX（macOS/Linux）允许冒号 ⇒ 开发机上永远复现不了。
 *
 * ## 这些用例能证明什么 / 不能证明什么
 *
 * ✅ 能证明：生成的文件名在 **win32 规则下**合法（用自写字符表 + `path.win32`
 *   双重判定）、转义可逆、老名字仍能被读到、闸门在派工失败后交还交付权。
 * ❌ **不能**证明「在真 Windows 上跑通」 —— 本机是 macOS，
 *   真机验收必须上 Windows CI（见 `CL-3-回归用例.md` §R5）。
 *
 * @module __tests__/cl3-win-file-name
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  describeSessionWriteError,
  escapeSessionFileName,
  fileNameProblems,
  isWin32SafeFileName,
  legacyBaseFromSessionFileName,
  normalizeSessionFileName,
  SessionFileError,
  sessionFileNameForLegacyBase,
  unescapeSessionFileName,
} from '../session-filename';
import { assertFileNameWritableHere, writeSessionJsonlFile } from '../session-file';
import {
  employeeSessionKeyOf,
  legacySessionFileCandidates,
  legacySessionFileFor,
  legacySessionKeyFromFileName,
  legacyOwnerIdFromFileName,
  isLegacyEmployeeFileName,
  pickExistingSessionFile,
} from '../session-identity';
import { getDispatchState, markDispatched, markDispatchAttempted, resetDispatchState, revokeDispatched } from '../extensions/dispatch-state';
import {
  inflightCountOf,
  isActualDispatchFailure,
  maybeRevokeDeliveryGate,
} from '../extensions/dispatch-gate-degrade';

/* ──────────────────────────────────────────────────────────────────────
 * R1 —— 文件名归一：Windows 禁用字符必须全部消失
 * ────────────────────────────────────────────────────────────────────── */

describe('R1 — 文件名归一（Windows 禁用集 / 结尾点空格 / 保留名）', () => {
  const ILLEGAL = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];

  test('R1-a 每一个禁用字符都被转义（结果里一个都不许留）', () => {
    for (const ch of ILLEGAL) {
      const name = sessionFileNameForLegacyBase(`employee:a${ch}b`);
      for (const bad of ILLEGAL) {
        expect(name, `${ch} 转义后仍含 ${bad}：${name}`).not.toContain(bad);
      }
      expect(isWin32SafeFileName(name), `${name} 在 win32 上仍不安全`).toBe(true);
    }
  });

  test('R1-b 转义是**单射**（不同 key 不能撞同一个文件名）', () => {
    const keys = [
      'employee:a:1',
      'employee:a-1',
      'employee:a%3A1', // ✨ 字面量 `%3A` —— 不转义 `%` 就会与上一行撞车
      'employee:a_b',
      'employee:a b',
    ];
    const names = keys.map(sessionFileNameForLegacyBase);
    expect(new Set(names).size).toBe(keys.length);
  });

  test('R1-c 转义 ⇄ 反转义严格往返', () => {
    const raw = 'employee:<a>/b\\c|d?e*f"g"';
    expect(unescapeSessionFileName(escapeSessionFileName(raw))).toBe(raw);
    expect(legacyBaseFromSessionFileName(sessionFileNameForLegacyBase(raw))).toBe(raw);
  });

  test('R1-d 结尾的点 / 空格会被 Windows 静默吃掉 ⇒ 必须自己去掉', () => {
    // ⚠️ Windows 对「路径最后一段的结尾」会静默剥掉 `.` 与空格 ⇒
    //   写进去的名字和读出来的名字**不是同一个** ⇒ 归一必须先自己剥干净。
    expect(normalizeSessionFileName('name. . ')).toBe('name');
    expect(normalizeSessionFileName('name.')).toBe('name');
    expect(isWin32SafeFileName(normalizeSessionFileName('name. . '))).toBe(true);
    // 会话文件名永远以 `.jsonl` 结尾 ⇒ 中间的点/空格是合法的（不许误删）
    expect(sessionFileNameForLegacyBase('my name.')).toBe('my name..jsonl');
  });

  test('R1-e Windows 保留设备名要加前缀（con/nul/com1/lpt9 …）', () => {
    for (const reserved of ['con', 'prn', 'aux', 'nul', 'com1', 'lpt9', 'CON']) {
      const name = sessionFileNameForLegacyBase(reserved);
      expect(fileNameProblems(name), `${reserved} ⇒ ${name} 仍被判为保留名`).toEqual([]);
      expect(name.toLowerCase().startsWith('_')).toBe(true);
    }
  });

  test('R1-f 超长名字要截断且仍然唯一（同一输入永远同一名字）', () => {
    const long = `employee:${'x'.repeat(400)}`;
    const a = sessionFileNameForLegacyBase(long);
    const b = sessionFileNameForLegacyBase(long);
    expect(a).toBe(b);
    expect(a.length).toBeLessThanOrEqual(200);
    expect(a.endsWith('.jsonl')).toBe(true);
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * R2 —— 映身到会话 key：文件名 ⇄ sessionKey 必须严格互逆
 * ────────────────────────────────────────────────────────────────────── */

describe('R2 — 会话 key ⇄ 文件名（列表/前端/绑定表按 key 索引 ⇒ 必须零漂移）', () => {
  const dir = '/tmp/sessions';

  test('R2-a 派工任务会话：clawdao:employee:<owner>:<sid>', () => {
    const key = employeeSessionKeyOf('6f0f0b76-a2c2', '05427f20-7322');
    expect(key).toBe('clawdao:employee:6f0f0b76-a2c2:05427f20-7322');
    const file = legacySessionFileFor(key, dir);
    expect(basename(file)).toBe('employee%3A6f0f0b76-a2c2%3A05427f20-7322.jsonl');
    // 反解（pi-runtime.listAllSessionsFromDisk 的拼 key 路径）
    expect(legacySessionKeyFromFileName(basename(file))).toBe(key);
  });

  test('R2-b CEO 两类 key 行为**一字不变**（本来就不含冒号）', () => {
    expect(legacySessionFileFor('clawdao:ceo:ceo-1792840261794-1', dir)).toBe(
      `${dir}/ceo/ceo-1792840261794-1.jsonl`,
    );
    expect(legacySessionFileFor('clawdao:ceo', dir)).toBe(`${dir}/ceo.jsonl`);
  });

  test('R2-c 裸 id（老 UUID 会话）不变', () => {
    expect(legacySessionFileFor('9f1c-uuid', dir)).toBe(`${dir}/9f1c-uuid.jsonl`);
  });

  test('R2-d 生成的文件名在 path.win32 下不产生 ADS / 非法段', () => {
    const key = 'clawdao:employee:alex:sub-1';
    const winPath = require('node:path').win32.join('E:\\DAO\\亿检智能体\\sessions', basename(legacySessionFileFor(key, dir)));
    // win32 里 `:` 只允许出现在盘符位置（index 1）
    const colons = [...winPath].map((c, i) => (c === ':' ? i : -1)).filter((i) => i >= 0);
    expect(colons).toEqual([1]);
    expect(require('node:path').win32.basename(winPath)).toBe('employee%3Aalex%3Asub-1.jsonl');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * R3 —— 老文件名兼容读取（**升级不能把历史会话变成孤儿**）
 * ────────────────────────────────────────────────────────────────────── */

describe('R3 — 老文件名（含冒号的 `employee:<owner>.jsonl`）必须照旧读得到', () => {
  const dir = '/tmp/sessions';
  const key = 'clawdao:employee:alex:sub-1';

  test('R3-a 候选顺序：canonical 在前，老名字兜底', () => {
    expect(legacySessionFileCandidates(key, dir)).toEqual([
      `${dir}/employee%3Aalex%3Asub-1.jsonl`,
      `${dir}/employee:alex:sub-1.jsonl`,
    ]);
    // CEO / 无冒号名字不产生第二候选
    expect(legacySessionFileCandidates('clawdao:ceo:abc', dir)).toEqual([`${dir}/ceo/abc.jsonl`]);
  });

  test('R3-b 只有老文件存在 ⇒ 继续用老文件（**不改名、不迁移**）', () => {
    const picked = pickExistingSessionFile(legacySessionFileCandidates(key, dir), (p) =>
      p === `${dir}/employee:alex:sub-1.jsonl`,
    );
    expect(picked).toBe(`${dir}/employee:alex:sub-1.jsonl`);
  });

  test('R3-c 两者都存在 ⇒ 用 canonical（新名字优先，避免双写）', () => {
    const picked = pickExistingSessionFile(legacySessionFileCandidates(key, dir), () => true);
    expect(picked).toBe(`${dir}/employee%3Aalex%3Asub-1.jsonl`);
  });

  test('R3-d 都不存在 ⇒ 返回 canonical（新建时该用的名字）', () => {
    const picked = pickExistingSessionFile(legacySessionFileCandidates(key, dir), () => false);
    expect(picked).toBe(`${dir}/employee%3Aalex%3Asub-1.jsonl`);
  });

  test('R3-e 迁移器要认出老名字与新名字（否则老文件「消失」）', () => {
    expect(isLegacyEmployeeFileName('employee:alex.jsonl')).toBe(true);
    expect(isLegacyEmployeeFileName('employee%3Aalex.jsonl')).toBe(true);
    expect(isLegacyEmployeeFileName('9f1c-uuid.jsonl')).toBe(false);
    expect(legacyOwnerIdFromFileName('employee:alex.jsonl')).toBe('alex');
    expect(legacyOwnerIdFromFileName('employee%3Aalex.jsonl')).toBe('alex');
    expect(legacyOwnerIdFromFileName('ceo.jsonl')).toBeNull();
  });

  test('R3-f 真磁盘：老文件写在临时目录里也能被选中', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'cl3-'));
    try {
      const legacyFile = join(tmp, 'employee:alex:sub-1.jsonl');
      writeFileSync(legacyFile, '{"type":"session","id":"x"}\n', 'utf-8');
      const picked = pickExistingSessionFile(legacySessionFileCandidates(key, tmp));
      expect(picked).toBe(legacyFile);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * R4 —— 闸门降级路径（派工失败 ⇒ 交还交付权）
 * ────────────────────────────────────────────────────────────────────── */

describe('R4 — 派工失败后，「产出收权闸」必须交还交付权', () => {
  const SESSION = 'clawdao:ceo:ceo-test';

  test('R4-a 派工受理 ⇒ dispatched=true（跨回合保留）', () => {
    resetDispatchState(SESSION);
    markDispatched(SESSION);
    expect(getDispatchState(SESSION).dispatched).toBe(true);
    resetDispatchState(SESSION);
    expect(getDispatchState(SESSION).dispatched, '跨回合保留').toBe(true);
  });

  test('R4-b 派工**实际失败** ⇒ revokeDispatched 交还交付权', () => {
    resetDispatchState(SESSION);
    markDispatched(SESSION);
    revokeDispatched(SESSION);
    expect(getDispatchState(SESSION).dispatched).toBe(false);
  });

  test('R4-c ⭐ 不许把 `attempted` 一起撤掉（否则回到 fix-42 的死循环）', () => {
    resetDispatchState(SESSION);
    markDispatched(SESSION); // 同时置 attempted
    revokeDispatched(SESSION);
    expect(getDispatchState(SESSION).attempted).toBe(true);
  });

  // ── R4-d~f：判定纯函数（`dispatch-gate-degrade.ts`）────────────────────
  // ⭐ 这三条锁住的是「降级被拆出独立模块之后，判据**一字未变**」——
  //   拆分是为了不让 `dispatch-async.ts` 越过 §1 的 800 行硬阈值，不是为了改语义。

  test('R4-d `inflightCountOf` 只数**同一 CEO 会话**的在途单，且排除正在结算的这一单', () => {
    const inflight = [
      { dispatchId: 'd-1', sessionKey: SESSION },
      { dispatchId: 'd-2', sessionKey: SESSION },
      { dispatchId: 'd-3', sessionKey: 'clawdao:ceo:other' },
    ];
    expect(inflightCountOf(inflight, SESSION)).toBe(2);
    expect(inflightCountOf(inflight, SESSION, 'd-1'), '排除自己 ⇒ 只剩 1 单').toBe(1);
    expect(inflightCountOf(inflight, 'clawdao:ceo:nobody')).toBe(0);
    expect(inflightCountOf([], SESSION)).toBe(0);
  });

  test('R4-e 只有「实际失败」才算失败：被取代 / 排队中都不许降级', () => {
    expect(isActualDispatchFailure({ ok: true })).toBe(false);
    expect(isActualDispatchFailure({ ok: false })).toBe(true);
    expect(
      isActualDispatchFailure({ ok: false, superseded: true }),
      '被更新的一单取代 = CEO 自己派新的 ⇒ 预期结果，不算失败',
    ).toBe(false);
    expect(
      isActualDispatchFailure({ ok: false, queued: true }),
      '排队中（还没跑）⇒ 不算失败',
    ).toBe(false);
  });

  test('R4-f `maybeRevokeDeliveryGate`：有别的在途单 ⇒ 保持收权；无在途单 ⇒ 交还且不动 attempted', () => {
    resetDispatchState(SESSION);
    markDispatchAttempted(SESSION);
    markDispatched(SESSION);

    // ① 同会话还有别的单在跑 ⇒ **不**降级（产出归员工）
    const stillBusy = maybeRevokeDeliveryGate({
      sessionKey: SESSION,
      dispatchId: 'd-fail',
      report: { ok: false },
      inflight: [{ dispatchId: 'd-other', sessionKey: SESSION }],
    });
    expect(stillBusy).toBe(false);
    expect(getDispatchState(SESSION).dispatched, '还有在途单 ⇒ 保持收权').toBe(true);

    // ② 已无在途单（只剩自己）⇒ 真正降级
    const degraded = maybeRevokeDeliveryGate({
      sessionKey: SESSION,
      dispatchId: 'd-fail',
      report: { ok: false },
      inflight: [{ dispatchId: 'd-fail', sessionKey: SESSION }],
    });
    expect(degraded).toBe(true);
    expect(getDispatchState(SESSION).dispatched, '交还交付权').toBe(false);
    expect(getDispatchState(SESSION).attempted, '不许撤 attempted').toBe(true);

    // ③ 被取代 / 排队中 ⇒ 不降级（哪怕 dispatched 已经被显式置回 true）
    resetDispatchState(SESSION);
    markDispatched(SESSION);
    expect(
      maybeRevokeDeliveryGate({
        sessionKey: SESSION,
        dispatchId: 'd-sup',
        report: { ok: false, superseded: true },
        inflight: [],
      }),
    ).toBe(false);
    expect(getDispatchState(SESSION).dispatched, '被取代 ⇒ 保持收权').toBe(true);
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * R5 —— 写盘前可诊断错误（不许再抛裸 ENOENT）
 * ────────────────────────────────────────────────────────────────────── */

describe('R5 — 写盘失败必须是**可诊断**错误（不是裸 ENOENT）', () => {
  test('R5-a 非法文件名 ⇒ SessionFileError{code=SESSION_FILE_NAME_NOT_PORTABLE}', () => {
    const file = 'E:\\DAO\\亿检智能体\\sessions\\employee:cb8d:0542.jsonl';
    const err = describeSessionWriteError(file, Object.assign(new Error("ENOENT: no such file or directory, open 'x'"), { code: 'ENOENT' }));
    expect(err).toBeInstanceOf(SessionFileError);
    expect(err.code).toBe('SESSION_FILE_NAME_NOT_PORTABLE');
    expect(err.causeCode).toBe('ENOENT');
    // 消息必须一次讲清四件事：路径 / 平台 / 文件名问题 / 下一步
    expect(err.message).toContain(file);
    expect(err.message).toContain('平台：');
    expect(err.message).toContain('文件名问题：');
    expect(err.message).toContain('下一步：');
    expect(err.message).toContain('这不是「文件被删了');
  });

  test('R5-b 文件名合法但 IO 失败 ⇒ 分类为 SESSION_FILE_WRITE_FAILED（不误导成命名问题）', () => {
    const err = describeSessionWriteError(
      '/x/sessions/employee%3Aa%3Ab.jsonl',
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    );
    expect(err.code).toBe('SESSION_FILE_WRITE_FAILED');
    expect(err.message).toContain('EACCES');
    expect(err.message).not.toContain('文件名问题：');
  });

  test('R5-c ⭐ POSIX 上**不许**因冒号抛错（否则升级就把 mac/Linux 老用户挡在门外）', () => {
    // 本机就是 POSIX；若这里抛错，说明「修 Windows」变成了「弄坏 mac」
    expect(() => assertFileNameWritableHere('/tmp/sessions/employee:a:b.jsonl')).not.toThrow();
  });

  test('R5-d win32 上写前就抛（**模拟 process.platform**，非真 Windows）', () => {
    const desc = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      expect(() => assertFileNameWritableHere('E:\\sessions\\employee:a:b.jsonl')).toThrow(
        SessionFileError,
      );
      expect(() => writeSessionJsonlFile('E:\\sessions\\employee:a:b.jsonl', 'x')).toThrow(
        /无法创建|SESSION_FILE_NAME_NOT_PORTABLE|会话文件名在 Windows 上/,
      );
      // 归一后的名字在 win32 上必须**能**写（不抛）
      expect(() =>
        assertFileNameWritableHere('E:\\sessions\\employee%3Aa%3Ab.jsonl'),
      ).not.toThrow();
    } finally {
      Object.defineProperty(process, 'platform', desc);
    }
  });
});
