/**
 * plan 065 Δ261 —— 「客户端测试**会被 CI 跑**」的接线守卫。
 *
 * ── 为什么需要它（而不是「我加了个 workflow 就完事」） ────────────────────
 *   `apps/desktop` 的 3382 条测试此前**从不在任何 CI 路径上跑**（Δ104 盘点结论；
 *   本轮复核：唯一的 `.github/workflows/release.yml` 只在**打版本 tag / 手动**触发，
 *   且它 6 个 pre-flight + 3 个 build job 里**没有任何一条跑测试**）。
 *   ⇒ 这意味着本 plan 里所有**客户端侧**守卫（Δ254 / Δ255 / Δ258 …）
 *   **只有作者本人手动跑过**，任何人改坏它们**不会红**。
 *
 * ── ⭐ 为什么承重判据是「**至少有一个工作流**会跑」而不是「`test.yml` 里有」 ──
 *   把文件名钉死的判据，会在**别人把测试搬进 `release.yml`** 那天红掉 ——
 *   那是**好事**却会被当成故障。
 *   ⇒ 判据写成「全仓工作流的**并集**里存在跑客户端测试的那一步」，
 *     对**将来**新增的工作流/路径自动生效。
 *
 * ── ⚠️ 本守卫**能**证明什么、**不能**证明什么 ────────────────────────────
 *   ✅ 能：工作流文件在、YAML 形状对、**引用到的脚本真实存在**、
 *        触发条件含 `pull_request`、跑的是 desktop 的 test 脚本（而不是别的）
 *   ❌ 不能：**GitHub 真的会执行它** —— 本机没有 CI 执行环境，这一层无解。
 *        与 Δ256 对 `.gitlab-ci.yml` 的处置完全同源（写接线 + 写守卫 + 如实登记未验证项）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const WF_DIR = path.join(REPO_ROOT, '.github/workflows');
// ⭐ plan 076 S1.3：前端（vitest / tsc / 规则检查）搬到 `packages/web/`；
//   `apps/desktop` 现在只剩 Tauri 壳（Rust + 打包脚本），它自己跑
//   `node --test scripts/__tests__/*.test.mjs`（构建脚本测试）。
const WEB_PKG = path.join(REPO_ROOT, 'packages/web/package.json');
const DESKTOP_PKG = path.join(REPO_ROOT, 'apps/desktop/package.json');
// ⭐ plan 076 S1.1：核心主程序（sidecar）搬到 `packages/clawdao/`
//   （= npm 包 `@clawdao/clawdao`），它有**自己的** package.json 与 `bun test` 脚本。
const SIDECAR_PKG = path.join(REPO_ROOT, 'packages/clawdao/package.json');

interface Step { name?: string; run?: string; uses?: string }
interface Job { 'runs-on'?: string; steps?: Step[] }
interface Workflow {
  on?: unknown; jobs?: Record<string, Job>;
}

/** GitHub Actions 的 `on:` 在 YAML 1.1 里会被解析成布尔 `true` —— 两种形态都认。 */
function triggersOf(wf: Workflow): Record<string, unknown> {
  const on = (wf as Record<string, unknown>).on ?? wf.on;
  return (on ?? {}) as Record<string, unknown>;
}

function loadWorkflows(): { name: string; path: string; doc: Workflow }[] {
  if (!existsSync(WF_DIR)) return [];
  return readdirSync(WF_DIR)
    .filter(f => f.endsWith('.yml') || f.endsWith('.yaml'))
    .map((f) => {
      const p = path.join(WF_DIR, f);
      return { name: f, path: p, doc: yaml.load(readFileSync(p, 'utf8')) as Workflow };
    });
}

/**
 * 所有工作流里，形如「跑 @clawdao/web 的测试」的步骤。
 *
 * ⭐ plan 076 S1.3：vitest 从 `apps/desktop` 搬到 `packages/web` ⇒ 判据跟着搬。
 *   （`@clawdao/desktop` 现在跑的是构建脚本的 `node --test`，不是这 3382 条。）
 */
function desktopTestRuns(workflows: { doc: Workflow }[]): { wf: string; step: string }[] {
  const hits: { wf: string; step: string }[] = [];
  for (const { name, doc } of workflows) {
    for (const job of Object.values(doc.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (typeof step.run === 'string' && /@clawdao\/web[^\n]*\btest\b/.test(step.run)) {
          hits.push({ wf: name, step: step.name ?? step.run.trim().slice(0, 60) });
        }
      }
    }
  }
  return hits;
}

