/**
 * src/shell-timeout.ts — v1.0.33 / fix-12：shell 工具的**默认超时**
 * ＋ v1.0.39 / plan 190：**命令时间预算**（硬顶 + 按命令分类上限）
 *
 * ## 它解决什么
 *
 * 用户实测（2026-10-21）：CEO 回合**永久停在「思考中」**，看门狗连续提醒
 * 「已等待 9 分钟（第 3 次提醒）」，用户只能手动再发一条消息才解锁。
 *
 * 真相在会话 JSONL 里（`~/ClawDao/sessions/ceo/ceo-1792548162006-1.jsonl`）：
 * 回合最后一条是 assistant 的 `toolCall bash`，**后面没有 toolResult** ——
 * 工具调用**从未返回**，模型永远等不到结果，回合永远不结束。
 *
 * 那条 bash 是：
 *
 *     cat > /tmp/probe-solid.ts << 'EOF' … EOF
 *     bun run /tmp/probe-solid.ts
 *
 * 脚本在 `/tmp`（不在任何项目里）⇒ bun 的 **auto-install** 生效 ⇒ 它去 registry
 * 拉 `sharp` ⇒ 拉取/安装**卡住不返回**。本地实测：`timeout 60 bun run
 * /tmp/probe-solid.ts` ⇒ EXIT=124（60 秒仍未退出）；同一段代码放在项目目录里
 * （有 node_modules）⇒ 秒回。
 *
 * ## ⭐ 为什么 Pi 救不了我们
 *
 * Pi 的 bash 工具（`@earendil-works/pi-coding-agent@1.3.0`）的 `timeout` 参数是
 * **可选的**，`resolveTimeoutMs(undefined)` 直接返回 `undefined` ⇒
 * **没有默认超时**；schema 里写得很直白：
 *
 *     timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" }))
 *
 * ⇒ **模型不传 timeout，命令就永远挂着**。而模型不会知道该传（它默认这条命令
 * 很快）。
 *
 * 而我们的停滞看门狗（plan 074 W4）**只告警、绝不 abort**（铁律：深度思考本来
 * 就慢，打断会毁掉整个长回合）⇒ 两边一叠加，就是「永远思考中」。
 *
 * ## ⭐⭐ plan 190：默认 300 秒不够，因为**模型会自己把口子开大**
 *
 * 真机取证（2026-12-13，解析会话 JSONL 的 `durationMs` 字段）：
 *
 * | 模型显式传的 timeout | 实际跑了 |
 * |---|---|
 * | `timeout: 2400` | 2110s（35 分钟，跑完） |
 * | `timeout: 2400` | 2020s（34 分钟，跑完） |
 * | `timeout: 1800` | 1800s（30 分钟，被砍） |
 * | `timeout: 1700` | 1700s（28 分钟，被砍） |
 *
 * ⇒ 旧实现「模型显式给的 timeout 一律尊重」**等于把闸门交给模型自己开**。
 * ⇒ 本模块把口径改成**三层取最小**：
 *
 * ```
 * 最终上限 = min( 模型给的 ?? 默认(300) , 分类上限 , 硬顶(600) )
 * ```
 *
 * - **分类上限**（`scan` 90s / `test` 600s / `build` 600s / `other` 无）：
 *   针对「命令本身没有合法长跑语义」的类别。`scan` 是最狠的一档 ——
 *   真机上一次 `grep -rn` 递归扫网络共享盘跑满 300 秒，
 *   而同样的检索用 `git grep -n` 只要 1.7s（**178 倍**）⇒
 *   扫得慢不是「任务大」，是**用错了工具**。
 * - **硬顶**（600s）：任何命令都跑不过它 ⇒ 模型再要 `timeout: 3600` 也被压回来。
 *
 * ## 本模块的职责（纯函数，可单测）
 *
 * - `readShellTimeoutSeconds()`：默认上限（秒，env `CLAWDAO_SHELL_TIMEOUT_SECONDS`）
 * - `readShellTimeoutMaxSeconds()`：硬顶（秒，env `CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS`）
 * - `readShellTimeoutPolicy()`：把上面几项组装成一份**策略**（唯一真值）
 * - `classifyShellCommand()`：命令分类（纯函数）
 * - `resolveEffectiveTimeout()`：三层取最小的**唯一决策点**
 * - `withDefaultShellTimeout()`：给 Pi 的 `BashOperations` 包一层
 * - `buildShellTimeoutNote()`：给模型看的预算说明（进 system prompt）
 *
 * ## 兼容性（⚠️ 老调用不许变行为）
 *
 * `withDefaultShellTimeout(ops, 300)`（**不传 policy**）⇒ 行为与 plan 190 之前
 * **逐字相同**（模型给的 timeout 原样透传）。只有显式传入 policy 才启用
 * 硬顶与分类上限 ⇒ 既有单测与既有调用点都不受影响。
 *
 * ## 怎么关掉
 *
 * 三个开关**互相独立**（关掉一个不会顺带关掉别的）：
 *
 * | env | 作用 | `0` 的语义 |
 * |---|---|---|
 * | `CLAWDAO_SHELL_TIMEOUT_SECONDS` | **默认**上限（模型不传 timeout 时用） | 不注入默认 ⇒ 模型自设的 timeout 仍受硬顶/分类上限约束 |
 * | `CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS` | **硬顶**（任何命令都压回这个值） | 不设硬顶 |
 * | `CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_{SCAN,TEST,BUILD}` | **分类**上限 | 该类不套更紧的上限 |
 *
 * 与看门狗的 `CLAWDAO_STALL_THRESHOLD_MS=0` 同一套口径：**显式关闭，不静默降级**。
 * ⚠️ 三个都关掉 ⇒ 完全回到 Pi 原生的「无上限」。
 */

