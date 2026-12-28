/**
 * plan112-no-parallel-duplicate-work.test.ts — v1.0.34 / plan 112 守卫
 *
 * ## 这个文件钉住什么（2026-11-12 真机取证）
 *
 * 老板会话「请使用 ffmpeg-skill ，按照 PPT风格…」派工后，
 * **CEO 与员工并行做了同一件事**。
 *
 * ⭐⭐⭐ **取证结论（与最初的猜测不同，必须如实记）**：
 *
 * | 猜测 | 真相 | 证据 |
 * |---|---|---|
 * | 「产出收权闸失效了」 | ⛔ **闸门是有效的** —— CEO 那一轮**唯一的** `write` 被拦了 | CEO 会话 L136（09:54:13 拦下 `write`） |
 * | 「CEO 写进了员工的目录」 | ⛔ **没有** —— `ppt-share-bizdev/` 里的写入**全是员工**的 | 员工会话 idx 71/75/91/115/137/147/155/159 |
 * | 「CEO 产出了第二套交付物」 | ⛔ **没有** —— CEO 目录里 14 个脚本全是 `cp` 的模板副本（mtime 全是 17:29 = staging 那一刻） | `ls -la outputs/ppt-share-enterprise/scripts/` |
 *
 * ⇒ ⭐ **真正重复的是「投入」而不是「产出」**：CEO 在等待期间
 * **把模板脚本、ASR、字幕全读了一遍**，为「自己实现同一条管线」做规划
 * ⇒ **白烧 25 分钟 + 几十万 token**（CEO 09:28:44 派工 → 09:54 被拦）。
 *
 * ⭐⭐⭐ **真根因（工具返回值自己写的）**：
 *
 * 派工工具的旧返回值写着：
 *
 * ```
 * ⏳ 完成后结果会自动回到这个会话（…）。
 * 你现在可以：① 先向用户说明「已派给 X，正在执行」；② **继续做不冲突的其它事**。
 * **不要**自己再写一份同样的交付物。
 * ```
 *
 * ⇒ CEO 建了**另一个目录**（`ppt-share-enterprise/` vs 员工的 `ppt-share-bizdev/`）
 * ⇒ **按它自己的读法，那确实「不冲突」** ⇒ 于是它理直气壮地开工了。
 *
 * ⭐⭐⭐⭐ **第二层根因**：CEO 为什么会觉得需要自己干？
 * ⇒ 它去**查文件系统**判断「员工是否还活着」（CEO 09:29:09 的原话：
 * 「No activity from the employee yet」）⇒ 员工**刚**派了 25 秒，本来就还没产出
 * ⇒ CEO 得出「员工死了」的错误结论 ⇒ 决定自己干。
 *
 * ⇒ **修法（提示词层 + 工具返回值层，不加硬拦截）**：
 *
 * | # | 修什么 |
 * |---|---|
 * | ① | 派工返回值补 `startedAt`（CEO 判断员工死活的事实依据） |
 * | ② | ⛔ 删掉「**继续做不冲突的其它事**」这句邀请 |
 * | ③ | 明确「**回报会自动回来把你叫醒**」（plan 112 已实现） |
 * | ④ | ⛔ 明确禁止「用查文件系统 / 查进程判断员工死活」 |
 * | ⑤ | ⛔ 明确禁止「为同一件事做规划 / 预研」 |
 * | ⑥ | 两侧提示词（sidecar 权威 / FE 镜像）同步写清「派工之后 = 等回报」 |
 *
 * ⭐ **为什么不做「硬拦截 bash 写盘」**：CEO 的合法动作里也有 staging
 * （11:23 它把源片 cp 进 `video/`、把模板 cp 进 `outputs/ppt-share-style/`，
 * **正是为了让员工能找到路径**）⇒ 拦 `cp`/`mkdir` 会打断合法协作；
 * 且重复劳动在真机里**全是读**（读是合法的验收动作）⇒ 工具层**拦不住**。
 * ⇒ 只能让 CEO **知道**该等 ⇒ 提示词 + 工具返回值是正解。
 *
 * | 守卫 | 环节 | 旧代码下必须红 |
 * |---|---|---|
 * | G1 | 派工返回值带 `startedAt` | ✅ 红 |
 * | G2 | ⭐ 旧漏洞文案「继续做不冲突的其它事」必须消失 | ✅ 红 |
 * | G3 | 必须说「回报…把你叫醒」 | ✅ 红 |
 * | G4 | 必须禁止「查文件系统 / 查进程」判断员工死活 | ✅ 红 |
 * | G5 | 必须禁止「为同一件事做规划 / 预研」 | ✅ 红 |
 * | G6 | sidecar 纪律 0-b「派工之后 = 等回报」 | ✅ 红 |
 * | G7 | FE 提示词同步（两侧不许漂移） | ✅ 红 |
 *
 * @module server/__tests__/plan112-no-parallel-duplicate-work
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripComments } from './helpers/strip-comments';
import { renderDispatchSuccessMessage } from '../extensions/dispatch-message';

const SERVER_DIR = join(import.meta.dir, '..');
/** ⭐ 从 `packages/clawdao/src/server/__tests__/` 上溯到 `packages/` ⇒ 跨包读 web 源码。 */
const PACKAGES_DIR = join(SERVER_DIR, '..', '..', '..');

function readSrc(path: string): string {
  return readFileSync(path, 'utf-8');
}

