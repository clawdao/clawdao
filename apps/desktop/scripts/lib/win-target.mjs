#!/usr/bin/env node
/**
 * win-target.mjs — 「Windows 这次到底按哪个 target 打包」的唯一判定点。
 *
 * ── 为什么它必须是共享的 ───────────────────────────────────────────────
 *
 * 两处需要同一个答案，而它们分属两个进程、两种失败风格：
 *
 *   - `build-desktop.mjs`（真构建）：解析出 triple 就用；在 ARM64 宿主上
 *     没显式指定就**硬失败**（AGENTS.md「Windows 打包架构硬约束」第 2 条）。
 *   - `check-toolchain.mjs`（预检）：需要在**动手编译之前**就知道该装哪个
 *     rustup target，但它不能抛异常，只能给提示。
 *
 * 早期这两处各写一份判断，于是 preflight 按 Node 的架构要 target、build
 * 按 Node 的架构选 target，而两者都不是宿主真实架构（见 lib/host-arch.mjs
 * 的事故说明）。这里抽成一份 plan：调用方按 `kind` 决定"用"还是"报"。
 *
 * ── plan.kind 的含义 ───────────────────────────────────────────────────
 *
 *   explicit      CLAWDAO_BUILD_WIN_TARGET=x64|arm64 显式指定
 *   follow-host   CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH=1，按宿主架构（x64 宿主）
 *   host-arch     宿主是 ARM64 且显式 follow-host → aarch64
 *   default       x64 宿主且没指定 → x86_64
 *   universal     ⭐ ARM64 宿主且没指定 → **仍然打 x86_64**（一个包覆盖全部）
 *   ambiguous-arm64  仅在 `CLAWDAO_BUILD_WIN_STRICT=1` 下出现：ARM64 宿主
 *                     且没指定 → 硬失败（发版纪律模式，见下）
 *
 * ── 为什么 ARM64 宿主也默认打 x86_64（2026-10-14 修正）──────────────────
 *
 * 这里**曾经**是 `auto-arm64`：ARM64 宿主且没指定 target 就自动按宿主原生
 * aarch64 打包。那是 2026-10-13 用户拍板的，理由是"在 ARM64 Windows 上只有
 * 带明确架构的那几条命令能跑通，`yarn build` 全废"。
 *
 * 但它产生了一个更严重的、用户实测踩到的后果：**产物在 Intel 机器上
 * 根本装不了**。NSIS 的 `setup.exe` 是 32 位 x86 stub，所以包拷到 ARM64
 * 机器上装得好好的、看不出任何异常，直到有人把它发给 Intel 用户，
 * 那边弹「此应用无法在你的电脑上运行」——而这个系统对话框不带任何
 * 可操作信息，收件人只会认为收到了病毒或损坏的安装包。
 *
 * 这跟"构建慢"不是一个量级的问题：**慢只影响我们自己，架构错会打到
 * 用户手里，而且是在远离现场的地方爆。** 一个不能用的发版默认值，
 * 比一个慢的发版默认值糟糕得多。
 *
 * 现在的规则：**默认永远打 x86_64**。理由是 x64 二进制在 Intel Windows 上
 * 原生跑、在 ARM64 Windows 上走系统自带的 x64 模拟层也跑，是"一个包覆盖
 * 全部 Windows"的唯一选择（与 macOS 上 universal 包的逻辑同源）。
 * 需要原生 ARM64 性能时显式说 `CLAWDAO_BUILD_WIN_TARGET=arm64`，产物
 * 单独发布、明确标注，不作为通用包的替代。
 *
 * **纪律模式**：真要发版给别人、想每次都被问一遍时，设
 * `CLAWDAO_BUILD_WIN_STRICT=1` 恢复硬失败，把选择权交回给人。
 *
 * 为什么 x64 宿主的默认也是 x86_64：同上，"一个包覆盖全部"的唯一选择，
 * 且无需任何额外 target。
 *
 * ── 2026-10-15 更新：默认从「一个包」改为「三个包」──────────────────────
 *
 * 上面这套"默认永远打 x86_64"解决的是**单个包的架构正确性**，但它让
 * `yarn build` / `yarn release` 只产出三个目标中的一个 —— 这台 ARM64 宿主
 * 原生编译 ARM64 的能力被白白扔掉，且与 macOS 上"默认打满三个 arch"的
 * 行为不一致。用户的诉求很直接：这两个核心命令的目标就是**把所有可打包的
 * 目标都打出来**。
 *
 * 于是本文件分成两个问题、两个函数：
 *
 *   resolveWindowsTargetPlan()   → 这次用哪个 triple（预检 / consolidate 用）
 *   resolveWindowsBuildSet()     → 这次打哪几个包（编排器用，默认三个）
 *
 * ⚠ **"默认永远打 x86_64"这条纪律并没有被推翻**，它现在表达的是
 * "x64 包永远要在场"（它是唯一能覆盖 Intel 的那个），而不是
 * "只准打 x64"。三个包同时产出之后，用户拿到任何一个都有得选，
 * 架构错配的风险反而比"只发一个包但发错了"更低。
 */