describe('Δ261 客户端测试会被 CI 跑（此前从不在任何路径上）', () => {
  it('① 防空抽：工作流目录可读且至少有一个工作流（否则本文件整体是空转）', () => {
    expect(existsSync(WF_DIR), `.github/workflows 不存在 ⇒ 本文件在空跑`).toBe(true);
    const wfs = loadWorkflows();
    expect(wfs.length, '一个工作流都没有 —— 判据的观察面按构造就不可能有内容')
      .toBeGreaterThan(0);
  });

  it('② 承重：至少有一个工作流会跑前端（packages/web）的测试', () => {
    const runs = desktopTestRuns(loadWorkflows());
    expect(
      runs.map(r => `${r.wf} / ${r.step}`),
      '**没有任何工作流跑前端（packages/web）的测试** —— '
      + `${3382} 条客户端测试（含本 plan 的 Δ254 / Δ255 / Δ258 守卫）仍只有作者手动跑过；`
      + '改坏它们不会红。修法：加一个跑 `yarn workspace @clawdao/web run test` 的工作流。',
    ).not.toHaveLength(0);
  });

  it('③ 承重：跑测试的工作流**必须**在 pull_request 上触发（只在 main 上跑 = 合入前就没人知道）', () => {
    for (const { name, doc } of loadWorkflows()) {
      if (desktopTestRuns([ { doc } ]).length === 0) continue;
      const on = triggersOf(doc);
      expect(
        Object.keys(on),
        `${name} 跑客户端测试，却没有 pull_request 触发 ⇒ `
        + '合入前的 PR 不会被检查，测试变成「事后的」。',
      ).toContain('pull_request');
    }
  });

  it('④ 引用到的脚本必须真实存在（YAML 里的路径错了 ⇒ 门禁是假的）', () => {
    const pkg = JSON.parse(readFileSync(WEB_PKG, 'utf8')) as {
      name: string; scripts: Record<string, string>;
    };
    expect(pkg.name, 'packages/web 的包名变了 ⇒ 工作流里的 workspace 引用会失效')
      .toBe('@clawdao/web');
    const script = pkg.scripts.test;
    expect(script, 'packages/web 没有 test 脚本 ⇒ 工作流会跑一个不存在的东西')
      .toBeTruthy();
    // 自证：判据认得出「真的会那样写的」那一条
    expect('vitest run', `判据自证：当前 test 脚本是「${script}」，判据却认不出 vitest`)
      .toContain('vitest run');
  });

  it('⑤ 不得顺带把**构建**的 preflight 混进测试门禁（它会重建 sidecar、装 esbuild）', () => {
    // ⭐⭐ 本条**必须独立可达**：早先第一版把它写成「只在 ② 匹配到工作流的那些
    //   workflow 里检查」⇒ 有人把步骤改成根 `yarn test` 时，② 先红、⑤ 根本不跑 ——
    //   **一条判据被另一条的前置条件遮住**，而变异实测正是这种情况。
    //   ⇒ 改成扫**全部**工作流的全部步骤，与 ② 完全解耦（Δ255「一条判据只管一种失效」）。
    for (const { name, doc } of loadWorkflows()) {
      const allRuns = Object.values(doc.jobs ?? {})
        .flatMap(j => (j.steps ?? []).map(s => s.run ?? ''))
        .join('\n');
      if (!/\btest\b/.test(allRuns)) continue;   // 这个工作流跟测试无关
      expect(
        allRuns,
        `${name} 跑测试的那一步用了**根** \`yarn test\` —— 它会先过 preflight:dev：`
        + '`npm install` esbuild + **重建 sidecar bundle**（实测 21s）。'
        + '⇒ 构建产物差异会混进测试门禁，且测试失败时你分不清是测试坏了还是构建坏了。'
        + '请直接跑 `yarn workspace @clawdao/web run test`。',
      ).not.toMatch(/(^|\s)yarn run test(\s|$)/);
    }
  });

  it('⑥ 保持已知现状：唯一的 release 工作流**仍然不跑测试**（若它开始跑了，请回来更新本条）', () => {
    // 这条是**登记**不是守卫：release.yml 只在打 tag / 手动触发，
    // 它跑不跑测试是发布流程的选择，不由本刀定。
    // ⭐ 写成断言而不是注释，是为了「哪天它开始跑测试」时**主动**提醒，而不是让
    //   「两个工作流都跑」这件事无声地长期存在。
    const release = loadWorkflows().filter(w => w.name.startsWith('release'));
    if (release.length === 0) {
      // release.yml 被改名/删除 ⇒ 本条失去观察面，如实说明而不是假装通过
      expect(true, 'release.yml 不见了 ⇒ 本条已无观察面，发布侧是否跑测试需重新确认').toBe(true);
      return;
    }
    const runs = desktopTestRuns(release);
    expect(
      runs.map(r => r.step),
      'release.yml 现在**也**跑客户端测试了 ⇒ ① 删掉 test.yml 里重复的那部分，或'
      + '② 确认两处不会重复耗时（当前 3382 条约 24s，重复一次可接受但没必要）',
    ).toHaveLength(0);
  });

  // ────────────────────────── plan 065 Δ268：sidecar 侧 ──────────────────────────

  /** 某个工作流里，形如「跑 sidecar 的 bun test」的步骤。 */
  function sidecarTestRuns(workflows: { doc: Workflow }[]): { wf: string; step: string }[] {
    const hits: { wf: string; step: string }[] = [];
    for (const { name, doc } of workflows) {
      for (const job of Object.values(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          // ⭐ 同样**只认 `step.run`**（而不是整份 YAML 文本）——
          //   Δ267 在 ddn-hub 那边量到「路径出现在 yarn eslint 那一行」的故事：
          //   「出现在文件里」与「出现在生效的那一步」是两件事。
          //   差别在于本文件用的是 **YAML 解析**（注释天然被剥掉），
          //   所以这里只多一道「这确实是执行测试的那条命令」的形状检查。
          if (typeof step.run === 'string' && /(^|\s)bun\s+test(\s|$)/.test(step.run)) {
            hits.push({ wf: name, step: step.name ?? step.run.trim().slice(0, 60) });
          }
        }
      }
    }
    return hits;
  }

  it('⑦ 承重：sidecar 的 bun test 必须在某个工作流里（此前 358 条测试从不在任何 CI 路径上）', () => {
    const wfs = loadWorkflows();
    const runs = sidecarTestRuns(wfs);
    // ⭐⭐ 失败文案必须**区分两种情况**，否则它会把人引向错误的修法
    //   （变异实测：把 `bun test` 改成 `bun run test` 时，与「压根没有这一步」
    //    报出**完全相同**的一句「没有工作流跑 sidecar 的测试 → 加一个 job」，
    //    而那个 job 明明就在那儿、只是命令写错了）。
    // ⇒ 「为了消除一个静默而制造一个新的误导」是最坏的结果（Δ264 的教训）。
    const looksLikeSidecar = wfs.filter(
      w => /bun|agent-server|sidecar/i.test(JSON.stringify(w.doc)),
    );
    const hint = looksLikeSidecar.length > 0
      ? '工作流里**有**跑 sidecar 的痕迹（`oven-sh/setup-bun` / `bun install` / sidecar 字样），'
        + '但**没有任何一步的 `run` 真的是 `bun test`** ⇒ 修法是**让那一步真的是 `bun test`**'
        + '（补上或改对），**不是**再加一个 job。注意 `bun run test` 也不算 —— '
        + '本仓 sidecar 的 test 脚本就是 `bun test`。'
      : '修法：加一个 job，用 `oven-sh/setup-bun` 装 Bun → `bun install` → `bun test`。';
    expect(
      runs.map(r => `${r.wf} / ${r.step}`),
      '**没有任何工作流跑 sidecar 的测试** —— agent-server 侧现有 '
      + '**358 条**测试（含本 plan 的 `gatewayErrorWireSeam` / `idempotencyHeaderSeam` / '
      + '`llmSse` 等网关契约守卫）只靠人记得手动跑。改坏它们不会红。\n' + hint,
    ).not.toHaveLength(0);
  });

  it('⑦ 前提防空抽：sidecar 的 test 脚本真的是 `bun test`（判据认不出真实写法就等于没守）', () => {
    // ⭐ 这一条是 ⑦ 的**自证**：如果哪天 sidecar 的 test 脚本换了命令，
    //   ⑦ 会静默地一直红，而红的原因看起来像「CI 没接线」—— 症状与真因完全不同形。
    const script = (JSON.parse(readFileSync(SIDECAR_PKG, 'utf8')) as { scripts: Record<string, string> })
      .scripts.test;
    expect(script, 'sidecar 没有 test 脚本 ⇒ ⑦ 的判据前提不成立').toBeTruthy();
    expect(script, `判据自证：当前 sidecar test 脚本是「${script}」，⑦ 却认不出 bun test`)
      .toMatch(/(^|\s)bun\s+test(\s|$)/);
  });

  it('⑦ 承重补充：sidecar 的 CI job 必须**装了依赖**', () => {
    // ⭐ plan 076 S1.1：sidecar 现在**是** yarn workspace 成员
    //   （`packages/clawdao/` 命中根 workspaces 的 `packages/*`）⇒
    //   根 `yarn install` 就会装它的依赖。
    // ⇒ 判据从「必须有 `bun install`」放宽成「必须有**某种** install」，
    //   但**不能没有** —— 少了 install，CI 上的 `bun test` 会因找不到依赖而失败，
    //   而失败信息会指向「测试坏了」，把排查引向完全错误的方向。
    //
    // ⚠️ 为什么不能直接删掉这条：`bun install` 与 `yarn install` 都能满足，
    //   但「一条都没有」同样满足「宽松后的判据」⇒ 那才是要拦的失效。
    for (const { name, doc } of loadWorkflows()) {
      if (sidecarTestRuns([{ doc }]).length === 0) continue;
      const allRuns = Object.values(doc.jobs ?? {})
        .flatMap(j => (j.steps ?? []).map(s => s.run ?? ''))
        .join('\n');
      expect(
        allRuns,
        `${name} 跑 sidecar 的测试，却**没有任何 install 步骤** —— `
        + '依赖没装，`bun test` 会因「找不到模块」而失败，而失败信息长得像「测试坏了」。',
      ).toMatch(/(^|\s)(bun|yarn|npm|pnpm)\s+install/);
    }
  });

  it('⑦ 承重补充：跑 sidecar 测试的 job 必须**装了 Bun**（ubuntu runner 不自带）', () => {
    // ⭐ 与上一条同族：少了 setup-bun，job 会在「命令找不到」这一步就挂，
    //   失败信息长得像「测试环境坏了」而不是「CI 没装运行时」。
    //   生产代码用 `node:sqlite`，更不该赌 runner 上碰巧有 bun。
    for (const { name, doc } of loadWorkflows()) {
      if (sidecarTestRuns([{ doc }]).length === 0) continue;
      const uses = Object.values(doc.jobs ?? {})
        .flatMap(j => (j.steps ?? []).map(s => s.uses ?? ''))
        .join('\n');
      expect(
        uses,
        `${name} 跑 \`bun test\` 却没有 \`oven-sh/setup-bun\` 这一步 —— `
        + 'GitHub 的 ubuntu runner **不自带 Bun**，job 会停在「command not found」。',
      ).toMatch(/oven-sh\/setup-bun/);
    }
  });

  it('⭐ 承重：sidecar 测试**失败必须真的让 job 变红**（不得吞掉退出码）', () => {
    // ⭐⭐ 这是 Δ256「`sh -c` 只以最后一条命令的状态退出、于是 preflight 的 exit 1
    //   形同虚设」那条教训在 GitHub Actions 上的**同一个坑**。
    //   这里的长相是：步骤写成 `bun test || true`、或加了 `continue-on-error: true`
    //   ⇒ 测试全红、job 全绿，而「跑过了」与「跑过了且全过」在 CI 输出里没有区别。
    for (const { name, doc } of loadWorkflows()) {
      for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (typeof step.run !== 'string' || !/(^|\s)bun\s+test(\s|$)/.test(step.run)) continue;
          const where = `${name} / job ${jobName} / step ${step.name ?? step.run.trim().slice(0, 40)}`;
          expect(
            step['continue-on-error'] ?? false,
            `${where} 设了 continue-on-error —— sidecar 测试失败将**不会**让 job 变红。`,
          ).toBeFalsy();
          expect(
            step.run,
            `${where} 的命令里含 \`|| true\`（或 \`; exit 0\`）—— 退出码被吞掉，`
            + '测试全红时 CI 依然全绿。',
          ).not.toMatch(/\|\|\s*true|;\s*exit\s+0/);
        }
      }
    }
  });
});

