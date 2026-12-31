#!/usr/bin/env node
/**
 * scripts/check-toolchain.mjs — 开发 / 打包工具链自检
 *
 * ## 为什么存在
 *
 * 仓库里原本有三处零散的环境检查，各自覆盖一小块，合起来仍有大洞：
 *
 *   - `scripts/check-build-env.mjs`（preinstall 钩子）只查 Windows **文件系统**
 *     是否支持 reparse point，一个外部工具都不查。
 *   - `scripts/preflight-build.mjs`（每次 `yarn build:*` 都跑）只查 stale 包 /
 *     sidecar 同步 / agent-server bundle，同样不查工具。
 *   - `apps/desktop/scripts/ci/build-desktop.mjs` 有一个 `requiredCommands`
 *     机制，但只有 `cargo`（Linux 再加 `pkg-config`），而且
 *     `yarn build:win:x64` 走的是 `build-win.mjs`，**根本不经过 build-desktop.mjs**。
 *
 * 结果就是：minisign、MSVC、rustup target 这类"装完平时用不到、缺了构建当场炸"
 * 的东西，只能等跑到 `beforeBuildCommand` 的最后一步才发现 —— 通常已经过去
 * 几十分钟。2026-10-03 的 `yarn build:win:x64` 就是这么挂在
 * `verify-updater-key` 上的。
 *
 * 本脚本把"要哪些工具、各自什么版本、缺了怎么装"变成一条命令。
 *
 * ## 用法
 *
 *   node scripts/check-toolchain.mjs              # 报告全部（缺关键项 exit 1）
 *   node scripts/check-toolchain.mjs --strict     # 条件性工具也视为必须
 *   node scripts/check-toolchain.mjs --json       # 机器可读
 *   node scripts/check-toolchain.mjs --platform win32|darwin|linux
 *
 * ## 退出码
 *
 *   0 — 全部通过（或只有条件性工具缺失，且未加 --strict）
 *   1 — 缺必须工具
 *
 * ## 判定规则
 *
 * 每个工具有 `required` 语义，分三档：
 *   - `always`   — 任何构建路径都要，缺了必定失败。
 *   - `platform` — 只在特定平台 / 构建路径要（MSVC、rustup target、webkit2gtk…）。
 *   - `conditional` — 由环境变量触发。**minisign 属于这一档**：
 *     设了 `UPDATER_KEY_B64`（或 `CLAWDAO_REQUIRE_UPDATER_KEY=1`）就必须有，
 *     否则本次构建不签名，minisign 缺失无所谓。
 *
 * 相关文档：docs/guides/dev-environment-prerequisites.md
 */

import { execFileSync, execSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// 宿主架构与 Windows 目标判定与构建脚本共用一份实现（§10 单一机制）：
// 这里若自己判一次，就又会出现"预检要求的 target 和实际编译的 target 不是
// 同一个"这类漂移。路径从 scripts/ 上溯两级进 apps/desktop。
import {
  describeHostArch,
  detectHostArch,
  hostTripleForArch,
} from "../apps/desktop/scripts/lib/host-arch.mjs";
import {
  WIN_TRIPLES,
  resolveWindowsBuildSet,
  resolveWindowsTargetPlan,
} from "../apps/desktop/scripts/lib/win-target.mjs";
import {
  getEnvVar,
  resolveMsvcEnv,
} from "../apps/desktop/scripts/lib/msvc-env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// ── CLI ──────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const STRICT = argv.includes("--strict");
const AS_JSON = argv.includes("--json");
const platformArgIndex = argv.indexOf("--platform");
const PLATFORM =
  platformArgIndex >= 0 && argv[platformArgIndex + 1]
    ? argv[platformArgIndex + 1]
    : process.platform;

const C = {
  reset: "[0m",
  dim: "[2m",
  red: "[31m",
  green: "[32m",
  yellow: "[33m",
  cyan: "[36m",
  bold: "[1m",
};
const c = (color, s) => (AS_JSON ? String(s) : `${color}${s}${C.reset}`);

// ── 版本比较（够用的 semver 前缀比较，不引第三方依赖）────────────
function parseVersion(raw) {
  if (!raw) return null;
  const m = String(raw).match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

function versionGte(actual, min) {
  const a = parseVersion(actual);
  const b = parseVersion(min);
  if (!a || !b) return null; // 无法判定 → 交给调用方决定
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
}

// ── 查找可执行文件 ────────────────────────────────────────────────
/** nvm-windows 的全局包位置：%LOCALAPPDATA%\nvm\<version>\ 与 %NVM_SYMLINK%。 */
function nvmGlobalCandidates(name) {
  const out = [];
  const roots = [
    process.env.NVM_SYMLINK,
    path.join(process.env.LOCALAPPDATA || "", "nvm"),
  ].filter(Boolean);
  for (const root of roots) {
    const direct = path.join(root, `${name}.cmd`);
    if (existsSync(direct)) out.push(direct);
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const nested = path.join(root, entry.name, `${name}.cmd`);
        if (existsSync(nested)) out.push(nested);
      }
    } catch {
      /* 目录不存在就算了 */
    }
  }
  return out;
}

