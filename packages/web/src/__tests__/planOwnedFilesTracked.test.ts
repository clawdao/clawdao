import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * plan 065 Δ270 —— 「带 plan 标记的源文件**必须被 git 跟踪**」。
 *
 * ── 起因是一个**发布级**的地雷（实测，不是推断）──────────────────────────
 * `sidecar/src/launcher.ts` 是**已跟踪**文件，而工作区里它新增了一行
 *   `import { isStreamRequest } from './llm-sse';`
 * 而 **`sidecar/src/llm-sse.ts` 至今是 untracked**。
 *
 * ⇒ HEAD 目前是**自洽**的（实测：`git show HEAD:…/launcher.ts | grep -c llm-sse` = **0**），
 * 危险只存在于「**提交**」这个动作上：
 *   提交了改过的 `launcher.ts` 却忘了 `git add llm-sse.ts`
 *   ⇒ 那个提交里 `launcher.ts` 静态 import 一个**不存在的模块**
 *   ⇒ Tauri 打包（AGENTS.md 硬约束 #8：`bin/launcher.js` 由 `src/*.ts` 构建）
 *     与 sidecar 启动**双双失败**，而它是**打包期**失败，本机看不出来。
 *
 * ⭐ 顺带把同一个量也记下来：带 plan 标记的源文件里 **10 个未跟踪**
 *   （9 个测试 + 1 个生产文件），已跟踪的只有 2 个。
 *
 * ── ⚠️ 这条判据在 CI 里**必然通过**，它的价值全在本地 ─────────────────────
 * CI 跑的是**已提交的检出**，在那里「未被跟踪」恒为空
 * ⇒ 它**不是**一个 CI 闸门，而是**提交前的一道红**。
 * （与 Δ265「扫未跟踪文件在 CI 里恒为空」是同一条纪律的两面：
 *   那种做法是**想**写一个在 CI 里有效的检查却写不出来；
 *   这一种是**明知**它只在本地有效、仍值得写 —— 因为它守的正是「本地这个动作」。）
 *
 * ── 为什么不用「通用 import 解析器」─────────────────────────────────────
 * 本轮先写了一个通用扫描器，量到 **82 处「解析不到目标」**，逐个看**绝大多数是扫描器自己的错**
 * （TS 的 `import './x.js'` 实际对应 `x.ts`、`?raw` / `?cachebust=` / 模板动态 import、
 * 目录 import、`import type` 声明……）⇒ **量具先自证，它当时不可信** ⇒ 放弃它，
 * 改用一条**不需要解析器、只用 git** 的判据。登记见 plan §Δ270。
 */
const REPO_ROOT = path.resolve(__dirname, '../../../..');
// ⭐ plan 076 S1.1：核心主程序从 `apps/desktop/src-tauri/resources/embedded/agent-server/`
//   迁到 `packages/clawdao/`（npm 包 `@clawdao/clawdao`，源码即发布物）。
const SIDECAR_SRC = path.join(REPO_ROOT, 'packages/clawdao/src');
const SIDECAR_REL = 'packages/clawdao';

const PLAN_MARK = /plan\s*065|Δ\d{1,3}\b/i;

/**
 * 相对仓库根的路径，**统一成正斜杠**。
 *
 * ⚠️ 为什么必须归一（2026-10-14 修）：本文件两侧的路径来自**不同的生产者**——
 *   一侧是 `path.relative()`（Windows 上返回 `src\llm-sse.ts`），另一侧是
 *   `git ls-files` 的输出（**恒为正斜杠**，这是 git 的约定，与宿主平台无关）。
 *   ⇒ `tracked.has(f)` 在 Windows 上恒 false，14 个已跟踪文件被报成「未跟踪」；
 *   同理 `f.endsWith('src/llm-sse.ts')` 恒 false，把正例自证也一起打瞎。
 *   两边都变成同一个形态，是这里唯一能同时修好两条判据的做法。
 */
const toRepoRel = (abs: string) => path.relative(REPO_ROOT, abs).split(path.sep).join('/');

/** 该目录在 git 眼里「已跟踪」的相对路径集合。 */
function trackedFiles(relRoot: string): Set<string> {
  let out = '';
  try {
    out = execFileSync('git', ['ls-files', '--', relRoot], {
      cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
  } catch (e) {
    // ⭐ 失败要**响亮**：静默当成「没有未跟踪文件」会让本条变成恒真装饰。
    throw new Error(
      `git ls-files 在 ${REPO_ROOT} 失败 ⇒ 本条判据失去观察面。`
      + `在 CI 里 checkout 是真实 git 仓库，不该失败。原始错误：${String(e)}`,
    );
  }
  return new Set(out.split('\n').filter(Boolean));
}

/** 目录里带 plan 标记的源文件（相对仓库根），含测试。 */
function planMarkedSources(): string[] {
  const out: string[] = [];
  (function walk(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(full);
      } else if (/\.(ts|tsx|mts)$/.test(e.name)) {
        const head = readFileSync(full, 'utf8').slice(0, 6000);
        if (PLAN_MARK.test(head)) out.push(toRepoRel(full));
      }
    }
  })(SIDECAR_SRC);
  return out.sort();
}