/** `--arch` token → Rust target triple。反向映射见 release-artifacts.mjs。 */
export const WIN_TRIPLES = {
  x64: "x86_64-pc-windows-msvc",
  arm64: "aarch64-pc-windows-msvc",
};

/**
 * 解析本次 Windows 构建的目标。**不抛异常** —— 调用方自己决定怎么报。
 *
 * @param {{ host: {arch:string}, env?: NodeJS.ProcessEnv }} args
 * @returns {{ kind: "explicit"|"follow-host"|"host-arch"|"universal"|"default"|"ambiguous-arm64",
 *             triple: string|null,
 *             arch: string|null,
 *             badArch?: string }}
 */
export function resolveWindowsTargetPlan({ host, env = process.env }) {
  const explicit = String(env.CLAWDAO_BUILD_WIN_TARGET ?? "").trim().toLowerCase();
  if (explicit) {
    if (!WIN_TRIPLES[explicit]) {
      return {
        kind: "explicit",
        triple: null,
        arch: null,
        badArch: explicit,
      };
    }
    return { kind: "explicit", triple: WIN_TRIPLES[explicit], arch: explicit };
  }

  const hostIsArm64 = host.arch === "arm64";

  if (env.CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH === "1") {
    return hostIsArm64
      ? { kind: "host-arch", triple: WIN_TRIPLES.arm64, arch: "arm64" }
      : { kind: "follow-host", triple: WIN_TRIPLES.x64, arch: "x64" };
  }

  if (hostIsArm64) {
    // 纪律模式：发版场景下把选择权完全交回给人，不做任何自动决定。
    if (env.CLAWDAO_BUILD_WIN_STRICT === "1") {
      return { kind: "ambiguous-arm64", triple: null, arch: null };
    }
    // 默认：**通用包**。x86_64 二进制在 Intel 上原生跑、在 ARM64 上走系统
    // 自带的 x64 模拟层也跑 —— 一个包覆盖全部 Windows，是唯一不会把
    // 「装不上」这种问题带到用户面前的默认。
    return { kind: "universal", triple: WIN_TRIPLES.x64, arch: "x64" };
  }

  return { kind: "default", triple: WIN_TRIPLES.x64, arch: "x64" };
}

/**
 * Windows 一次完整发布要产出的三个包。
 *
 * ── 为什么是三个而不是一个（2026-10-15）──────────────────────────────────
 *
 * macOS 上 `yarn build` 一直默认打满三个 arch（arm64 + x64 + universal），
 * 因为 macOS 有原生 universal2：lipo 把两个 Mach-O slice 塞进同一个文件。
 * Windows 侧长期是"默认只打 x86_64 一个包"，于是**这台 ARM64 宿主上原生编译
 * 的那一半能力被白白扔掉**——用户明确指出这一点，而且它和 mac 的行为不一致。
 *
 * Windows 没有 universal2（一个 PE 只有一个 Machine 字段，见 pe-arch.mjs），
 * 但"一个安装包兼容双架构"有等价实现：包里带两份二进制、安装器按 CPU 选
 * （build-win-universal.mjs + installer.nsh）。所以"打三个"在 Windows 上是
 * 完全可实现的，只是第三个产物的**实现方式**与 mac 不同：
 *
 *   mac  universal = 一个 fat binary（Tauri 的一等公民）
 *   win  universal = x64 外层 + 包内 ARM64 双胞胎（安装期切换）
 *
 * 三个包各有明确用途，不重复：
 *   x64       Intel / x64 Windows 原生；ARM64 上靠系统 x64 模拟层也能跑
 *   arm64     ARM64 原生（Surface 等），本机 ARM64 宿主上编它是最快的一条
 *   universal 不想挑架构的人只下一个；ARM64 机器上装它会拿到原生二进制
 *
 * ── 仍然坚持的纪律 ───────────────────────────────────────────────────────
 *
 * 本表**不改变**「发版包里必须有一个能在 Intel 上装的包」这个约束——恰恰相反，
 * 三个包同时在场意味着无论用户拿到哪个，都能选对。真正被这条新默认取代的是
 * 「只能产出一个包」这件事本身。
 *
 * `kind` / `label` / `needs` 的含义：
 *   kind   编排时用来分派到具体脚本（universal → build-win-universal.mjs）
 *   label  release/<version>/ 文件名里的 arch 段（universal / x64 / aarch64）
 *   needs  产出它**必须**先能编出来的架构（universal 需要 x64 和 arm64 都要）
 *   arch   直接决定外层 target triple 的架构；universal 的外层是 x64
 */