import {
  classifyShellCommand,
  DEFAULT_SHELL_CLASS_TIMEOUT_SECONDS,
  type ShellCommandClass,
} from './shell-timeout-policy';

export { classifyShellCommand, DEFAULT_SHELL_CLASS_TIMEOUT_SECONDS, type ShellCommandClass };

/**
 * 默认上限：5 分钟。
 *
 * 依据：看门狗 3 分钟开始提醒 ⇒ 上限必须**大于**它，否则用户先看到提醒、
 * 紧接着命令就被砍掉，体验割裂；而真实的构建/渲染任务给 5 分钟也够用。
 * 真跑不完时模型会显式传更大的 timeout，或用户调这个环境变量。
 */
export const DEFAULT_SHELL_TIMEOUT_SECONDS = 300;

/**
 * ⭐⭐ plan 190 —— **全局硬顶**（秒）。
 *
 * ## 为什么必须有它
 *
 * 真机实测（2026-12-13）：模型把 `timeout` 开到 2400 / 1800 / 1700，
 * 单条命令于是跑了 35 / 30 / 28 分钟 ⇒ 一条命令就能吃掉半个派工单。
 *
 * ## 取值 600 的依据
 *
 * - 真机上**合法**的长命令里，最长的一次是 `node vitest run` 跑了 2110s ——
 *   但那是「跑全量测试套件」这个**本可以避免的行为**（见 plan 190 §1.7）；
 * - `bun install` / `docker build` / `tsc` 在正常网络下 5 分钟内可完成；
 * - 600s 已经比看门狗阈值（180s）宽 3 倍多 ⇒ 不会出现「用户先看到停滞提醒、
 *   紧接着命令就被砍」的割裂（这正是默认 300s 当初的取值理由）。
 *
 * ⚠️ 这是**上限**，不是「目标时长」⇒ 绝大多数命令远达不到它。
 */
export const MAX_SHELL_TIMEOUT_SECONDS = 600;