/**
 * 在 PATH + 已知 Windows 安装位置里找命令。
 * 返回绝对路径或 null。
 *
 * 为什么要额外找 Windows 已知路径：nvm-windows / winget / 手工解压装的工具
 * 常常在 PATH 刷新之前就被装好了，用户当前那个终端还看不到。脚本
 * `verify-updater-key.mjs` 也有同样的 fallback 列表 —— 两边保持一致。
 */
function findCommand(name) {
  const isWin = PLATFORM === "win32";
  const which = isWin ? "where" : "which";
  try {
    const out = execSync(`${which} ${name}`, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: true,
    })
      .toString()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("INFO"));
    if (out && existsSync(out)) return out;
  } catch {
    /* not on PATH */
  }
  if (!isWin) return null;
  const home = process.env.USERPROFILE || "";
  const fallbacks = {
    minisign: [
      "C:\\ProgramData\\chocolatey\\bin\\minisign.exe",
      "C:\\Program Files\\minisign\\minisign-win64\\x86_64\\minisign.exe",
      "C:\\Tools\\minisign\\minisign-win64\\x86_64\\minisign.exe",
    ],
    cargo: [
      path.join(home, ".cargo", "bin", "cargo.exe"),
      path.join(home, ".cargo", "bin", "rustc.exe"),
    ],
    rustup: [path.join(home, ".cargo", "bin", "rustup.exe")],
    // nvm-windows 把每个 Node 版本的全局包放在
    // %APPDATA%\nvm\<version>\node_modules\ 下，而 nvm 的 symlink 目录
    // 未必在已经开着的终端的 PATH 里。
    yarn: nvmGlobalCandidates("yarn"),
  }[name];
  if (fallbacks) {
    for (const f of fallbacks) {
      if (existsSync(f)) return f;
    }
  }
  return null;
}

/** 跑一次命令取首行输出（用于取版本号）。失败返回 ""。 */
function probe(bin, args) {
  try {
    // Node >= 20.12 / 22 / 24 拒绝在不开 shell 的情况下 spawn `.cmd`
    // （CVE-2024-27980 缓解），会直接返回 EINVAL。yarn / tauri 这类
    // 命令在 Windows 上就是 `.cmd` shim，所以必须走 cmd。
    //
    // 用显式 ComSpec 而不是 `shell: true`：`shell: true` + 非空 args 会
    // 触发 DEP0190 弃用警告（参数只是拼接、不转义），而且在 preflight 里
    // 每次构建都刷一遍这种噪音很烦。这里把整条命令行作为**单个**参数
    // 交给 cmd.exe，Node 侧不做拼接。
    const isShim = PLATFORM === "win32" && /\.(cmd|bat)$/i.test(bin);
    const r = isShim
      ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", [bin, ...args].join(" ")], {
          encoding: "utf8",
          timeout: 15000,
        })
      : spawnSync(bin, args, { encoding: "utf8", timeout: 15000 });
    if (r.error || r.status !== 0) return "";
    return `${r.stdout || ""}${r.stderr || ""}`.split(/\r?\n/)[0].trim();
  } catch {
    return "";
  }
}

function hasCommand(name) {
  return findCommand(name) !== null;
}

// ── 环境触发的条件 ────────────────────────────────────────────────
const SIGNING_REQUESTED =
  Boolean((process.env.UPDATER_KEY_B64 || "").trim()) ||
  process.env.CLAWDAO_REQUIRE_UPDATER_KEY === "1";

// ── 仓库声明的版本要求（从 package.json 读，避免文档与实际漂移）────
function readEngines() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    return {
      node: pkg.engines?.node ?? null,
      packageManager: pkg.packageManager ?? null,
    };
  } catch {
    return { node: null, packageManager: null };
  }
}
const { node: NODE_RANGE, packageManager: PKG_MGR } = readEngines();

/**
 * 从 semver range 里取下界。`">=22 <=24"` → `"22"`。
 * 直接把非数字全删会得到 "2224"，所以必须显式抓 `>=` 那一段。
 */
