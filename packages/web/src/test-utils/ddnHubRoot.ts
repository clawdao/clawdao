import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * 跨仓守卫的**对端仓定位与降级策略**—— 全仓**唯一**一份。
 * =============================================================================
 * 抽出来的理由（plan 065 Δ291，实测出来的）：
 *
 *   此前**四个**跨仓守卫各自解析一次「ddn-hub 在哪」，而且是**三种**降级策略：
 *     · `crossRepoMessageContract`  缺对端 ⇒ **红**（fail-closed，豁免需显式 env）
 *     · `crossRepoErrorCodeAnchor`  缺对端 ⇒ `it.skipIf`（进 skipped 计数）
 *     · `wireShapeCitationAnchors` 缺对端 ⇒ `return`（**静默通过**）
 *     · `allowReasonIsNotErrorCode` 缺对端 ⇒ `return`（**静默通过**）
 *   同一族守卫、四种结局，而**读日志的人无法从「全绿」里分辨是哪一种**。
 *
 * ── ⭐⭐ 那两个 `return` 才是最坏的 ────────────────────────────────────────
 *   `return` 与「真的核过了」在 vitest 输出里**逐字相同**（都算 passed），
 *   且旁边那行 `console.warn` 默认 reporter 会**吞掉**。
 *   `allowReasonIsNotErrorCode.test.ts` 里甚至**自带**一条注释写着
 *   「跨仓读不到时必须**显式 skip 且不假装通过**」—— 然后代码写的是 `return`。
 *   **注释说了规矩，代码没照做**，而全绿让这件事没人发现。
 *
 * ── 本地为什么一直是绿的（必须说清，否则会被当成「CI 才有的问题」）──────────
 *   本机 `Hub/clawdao-worktrees/ddn-hub` 有一条**软链**（Δ285 为了验跨仓出处
 *   临时建的）⇒ 四份解析里三种都命中它 ⇒ 守卫真的跑了。
 *   删掉那条软链立刻复现：把软链挪开跑这四个文件 ⇒
 *     `crossRepoMessageContract` **2 failing**、其余 3 文件 7 passed / 3 skipped，
 *     而那 7 条里有 **5 条是空过**（2 + 3 两个 fail-open 文件的全部用例）。
 *   ⇒ **GitHub Actions 上此刻就是红的**（它既没有那条软链，也没人设豁免变量）。
 *
 * ── 为什么默认 fail-closed，而不是默认 skip ───────────────────────────────
 *   `return` 的问题不是「不够严」，是**它撒谎**。而 skip 不撒谎（进计数）、
 *   红也不撒谎。默认必须选那个**不撒谎**的。
 *   「但默认红会让 CI 一直红」—— 所以豁免必须是**显式的**：
 *   `CLAWDAO_SKIP_CROSS_REPO=1`，由部署方主动声明「本次不跑跨仓守卫」。
 *   声明写在工作流里 ⇒ 读 CI 配置的人看得见；测试报 skipped ⇒ 读测试输出的人也看得见。
 */

/** 显式豁免变量。**只有**它能让「找不到对端仓」从「红」变成「skip」。 */
export const CROSS_REPO_SKIP_ENV = 'CLAWDAO_SKIP_CROSS_REPO'

/**
 * 定位 ddn-hub 仓根：env 优先，否则按「clawdao 的**兄弟仓**」找。
 *
 * ⚠️⚠️⚠️ **上溯必须是 3 级，不是 2 级** —— 这一级数被本仓的跨仓守卫坑过两次
 *   （`crossRepoErrorCodeAnchor` 五级、`crossRepoMessageContract` 三级，
 *    各写一次、各错一次），而「错一级」的症状与「对端仓不存在」**完全同形**：
 *   守卫扫不到东西 ⇒ 静默通过 / skip ⇒ 读的人以为「跨仓契约已核对」。
 *
 *   逐级展开（`clientRoot` = `apps/desktop`）：
 *     `apps/desktop` --`..`--> `apps` --`..`--> clawdao 仓根
 *     --`..`--> **仓根的父目录** ← ddn-hub 与 clawdao **同级**，所以到这里为止
 *   写成 2 级会停在 clawdao 仓根，产出 `<clawdao>/ddn-hub` ⇒ 永远找不到。
 *
 *   ⇒ 这一级数由 `ddnHubRoot.spec` 形状的单测钉住（`test-utils/__tests__/`），
 *   **不再靠注释保命**。
 */
export function resolveDdnHubRoot(clientRoot: string): string {
  const fromEnv = process.env.DDN_HUB_ROOT
  if (fromEnv) return path.resolve(fromEnv)
  return path.resolve(clientRoot, '..', '..', '..', 'ddn-hub')
}

/**
 * 一次探针的结论。**不要**在调用点自己 `existsSync` —— 那正是四份策略的来源。
 *
 * @param clientRoot `apps/desktop` 的绝对路径
 * @param relative   对端仓内要读的文件（相对仓根，如 `server/app/...`）
 */
export function probeDdnHubFile(
  clientRoot: string,
  relative: string,
): { available: boolean; abs: string; root: string; reason: string } {
  const root = resolveDdnHubRoot(clientRoot)
  const abs = path.join(root, relative)
  if (existsSync(abs)) {
    return { available: true, abs, root, reason: '' }
  }
  return {
    available: false,
    abs,
    root,
    reason: `未找到 ddn-hub 仓（或该仓里没有这个文件）：${abs}\n`
      + `  · 找法：DDN_HUB_ROOT 环境变量 → 否则按 clawdao 的兄弟仓 ${root}\n`
      + `  · 两仓不在同一台机器时，设 ${CROSS_REPO_SKIP_ENV}=1 显式声明「本次不跑跨仓守卫」\n`
      + `  · ⚠️ 但请知道：那意味着**这一族契约本次一条都没有被检查**。`,
  }
}

/** 是否显式豁免了。**只认 '1'** —— 免得 `=true` / `=0` 之类被误读成豁免。 */
export function crossRepoSkipRequested(): boolean {
  return process.env[CROSS_REPO_SKIP_ENV] === '1'
}

/**
 * 给 `it.skipIf` 用的谓词：缺对端**且**显式豁免 ⇒ 跳过（并被计数）。
 * 缺对端而**没**豁免 ⇒ 不跳过 ⇒ 用例照常执行并在断言处红。
 */
export function crossRepoUnavailable(
  clientRoot: string,
  relative: string,
): boolean {
  return !probeDdnHubFile(clientRoot, relative).available && crossRepoSkipRequested()
}

/**
 * 缺对端且**未**豁免时抛出的错误信息。
 * 供「没有 `it.skipIf`、必须硬红」的用例使用（例如防空抽那条）。
 */
export function crossRepoMissingMessage(
  clientRoot: string,
  relative: string,
): string {
  return probeDdnHubFile(clientRoot, relative).reason
}