/** 硬顶的环境变量名。 */
export const SHELL_TIMEOUT_MAX_ENV = 'CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS';

/** 分类上限的环境变量名前缀（`SCAN` / `TEST` / `BUILD`）。 */
export const SHELL_TIMEOUT_CLASS_ENV_PREFIX = 'CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_';

/**
 * 从环境变量读 shell 默认超时（秒）。
 *
 * - 未设置 / 非法值 ⇒ `DEFAULT_SHELL_TIMEOUT_SECONDS`
 * - `0` ⇒ 返回 `null`（**不注入默认** ⇒ 恢复 Pi 原生的无上限行为）
 *
 * @returns 生效的秒数；`null` 表示「不设默认上限」
 */
export function readShellTimeoutSeconds(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.CLAWDAO_SHELL_TIMEOUT_SECONDS;
  if (raw === undefined || raw === '') return DEFAULT_SHELL_TIMEOUT_SECONDS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_SHELL_TIMEOUT_SECONDS;
  if (n === 0) return null;
  return Math.floor(n);
}

/**
 * ⭐ plan 190 —— 从环境变量读**硬顶**（秒）。
 *
 * - 未设置 / 非法值 ⇒ `MAX_SHELL_TIMEOUT_SECONDS`
 * - `0` ⇒ `null`（不设硬顶）
 */
export function readShellTimeoutMaxSeconds(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env[SHELL_TIMEOUT_MAX_ENV];
  if (raw === undefined || raw === '') return MAX_SHELL_TIMEOUT_SECONDS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return MAX_SHELL_TIMEOUT_SECONDS;
  if (n === 0) return null;
  return Math.floor(n);
}

/**
 * ⭐ plan 190 —— 从环境变量读**某一类的上限**（秒）。
 *
 * - 未设置 / 非法值 ⇒ 该类默认值
 * - `0` ⇒ `null`（该类不设分类上限）
 */
export function readShellTimeoutClassSeconds(
  klass: Exclude<ShellCommandClass, 'other'>,
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const raw = env[`${SHELL_TIMEOUT_CLASS_ENV_PREFIX}${klass.toUpperCase()}`];
  const fallback = DEFAULT_SHELL_CLASS_TIMEOUT_SECONDS[klass];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  if (n === 0) return null;
  return Math.floor(n);
}

/**
 * ⭐ plan 190 —— 命令时间预算的**策略**（唯一真值）。
 *
 * ⚠️ 三个字段任意一个为 `null` 都表示「这一层不设上限」；
 * ⚠️ `defaultSeconds === null` ⇒ **整个预算关闭**（回到 Pi 原生无上限）。
 */
export interface ShellTimeoutPolicy {
  /** 模型没给 timeout 时的默认上限（秒）；`null` = 整个预算关闭。 */
  defaultSeconds: number | null;
  /** 全局硬顶（秒）；`null` = 不设硬顶。 */
  maxSeconds: number | null;
  /** 按命令分类的上限（秒）；`null` = 该类不设分类上限。 */
  classSeconds: Record<ShellCommandClass, number | null>;
}

/**
 * ⭐ plan 190 —— 组装一份**策略**（纯函数）。
 *
 * @param env 环境变量
 * @param defaultSeconds 已读好的默认上限（不传则内部读一次）——
 *   传进来是为了让调用方（`pi-runtime.ts`）只读一次 env。
 */
export function readShellTimeoutPolicy(
  env: NodeJS.ProcessEnv = process.env,
  defaultSeconds: number | null = readShellTimeoutSeconds(env),
): ShellTimeoutPolicy {
  return {
    defaultSeconds,
    maxSeconds: readShellTimeoutMaxSeconds(env),
    classSeconds: {
      scan: readShellTimeoutClassSeconds('scan', env),
      test: readShellTimeoutClassSeconds('test', env),
      build: readShellTimeoutClassSeconds('build', env),
      // `other` 不设分类上限 ⇒ 只受「默认 + 硬顶」约束。
      other: null,
    },
  };
}

