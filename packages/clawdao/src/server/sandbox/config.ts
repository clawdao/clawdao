/**
 * 容器沙箱的**参数构造层** —— plan 076 W2.1 / W2.2。
 *
 * ⭐ 为什么把它单独拆出来（而且不 import docker）：
 *   这一层是「安全边界」的**声明**。它决定容器被赋予哪些能力，
 *   而**能不能跑通**是另一件事（要真有 Docker）。
 *   ⇒ 拆开后，**不需要 Docker 就能测**「我们到底允许了什么」。
 *   这也是本仓一贯的做法：安全属性必须有守卫，且守卫要能在 CI 上跑。
 *
 * ## 硬化 flag 的取舍（对标业界容器沙箱的 docker exec 实践）
 *
 * | flag | 作用 | 备注 |
 * |---|---|---|
 * | `--cap-drop ALL` | 丢掉**全部** Linux capability | 比逐个 drop 更严格；容器里 agent 不需要任何 capability |
 * | `--memory` / `--memory-swap` | 限制内存，且 swap 与内存**相等**（= 禁用 swap） | 防止 agent 用 swap 把机器拖死 |
 * | `--network none` | 断网 | ⚠️ 这会让 agent **不能联网** ⇒ 见下面的 `network` 模式 |
 * | `--pids-limit` | 限制进程数 | 防 fork 炸弹 |
 * | `--read-only` | 根文件系统只读 | 只有显式挂载点可写 |
 * | `--user` | 以非 root 运行 | 容器内 root ≈ 宿主 root（除非 userns） |
 * | `-v` | 只挂载**当前项目目录** | 别的宿主路径一律看不见 |
 * | `--workdir` | 工作目录 | ⭐ W2.2：**切项目 = 换 workdir + 换挂载**，**不新建容器** |
 *
 * ## ⚠️ 关于 `--network none`
 *
 * 部分上游 agent 沙箱的默认取向是**断网**（agent 只能通过宿主的代理出网）。
 * 但 ClawDao 的 agent **需要联网**（调 LLM、装依赖、查文档）⇒
 * 默认给 `bridge`（宿主的 docker0 网桥，可出网但**不能**访问宿主回环地址）。
 * 想彻底断网就配 `sandbox.network = "none"`。
 */

import { delimiter, isAbsolute, join, relative, resolve, sep } from 'path';
import { realpathSync } from 'fs';
import { homedir } from 'os';

/** 沙箱模式。 */
export type SandboxMode = 'off' | 'docker';

export interface SandboxConfig {
  /** 沙箱模式。默认 `off`（= 不静默降级：用户没开就不沙箱，但 doctor 会提示）。 */
  mode: SandboxMode;
  /** 容器镜像。 */
  image: string;
  /** 常驻容器名（整机一个）。 */
  container: string;
  /** 内存上限（字节）。 */
  memoryBytes: number;
  /** 进程数上限。 */
  pidsLimit: number;
  /** 网络模式：`none` | `bridge` | `host`。 */
  network: 'none' | 'bridge' | 'host';
  /** 是否只读根文件系统。 */
  readOnlyRootfs: boolean;
  /** 命令超时（毫秒）。 */
  timeoutMs: number;
  /**
   * ⭐ **工作区根** —— 常驻容器把**它**挂进去（rw）。
   *
   *   为什么不是「当前项目目录」：**容器的挂载在创建时就固定了**，
   *   `docker exec` **没有** `-v` ⇒ 没法按次换挂载。
   *   ⇒ 要满足「整机一个常驻容器 + 切项目不新建容器」（plan W2.2），
   *     挂载点只能是**所有项目的公共父目录**（= 工作区根）。
   *   ⇒ 代价：容器里能看见**工作区内**的其他项目（不是只有当前项目）。
   *     换来的是：宿主**其它**路径（`~/.ssh`、`/etc`、别的项目树）依然看不见。
   */
  workspaceRoot: string;
}

/** 默认配置（保守取向的默认值）。 */
export const DEFAULT_SANDBOX_CONFIG: SandboxConfig = {
  mode: 'off',
  image: 'clawdao-sandbox:latest',
  container: 'clawdao-sandbox',
  memoryBytes: 2 * 1024 * 1024 * 1024, // 2 GiB
  pidsLimit: 512,
  network: 'bridge',
  readOnlyRootfs: true,
  timeoutMs: 120_000,
  // 工作区根默认 = `~/ClawDao`（ClawDao 的用户数据根，所有项目都在它下面）。
  workspaceRoot: '',
};