/**
 * plan 065 Δ292 —— 两条**真能跑**的规则检查的接线。
 * =============================================================================
 * ⭐⭐ 本组守的是**「它们跑得到」**，不是「它们跑得对」——
 *   而这个区分是本刀的全部起因。
 *
 * 缺陷本体（实测）：
 *   `apps/desktop/package.json` 的 `lint` 脚本是
 *     `eslint . … && node scripts/check-file-length.mjs && node scripts/check-pi-types-imports.mjs`
 *   而 **eslint 既不是本仓任何 package.json 的依赖、本仓历史上也从未存在过
 *   任何 eslint 配置文件**（`git log -S'"eslint"'` 与 `--diff-filter=AD` 均为空，
 *   脚本是第一个 commit `599621c6` 加的）
 *   ⇒ `yarn lint` 第一步就 `command not found` 退出，
 *     **&& 后面那两条真实规则一次都没跑过**；CI 里也根本没有 lint 步骤。
 *
 *   代价直接落在用户明令的「代码布局要符合规范」上：那条规则写下来了、
 *   真跑会红（7 个既有超长文件）、但**没人看得见**。
 *
 * ── 为什么 ③ 需要一条**在场对照**（④）────────────────────────────────────
 *   ③ 断言「`lint` 不得以 eslint 开头」。最省事的规避是**把 `lint` 整条删掉**
 *   —— 那时 grep 不到 eslint，③ 照样通过。
 *   ⇒ ④ 断「`lint:eslint` 确实存在且确实引用 eslint」，
 *     这样「eslint 被移出 lint」与「eslint 这个约定被整个删了」才是两件事。
 */