function rangeLowerBound(range) {
  if (!range) return null;
  const m = String(range).match(/>=\s*(\d+(?:\.\d+)*)/);
  if (m) return m[1];
  const plain = String(range).match(/(\d+(?:\.\d+)*)/);
  return plain ? plain[1] : null;
}
const NODE_MIN = rangeLowerBound(NODE_RANGE);

/** yarn 1.x 的 "yarn@1.22.22" → "1.22.22" */
const YARN_WANTED = PKG_MGR ? String(PKG_MGR).split("@").pop() : null;

// ── 检查项定义 ────────────────────────────────────────────────────
/** @type {{id:string, name:string, why:string, level:string, platforms?:string[], install:string, check?:() => {ok:boolean, detail:string, hint?:string}}}[] */
const CHECKS = [
  {
    id: "node",
    name: "Node.js",
    why: "所有脚本 / vite / tauri CLI / preflight",
    level: "always",
    install:
      "nvm-windows: nvm install 24 && nvm use 24  |  或官网安装包（仓库 engines 要求 " +
      (NODE_RANGE ?? "见 package.json") +
      "）",
    check: () => {
      const v = process.versions.node;
      const ok = NODE_MIN ? (versionGte(v, NODE_MIN) ?? true) : true;
      return {
        ok,
        detail: `v${v}${NODE_RANGE ? `  (engines: ${NODE_RANGE})` : ""}`,
        hint: ok ? undefined : `低于 engines 要求的 ${NODE_MIN}`,
      };
    },
  },
  {
    id: "yarn",
    name: "Yarn",
    why: "workspace 依赖安装与全部 script 入口",
    level: "always",
    install: "npm i -g yarn@1   （仓库锁定 " + (YARN_WANTED ?? "yarn@1") + "）",
    check: () => {
      const bin = findCommand("yarn");
      if (!bin) {
        return {
          ok: false,
          detail: "未找到",
          hint: "nvm-windows 下还要确认 %NVM_SYMLINK% 在 PATH 里（新开的终端才会刷新）",
        };
      }
      const v = probe(bin, ["--version"]);
      const ok = YARN_WANTED ? (versionGte(v, YARN_WANTED) ?? true) : true;
      return {
        ok,
        detail: `${v || "(取不到版本号)"}${YARN_WANTED ? `  (packageManager 要求 ${YARN_WANTED})` : ""}  (${bin})`,
      };
    },
  },
  {
    id: "cargo",
    name: "Rust / cargo",
    why: "Tauri 编译整个桌面端；edition2024 依赖要求 rustc >= 1.85",
    level: "always",
    install:
      "https://rustup.rs  |  国内建议先设 RUSTUP_DIST_SERVER=https://mirrors.ustc.edu.cn/rust-static",
    check: () => {
      const bin = findCommand("cargo");
      if (!bin) return { ok: false, detail: "未找到" };
      const v = probe(bin, ["-V"]);
      const ok = versionGte(v, "1.85.0") ?? true;
      return {
        ok,
        detail: `${v.replace(/^cargo /, "")}  (要求 >= 1.85)`,
        hint: ok ? undefined : "edition2024 依赖（moxcms / image 0.25+）在 1.85 以下编译不过",
      };
    },
  },
  {
    id: "minisign",
    name: "minisign",
    why: SIGNING_REQUESTED
      ? "verify-updater-key 校验 UPDATER_KEY_B64 与仓库公钥是否同一把钥匙"
      : "仅在设置 UPDATER_KEY_B64（发布/签名构建）时才需要",
    level: "conditional",
    // 设了签名 key，minisign 就从"可选"升级为"必须"。这正是 2026-10-03
    // 那次 `yarn build:win:x64` 挂在 verify-updater-key 的场景 —— 有了这
    // 条，preflight 阶段就会拦下来，而不是几十分钟后。
    mandatory: () => SIGNING_REQUESTED,
    install:
      "macOS: brew install minisign  |  Linux: apt-get install -y minisign  |  " +
      "Windows: winget install jedisct1.minisign，或手工放到 " +
      "C:\\Tools\\minisign\\minisign-win64\\x86_64\\minisign.exe",
    check: () => {
      // 与 verify-updater-key.mjs 的 resolveMinisignPath() 保持一致：
      // $MINISIGN_BIN 是第一优先级，否则用户指向合法路径时这里会误报缺失。
      const override = process.env.MINISIGN_BIN;
      let bin = null;
      if (override && existsSync(override)) {
        bin = override;
      } else if (override) {
        return {
          ok: false,
          detail: `MINISIGN_BIN 指向不存在的文件: ${override}`,
          hint: "改对路径，或取消该变量让脚本回退到 PATH / 内置查找列表",
        };
      } else {
        bin = findCommand("minisign");
      }
      if (!bin) {
        return {
          ok: false,
          detail: "未找到",
          hint: SIGNING_REQUESTED
            ? "本次构建设置了 UPDATER_KEY_B64，minisign 是必须项"
            : "本次不签名构建，minisign 缺失不阻塞",
        };
      }
      const v = probe(bin, ["-v"]);
      return { ok: true, detail: `${v || "ok"}  (${bin})` };
    },
  },
  {
    id: "rustup-target",
    name: "rustup target",
    why: "cargo 交叉编译到打包目标架构",
    level: "platform",
    platforms: ["win32", "darwin", "linux"],
    // 需要两个 triple：宿主能原生编的那个（= `rustc -vV` 的 host），以及
    // 本次构建真正要打的那个（win32 见 lib/win-target.mjs）。x64 宿主上
    // 两者重合；ARM64 宿主上后者取决于你显式选了 x64 还是 arm64 包。
    install:
      "rustup target add <triple>  —— 宿主 triple 直接跑 `rustc -vV` 看 host 字段；" +
      "要打 x64 包再补 x86_64-pc-windows-msvc",
    check: () => {
      const rustup = findCommand("rustup");
      if (!rustup) {
        return { ok: false, detail: "rustup 未找到", hint: "先装 rustup" };
      }
      let installed = "";
      try {
        installed = execFileSync(rustup, ["target", "list", "--installed"], {
          encoding: "utf8",
          timeout: 20000,
        });
      } catch {
        return { ok: false, detail: "rustup target list 失败" };
      }
      const have = installed.split(/\s+/).filter(Boolean);

      // ── 宿主 triple 问 rustc，不问 Node ────────────────────────────
      // `process.arch === "arm64"` 这类写法在 **x64 Node 跑于 ARM64 Windows
      // 模拟层** 的机器上恒为 false：2026-10-12 用户就是这么被要求装一个
      // 本机根本编不出来的 x86_64 target，而真正能编的 aarch64 反而被当成
      // "额外的"。判定见 apps/desktop/scripts/lib/host-arch.mjs。
      const host = detectHostArch();
      const hostTriple = host.triple ?? hostTripleForArch(PLATFORM, host.arch);

      // ── 本次构建**实际要编**的 target ─────────────────────────────
      // "宿主能编什么" 和 "这次要打什么包" 是两个问题。
      //
      // 2026-10-15 起 Windows 上默认要打**三个包**（universal + arm64 + x64），
      // 所以预检默认要求**两个** windows target 都装好：
      //   x86_64-pc-windows-msvc   ← x64 包 + universal 的外层
      //   aarch64-pc-windows-msvc  ← arm64 包 + universal 包内的 ARM64 双胞胎
      // 少装一个不会让构建中止（build-win-all.mjs 会跳过打不出来的那个包），
      // 但预检必须**说出来** —— 否则用户是在"包没打出来"之后才发现的。
      //
      // 判定与 build-win-all.mjs 共用同一份（lib/win-target.mjs）：
      //   resolveWindowsBuildSet()  → 打哪几个包（决定要几个 target）
      //   resolveWindowsTargetPlan() → 钉死单个架构时用哪个 triple
      //
      // ⚠ 真正的构建里 build-win.mjs 会把 CLAWDAO_BUILD_WIN_TARGET 设成当前
      // 这一个包的架构，于是 set.kind 变成 "explicit"、只要求一个 target ——
      // 那正是我们要的：逐包构建时不该要求另一个包的 target。
      const required = hostTriple ? [hostTriple] : [];
      let plan = null;
      if (PLATFORM === "win32") {
        plan = resolveWindowsTargetPlan({ host, env: process.env });
        const set = resolveWindowsBuildSet({ host, env: process.env });
        if (plan.badArch || set.badArch) {
          return {
            ok: false,
            detail: `CLAWDAO_BUILD_WIN_TARGET="${set.badArch ?? plan.badArch}" 不是已知架构（可用: x64 / arm64）`,
            hint: "改对再跑；这个值会让 build-win-all.mjs 直接抛错",
          };
        }
        if (plan.triple && !required.includes(plan.triple)) required.push(plan.triple);
        if (set.kind === "all") {
          // 默认打三个包 → 两个架构的 target 都要在。
          for (const t of Object.values(WIN_TRIPLES)) {
            if (!required.includes(t)) required.push(t);
          }
        }
      }
      const needsExplicitChoice = plan?.kind === "ambiguous-arm64";

      // 真正的构建会由 build-win.mjs 的 ensureRustupTarget() 现场补装缺失的
      // target，所以这里缺失不硬阻塞（ok=false 仍然只是提示，见渲染分支），
      // 但必须把该装什么说清楚。
      const missing = required.filter((t) => !have.includes(t));
      const ok = missing.length === 0;

      const detailBits = [`宿主: ${describeHostArch(host)}`];
      if (plan) {
        detailBits.push(
          needsExplicitChoice
            ? "本次目标: 未指定（STRICT 模式下需显式选择）"
            : `本次目标: ${resolveWindowsBuildSet({ host, env: process.env }).packages
                .map((p) => p.kind)
                .join(" + ")}`
        );
      }
      detailBits.push(`已装: ${have.join(", ") || "(无)"}`);

      // target 齐了但"打什么包"还没定 —— 这正是本机最容易白等几十分钟的地方。
      // 走 note 而不是 hint：ok 行的 hint 不渲染（见下方渲染分支）。
      const note = needsExplicitChoice
        ? [
            "CLAWDAO_BUILD_WIN_STRICT=1 下 ARM64 宿主必须显式选目标：",
            "• 要 ARM64 包 → CLAWDAO_BUILD_WIN_TARGET=arm64 yarn build（本机原生，最快）",
            "• 要 x64 包   → yarn build:win:x64（x64 工具链跑在模拟层，慢；且还需 rustup target add x86_64-pc-windows-msvc）",
            "• 两个架构一个包 → yarn build:win:universal",
            "• 三个包全打  → CLAWDAO_BUILD_WIN_STRICT=0 yarn build（默认行为）",
          ].join("\n      ")
        : undefined;

      return {
        ok,
        detail: detailBits.join("  |  "),
        hint: missing.length > 0 ? `rustup target add ${missing.join(" ")}` : undefined,
        note:
          note ??
          (PLATFORM === "win32" && resolveWindowsBuildSet({ host, env: process.env }).kind === "all"
            ? [
                "Windows 默认打三个包（universal + arm64 + x64）。少装一个 target 不会中止构建，",
                "build-win-all.mjs 会跳过打不出来的那个包并提示怎么补 —— 但那一包就真的不在",
                "本地产物里。补齐后重跑即可。",
              ].join("\n      ")
            : undefined),
      };
    },
  },
  {
    id: "msvc",
    name: "Visual Studio 2022 Build Tools",
    why: "Windows 上 Tauri 用 MSVC 链接（cl.exe / link.exe / rc.exe）",
    level: "platform",
    platforms: ["win32"],
    install:
      "装 “生成工具 2022”，勾选工作负载 “使用 C++ 的桌面开发”；" +
      "x64 需 Microsoft.VisualStudio.Component.VC.Tools.x86.x64，" +
      "ARM64 需 Microsoft.VisualStudio.Component.VC.Tools.ARM64",
    check: () => {
      const vswhere =
        "C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe";
      if (!existsSync(vswhere)) {
        return { ok: false, detail: "vswhere 不存在（未装 VS / Build Tools）" };
      }
      const out = execSync(
        `"${vswhere}" -latest -products * -property displayName`,
        { stdio: ["pipe", "pipe", "pipe"], shell: true },
      )
        .toString()
        .trim();
      if (!out) return { ok: false, detail: "vswhere 未发现任何 VS 实例" };
      return { ok: true, detail: out };
    },
  },
  {
    // 上一条只证明 VS **装了**；这条证明 cargo 编译 C 依赖时**拿得到 MSVC 的
    // 头文件/库**。两者不是一回事 —— 2026-10-13 那次 `yarn build` 就是在
    // VS 明明装好的情况下，编译 20~40 分钟后死在
    // `ring` → clang → `'assert.h' file not found`。
    //
    // 成因见 apps/desktop/scripts/lib/msvc-env.mjs：`ring` 的 build.rs 在
    // win-arm64 上强制用 clang，而 clang 要认 MSVC 的 INCLUDE/LIB 布局。
    //
    // level: conditional = **不阻塞**。这台机器若本来就有一套能自动发现
    // MSVC 的 LLVM，解析失败也不代表构建会失败；宁可报出来也不误杀。
    id: "msvc-dev-env",
    name: "MSVC 开发环境 (INCLUDE/LIB)",
    why: "ring 在 win-arm64 强制用 clang 编 C 代码，clang 需要 MSVC 的头文件/库",
    level: "conditional",
    platforms: ["win32"],
    install:
      "装 VS Build Tools 的「使用 C++ 的桌面开发」工作负载（ARM64 勾上）；" +
      "或在 Developer Command Prompt (x64_arm64) 里跑构建",
    check: () => {
      const { arch } = detectHostArch();
      const res = resolveMsvcEnv({ arch });
      if (res.skipped === "already-initialized") {
        return { ok: true, detail: "已在 MSVC 环境里（INCLUDE/LIB 已就位）" };
      }
      if (res.skipped === "not-windows") {
        return { ok: true, detail: "非 Windows，跳过" };
      }
      if (res.ok) {
        const tools = getEnvVar(res.vars, "VCToolsInstallDir");
        return {
          ok: true,
          detail: `可从 ${res.vcvars} 解析  |  VC tools: ${tools || "(未知)"}`,
        };
      }
      return {
        ok: false,
        detail: `解析失败：${res.reason}`,
        hint:
          "构建会在 ring 处报 `assert.h file not found`。修：装 VS Build Tools 的" +
          "「使用 C++ 的桌面开发」（ARM64 勾上），或改在 Developer Command Prompt (x64_arm64) 里打包",
      };
    },
  },
  {
    id: "pkg-config",
    name: "pkg-config + webkit2gtk",
    why: "Linux 上解析 webkit2gtk / openssl / gtk 的 -I -l 路径",
    level: "platform",
    platforms: ["linux"],
    install:
      "见 scripts/lib/vm-bootstrap.sh（apt: build-essential / libwebkit2gtk-4.1-dev / " +
      "libssl-dev / libgtk-3-dev / librsvg2-dev / libayatana-appindicator3-dev）",
    check: () => {
      if (!hasCommand("pkg-config")) {
        return { ok: false, detail: "pkg-config 未找到" };
      }
      // ⚠ 不能用 probe() 判存在性：`pkg-config --exists` 成功时**没有输出**，
      //   probe() 对「成功但无输出」返回 "" ⇒ 永远判失败（2026-12-31 CI 实测：
      //   libwebkit2gtk-4.1-dev 已装上，预检仍报"解析不到 webkit2gtk"）。
      //   判存在性必须用退出码。
      const ok =
        spawnSync("pkg-config", ["--exists", "webkit2gtk-4.1"], { timeout: 10000 }).status === 0 ||
        spawnSync("pkg-config", ["--exists", "webkit2gtk-4.0"], { timeout: 10000 }).status === 0;
      return {
        ok,
        detail: ok ? "webkit2gtk 可解析" : "pkg-config 在，但解析不到 webkit2gtk",
        hint: ok ? undefined : "apt install libwebkit2gtk-4.1-dev",
      };
    },
  },
  {
    id: "xcode",
    name: "Xcode Command Line Tools",
    why: "macOS 编译 + 签名/公证（codesign / notarytool / spctl）",
    level: "platform",
    platforms: ["darwin"],
    install: "xcode-select --install   |  公证还需 notarytool（Xcode 13+ 自带）",
    check: () => {
      if (!hasCommand("xcode-select")) {
        return { ok: false, detail: "xcode-select 未找到" };
      }
      const p = probe("xcode-select", ["-p"]);
      return {
        ok: Boolean(p),
        detail: p || "xcode-select 存在但未指向任何 developer dir",
        hint: p ? undefined : "运行 xcode-select --install",
      };
    },
  },
  {
    id: "zigbuild",
    name: "cargo-zigbuild + zig",
    // ⚠ 2026-10-14 订正：这里原先写"Windows 反向交叉（ARM64 host → x64）"需要
    // zigbuild，**那是错的**。实测 ARM64 Windows VM 上不装 zig、直接用 MSVC 的
    // Hostx64 交叉工具集就编出了 x86_64 包（881s / 0 错误 / PE machine=0x8664），
    // 详见 apps/desktop/scripts/ci/build-win.mjs 的跨架构判据段。
    // zigbuild 现在只跟 macOS 的跨架构 / universal2 有关。
    why: "macOS 跨架构 / universal2",
    level: "conditional",
    install: "cargo install --locked cargo-zigbuild zigbuild",
    check: () => {
      const cargoZig = hasCommand("cargo-zigbuild");
      const zig = hasCommand("zig");
      return {
        ok: cargoZig || zig,
        detail: `cargo-zigbuild=${cargoZig ? "有" : "无"}  zig=${zig ? "有" : "无"}`,
        hint:
          cargoZig || zig
            ? undefined
            : "只有 build:mac:universal / build:mac 跨架构 才需要；" +
              "Windows 的 ARM64↔x64 交叉由 MSVC 交叉工具集承担，不需要 zig",
      };
    },
  },
  {
    id: "nsis",
    name: "NSIS 工具集（Tauri 下载）",
    why: "Windows 出 NSIS 安装包；Tauri 在打包阶段才去 GitHub 下载，网络一抖就前功尽弃",
    // conditional 而非 platform：Tauri 缺了会自己下载，构建**照样能过**，
    // 只是把一个几十分钟的编译押在一次网络请求上。设成阻塞会打断所有
    // 没预置过的机器（含 CI），所以默认只警告，`--strict` 才拦。
    level: "conditional",
    platforms: ["win32"],
    install:
      "预置一次即可，之后打包不再联网：\n" +
      "        node scripts/ci/preseed-nsis-tools.mjs\n" +
      "      它按 tauri-bundler 源码里的 SHA1 校验后落盘到 %LOCALAPPDATA%\\tauri\\NSIS。\n" +
      "      实在拉不动可设 TAURI_BUNDLER_TOOLS_GITHUB_MIRROR(_TEMPLATE) 走镜像。",
    check: () => {
      // 判定逻辑与 tauri-bundler 的 bundle_project() 一致：
      // NSIS 目录存在 **且** 13 个必需文件齐全 → 打包器不会联网。
      const nsisDir = process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, "tauri", "NSIS")
        : path.join(process.env.HOME || "", ".cache", "tauri", "NSIS");
      const required = [
        "makensis.exe",
        "Bin/makensis.exe",
        "Stubs/lzma-x86-unicode",
        "Stubs/lzma_solid-x86-unicode",
        "Plugins/x86-unicode/additional/nsis_tauri_utils.dll",
        "Include/MUI2.nsh",
        "Include/FileFunc.nsh",
        "Include/x64.nsh",
        "Include/nsDialogs.nsh",
        "Include/WinMessages.nsh",
        "Include/Win/COM.nsh",
        "Include/Win/Propkey.nsh",
        "Include/Win/RestartManager.nsh",
      ];
      const missing = required.filter(
        (f) => !existsSync(path.join(nsisDir, ...f.split("/"))),
      );
      if (missing.length === 0) {
        return { ok: true, detail: `已就绪 (${nsisDir})` };
      }
      return {
        ok: false,
        detail: `未预置，缺 ${missing.length}/${required.length} 个文件`,
        hint: `打包阶段会联网下载，网络抖了就是 'Peer disconnected'。先跑：node scripts/ci/preseed-nsis-tools.mjs（缺: ${missing.slice(0, 3).join(", ")}…）`,
      };
    },
  },
  {
    id: "max-path",
    name: "资源路径长度（NSIS MAX_PATH）",
    why: "NSIS 的 File 指令不走 \\\\?\\ 前缀，开不出 ≥260 字符的路径；超限就直接 abort 安装包",
    level: "conditional",
    install:
      "删不掉的那几个是 @mistralai/mistralai 的运行时 .js，只能缩短构建路径。\n" +
      "        subst X: C:\\dev\\clawdao     然后从 X:\\ 下跑 yarn build:win:x64\n" +
      "      （或把仓库整体挪到更短的真实路径，如 C:\\d\\clawdao）。",
    check: () => {
      // 只在 Windows + NSIS 路径上成立；macOS/Linux 没有 260 限制。
      if (PLATFORM !== "win32") return { ok: true, detail: "非 Windows，不适用" };
      const nm = path.join(
        repoRoot,
        "packages/clawdao/node_modules",
      );
      if (!existsSync(nm)) return { ok: true, detail: "node_modules 未铺开，本轮不适用" };
      // NSIS: MAX_PATH 260 含结尾 NUL → 可用上限 259
      const SAFE = 259;
      const over = [];
      const stack = [nm];
      while (stack.length) {
        const dir = stack.pop();
        let entries;
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const e of entries) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) stack.push(p);
          else if (e.isFile() && p.length > SAFE) over.push(p);
        }
      }
      if (over.length === 0) {
        return { ok: true, detail: `无超过 ${SAFE} 字符的资源路径` };
      }
      over.sort((a, b) => b.length - a.length);
      return {
        ok: false,
        detail: `${over.length} 个资源路径超过 ${SAFE} 字符（最长 ${over[0].length}）`,
        hint:
          `会在打包阶段炸：failed opening file "${over[0]}…"。\n` +
          `        这些是 @mistralai/mistralai 的运行时 .js，删不掉 —— 必须缩短构建路径：\n` +
          `        subst X: ${repoRoot}   →  然后从 X:\\ 下跑 yarn build:win:x64`,
      };
    },
  },
  {
    id: "python",
    name: "Python（可选）",
    why: "只影响“用户项目是 Python 项目”时的运行，不影响构建",
    level: "conditional",
    install:
      "manifest.json 的 runtimes 声明了 bin/python.exe (3.12.7)，但 " +
      "setup-embedded-services.cjs **不会安装它**；缺省时 runtimeRegistry 回退到 PATH 上的 python。",
    check: () => {
      const bin = findCommand("python");
      if (!bin) {
        return {
          ok: false,
          detail: "未找到",
          hint: "仅当要运行 Python 用户项目时需要；注意 WindowsApps\\python.exe 是商店占位桩，不是真 Python",
        };
      }
      // 微软商店的占位桩是个 0 字节 reparse point，跑起来会去开商店。
      let size = -1;
      try {
        size = statSync(bin).size;
      } catch {
        /* ignore */
      }
      const v = size === 0 ? "" : probe(bin, ["--version"]);
      return {
        ok: Boolean(v),
        detail: v || `${bin}（疑似 Microsoft Store 占位桩，0 字节）`,
      };
    },
  },
];

