/**
 * shell-path.ts — v1.0.34 / fix-56：给 agent-server 的 bash 工具**补齐 PATH**。
 *
 * ## 它解决什么
 *
 * 用户实测（2026-10-09，`/Users/devuser/Documents/projects/Agents/clawdao-image-factory`
 * 的阶梯图改版会话）：员工的 bash 工具里连续报
 *
 *     /bin/bash: line 29: bun: command not found
 *     /bin/bash: line 21: timeout: command not found
 *     /bin/bash: line 18: node: command not found
 *
 * ⇒ 模型只能临时手写 `export PATH="$HOME/.bun/bin:$PATH"` 绕过；而
 * `timeout` 在 `/opt/homebrew/bin`（macOS 没有 GNU timeout），模型**不知道该去哪找**
 * ⇒ 误判「没有超时工具」⇒ 多绕两圈。
 *
 * ## 根因不是机器没装，是**图形界面启动时 PATH 是残的**
 *
 * macOS 从 Finder / Dock 启动的 `.app` 继承的是系统默认 PATH：
 *
 *     PATH=/usr/bin:/bin:/usr/sbin:/sbin
 *
 * `~/.bun/bin`、`/opt/homebrew/bin`、nvm 的 node 目录**都不在这条 PATH 上**
 * （用户终端里 `which bun` 明明有 —— 那是 `.zshrc` 补的）。
 * 而 Pi 的 bash 工具用的是 `getShellEnv()` = `{...process.env}` ⇒
 * **agent-server 进程继承什么 PATH，模型就拿什么 PATH**。
 * 这不是「模型不会用工具」，是环境少了一段。
 *
 * ## 为什么在进程启动时改 `process.env.PATH`，而不是给 bash 工具传 env
 *
 * `getShellEnv()` 每次执行命令时读 `process.env.PATH` ⇒ 启动时补一次，
 * **所有** shell 工具调用（bash / powershell / 后续扩展）都覆盖，且只有一处。
 * 若给 bash 工具单独传 env，就得改 Pi 的工具装配面，还容易漏掉别的 spawn。
 *
 * ## 安全边界
 *
 * - **只追加、不覆盖**：用户已有的 PATH 顺序一字不动，新目录加在**末尾**；
 *   ⇒ 同名命令仍以用户/系统已有的为准（不会把 `/opt/homebrew/bin` 顶到 `/usr/bin` 前面）。
 * - **只收录真实存在的目录** ⇒ 没装 bun / 没装 homebrew 的机器不会多出一堆死路径。
 * - **幂等**：重复调用不会重复追加（`appendMissingPathDirs` 去重）。
 */

import { existsSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { delimiter, join } from 'path';

/** `ensureShellPath` 的依赖注入面（测试用；生产全部走默认值）。 */
export interface ShellPathDeps {
  /** 默认 `process.platform`（测试可注入 'darwin' / 'win32' / 'linux'）。 */
  platform?: string;
  /** 默认 `process.env`。 */
  env?: NodeJS.ProcessEnv;
  /** 默认 `os.homedir()`；优先取 env.HOME / USERPROFILE。 */
  home?: string;
  /** 默认 `fs.existsSync`。 */
  exists?: (path: string) => boolean;
  /** 默认 `fs.readdirSync`（失败返回空数组）。 */
  readdir?: (path: string) => string[];
  /** 路径分隔符；默认 `path.delimiter`（测试 win32 时可传 ';'）。 */
  pathDelimiter?: string;
}

export interface ShellPathResult {
  /** 补之前的 PATH。 */
  before: string;
  /** 补之后的 PATH。 */
  after: string;
  /** 实际追加的目录（已排序、去重）。 */
  added: string[];
}

/** 版本号比较（`v20.10.0` / `20.9.1`；只认数字段，解析不了按 0）。 */
function compareNodeVersions(a: string, b: string): number {
  const parse = (v: string) => v.replace(/^v/i, '').split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * 候选工具目录（**只返回真实存在的**）。
 *
 * 顺序即追加顺序：先用户级（bun / npm / volta），再系统级（homebrew / usr-local），
 * 最后 nvm 的 node。全部追加在用户原 PATH 之后 ⇒ 不改变已有命令优先级。
 */
export function candidateShellDirs(deps: ShellPathDeps = {}): string[] {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const home = deps.home ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const exists = deps.exists ?? existsSync;
  const readdir =
    deps.readdir ??
    ((path: string) => {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    });

  const out: string[] = [];
  const push = (path: string) => {
    if (!path) return;
    if (!exists(path)) return;
    if (!out.includes(path)) out.push(path);
  };

  // ── 用户级（跨平台）────────────────────────────────────────────
  push(join(home, '.bun', 'bin'));
  push(join(home, '.local', 'bin'));
  push(join(home, '.npm-global', 'bin'));
  push(join(home, '.volta', 'bin'));

  // ── 系统级 ─────────────────────────────────────────────────────
  if (platform === 'darwin') {
    push('/opt/homebrew/bin');
    push('/opt/homebrew/sbin');
    push('/usr/local/bin');
  } else if (platform === 'linux') {
    push('/usr/local/bin');
    push('/usr/bin');
  } else if (platform === 'win32') {
    push(join(home, 'AppData', 'Roaming', 'npm'));
    push(join(home, 'AppData', 'Local', 'Microsoft', 'WindowsApps'));
  }

  // ── nvm（多版本时只补**最新**那个；用户终端里用哪个版本由 .nvmrc 决定，
  //    但 agent 只需要「有一个能跑的 node」，补最新最不容易踩旧版语法坑）──
  const nvmBase = env.NVM_DIR || join(home, '.nvm');
  const nodeVersionsDir = join(nvmBase, 'versions', 'node');
  const versions = readdir(nodeVersionsDir)
    .filter((name) => /^v?\d/.test(name))
    .sort(compareNodeVersions);
  const latest = versions[versions.length - 1];
  if (latest) push(join(nodeVersionsDir, latest, 'bin'));

  return out;
}

/**
 * 把 `dirs` 里**不在** `currentPath` 的目录追加到末尾（纯函数，不碰 fs / env）。
 *
 * - 保留原 PATH 的顺序与空段语义之外的条目；
 * - 去重按「去掉尾部分隔符、Windows 忽略大小写」比较；
 * - 返回新增目录列表，方便调用方判断是否需要写回。
 */
export function appendMissingPathDirs(
  currentPath: string,
  dirs: readonly string[],
  pathDelimiter: string = delimiter,
  platform: string = process.platform,
): { path: string; added: string[] } {
  const entries = currentPath.split(pathDelimiter).filter(Boolean);
  const normalize = (value: string) => {
    const trimmed = value.replace(/[\\/]+$/, '');
    return platform === 'win32' ? trimmed.toLowerCase() : trimmed;
  };
  const seen = new Set(entries.map(normalize));
  const added: string[] = [];
  for (const dir of dirs) {
    const key = normalize(dir);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    added.push(dir);
  }
  return {
    path: [...entries, ...added].join(pathDelimiter),
    added,
  };
}

/**
 * 启动时调用一次：把常见工具目录补进 `env.PATH`（幂等）。
 *
 * ⭐ 只追加缺失项；没有可追加项时**不写回**（避免无意义地改写 process.env）。
 */
export function ensureShellPath(deps: ShellPathDeps = {}): ShellPathResult {
  const env = deps.env ?? process.env;
  // Windows 上环境变量键可能叫 `Path`；保持原键名，避免出现两个 PATH。
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const before = env[key] ?? '';
  const { path, added } = appendMissingPathDirs(
    before,
    candidateShellDirs(deps),
    deps.pathDelimiter ?? delimiter,
    deps.platform ?? process.platform,
  );
  if (added.length > 0) {
    env[key] = path;
  }
  return { before, after: path, added };
}