export const WIN_PACKAGES = {
  universal: {
    kind: "universal",
    label: "universal",
    arch: null, // 外层用 x64，见 outerTriple
    outerTriple: WIN_TRIPLES.x64,
    needs: ["x64", "arm64"],
  },
  x64: {
    kind: "x64",
    label: "x64",
    arch: "x64",
    outerTriple: WIN_TRIPLES.x64,
    needs: ["x64"],
  },
  arm64: {
    kind: "arm64",
    label: "aarch64",
    arch: "arm64",
    outerTriple: WIN_TRIPLES.arm64,
    needs: ["arm64"],
  },
};

/** 默认产物顺序：universal 在最前，因为它要吃掉 arm64 的编译产物做资源暂存。 */
export const WIN_PACKAGE_ORDER = ["universal", "arm64", "x64"];

/**
 * 解析「这次 Windows 要打哪几个包」。
 *
 * 与 `resolveWindowsTargetPlan`（回答"用哪个 triple"）是**两个不同的问题**：
 * 那份判定的产物是一个 triple，适合 check-toolchain / consolidate 这类
 * "只需要知道一个 target"的调用方；这份的产物是**一组包**，给编排器用。
 *
 * 优先级（从高到低）：
 *   1. `CLAWDAO_BUILD_WIN_TARGET=x64|arm64` → 只打这一个架构（显式钉死）
 *   2. `CLAWDAO_BUILD_WIN_HOST_ONLY=1`（或既有的
 *      `CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH=1`）→ 只打宿主架构
 *   3. `CLAWDAO_BUILD_WIN_STRICT=1`         → ARM64 宿主上拒绝自动决定（抛给调用方）
 *   4. 默认                                 → 三个包全打（能打几个打几个）
 *
 * 第 4 条的"能打几个打几个"是**能力探测之后**的事：这里只决定"想要什么"，
 * 探测在 build-win-all.mjs 里做（MSVC 工具 / rustup target 缺了就跳过该包，
 * 而不是让发布流程死在第一个缺失的工具上）。
 *
 * @param {{ host: {arch:string}, env?: NodeJS.ProcessEnv }} args
 * @returns {{ kind: "all"|"explicit"|"host-only"|"ambiguous-arm64",
 *             packages: Array<{kind:string,label:string,arch:string|null,needs:string[]}>,
 *             badArch?: string }}
 * @throws 不会抛。`ambiguous-arm64` / `badArch` 由调用方决定怎么报
 *   （build 抛错，check-toolchain 给提示）。
 */
export function resolveWindowsBuildSet({ host, env = process.env }) {
  const explicit = String(env.CLAWDAO_BUILD_WIN_TARGET ?? "").trim().toLowerCase();
  if (explicit) {
    if (!WIN_TRIPLES[explicit]) {
      // badArch 与 resolveWindowsTargetPlan 保持同名同义：check-toolchain
      // 已经在读这个字段，不要让它变成两套错误协议。
      return { kind: "explicit", packages: [], badArch: explicit };
    }
    return {
      kind: "explicit",
      packages: [{ ...WIN_PACKAGES[explicit], triple: WIN_TRIPLES[explicit] }],
    };
  }

  // 两个 env 指向同一件事：只打宿主架构。FOLLOW_HOST_ARCH 是既有的（服务于
  // 单 triple 的 plan），HOST_ONLY 是这次为"包集合"补的同义名字 —— 两者都认，
  // 免得"设了 FOLLOW_HOST_ARCH 却拿到三个包"这种反直觉结果。
  if (env.CLAWDAO_BUILD_WIN_HOST_ONLY === "1" || env.CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH === "1") {
    const arch = host.arch === "arm64" ? "arm64" : "x64";
    return { kind: "host-only", packages: [{ ...WIN_PACKAGES[arch], triple: WIN_TRIPLES[arch] }] };
  }

  if (env.CLAWDAO_BUILD_WIN_STRICT === "1" && host.arch === "arm64") {
    return { kind: "ambiguous-arm64", packages: [] };
  }

  return {
    kind: "all",
    packages: WIN_PACKAGE_ORDER.map((k) => ({ ...WIN_PACKAGES[k] })),
  };
}