/**
 * 从环境变量读沙箱配置。
 *
 * ⭐ **不静默降级**：`CLAWDAO_SANDBOX=off` 是**明确**的选择；
 *   没设时按 `off` 走，但 `doctor` 会告诉用户「沙箱没开」。
 */
export function readSandboxConfig(
  env: NodeJS.ProcessEnv = process.env,
  base: SandboxConfig = DEFAULT_SANDBOX_CONFIG,
): SandboxConfig {
  const mode = (env.CLAWDAO_SANDBOX ?? base.mode).trim();
  const network = (env.CLAWDAO_SANDBOX_NETWORK ?? base.network).trim();
  return {
    ...base,
    mode: mode === 'docker' ? 'docker' : 'off',
    image: env.CLAWDAO_SANDBOX_IMAGE?.trim() || base.image,
    container: env.CLAWDAO_SANDBOX_CONTAINER?.trim() || base.container,
    network:
      network === 'none' || network === 'host' || network === 'bridge'
        ? network
        : base.network,
    readOnlyRootfs:
      env.CLAWDAO_SANDBOX_READONLY === '0' ? false : base.readOnlyRootfs,
    workspaceRoot:
      env.CLAWDAO_SANDBOX_WORKSPACE?.trim() || base.workspaceRoot || defaultWorkspaceRoot(),
  };
}

/** 工作区根的默认值：`~/ClawDao`。 */
export function defaultWorkspaceRoot(): string {
  return join(homedir(), 'ClawDao');
}

/** 一次沙箱执行的请求。 */
export interface SandboxExecRequest {
  /** 要执行的命令（argv 形态，不走 shell ⇒ 没有注入面）。 */
  command: string[];
  /** 工作目录（= 项目目录）。会作为 `--workdir` 且被**挂载**进去。 */
  cwd: string;
  /** 额外的环境变量。 */
  env?: Record<string, string>;
  /** 交互式（分配 TTY）。 */
  tty?: boolean;
  /** stdin 内容。 */
  stdin?: string;
}

/**
 * `docker exec` **实际支持**的 flag 白名单。
 *
 * ⭐⭐ 这是 2026-10-21 **实跑抓到的坑**：
 *   `--cap-drop` / `--memory` / `--memory-swap` / `--pids-limit` /
 *   `--network` / `--read-only` / `--tmpfs` / `-v` 都是 **`docker run`** 的 flag，
 *   **`docker exec` 一律报 `unknown flag`** ⇒ 整条命令根本执行不了
 *   （实测 exit 125）。
 *
 *   ⇒ 硬化 flag 全部归**容器创建**（`buildDockerRunArgv`）；
 *     exec 只负责「在已硬化的容器里、切到某个目录、跑一条命令」。
 *
 *   这条清单本身就是守卫的一部分：exec 的 argv 里出现**任何**不在表里的 flag
 *   ⇒ 构造就是错的（见 `sandbox.test.ts` 的守卫）。
 */
export const DOCKER_EXEC_SUPPORTED_FLAGS: ReadonlySet<string> = new Set([
  '-i',
  '-t',
  '--interactive',
  '-tty',
  '--user',
  '-u',
  '--workdir',
  '-w',
  '--env',
  '-e',
  '--detach',
  '-d',
  '--privileged',
  '--no-stdin',
]);

/**
 * 构造 `docker exec` 的 argv。
 *
 * ⭐ 这是**执行位置的声明**（硬化在容器创建时已经做完）。
 *
 * @param req   执行请求
 * @param cfg   沙箱配置
 * @param opts  额外选项（uid/gid 用于 `--user`）
 */
