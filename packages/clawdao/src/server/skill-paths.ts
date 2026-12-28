/**
 * src/skill-paths.ts — v1.0.33 / plan 074 W2：技能目录发现路径解析
 *
 * ## 为什么单独成模块
 *
 * 技能发现路径的解析原本内嵌在 `pi-runtime.ts`（3000+ 行）里，既没法
 * 单测、也没法在没有 sidecar 运行时的情况下验证「185 个内置技能到底
 * 有没有进 SDK 的发现集合」。plan 074 W2 引入 `load_skill` 工具后，
 * 「LLM 被广告了某个技能 id，但 `load_skill` 取不到」成了必须防的
 * 闭环缺口 ⇒ 需要一个**可单测**的路径解析层。
 *
 * ## 解析规则（每条都有实测依据）
 *
 * 1. `CLAWDAO_SKILLS_DIR` —— Rust 侧注入（`services/embedded.rs`）：
 *    `manifest.root/../skills`。发布版指向 Tauri 资源里的
 *    `embedded/skills`（`tauri.conf.json` 把 `../src/skills` 打成资源）。
 * 2. `<cwd>/apps/desktop/src/skills` —— 仓库根启动时命中。
 * 3. ⭐ **从 cwd 向上找** `<ancestor>/apps/desktop/src/skills` ——
 *    sidecar 的 cwd 通常是 `resources/embedded/agent-server`，向上 4 级
 *    就是 `apps/desktop`。**这条是开发态的关键兜底**：当 manifest 是
 *    从源码树回退找到的（`resources/embedded/agent-server`），
 *    `manifest.root/../skills` 并不存在 ⇒ 实测 SDK 只发现 6 个用户技能，
 *    185 个内置技能对 LLM **完全不可见**。
 * 4. `~/.clawdao/skills` —— 用户安装的技能。
 * 5. `~/.clawdao/config/skills` —— 系统配置根下的用户技能
 *    （`commands/skills.rs::default_skills_dir`）。少了这条，用户在 UI
 *    里看到/装上的技能对 Pi 是隐形的（两个根被静默拆开）。
 *
 * ⭐ **只把存在的目录喂给 SDK**：不存在的路径只会产出
 * 「skill path does not exist」诊断（实测 3 条纯噪音）。
 *
 * ⚠️ 本模块**只解析目录**，不做技能索引 —— 技能清单的唯一真值是 SDK
 * 自己的发现结果（`resourceLoader.getSkills()`），不在 sidecar 里重建
 * 第二份（coding-standards §10）。
 */
import { resolve, join, dirname } from 'path';
import { statSync } from 'fs';
import { getClawdaoHome, getClawdaoConfigHome } from './paths';

/** 仓库内内置技能目录的相对路径（相对仓库根）。 */
// ⭐ plan 076 S1.3：前端源码搬到 `packages/web/` ⇒ 仓库里的技能目录跟着搬。
const REPO_SKILL_REL = join('packages', 'web', 'src', 'skills');

/** 目录是否存在（不存在就当没有 —— 避免把幽灵路径喂给 SDK）。 */
export function isExistingDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 从 `startDir` **向上**找仓库里的 `apps/desktop/src/skills`。
 *
 * 命中条件：某一级祖先目录下存在 `apps/desktop/src/skills`。
 * 找不到返回 `undefined`（不猜、不造路径）。
 */
export function findRepoSkillDir(startDir: string = process.cwd()): string | undefined {
  let dir: string | undefined = startDir;
  for (let depth = 0; depth < 8 && dir; depth++) {
    const candidate = resolve(dir, REPO_SKILL_REL);
    if (isExistingDir(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/**
 * 解析出应当交给 Pi SDK 做技能发现的目录列表。
 *
 * @param env 环境变量（默认 `process.env`）—— 便于单测注入
 * @param cwd 起始目录（默认 `process.cwd()`）
 */
export function resolveSkillPaths(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string[] {
  if (env.CLAWDAO_PI_NATIVE_SKILLS === '0') return [];
  const candidates = [
    env.CLAWDAO_SKILLS_DIR,
    resolve(cwd, REPO_SKILL_REL),
    findRepoSkillDir(cwd),
    resolve(getClawdaoHome(), 'skills'),
    resolve(getClawdaoConfigHome(), 'skills'),
  ].filter(Boolean) as string[];

  const existing = candidates.filter((p) => isExistingDir(p));
  // Deduplicate while preserving order.
  return [...new Set(existing)];
}
