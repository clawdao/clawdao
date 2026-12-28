#!/usr/bin/env node
/**
 * scripts/lib/minisign-resolver.mjs — 定位 minisign 可执行文件的**唯一**来源
 *
 * ## 为什么要有这个模块
 *
 * 仓库里有四处会 spawn `minisign`：
 *
 *   - `lib/verify-updater-key.mjs`        （构建前校验公钥一致性）
 *   - `lib/extract-pubkey-from-privkey.mjs`（从私钥反推公钥的修复脚本）
 *   - `generate-manifest.mjs`             （发布时签 updater manifest）
 *   - `ci/generate-updater-key.mjs`       （轮换密钥时生成密钥对）
 *
 * 其中只有第一处做过路径解析（$MINISIGN_BIN → PATH → Windows 兜底列表），
 * 另外三处直接 `spawn("minisign", …)`。于是同一台机器上，
 * `yarn build:win:x64` 校验通过、紧接着 `generate-manifest --sign` 却挂：
 *
 *     [generate-manifest] Sign failed for windows-x86_64: spawn minisign ENOENT
 *
 * 这不是"少装了东西"，而是**同一份工具的定位逻辑存在三份实现**。
 * 按 coding-standards §10（单一机制）收敛到这里。
 *
 * ## 解析顺序（先命中先返回）
 *
 *   0. `$MINISIGN_BIN` — 显式绝对路径。优先，且**校验存在性**：路径写错时
 *      直接报错，不静默回退（否则会 hides 掉 PATH 上另一份装错的二进制）。
 *   1. `where minisign` / `which minisign`
 *   2. Windows 已知安装位置（choco / 手工解压 / C:\Tools）
 *   3. macOS / Linux 已知位置（homebrew / apt）
 *
 * ## 为什么 Windows 还需要 2/3 兜底
 *
 * winget、nvm-windows 这类安装器在 PATH 刷完之前就写好了文件，用户当前那个
 * 终端还看不到新条目。脚本注释里记着 2026-09 v1.0.29 的一次真实事故
 * （"'minisign' is not recognized as an internal or external command"）。
 *
 * ## 已知安装位置（Windows）
 *
 *   C:\ProgramData\chocolatey\bin\minisign.exe                   # choco 默认
 *   C:\Program Files\minisign\minisign-win64\x86_64\minisign.exe # 手工解压
 *   C:\Tools\minisign\minisign-win64\x86_64\minisign.exe         # 无管理员权限时
 *
 * 后两个是 AGENTS.md v1.0.24 / v1.0.27 推荐的路径，其中 `C:\Tools\...`
 * 不需要管理员权限，**无提权环境首选**。
 *
 * 相关文档：docs/guides/dev-environment-prerequisites.md
 */

import { execSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import process from "node:process";

/** @type {Record<string, string[]>} 已知安装位置（按平台） */
const KNOWN_LOCATIONS = {
  win32: [
    "C:\\ProgramData\\chocolatey\\bin\\minisign.exe",
    "C:\\Program Files\\minisign\\minisign-win64\\x86_64\\minisign.exe",
    "C:\\Tools\\minisign\\minisign-win64\\x86_64\\minisign.exe",
  ],
  darwin: [
    "/opt/homebrew/bin/minisign", // Apple Silicon
    "/usr/local/bin/minisign", // Intel
  ],
  linux: [
    "/usr/local/bin/minisign",
    "/usr/bin/minisign",
  ],
};

/**
 * 解析 minisign 的绝对路径。
 *
 * @param {string} [platform] 覆盖平台判定（测试用）
 * @returns {string} 绝对路径（已 realpath 规范化，消掉 8.3 短名）
 * @throws 找不到 / $MINISIGN_BIN 指向不存在的文件时抛错，message 含安装指引
 */
export function resolveMinisignPath(platform = process.platform) {
  const isWin = platform === "win32";
  const whichCmd = isWin ? "where" : "which";
  const candidates = KNOWN_LOCATIONS[platform] ?? KNOWN_LOCATIONS.linux;

  // (0) 显式覆盖 —— 优先级最高，且不存在就报错而不是继续找。
  const override = process.env.MINISIGN_BIN;
  if (override) {
    if (!existsSync(override)) {
      throw new Error(
        `MINISIGN_BIN="${override}" does not exist. Point it at a real minisign ` +
          `executable, or unset it to fall back to PATH / the platform list.`,
      );
    }
    return realpathSync(override);
  }

  // (1) PATH
  try {
    const out = execSync(`${whichCmd} minisign`, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: true,
    })
      .toString()
      .split(/\r?\n/)
      .map((l) => l.trim())
      // Windows 的 `where` 可能先吐 "INFO: Could not find files..." 之类的行
      .find((l) => l && !l.startsWith("INFO"));
    if (out && existsSync(out)) {
      return realpathSync(out);
    }
  } catch {
    // which/where 非零退出 → 落到兜底列表
  }

  // (2) 已知安装位置
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }

  const install = isWin
    ? "winget install jedisct1.minisign  (or: choco install -y minisign, " +
      "or extract to C:\\Tools\\minisign\\minisign-win64\\x86_64\\minisign.exe)"
    : platform === "darwin"
      ? "brew install minisign"
      : "apt-get install -y minisign";

  throw new Error(
    `minisign binary not found. Searched: $MINISIGN_BIN, PATH via '${whichCmd}', ` +
      `plus: ${candidates.join(", ")}. Install with: ${install}.`,
  );
}

/**
 * 便捷版：拿不到就返回 null 而不是抛错（用于"有就用、没有就降级"的调用点）。
 *
 * @param {string} [platform]
 * @returns {string|null}
 */
export function tryResolveMinisignPath(platform = process.platform) {
  try {
    return resolveMinisignPath(platform);
  } catch {
    return null;
  }
}
