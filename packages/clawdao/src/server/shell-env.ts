/**
 * src/shell-env.ts — **交给 bash/powershell 子进程的环境变量收窄**（P0-4）。
 *
 * ## 它解决什么（真机泄露路径，已取证）
 *
 * Pi 的 shell 工具把**整个 `process.env`** 交给子进程：
 *
 * ```
 * node_modules/@earendil-works/pi-coding-agent/dist/utils/shell.js:115-126
 *   getShellEnv() => ({ ...process.env, [pathKey]: … })      // ← 全量复制
 * dist/core/tools/bash.js:66
 *   spawn(…, { env: env ?? getShellEnv() })                   // ← 直接给 spawn
 * ```
 *
 * 而 sidecar 自己**必须**持有 `PI_GATEWAY_TOKEN`（要访问 gateway）与各家
 * provider 的 `*_API_KEY`（要调模型）⇒ 于是 agent 只要执行一条 `env`，
 * 就能把**全部 provider 密钥 + gateway token** 读走。
 *
 * ## ⭐ 为什么修在**这一层**（很容易改错层）
 *
 * | 改法 | 结果 |
 * |---|---|
 * | 从 sidecar 的 `process.env` 删掉密钥 | ❌ **把 sidecar 自己弄坏** —— 它自己也要用 |
 * | 改 `node_modules` 里的 pi | ❌ 第三方依赖，install 即被覆盖，且不可提交 |
 * | **收窄「交给子进程的 env」** | ✅ 正确层：sidecar 内存里仍有密钥，子进程只拿到白名单 |
 *
 * ⇒ 本模块就是那一层的**唯一真值**：`sanitizeShellEnv()` 决定
 *   「哪些变量允许被子进程看见」，`withSanitizedShellEnv()` 把它接到
 *   Pi 的 `operations` 上（bash / powershell / docker 沙箱三条路径共用）。
 *
 * ## 两道闸门（白名单优先，敏感名一票否决）
 *
 * 1. **白名单**：只有 `SHELL_ENV_ALLOWLIST` 里点名的变量（以及 `LC_*` 前缀族）
 *    才允许通过。不在表里的一律**默认丢弃** —— 这是「新加的变量不会意外泄露」
 *    的结构性保证（黑名单做不到：Pi / 工具链以后加什么变量我们控制不了）。
 * 2. **敏感名否决**：任何 `*_API_KEY` / `*TOKEN*` / `*SECRET*` / `*PASSWORD*`
 *    （见 `SECRET_ENV_NAME_PATTERNS`）**即使在白名单里也一律不传**。
 *    这条是纵深防御：万一将来有人往白名单里加了个 `GITHUB_TOKEN`
 *    （看起来「只是让 gh 能用」），第 2 道闸门仍然会拦住。
 *    ⇒ 守卫测试对 `PI_GATEWAY_TOKEN` 的断言正是靠这条。
 *
 * ## ⚠️ 为什么必须**总是**返回一个 env（不能返回 undefined）
 *
 * `createLocalShellOperations` 的写法是 `env: env ?? getShellEnv()` ——
 * 一旦我们交回 `undefined`，Pi 就退回**全量 process.env** ⇒ 收窄**静默失效**。
 * ⇒ `withSanitizedShellEnv` 永远传一个已收窄的对象（哪怕它是空的 + PATH）。
 *
 * ## 跨平台
 *
 * - Windows 的变量名**大小写不敏感**（`Path` / `PATH` 是同一个）⇒ 匹配一律
 *   先 `toUpperCase()`；同时**保留源里的原始拼写**（Windows 上真的会查 `Path`）。
 * - Windows 子进程缺 `SystemRoot` / `PATHEXT` / `ComSpec` 会大面积坏掉
 *   ⇒ 这几个必须在白名单里（见 `WINDOWS_REQUIRED`）。
 */

import type { ShellOperations } from './shell-timeout.js';

/**
 * 允许传给 shell 子进程的**非敏感**变量（按平台分类）。
 *
 * ⭐ 判据：**命令能不能跑起来**需要的运行时上下文（路径 / 语言 / 家目录 / 终端），
 *   而**不含任何凭据**。新增条目请同时问一句「它会不会泄露一个秘密或一个能力」。
 */
export const SHELL_ENV_ALLOWLIST: readonly string[] = [
  // ── POSIX 运行时（缺 PATH 一切命令都挂）─────────────────────────────
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'PWD',
  'OLDPWD',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LANGUAGE',
  'TZ',
  'HOSTNAME',
  // ⭐ SSH agent 的 **socket 路径**（不是密钥本身）。不给它，agent 里的
  //   `git push`（ssh 远端）会直接失败；给了它也没多泄露什么 —— bash 子进程
  //   本来就是**同一个 uid**，本来就能读 `~/.ssh`（那是沙箱该管的事，不是 env）。
  'SSH_AUTH_SOCK',
  // ── macOS / Linux 终端行为 ──────────────────────────────────────────
  '__CF_USER_TEXT_ENCODING',
  // ── Windows 必需项（缺了子进程会大面积报错/找不到 DLL）──────────────
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'PROGRAMDATA',
  'COMMONPROGRAMFILES',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'USERNAME',
  'USERDOMAIN',
  'COMPUTERNAME',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'OS',
  'PSMODULEPATH',
  'POWERSHELL_DISTRIBUTION_CHANNEL',
  // ── Pi 自己注入的**会话上下文**（非秘密；模型/脚本会读它们）──────────
  'PI_SESSION_ID',
  'PI_SESSION_FILE',
  'PI_PROVIDER',
  'PI_MODEL',
  'PI_REASONING_LEVEL',
];