export function buildDockerExecArgv(
  req: SandboxExecRequest,
  cfg: SandboxConfig = DEFAULT_SANDBOX_CONFIG,
  opts: { uid?: number; gid?: number } = {},
): string[] {
  if (!req.command.length) {
    throw new Error('sandbox exec requires a non-empty command');
  }
  if (!req.cwd) {
    throw new Error('sandbox exec requires a cwd');
  }

  const argv: string[] = ['exec'];

  // ── 交互式 ──────────────────────────────────────────────────────────
  // ⭐⭐⭐ **`-i` 与 `-t` 互斥**（2026-10-22 真机实测 docker 得出）：
  //   | docker exec 的 flag | stdin 形态        | 实测结果 |
  //   |---|---|---|
  //   | `-t`               | 管道              | ✅ **成功**（docker 自己分配 pts；**不要求**调用方有真 TTY）|
  //   | `-i`               | 管道              | ❌ `not a tty`（命令本身要 TTY 时）|
  //   | `-t -i`            | 管道              | ❌ **`the input device is not a TTY`** |
  //
  //   ⇒ 原写法（`有 stdin 就 -i` + `要 tty 就 -t`）⇒ **同时要 stdin 和 TTY 时必炸**
  //   ⇒ 而且炸在 docker 层，报错与「上下文」无关 ⇒ 极难定位。
  //   ⇒ **TTY 优先**：要 TTY 就不给 `-i`（stdin 走继承父进程，见 `execInSandbox`）。
  if (req.tty) {
    argv.push('-t');
  } else if (req.stdin !== undefined) {
    argv.push('-i');
  }

  // ── 以非 root 运行（与容器创建时的 `--user` 一致）────────────────────
  const uid = opts.uid ?? process.getuid?.() ?? 1000;
  const gid = opts.gid ?? process.getgid?.() ?? uid;
  argv.push('--user', `${uid}:${gid}`);

  // ── 工作目录 = 项目目录（容器里已挂载工作区根 ⇒ 这个路径存在）───────
  // ⭐⭐ **必须用 realpath**（2026-10-22 端到端实测）：
  //   容器里的挂载点路径 = `docker run -v` 时给的**字面量**
  //   ⇒ 而 `buildDockerRunArgv` 挂的是 **realpath 后的**工作区根
  //   ⇒ 这里若用未解析的 `req.cwd`（如 `/tmp/x` 而挂载是 `/private/tmp/x`）
  //   ⇒ 容器里**这个目录不存在** ⇒ `chdir` 失败。
  //   ⇒ **挂载源与 workdir 必须是同一个 realpath 形式**。
  argv.push('--workdir', realpathOrResolve(req.cwd));

  // ── 环境变量 ─────────────────────────────────────────────────────────
  for (const [k, v] of Object.entries(req.env ?? {})) {
    argv.push('--env', `${k}=${v}`);
  }

  argv.push(cfg.container);
  argv.push(...req.command);
  return argv;
}

/**
 * ⭐⭐⭐ 解析路径的**符号链接**（不存在时退回 `resolve`）。
 *
 * ⭐⭐ **为什么必须解析**（2026-10-22 端到端实测抓到的真缺陷）：
 *   macOS 上 `/tmp` 是 `/private/tmp` 的**符号链接**
 *   ⇒ `process.cwd()` 返回的是**解析后**的 `/private/tmp/...`
 *   ⇒ 而 `CLAWDAO_SANDBOX_WORKSPACE=/tmp/...` 是**未解析**的
 *   ⇒ 两者字符串不等 ⇒ `relative()` 算出 `../private/tmp/...`
 *   ⇒ 工作区判定失败 ⇒ **沙箱在 macOS 上对 `/tmp` 下的项目完全不可用**
 *   （错误信息还写得很像"你项目放错地方了" ⇒ 极具误导性）。
 *
 *   ⭐ 而且**只修判定不够**：`docker -v /tmp/ws:/tmp/ws` 时，
 *   **容器内的路径就是字面量 `/tmp/ws`** ⇒ `--workdir /private/tmp/ws/proj`
 *   在容器里**不存在** ⇒ ⇒ 挂载源与 workdir 必须**用同一个 realpath**。
 *
 * ⇒ 所以：**判定用、挂载用、workdir 用，三处必须一致** ⇒ 统一走这个函数。
 */
export function realpathOrResolve(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    // 路径还不存在 ⇒ 退回 resolve（后续创建后再解析也不迟）
    return abs;
  }
}