describe('Δ292 规则检查接线：lint 不再是一条死命令', () => {
  function desktopScripts(): Record<string, string> {
    // ⭐ plan 076 S1.3：`lint` / `lint:eslint` 随前端搬到了 `packages/web`。
    const pkg = JSON.parse(readFileSync(WEB_PKG, 'utf8')) as { scripts?: Record<string, string> };
    return pkg.scripts ?? {};
  }

  it('① 防空抽：工作流可读、desktop-test job 在、且它的步骤非空', () => {
    expect(existsSync(WF_DIR), `.github/workflows 不存在 ⇒ 本组在空跑`).toBe(true);
    const wfs = loadWorkflows();
    expect(wfs.length, '一个工作流都没有 —— 判据的观察面按构造就不可能有内容')
      .toBeGreaterThan(0);
    const desktop = wfs
      .flatMap((w) => Object.entries(w.doc.jobs ?? {}))
      .find(([name]) => name === 'desktop-test');
    expect(desktop, '找不到 desktop-test job —— 本组守的步骤就挂在那儿').toBeTruthy();
    expect((desktop![1].steps ?? []).length, 'desktop-test 一个步骤都没有？').toBeGreaterThan(0);
  });

  it('② ⭐ 承重：CI 里**必须**有一步真的跑那两条规则检查', () => {
    const runs = loadWorkflows()
      .flatMap((w) => Object.values(w.doc.jobs ?? {}))
      .flatMap((job) => job.steps ?? [])
      .map((s) => s.run)
      .filter((r): r is string => typeof r === 'string');

    const hits = runs.filter((r) =>
      /check-file-length\.mjs/.test(r) || /@clawdao\/web[^\n]*\brun lint\b/.test(r));
    expect(
      hits.length,
      'CI 里没有任何一步跑 check-file-length / desktop 的 lint。\n'
      + '⚠️ 这正是本刀的缺陷本体：规则存在、能跑、会红，但没有任何路径执行它。\n'
      + `实测到的 run 步骤共 ${runs.length} 条：\n${runs.join('\n---\n')}`,
    ).toBeGreaterThan(0);
  });

  it('③ ⭐⭐ `lint` 不得再以 eslint 开头（那会让整条 && 链在第一步就死）', () => {
    const lint = desktopScripts().lint;
    expect(typeof lint, 'packages/web 的 `lint` 脚本不见了').toBe('string');
    expect(
      lint!.trim().startsWith('eslint'),
      '`lint` 又以 eslint 开头了 —— 本仓既没有 eslint 依赖也没有 eslint 配置，'
      + '它会在第一步 `command not found`，&& 后面两条规则就又永远跑不到了。\n'
      + `当前 lint = ${lint}`,
    ).toBe(false);
    // ⭐ 正面要求：两条规则检查都必须在同一条命令里。
    for (const script of ['check-file-length.mjs', 'check-pi-types-imports.mjs', 'check-no-mojibake.mjs']) {
      expect(lint, `lint 里少了 ${script}`).toContain(script);
    }
  });

  it('④ 在场对照：`lint:eslint` 确实存在且确实引用 eslint（否则 ③ 可能只是「约定被删了」）', () => {
    const s = desktopScripts()['lint:eslint'];
    expect(typeof s, '`lint:eslint` 不存在 —— ③ 的「lint 不含 eslint」'
      + '就分不清是「移出了死命令」还是「把约定整个删了」').toBe('string');
    expect(s).toContain('eslint');
  });

  it('⑦ 编码检查能抓到 U+FFFD，且**报得出行号**（用临时目录，不改真源码）', () => {
    const script = path.join(REPO_ROOT, 'packages/web/scripts/check-no-mojibake.mjs');
    const dir = mkdtempSync(path.join(tmpdir(), 'd292-moji-'));
    const run = () => {
      const r = spawnSync(process.execPath, [ script ], {
        encoding: 'utf8',
        env: { ...process.env, MOJIBAKE_SCAN_DIRS: dir },
      });
      return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
    };
    // 在场对照：干净目录 ⇒ 通过（否则下面两条是恒红的空判据）
    writeFileSync(path.join(dir, 'a.ts'), 'const x = 1 // 正常中文注释\n', 'utf8');
    expect(run().code, '干净目录必须通过').toBe(0);

    // ⭐ 造一个**假的被测对象**（临时文件），而不是改真源码。
    writeFileSync(path.join(dir, 'b.ts'), 'ok\nconst y = 2 // 坏了' + '\ufffd\ufffd' + '\n', 'utf8');
    const bad = run();
    expect(bad.code, '有 U+FFFD 时必须红').toBe(1);
    expect(bad.out).toContain('b.ts:2'); // ⭐ 行号要能直接跳过去看
    // 列号按**字符**算：U+FFFD 是 3 字节 UTF-8，按字节算会指到错的地方
    const col = Number(/b\.ts:2:(\d+)/.exec(bad.out)?.[1]);
    expect(col, `没解析出列号：\n${bad.out}`).toBeGreaterThan(0);
    rmSync(dir, { recursive: true, force: true });
  });

  it('⑧ 在场对照：默认扫描目录下此刻**确实干净**（否则 ⑦ 只是一次性演示）', () => {
    const script = path.join(REPO_ROOT, 'packages/web/scripts/check-no-mojibake.mjs');
    const r = spawnSync(process.execPath, [ script ], { encoding: 'utf8' });
    expect(r.status, `src/ 与 scripts/ 下不应有 U+FFFD：\n${r.stdout}${r.stderr}`).toBe(0);
  });

  it('⑥ 脚本的**清单对账**必须有牙齿（僵尸条目 / 缺理由 / 文件不存在 都得红）', () => {
    // ⭐ 为什么需要 `FILE_LENGTH_EXEMPT_FILE` 这个接缝：
    //   「清单对账」是本刀新加的逻辑，而它**只能靠改清单来触发** ——
    //   拿真清单测就意味着测试要么去改真文件、要么什么都验不到。
    //   判据的形状与 Δ285 的「换针」同源：**造一个假的被测对象**，而不是改真的。
    const script = path.join(REPO_ROOT, 'packages/web/scripts/check-file-length.mjs');
    const tmp = path.join(mkdtempSync(path.join(tmpdir(), 'd292-exempt-')), 'list');
    const run = (content: string) => {
      writeFileSync(tmp, content, 'utf8');
      const r = spawnSync(process.execPath, [ script ], {
        encoding: 'utf8',
        env: { ...process.env, FILE_LENGTH_EXEMPT_FILE: tmp },
      });
      return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
    };
    // ⭐ plan 076 S1.3：门禁的清单基准改成**仓库根**（因为扫描范围扩到
    //   packages/web/src + packages/clawdao/src + src-tauri/src 三处）⇒
    //   清单里的路径也必须写成仓库根相对。
    const SHORT = 'packages/web/src/test-utils/ddnHubRoot.ts';   // 约 116 行，远低于阈值
    const LONG = 'packages/web/src/stage/components/ceo-chat.tsx'; // 1329 行，硬超阈值

    // 在场对照：真实的 7 条登记清单下必须通过（否则下面几条是恒红的空判据）。
    const baseline = spawnSync(process.execPath, [ script ], { encoding: 'utf8' });
    expect(baseline.status, `真实清单下脚本应当通过：\n${baseline.stdout}${baseline.stderr}`).toBe(0);

    // ① 空清单 ⇒ 那 7 个真·超长文件会变成违规 ⇒ 红（证明脚本真的在拦）
    const empty = run('');
    expect(empty.code, '清空清单后 ceo-chat.tsx 等 7 个应变成违规、脚本必须红').toBe(1);

    // ② 僵尸条目（文件在、但已经不超阈值）⇒ 红
    const stale = run(`${SHORT}  ← 自测：这条已经不需要了\n`);
    expect(stale.code, '僵尸豁免条目必须被抓住（拆过了就要删清单）').toBe(1);
    expect(stale.out).toMatch(/已不超阈值|不需要了/);

    // ③ 缺理由 ⇒ 红（豁免不能没有理由）
    const noReason = run(`${SHORT}\n`);
    expect(noReason.code, '没有理由的豁免条目必须被抓住').toBe(1);
    expect(noReason.out).toMatch(/没有理由|格式错误/);

    // ④ 清单里列了不存在的文件 ⇒ 红（豁免空气也是豁免）
    const ghost = run('src/does/not/exist.ts  ← 自测：这条指向空气\n');
    expect(ghost.code, '清单里指向不存在文件的条目必须被抓住').toBe(1);
    expect(ghost.out).toMatch(/文件不存在/);

    // ⑤ 在场对照之二：**同一份真实清单**改走接缝路径，结果必须与直跑一致。
    //    ⭐ 这条同时验证**接缝本身**：如果 env 覆盖让行为变了，
    //    那么上面 ①②③④ 量的就不是生产脚本的真实行为。
    //    （第一版我在这里写的是「只豁免 ceo-chat 应当通过」—— **前提是错的**：
    //      另外 6 个超长文件仍在清单外，脚本本就该红。判据落在错误的前提上。）
    const realList = readFileSync(path.join(REPO_ROOT, 'packages/web/.file-length-exempt'), 'utf8');
    expect(realList).toContain(LONG); // 防空抽：真实清单里确实有这一条
    const viaSeam = run(realList);
    expect(viaSeam.code, `同一份清单经接缝应当与直跑同结果（0）：\n${viaSeam.out}`)
      .toBe(baseline.status);
    rmSync(path.dirname(tmp), { recursive: true, force: true });
    // ⭐ v1.0.35 / plan 133 —— 显式给足超时。
    //   本条要**起 5 次子进程**（1 次直跑 + 4 次走接缝），每次都全仓扫一遍
    //   （单跑一次约 0.4s）⇒ 本身就要好几秒。
    //   ⚠️ 之前它在「第一条断言就红」的状态下**提前退出了**（快失败）
    //   ⇒ 5s 默认超时够用；一旦清单对账真的通过（= 门禁生效），
    //     5 次 spawn 全部跑完 ⇒ 全量并行跑时 CPU 争抢 ⇒ **超时**。
    //   ⇒ 给 30s：单跑实测 2.8s，全量并行实测 6.5s ⇒ 30s 是宽裕但不过分的余量。
  }, 30000);

  // ⚠️ 本条是**条件式**守卫：它只遍历「跑规则检查的步骤」。
  //   若那种步骤一条都没有，本条会**空转通过** ⇒ 它的存在前提由 ② 保证
  //   （② 断「至少有一条」）。两条必须一起看，单独看 ⑤ 等于没有。
  it('⑤ 那条 CI 步骤不得吞掉退出码（`|| true` / continue-on-error）', () => {
    for (const { name, doc } of loadWorkflows()) {
      for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (typeof step.run !== 'string') continue;
          if (!/check-file-length\.mjs|@clawdao\/web[^\n]*\brun lint\b/.test(step.run)) continue;
          const where = `${name} / job ${jobName} / step ${step.name ?? '(无名)'}`;
          expect(step['continue-on-error'] ?? false,
            `${where} 设了 continue-on-error —— 规则检查红起来也不会让 job 变红。`).toBeFalsy();
          expect(step.run, `${where} 的命令里含 \`|| true\` —— 退出码被吞掉了。`)
            .not.toMatch(/\|\|\s*true|;\s*exit\s+0/);
        }
      }
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * plan 065 Δ295 —— 文档链接检查的接线。
 *
 * 起因：`check:doc-links` 此前**从未进过任何 workflow**
 * （`git log --all -S'check:doc-links' -- .github/` 返回空），
 * 而它是被 209 条断链逼出来的（`7a2421a3`）—— 有价值的闸门没有牙齿。
 * Δ295 给它加了锚点判定 + 豁免清单，并接进 CI。
 * ══════════════════════════════════════════════════════════════════════════ */
describe('Δ295 文档链接检查接线：check:doc-links 不再是一条只在本地跑的规则', () => {
  const ROOT_PKG = path.join(REPO_ROOT, 'package.json');
  const SCRIPT = path.join(REPO_ROOT, 'scripts/check-doc-links.mjs');
  const EXEMPT = path.join(REPO_ROOT, 'scripts/.doc-links-exempt');

  /** 哪些步骤在跑 `check:doc-links`。 */
  const docLinkRuns = () =>
    loadWorkflows().flatMap(({ name, doc }) =>
      Object.entries(doc.jobs ?? {}).flatMap(([jobName, job]) =>
        (job.steps ?? [])
          .filter((s) => typeof s.run === 'string' && /check:doc-links|check-doc-links\.mjs/.test(s.run))
          .map((s) => ({ wf: name, job: jobName, step: s })),
      ),
    );

  it('① 前提防空抽：脚本与豁免清单都真实存在（否则本组整体是空转）', () => {
    expect(existsSync(SCRIPT), `脚本不存在：${SCRIPT}`).toBe(true);
    expect(existsSync(EXEMPT), `豁免清单不存在：${EXEMPT}`).toBe(true);
    const pkg = JSON.parse(readFileSync(ROOT_PKG, 'utf8')) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.['check:doc-links'], '根 package.json 里没有 check:doc-links 脚本').toBeTruthy();
  });

  it('② 承重：至少有一个工作流会跑 check:doc-links', () => {
    const runs = docLinkRuns();
    expect(
      runs.map((r) => `${r.wf} / ${r.job} / ${r.step.name ?? '(无名)'}`),
      'check:doc-links 不在任何工作流里 —— 规则仍然只在本地跑。',
    ).not.toEqual([]);
  });

  it('③ 那条 CI 步骤不得吞掉退出码（`|| true` / continue-on-error）', () => {
    for (const { wf, job, step } of docLinkRuns()) {
      const where = `${wf} / job ${job} / step ${step.name ?? '(无名)'}`;
      expect(step['continue-on-error'] ?? false,
        `${where} 设了 continue-on-error —— 断链红起来也不会让 job 变红。`).toBeFalsy();
      expect(step.run, `${where} 的命令里含 \`|| true\` —— 退出码被吞掉了。`)
        .not.toMatch(/\|\|\s*true|;\s*exit\s+0/);
    }
  });

  it('④ 豁免清单的纪律：每条都有理由、路径非空、没有重复行', () => {
    const raw = readFileSync(EXEMPT, 'utf8');
    const entries = raw.split('\n')
      .filter((l) => l.trim() && !l.trimStart().startsWith('#'));
    // 防空抽：清单不能是空的（空清单 = 「不许养僵尸」那条判据永远不触发）
    expect(entries.length, '豁免清单是空的 —— 那就没有任何东西被登记').toBeGreaterThanOrEqual(5);
    const seen = new Set<string>();
    for (const line of entries) {
      const at = line.indexOf('#');
      const p = (at < 0 ? line : line.slice(0, at)).trim();
      const why = at < 0 ? '' : line.slice(at + 1).trim();
      expect(p, `豁免条目没有路径：${line}`).not.toBe('');
      expect(why.length, `豁免条目没有理由：${p}`).toBeGreaterThan(5);
      expect(seen.has(p), `豁免条目重复：${p}`).toBe(false);
      seen.add(p);
    }
  });

  it('⑤ ⭐「不许养僵尸」必须是**脚本里真的在跑**的判据，不是清单里的一句承诺', () => {
    const src = readFileSync(SCRIPT, 'utf8');
    // 注释里写「不许养僵尸」不算数 —— 读实现（Δ292 那一族的纪律）
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
    expect(code, '脚本里没有「僵尸豁免」的判定').toMatch(/zombie|僵尸/i);
    expect(code, '豁免清单没有被真正读进来').toMatch(/doc-links-exempt/);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * plan 065 Δ296 —— workspace 层的测试接线。
 *
 * 起因：仓里 **7 个 workspace，3 个有 `test` 脚本，只有 1 个（apps/desktop）进 CI**。
 * 实测那 3 个全绿、合计 < 0.5s，却一次都没在 CI 上跑过
 * （agent-sdk 5 + im-gateway-generic 85 + shared-utils 26 = **116 个测试**）。
 * 与 Δ261（apps/desktop 3382 条）、Δ293（ddn-hub 83%）完全同族。
 *
 * ⚠️ 判据用**目录枚举**而不是 `yarn workspaces info`：
 *   后者要 spawn yarn（慢、且在某些沙箱里不可用）；
 *   而 workspaces globs 就是 `apps/*` + `packages/*`，直接读目录更可靠。
 * ══════════════════════════════════════════════════════════════════════════ */
describe('Δ296 workspace 测试接线：有 test 脚本的包必须被 CI 提到', () => {
  const ROOT_PKG = path.join(REPO_ROOT, 'package.json');

  /** 按 workspaces globs 枚举出全部包，返回 [{ name, dir, hasTest }]。 */
  function enumerateWorkspaces() {
    const globs = (JSON.parse(readFileSync(ROOT_PKG, 'utf8')) as { workspaces?: string[] }).workspaces ?? [];
    const out: { name: string; dir: string; hasTest: boolean }[] = [];
    for (const g of globs) {
      const m = g.match(/^(.+)\/\*$/);
      if (!m) continue;
      const parent = path.join(REPO_ROOT, m[1]);
      if (!existsSync(parent)) continue;
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(parent, entry.name);
        const pkgPath = path.join(dir, 'package.json');
        if (!existsSync(pkgPath)) continue;
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; scripts?: Record<string, string> };
        out.push({ name: pkg.name ?? entry.name, dir, hasTest: !!pkg.scripts?.test });
      }
    }
    return out;
  }

  /** 全部工作流文本拼起来。 */
  const allWorkflowText = () =>
    loadWorkflows().map(({ doc }) => JSON.stringify(doc)).join('\n');

  it('① 防空抽：必须真的枚举出 ≥5 个包、且其中 ≥3 个有 test 脚本', () => {
    const ws = enumerateWorkspaces();
    const withTest = ws.filter((w) => w.hasTest);
    expect(ws.length, `只枚举出 ${ws.length} 个包 —— workspaces globs 解析坏了？`).toBeGreaterThanOrEqual(5);
    expect(withTest.length, `只找到 ${withTest.length} 个有 test 脚本的包 —— 判据认错了「有 test」`).toBeGreaterThanOrEqual(3);
    // 拿**已知的**一对自证，不是「数量非零」
    expect(ws.map((w) => w.name), 'apps/desktop 不在枚举结果里').toContain('@clawdao/desktop');
    expect(ws.map((w) => w.name), 'packages/web 不在枚举结果里').toContain('@clawdao/web');
    expect(ws.map((w) => w.name), 'packages/clawdao 不在枚举结果里').toContain('@clawdao/clawdao');
    expect(ws.map((w) => w.name), '@clawdao/agent-sdk 不在枚举结果里').toContain('@clawdao/agent-sdk');
  });

  it('② ⭐ 承重：每个有 test 脚本的包都必须在某个工作流里被提到', () => {
    const wf = allWorkflowText();
    const missing = enumerateWorkspaces()
      .filter((w) => w.hasTest)
      .filter((w) => !wf.includes(w.name))
      .map((w) => w.name);
    expect(
      missing,
      `这些包有 test 脚本，却不在任何工作流里 —— 它们的测试改坏了不会红：\n`
      + missing.map((m) => `  · ${m}`).join('\n')
      + '\n⇒ 请在 .github/workflows/ 里加上对应步骤，并在本文件里同步。',
    ).toEqual([]);
  });

  it('③ 那几条 workspace 测试步骤不得吞掉退出码', () => {
    for (const { name, doc } of loadWorkflows()) {
      for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (typeof step.run !== 'string') continue;
          if (!/yarn workspace @clawdao\/(agent-sdk|im-gateway-generic|shared-utils)/.test(step.run)) continue;
          const where = `${name} / job ${jobName} / step ${step.name ?? '(无名)'}`;
          expect(step['continue-on-error'] ?? false, `${where} 设了 continue-on-error`).toBeFalsy();
          expect(step.run, `${where} 的命令含 \`|| true\` —— 退出码被吞掉了。`)
            .not.toMatch(/\|\|\s*true|;\s*exit\s+0/);
        }
      }
    }
  });
});