/** Pi 的 shell 执行接口（bash / powershell 共用同一形状）。 */
export interface ShellOperations {
  exec: (
    command: string,
    cwd: string,
    options: {
      onData: (data: Buffer) => void;
      signal?: AbortSignal;
      timeout?: number;
      env?: NodeJS.ProcessEnv;
    },
  ) => Promise<{ exitCode: number | null }>;
}

/**
 * ⭐ plan 190 —— **最终上限的唯一决策点**（纯函数）。
 *
 * ```
 * base  = 模型给的 timeout ?? 默认上限
 * 最终  = min( base , 分类上限 , 硬顶 )
 * ```
 *
 * ## 三个开关互相独立（这是本函数的关键语义）
 *
 * | 开关 | 关掉后 |
 * |---|---|
 * | 默认上限（`CLAWDAO_SHELL_TIMEOUT_SECONDS=0`） | **不注入默认**；模型自己给的 timeout 仍然生效，但**仍受硬顶与分类上限约束** |
 * | 硬顶（`CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS=0`） | 任何命令都不再被压回上限 |
 * | 分类上限（`CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_SCAN=0`） | 该类不套更紧的上限 |
 *
 * ⚠️ **默认上限关闭**时：模型**没**给 timeout ⇒ `base` 为空 ⇒ **完全不注入**（回到 Pi 原生）；
 *   模型**给了** timeout ⇒ `base` = 模型给的值 ⇒ 硬顶/分类上限**照常生效**
 *   （否则「关掉默认」会顺带把硬顶也关掉 ⇒ 变成静默降级，违反本仓既有口径）。
 *
 * @returns 生效的秒数；`undefined` = **不注入任何上限**
 */
export function resolveEffectiveTimeout(
  policy: ShellTimeoutPolicy,
  opts: { modelTimeoutSeconds?: number | undefined; command?: string | undefined },
): number | undefined {
  const base = opts.modelTimeoutSeconds ?? policy.defaultSeconds;
  if (base === null || base === undefined) return undefined;
  const caps: number[] = [];
  if (policy.maxSeconds !== null) caps.push(policy.maxSeconds);
  const klass = opts.command ? classifyShellCommand(opts.command) : 'other';
  const classCap = policy.classSeconds[klass];
  if (classCap !== null && classCap !== undefined) caps.push(classCap);
  if (caps.length === 0) return base;
  return Math.min(base, ...caps);
}

/**
 * 给 shell 执行接口包一层**默认超时**（+ plan 190 的硬顶与分类上限）。
 *
 * ⭐ 语义：
 * - **不传 `policy`** ⇒ 行为与 plan 190 之前**逐字相同**
 *   （模型没给 ⇒ 默认；模型给了 ⇒ 原样透传；`defaultSeconds=null` ⇒ 完全不碰）。
 * - **传了 `policy`** ⇒ 三层取最小（模型给的也会被压回）；
 *   `defaultSeconds=null` 时**不注入默认**，但硬顶/分类上限仍对「模型自设的 timeout」生效。
 *
 * @param ops Pi 的原始执行实现（`createLocalBashOperations()` 等）
 * @param defaultSeconds 默认上限（秒）；`null` = 不注入默认
 * @param policy ⭐ plan 190 —— 可选的**完整策略**；不传 ⇒ 旧行为
 */
export function withDefaultShellTimeout(
  ops: ShellOperations,
  defaultSeconds: number | null,
  policy?: ShellTimeoutPolicy,
): ShellOperations {
  if (!policy) {
    // 旧路径（无 policy）⇒ 与 plan 190 之前逐字相同。
    if (defaultSeconds === null) return ops;
    return {
      exec: (command, cwd, options) =>
        ops.exec(command, cwd, {
          ...options,
          timeout: options.timeout ?? defaultSeconds,
        }),
    };
  }
  return {
    exec: (command, cwd, options) =>
      ops.exec(command, cwd, {
        ...options,
        timeout: resolveEffectiveTimeout(policy, {
          modelTimeoutSeconds: options.timeout,
          command,
        }),
      }),
  };
}