/**
 * 项目目录是否在**工作区根**之内（= 容器里能看见）。
 *
 * ⭐ 容器只挂了工作区根 ⇒ 工作区外的项目**在容器里不存在**。
 *   与其让 docker 报一个莫名其妙的错，不如在这里说清楚。
 */
export function projectInWorkspace(cwd: string, cfg: SandboxConfig): boolean {
  // ⭐⭐ 两边都**解析符号链接**（理由见 realpathOrResolve 的注释）
  const root = realpathOrResolve(cfg.workspaceRoot || defaultWorkspaceRoot());
  const rel = relative(root, realpathOrResolve(cwd));
  if (rel === '') return true;
  return !rel.startsWith('..') && !isAbsolute(rel);
}

/** 构造 `docker run` 的 argv（**首次**创建常驻容器时用）。 */
export function buildDockerRunArgv(
  cfg: SandboxConfig = DEFAULT_SANDBOX_CONFIG,
  opts: { uid?: number; gid?: number; workdir?: string } = {},
): string[] {
  const argv: string[] = [
    'run',
    '-d', // 后台常驻
    '--name', cfg.container,
    '--cap-drop', 'ALL',
    '--memory', String(cfg.memoryBytes),
    '--memory-swap', String(cfg.memoryBytes),
    '--pids-limit', String(cfg.pidsLimit),
    '--network', cfg.network,
    '--security-opt', 'no-new-privileges:true',
  ];
  const uid = opts.uid ?? process.getuid?.() ?? 1000;
  const gid = opts.gid ?? process.getgid?.() ?? uid;
  argv.push('--user', `${uid}:${gid}`);
  if (cfg.readOnlyRootfs) {
    // ⭐⭐⭐ **`--read-only` 本身必须在这里**（2026-10-22 真机验收抓到的漏）：
    //   之前**只**加了 `--tmpfs /tmp`（那是"只读根下让 /tmp 可写"的配套），
    //   **从没加 `--read-only` 本身** ⇒ 根文件系统其实**可写**。
    //   ⇒ `docker inspect` 显示 `ReadonlyRootfs: false`。
    //   ⇒ 而且**看不出来**：容器以非 root 跑 ⇒ 写 /etc/passwd 一样是
    //   "Permission denied" ⇒ 只读与"权限不足"两件事**症状一样**、
    //   **根因不同** ⇒ 不查 inspect 就会误判成"只读生效了"。
    //   ⇒ 现补上，并由 `sandbox.test.ts` 断言 argv 里**确实有** `--read-only`。
    argv.push('--read-only');
    // 只读根文件系统下 `/tmp` 必须可写（很多工具要写临时文件）
    argv.push('--tmpfs', '/tmp:rw,size=256m');
  }
  // ⭐ 只挂**工作区根**（容器的挂载创建后固定，`docker exec` 改不了 ⇒
  //   要满足「整机一个常驻容器 + 切项目不新建容器」，挂载点只能是公共父目录）。
  // ⭐⭐ **用 realpath**（2026-10-22 端到端实测）：
  //   macOS 上 `/tmp` ⇒ `/private/tmp` ⇒ 若挂载源是 `/tmp/ws` 而 workdir 用
  //   `/private/tmp/ws/proj` ⇒ 容器里那个路径**不存在** ⇒ chdir 失败。
  //   ⇒ 挂载源与 workdir **统一 realpath**（见 realpathOrResolve 的注释）。
  const workspace = realpathOrResolve(opts.workdir || cfg.workspaceRoot || defaultWorkspaceRoot());
  argv.push('-v', `${workspace}:${workspace}:rw`);
  argv.push('-w', workspace);
  argv.push(cfg.image, 'sleep', 'infinity');
  return argv;
}