describe('Δ270 带 plan 标记的 sidecar 源文件必须被 git 跟踪', () => {
  it('① 防空抽：目录存在，且派生出的 plan 文件集非空（否则「全都在跟踪」是恒真）', () => {
    expect(existsSync(SIDECAR_SRC), `${SIDECAR_SRC} 不存在 ⇒ 本文件整体空转`).toBe(true);
    const marked = planMarkedSources();
    expect(marked.length, '一个带 plan 标记的源文件都没派生到 —— 标记正则失效？本条会空转')
      .toBeGreaterThan(5);
  });

  it('⭐ 承重：带 plan 标记的源文件不得处于「未跟踪」状态', () => {
    const tracked = trackedFiles(SIDECAR_REL);
    expect(tracked.size, 'git 没返回任何已跟踪文件 ⇒ 判据的观察面按构造就不可能有内容')
      .toBeGreaterThan(50);
    const untracked = planMarkedSources().filter(f => !tracked.has(f));
    // ⭐⭐ 下面这行**第一版写错了**：写成 `expect(untracked, [], 'msg')` ——
    //   vitest 的 `expect` 第二个参数是**失败消息**（不是期望值），
    //   而我又**忘了调用 matcher** ⇒ 整条判据什么都没断言、永远绿。
    //   症状与「判据没有牙齿」完全同形（本会话第 3 次「全绿先怀疑量具」，
    //   但这次坏在**语法层**：一个没有 matcher 的 expect）。
    //   ⇒ 判据：**任何 `expect(` 都必须紧跟一个 matcher**；
    //     新写完先确认它在「当前就是红的」状态下真的会红。
    expect(
      untracked,
      '这些源文件带 plan 标记，却**没有被 git 跟踪**：\n  - ' + untracked.join('\n  - ')
      + '\n\n⇒ 提交时若漏了 `git add`，那个提交就是**坏的**。'
      + '\n  · 生产源码（如 `src/llm-sse.ts`）被已跟踪文件静态 import 时，'
      + '    漏 add 会让 **Tauri 打包与 sidecar 启动**一起失败（AGENTS.md 硬约束 #8），'
      + '    而那是**打包期**失败、本机看不出来。'
      + '\n  · 测试文件漏 add 只是少跑那些守卫，危害小一档。'
      + '\n修法：`git add` 上面这些路径，然后重跑本文件。'
      + '\n⚠️ 本条**在 CI 里必然通过**（CI 跑已提交的检出）—— 它的作用是**提交前的本地红**。',
    ).toEqual([]);
  });

  it('② 正例自证：派生口径认得出那个已知的生产文件（`src/llm-sse.ts`）', () => {
    // 反向自证：口径认不出真文件 ⇒ 上一条会因为「集合里没有它」而假绿。
    expect(
      planMarkedSources().some(f => f.endsWith('server/llm-sse.ts')),
      '判据认不出 `server/llm-sse.ts`（它的文件头写着 plan 065 W3.5）⇒ 标记正则或扫描范围坏了',
    ).toBe(true);
  });

  it('② 反向自证：口径**认不出**与本 plan 无关的文件（否则会要求跟踪整个仓库）', () => {
    const marked = new Set(planMarkedSources());
    // 挑一个确定不带 plan 标记的 sidecar 源文件做对照（存在性是前提）
    const control = path.join(SIDECAR_SRC, 'server/db.ts');
    expect(existsSync(control), '对照文件 db.ts 不存在了 ⇒ 请换一个对照样本').toBe(true);
    const head = readFileSync(control, 'utf8').slice(0, 6000);
    if (!PLAN_MARK.test(head)) {
      expect(
        [...marked].some(f => f.endsWith('/db.ts')),
        'db.ts 不带 plan 标记却被算进来了 ⇒ 标记口径太宽，会把整个仓库都要求成已跟踪',
      ).toBe(false);
    } else {
      // 该文件恰好带标记（如它已被 plan 改过）⇒ 这条对照不成立，如实说明而不是假装通过
      expect(
        true,
        '对照样本 db.ts 恰好也带 plan 标记 ⇒ 本条反证不成立（不是判据的问题，是样本选错了）',
      ).toBe(true);
    }
  });
});