/**
 * ⭐ plan 190 —— 给模型看的**时间预算说明**（进 system prompt）。
 *
 * ## 为什么必须告诉模型
 *
 * 硬顶生效后，模型再传 `timeout: 2400` 也会被压回 600s。
 * 若模型**不知道**这件事，它会以为是自己算错了，于是**换个命令再试一次**
 * （真机里已经出现过「同一条失败命令重复 14 次」）⇒
 * 必须把「上限是多少 + 超了该怎么办」一次说清楚。
 *
 * @param policy 当前生效的策略
 */
export function buildShellTimeoutNote(policy: ShellTimeoutPolicy): string {
  const hasCap =
    policy.maxSeconds !== null ||
    policy.classSeconds.scan !== null ||
    policy.classSeconds.test !== null ||
    policy.classSeconds.build !== null;
  if (policy.defaultSeconds === null && !hasCap) return '';
  const parts: string[] = [];
  parts.push('\n\n【命令时间预算】本机会给每条命令设上限，超时命令会被杀掉并把结果交回给你：');
  if (policy.defaultSeconds === null) {
    parts.push(`\n· 没有默认上限（模型不传 timeout 时命令不设限）`);
  }
  const scan = policy.classSeconds.scan;
  if (scan !== null) {
    parts.push(
      `\n· 全文检索 / 文件遍历（grep、rg、find、Get-ChildItem -Recurse 等）：最多 ${scan} 秒` +
        `\n  ⇒ 请改用 \`git grep -n\`（比 \`grep -rn\` 快两个数量级）与 \`git ls-files\`（比 \`find . -type f\` 快）`,
    );
  }
  const test = policy.classSeconds.test;
  if (test !== null) {
    parts.push(
      `\n· 测试：最多 ${test} 秒 ⇒ 请**只跑受影响的测试文件**，不要跑全量套件` +
        `\n  （全量套件在这个仓库常常要跑 30 分钟以上，等于把整单耗光）`,
    );
  }
  const build = policy.classSeconds.build;
  if (build !== null) {
    parts.push(`\n· 构建 / 安装（tsc、docker build、npm install 等）：最多 ${build} 秒`);
  }
  if (policy.maxSeconds !== null) {
    parts.push(
      `\n· 任何命令的硬上限是 ${policy.maxSeconds} 秒 —— ` +
        `你传更大的 timeout 也会被压回这个值。`,
    );
  }
  parts.push(
    `\n⛔ 命令被超时杀掉后：请**换更快的做法**（缩小搜索范围 / 换更合适的命令 / 只跑受影响的范围），` +
      `\n   **不要**用同一条命令加大 timeout 再试一次 —— 那只会再白等一轮。`,
  );
  return parts.join('');
}

/* ── 进程级 memo（与 `shell-tool.ts` 的 `getShellToolPlan()` 同一套口径）──── */

/**
 * 进程级的时间预算策略（首次调用时读 env，之后复用）。
 *
 * ⚠️ 为什么 memo：env 读一次就够，而 system prompt 与 shell 工具装配两处都要用。
 * 进程内改 env 不生效 —— 与 `getShellToolPlan()` 的取舍一致。
 */
let _cachedPolicy: ShellTimeoutPolicy | null = null;

/** 进程级的命令时间预算策略。 */
export function getShellTimeoutPolicy(): ShellTimeoutPolicy {
  if (!_cachedPolicy) {
    _cachedPolicy = readShellTimeoutPolicy();
  }
  return _cachedPolicy;
}

/** 测试用：清掉 memo。 */
export function __resetShellTimeoutPolicyCache(): void {
  _cachedPolicy = null;
}