/**
 * ARM64 宿主 + 未显式指定时的默认行为告示。
 *
 * 2026-10-15 起默认不再是"只打一个 x86_64 包"，而是**三个包全打**
 * （universal + arm64 + x64），所以这段文案讲的是"我们替你决定了打哪些，
 * 以及每个包的用途与代价"。
 */
export function formatWindowsTargetUniversalChoice({ host, describeHost }) {
  return [
    `[build] ARM64 host → building ALL Windows packages (universal + arm64 + x64).`,
    ``,
    `  host arch : ${describeHost ? describeHost(host) : host.arch}`,
    ``,
    `  Same contract as macOS, where \`yarn build\` has always produced one`,
    `  installer per arch. Anything this host cannot build is skipped with a`,
    `  warning instead of aborting the release.`,
    ``,
    `  Packages:`,
    `    • universal  one installer carrying both binaries; ARM64 machines get`,
    `                the native ones (NSIS switches at install time)`,
    `    • arm64      ARM64-native, compiled natively here (the fast one)`,
    `    • x64        the one that runs on Intel — and on ARM64 via the OS's`,
    `                built-in x64 emulation. NEVER drop this one: an`,
    `                ARM64-only package installs fine here (NSIS setup.exe is`,
    `                a 32-bit x86 stub) and then refuses to launch on Intel`,
    `                with 「此应用无法在你的电脑上运行」 — on someone else's`,
    `                machine, days later.`,
    ``,
    `  Cost: x86_64 is cross-compiled here (needs`,
    `  \`rustup target add x86_64-pc-windows-msvc\` + the x64 emulation layer),`,
    `  so a full run is roughly 3x a single-arch one. Slow only ever costs us;`,
    `  a wrong-arch release costs the user.`,
    ``,
    `  Overrides:`,
    `    • just the ARM64 package  → CLAWDAO_BUILD_WIN_TARGET=arm64 yarn build`,
    `    • just the x64 package    → CLAWDAO_BUILD_WIN_TARGET=x64 yarn build`,
    `    • host arch only         → CLAWDAO_BUILD_WIN_HOST_ONLY=1 yarn build`,
    `    • always follow the host → CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH=1 yarn build`,
    `    • be asked every time    → CLAWDAO_BUILD_WIN_STRICT=1 yarn build`,
    `    • universal package only → yarn build:win:universal`,
  ].join("\n");
}

/**
 * ARM64 宿主 + 未显式选目标时的拒绝文案（**仅 `CLAWDAO_BUILD_WIN_STRICT=1`**）。
 * 单独抽出来是因为它同时服务 build 的错误与预检的提示，两边文案必须一致。
 */
export function formatWindowsTargetRefusal({ host, describeHost }) {
  return [
    `[build] REFUSING to pick a Windows target on an ARM64 host (CLAWDAO_BUILD_WIN_STRICT=1).`,
    ``,
    `  host arch : ${describeHost ? describeHost(host) : host.arch}`,
    ``,
    `  Pick one:`,
    `    • universal x86_64 package → yarn build:win:x64`,
    `        (runs on both Intel and ARM64 Windows; slower here — cross-compiled)`,
    `    • ARM64-native package    → CLAWDAO_BUILD_WIN_TARGET=arm64 yarn build`,
    `        (⚠ will NOT run on Intel/x64 Windows)`,
    `    • both                    → yarn build:win:universal`,
    `        (see build-win-universal.mjs)`,
    `    • all three               → CLAWDAO_BUILD_WIN_STRICT=0 yarn build`,
    `    • always follow the host  → CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH=1 yarn build`,
    ``,
    `  Note: without STRICT, this build produces all three packages`,
    `  (universal + arm64 + x64). STRICT exists so a release is never assembled`,
    `  on an unattended machine with a package set nobody chose on purpose.`,
  ].join("\n");
}