/** 派工工具的实现（权威侧）。 */
const dispatchSrc = stripComments(
  readSrc(join(SERVER_DIR, 'extensions', 'dispatch-to-employee.ts')),
);
/** sidecar 的 CEO 角色提示词（**权威** —— plan 071 W2 起角色段归侧写）。 */
const sidecarPromptSrc = stripComments(
  readSrc(join(SERVER_DIR, 'prompt', 'system-prompt.ts')),
);
/** 前端 CEO 提示词（镜像）。 */
const webPromptSrc = stripComments(
  readSrc(join(PACKAGES_DIR, 'web', 'src', 'services', 'pi', 'ceoSystemPrompt.ts')),
);

/**
 * ⭐⭐ **CEO 真正拿到的那段回话**（行为级断言的对象）。
 *
 * ⭐ 为什么不再只扫源码：这段文案是**行为** —— CEO 拿到什么就照着做
 * ⇒ 必须断言**渲染结果**，而不是「源码里有没有这句话」。
 */
const RENDERED = renderDispatchSuccessMessage({
  employeeName: 'Jobs',
  employeeId: 'fae65bed-0d04-4ca2-8235-4f02029f3962',
});

describe('G1 — 派工返回值必须带 startedAt', () => {
  test('⭐ CEO 判断「员工还活着吗」需要这个事实，而不是去查文件系统', () => {
    expect(dispatchSrc).toContain('startedAt: new Date().toISOString()');
  });

  test('⭐ 派工调用点必须真的把它传给渲染器', () => {
    expect(dispatchSrc).toContain('startedAt: new Date().toISOString(),');
  });
});

describe('G2 — ⭐ 旧漏洞文案必须消失（**行为级**：断言 CEO 真正拿到的回话）', () => {
  test('⛔「继续做不冲突的其它事」这句话必须不在**渲染结果**里', () => {
    // ⭐ 这正是 CEO 钻的漏洞：它建了**另一个目录** ⇒ 按它的读法「不冲突」。
    expect(RENDERED).not.toContain('不冲突');
  });

  test('⛔ 源码里也不许再有同款邀请', () => {
    expect(dispatchSrc).not.toContain('继续做**不冲突**的其它事');
  });

  test('⛔ FE 提示词里也不许再有同款邀请', () => {
    expect(webPromptSrc).not.toContain('继续做**不冲突**的其它事');
  });
});

describe('G3 — 必须说「回报会自动回来把你叫醒」（行为级）', () => {
  test('⭐ 派工回话必须写明回报会自动唤醒（plan 112 的能力要说出来）', () => {
    expect(RENDERED).toContain('自动回到这个会话');
    expect(RENDERED).toContain('把你叫醒');
  });

  test('⭐ 必须让 CEO「结束本回合」（而不是「继续做别的」）', () => {
    expect(RENDERED).toContain('结束本回合');
  });
});

describe('G4 — 必须禁止「查文件系统 / 查进程」判断员工死活（行为级）', () => {
  test('⭐ 派工回话必须明确禁止', () => {
    expect(RENDERED).toContain('不要用「查文件系统 / 查进程');
    expect(RENDERED).toContain('判断员工是否还活着');
  });

  test('⭐ sidecar 纪律里也必须写清', () => {
    expect(sidecarPromptSrc).toContain('查文件系统 / 查进程');
    expect(sidecarPromptSrc).toContain('判断员工是否还活着');
  });
});

describe('G5 — 必须禁止「为同一件事做规划 / 预研」（行为级）', () => {
  test('⭐ 派工回话必须明确禁止', () => {
    expect(RENDERED).toContain('不要为「同一件事」做规划 / 预研');
  });

  test('⭐ sidecar 纪律里也必须写清', () => {
    expect(sidecarPromptSrc).toContain('不要在等待期间做「同一件事」的规划 / 预研');
  });
});

describe('G5b — 「上一单被取代」的口径必须保留（plan 093 回归护栏）', () => {
  test('⭐ 有取代时必须如实告诉模型', () => {
    const msg = renderDispatchSuccessMessage({
      employeeName: 'Jobs',
      employeeId: 'x',
      superseded: [{ dispatchId: 'old-1', taskTitle: '旧活' }],
    });
    expect(msg).toContain('上一单已被终止');
    expect(msg).toContain('旧活');
  });

  test('⭐ 没有取代时不许出现「已被终止」', () => {
    expect(RENDERED).not.toContain('已被终止');
  });
});

describe('G6 — sidecar 纪律 0-b「派工之后 = 等回报」', () => {
  test('⭐ 权威提示词必须有这条纪律', () => {
    expect(sidecarPromptSrc).toContain('0-b.');
    expect(sidecarPromptSrc).toContain('派工之后 = 等回报');
  });

  test('⭐ 必须说「结束本回合」（而不是「继续做别的」）', () => {
    expect(sidecarPromptSrc).toContain('结束本回合');
  });
});

describe('G7 — 两侧提示词不许漂移', () => {
  test('⭐ FE 的 CEO_DISPATCH_STRATEGY 必须同步（派工之后 = 等回报）', () => {
    expect(webPromptSrc).toContain('派工之后 = 等回报');
  });

  test('⭐ FE 也必须禁止「查文件系统判断员工死活」', () => {
    expect(webPromptSrc).toContain('判断员工是否还活着');
  });

  test('⭐ FE 也必须禁止「为同一件事做规划 / 预研」', () => {
    expect(webPromptSrc).toContain('做「同一件事」的规划 / 预研');
  });

  test('⭐ 两侧都必须在说「回报会把你叫醒」（否则 FE 侧是空话）', () => {
    expect(webPromptSrc).toContain('把你叫醒');
  });
});