/**
 * 沙箱镜像的 Dockerfile 内容（plan W2.1：基线 `bookworm-slim`）。
 *
 * ⭐ 为什么是 bookworm-slim 而不是 alpine：
 *   alpine 用 musl ⇒ 很多 Node/Python 预编译二进制跑不起来；
 *   agent 的工具链是 Node + Python + 常见 CLI ⇒ glibc 才稳。
 *
 * ⭐ 装了什么：agent 常用的那一小撮（git/curl/python3/node 运行时由宿主注入，
 *   这里只保证「没有网络时也能干活」的最小集合）。
 *
 * ## ⭐⭐⭐ apt 源可配置（`ARG DEBIAN_MIRROR`）—— 换源是**必需**能力
 *
 * **为什么必需**（2026-10-22 本机实测）：
 *   - Debian 官方源（`deb.debian.org`）实测 **8.5 kB/s**
 *     ⇒ 8.7MB 的 Packages 索引下了 **1278 秒**；
 *   - 同一台机器实测 `mirrors.aliyun.com` = **10.8 MB/s**
 *     ⇒ **快约 1200 倍**；
 *   - 容器内实测：`apt-get update` 从 **74 秒 → 8 秒**。
 *
 * ⇒ 用 `CLAWDAO_SANDBOX_DEBIAN_MIRROR=http://mirrors.aliyun.com` 换源。
 * ⇒ **默认留空 = 官方源**（其它环境行为不变）。
 *
 * ### ⚠️⚠️ 换源请用 **`http://`** 而不是 `https://`（2026-10-22 实测）
 *
 * `debian:bookworm-slim` **没有系统证书**（`ca-certificates` 正是我们要装的
 * 第一个包 ⇒ 鸡生蛋）⇒ https 源会**证书校验失败** ⇒ apt 拿不到索引。
 * ⇒ 用 `http://`（仓库完整性仍由 apt 的 **GPG 签名**保证，不是裸奔）。
 * ⇒ 容器内实测（http）：`apt-get update` **15 秒**，且索引**真的落盘**。
 *
 * ### ⚠️⚠️ `apt-get update` 返回 0 **不代表成功**（2026-10-22 实测）
 *
 * 索引**全失败**时 apt 仍返回 0（只打 W 警告）⇒ 少了断言，
 * 镜像会「构建成功」但**一个包都没装上**，而报错出现在 install 那一步
 * ⇒ 根因（换源/网络）离报错点很远 ⇒ 极难定位。
 * ⇒ Dockerfile 里**显式断言** `lists/` 下有 `Packages` 文件，否则 `exit 1`。
 *
 * ### ⚠️ 这段内容是 TS **模板字面量** ⇒ 三个必须守的纪律
 *
 * ① **不写反引号** —— 反引号会**提前截断**模板字面量
 *    ⇒ 整个模块语法错误（实测踩了**三次**，第三次还是在解释这个坑的注释里）。
 *    ⇒ 解释性长文一律写在**这个 TS 注释**里，不写在 Dockerfile 注释里。
 * ② **不写裸 `${...}`** —— 会被 TS 当成自己的插值吃掉
 *    ⇒ 需要字面量 `${...}` 时写 `\${...}`。
 * ③ **不写 `\.`** —— 模板字面量会把它吃成 `.`
 *    ⇒ 正则里的点用字符类 `[.]`。
 *
 * ⭐ 这三条都**不影响 TS 类型检查**（第 ①②条是语法错误，第③条是静默语义漂移）
 *   ⇒ 靠"小心"没用 ⇒ `sandbox-mirror.test.ts` 里有**文本级**守卫
 *   （在 TS 解析前扫源码 ⇒ 连语法错误都能提前抓）。
 *
 * ### ⚠️⚠️ sed 的**分隔符**必须用 `#` 号，不能用竖线（2026-10-22 实测）
 *
 * 换源那两条规则里，模式含 `(deb|security)` ⇒ 若用竖线做 `s` 命令的分隔符，
 * sed 会把竖线当成字段分隔 ⇒ 报 `unknown option to s` ⇒ **整条 sed 失败**
 * ⇒ **换源静默不生效**：URIs 仍是官方源，而 apt 照样能跑
 * ⇒ 看起来「构建成功」，实际源没换（这是最坏的一类：报喜不报忧）。
 *
 * ⇒ 分隔符选 `#` 号：模式与替换串里都不含 `#` 号。
 * ⇒ 容器内实测（`deb.debian.org` → `mirrors.aliyun.com`）：
 *   `apt-get update` 从 **74 秒 → 8 秒**。
 */