/** 按前缀放行的非敏感族（`LC_ALL` / `LC_CTYPE` / `LC_MESSAGES` …）。 */
export const SHELL_ENV_ALLOWLIST_PREFIXES: readonly string[] = ['LC_'];

/**
 * **敏感名**模式 —— 命中即一票否决（即使它在白名单里）。
 *
 * ⚠️ 这些模式同时也用于 Rust 侧（`embedded.rs` 的 `is_secret_env_name`）
 *    与验收口径（`*_API_KEY` / `*TOKEN*` / `*SECRET*`）⇒ 两边必须同步修改。
 */
export const SECRET_ENV_NAME_PATTERNS: readonly RegExp[] = [
  /API_?KEY/i, // ANTHROPIC_API_KEY / MINIMAX_CN_API_KEY / APIKEY
  /TOKEN/i, // PI_GATEWAY_TOKEN / HF_TOKEN / ANTHROPIC_OAUTH_TOKEN
  /SECRET/i, // AWS_SECRET_ACCESS_KEY / *_CLIENT_SECRET
  /PASSWORD|PASSWD/i, // DB_PASSWORD / MYSQL_PWD
  /CREDENTIAL/i, // GOOGLE_APPLICATION_CREDENTIALS
  /PRIVATE_?KEY/i, // 私钥本体（PEM 内容）常被塞进 env
  /ACCESS_?KEY/i, // AWS_ACCESS_KEY_ID（含 ID 也别给）
  /SESSION_?KEY/i,
];

const ALLOWLIST_UPPER: ReadonlySet<string> = new Set(
  SHELL_ENV_ALLOWLIST.map((name) => name.toUpperCase()),
);

/** 这个名字是不是**敏感**的？（`*_API_KEY` / `*TOKEN*` / `*SECRET*` / `*PASSWORD*` …） */
export function isSecretEnvName(name: string): boolean {
  return SECRET_ENV_NAME_PATTERNS.some((re) => re.test(name));
}

/**
 * 这个名字允许交给子进程吗？
 *
 * ⭐ 顺序**必须**是「先查敏感名，再查白名单」——
 *   敏感名否决权优先于白名单（见文件头「两道闸门」）。
 */
export function isAllowedShellEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  if (isSecretEnvName(upper)) return false;
  if (ALLOWLIST_UPPER.has(upper)) return true;
  return SHELL_ENV_ALLOWLIST_PREFIXES.some((prefix) => upper.startsWith(prefix.toUpperCase()));
}

/**
 * 收窄一份环境变量映射 ⇒ 只留白名单内的非敏感项。
 *
 * @param source 源映射（通常是 `{ ...process.env, ...pi 给的 env }`）
 * @returns 新对象（**不含**任何被拒的键；值一定是 string）
 */
export function sanitizeShellEnv(
  source: Record<string, string | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    if (!isAllowedShellEnvName(name)) continue;
    out[name] = value;
  }
  return out;
}

/**
 * 造「交给子进程的 env」。
 *
 * ⭐ **以 `process.env` 为底再叠 Pi 给的 env**：
 *   - 叠 Pi 的 env ⇒ 保留 `getShellEnv()` 往 PATH 里补的 bin 目录等改动；
 *   - 以 process.env 为底 ⇒ **保证 PATH 一定在**（Pi 在某些路径上会传
 *     `env: undefined`，此时我们不能交回 `undefined` —— 那会让 Pi 退回全量 env）。
 */
export function buildShellEnv(
  env?: Record<string, string | undefined> | undefined,
): Record<string, string> {
  return sanitizeShellEnv({ ...(process.env as Record<string, string | undefined>), ...(env ?? {}) });
}

/**
 * 给 shell `operations` 套一层**环境收窄**（bash / powershell / docker 三条路径共用）。
 *
 * ⭐ 这是本仓唯一的接入点：`pi-runtime.ts` 在把 operations 交给
 *   `createBashToolDefinition` / `createPowerShellTool` **之前**包一层
 *   ⇒ 任何形状的执行器（本地 / 沙箱 / 未来新增）都自动被收窄，
 *     不存在「某条分支忘了过滤」的缺口。
 *
 * @param ops 原始执行实现（`createLocalBashOperations()` / `createSandboxBashOperations()` …）
 */
export function withSanitizedShellEnv(ops: ShellOperations): ShellOperations {
  return {
    exec: (command, cwd, options) =>
      ops.exec(command, cwd, {
        ...options,
        // ⚠️ 永远给一个**已收窄**的对象（不能是 undefined —— 见文件头）。
        env: buildShellEnv(options.env as Record<string, string | undefined> | undefined),
      }),
  };
}