// ── 执行 ─────────────────────────────────────────────────────────
/**
 * 该项缺失是否阻塞本次构建。单一判定点，避免"文档说阻塞、代码算不阻塞"。
 *   1. 条目自带 mandatory() 且返回 true —— 条件被触发（如设了 UPDATER_KEY_B64）
 *   2. level === "always"           —— 任何构建路径都要
 *   3. level === "platform"         —— 就是该平台的硬前提
 *   4. level === "conditional" + --strict —— 用户要求保守模式
 */
function isBlocking(item) {
  if (typeof item.mandatory === "function" && item.mandatory()) return true;
  if (item.level === "always" || item.level === "platform") return true;
  if (STRICT && item.level === "conditional") return true;
  return false;
}

const results = [];
for (const item of CHECKS) {
  if (item.platforms && !item.platforms.includes(PLATFORM)) continue;
  let r;
  try {
    r = item.check();
  } catch (e) {
    r = { ok: false, detail: `检查自身抛错: ${e.message}` };
  }
  results.push({ ...item, ...r, blocking: r.ok ? false : isBlocking(item) });
}

const missing = results.filter((r) => !r.ok);

if (AS_JSON) {
  console.log(
    JSON.stringify(
      {
        platform: PLATFORM,
        strict: STRICT,
        signingRequested: SIGNING_REQUESTED,
        tools: results.map((r) => ({
          id: r.id,
          name: r.name,
          level: r.level,
          ok: r.ok,
          blocking: r.blocking,
          detail: r.detail,
          hint: r.hint,
          note: r.note,
          install: r.install,
        })),
      },
      null,
      2,
    ),
  );
} else {
  console.log(c(C.cyan, `\n━━━ toolchain check (${PLATFORM}) ━━━`));
  if (SIGNING_REQUESTED) {
    console.log(
      c(C.yellow, "  检测到 UPDATER_KEY_B64 —— 本次为签名构建，minisign 是必须项"),
    );
  }
  console.log();
  for (const r of results) {
    const mark = r.ok ? c(C.green, "✓") : r.blocking ? c(C.red, "✗") : c(C.yellow, "!");
    const badge =
      r.level === "always" ? c(C.dim, "[必须]") : r.level === "platform" ? c(C.dim, "[本平台]") : c(C.dim, "[可选]");
    console.log(`  ${mark} ${r.name.padEnd(30)} ${badge}  ${r.detail}`);
    if (!r.ok && r.hint) console.log(`      ${c(C.yellow, "→ " + r.hint)}`);
    // ok 行也要能说话：ARM64 宿主上「target 都齐了但还没选打什么包」属于
    // 通过但必须动手的情况，塞进 hint 会被 !r.ok 的分支吞掉。
    if (r.ok && r.note) console.log(`      ${c(C.cyan, "→ " + r.note)}`);
  }
  console.log();
  if (missing.length === 0) {
    console.log(c(C.green, "✓ 工具链完整，可以开始构建"));
  } else {
    const blocking = missing.filter((r) => r.blocking);
    if (blocking.length > 0) {
      console.log(
        c(C.red, `✗ ${blocking.length} 个工具缺失${STRICT ? "（--strict 视为阻塞）" : "（阻塞）"}：`),
      );
      for (const r of blocking) {
        console.log(`    ${c(C.bold, r.name)}: ${r.install}`);
      }
      console.log();
      console.log(c(C.dim, "  详细说明: docs/guides/dev-environment-prerequisites.md"));
    } else {
      console.log(c(C.yellow, `⚠ ${missing.length} 个可选工具缺失（非本次构建阻塞）`));
    }
  }
  console.log();
}

process.exit(results.some((r) => r.blocking) ? 1 : 0);