export const SANDBOX_DOCKERFILE = `# ClawDao 沙箱镜像（plan 076 W2.1）
#
# 基线用 debian:bookworm-slim —— alpine 的 musl 会让很多 Node/Python
# 预编译二进制跑不起来（agent 的工具链正是这两类）。
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \\
    LANG=C.UTF-8 \\
    PIP_NO_CACHE_DIR=1

# apt mirror switch: build arg DEBIAN_MIRROR, empty means the official source.
# (full rationale and pitfalls live in the TS doc comment above this constant)
ARG DEBIAN_MIRROR=""
RUN if [ -n "$DEBIAN_MIRROR" ]; then \\
      sed -i -E \\
        -e "s#https?://(deb|security)[.]debian[.]org/debian-security#\${DEBIAN_MIRROR}/debian-security#g" \\
        -e "s#https?://(deb|security)[.]debian[.]org/debian#\${DEBIAN_MIRROR}/debian#g" \\
        /etc/apt/sources.list.d/debian.sources; \\
      grep URIs /etc/apt/sources.list.d/debian.sources; \\
    fi

# agent 常用的那一小撮。刻意**不**装编译工具链 —— 沙箱里不该编译东西。
#
# ⚠️⚠️ **装包前必须确认索引真的拉下来了**（2026-10-22 实测踩到）：
#   apt-get update 在**索引全失败**时**仍然返回 0**（只打 W 警告）
#   ⇒ 少了这一步，镜像会「构建成功」但里面**一个包都没装上**
#   ⇒ 表现是「apt-get install 报 Unable to locate package」
#   ⇒ 而根因在上一步（换源/网络），不是 install 那一步 ⇒ 极难定位。
RUN set -e; \\
    apt-get update; \\
    if ! ls /var/lib/apt/lists/ | grep -q Packages; then \\
      echo "FATAL: apt index is empty -- check the mirror and the network (see the W warnings above)" >&2; \\
      exit 1; \\
    fi; \\
    apt-get install -y --no-install-recommends \\
      ca-certificates \\
      curl \\
      git \\
      openssh-client \\
      python3 \\
      python3-pip \\
      ripgrep \\
      less \\
      jq \\
      procps \\
      tini \\
    ; \\
    rm -rf /var/lib/apt/lists/*

# 工作目录（真实项目目录会被 -v 覆盖挂进来）
WORKDIR /workspace

# 常驻容器靠 tini 收尸（否则被 kill 的子进程会变僵尸）
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
`;

/**
 * 构造 `docker build` 的 argv（**纯函数** ⇒ 守卫可以查表，不必真的跑 docker）。
 *
 * ⭐⭐ 为什么必须抽成纯函数：
 *   CLI（`src/cli/commands/misc.ts`）与网关（`src/server/routes/sandbox.ts`）
 *   曾各写一份「读镜像源 → 拼 `--build-arg`」⇒ **两份实现必然漂移**
 *   （这正是本仓反复出现的病：同一件事两处实现）。
 *   ⇒ 现在**只有这一份**定义，两边都调它 ⇒ 结构上不可能分叉。
 *
 * ⭐ 顺序有讲究：`docker build` 的 flag 必须排在**构建上下文目录之前**
 *   （目录名之后的参数会被当成构建参数/缓存选项）⇒ 守卫会断言这一点。
 *
 * ⭐ 换源是**可选**的：没设 `CLAWDAO_SANDBOX_DEBIAN_MIRROR` 时**不加** `--build-arg`
 *   ⇒ Dockerfile 里 `ARG DEBIAN_MIRROR=""` 留空 ⇒ 走官方源（其它环境行为不变）。
 */
export function buildSandboxImageBuildArgs(
  cfg: SandboxConfig = DEFAULT_SANDBOX_CONFIG,
  contextDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const mirror = (env.CLAWDAO_SANDBOX_DEBIAN_MIRROR ?? '').trim();
  const args = ['build', '-t', cfg.image];
  if (mirror) args.push('--build-arg', `DEBIAN_MIRROR=${mirror}`);
  args.push(contextDir);
  return args;
}

/**
 * 把「允许的根」从一个分隔符串里读出来。
 *
 * ⭐ 用平台分隔符（Windows 是 `;`）—— AGENTS.md 明令禁止 split(':')
 *   （会把 `C:\foo` 拆成 `C` + `\foo`）。
 */
export function parsePathList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(delimiter).map((s) => s.trim()).filter(Boolean);
}
