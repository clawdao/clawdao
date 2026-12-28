#!/usr/bin/env node
/**
 * build-lock-check.mjs — 「构建输出正在被别的进程使用」的预检。
 *
 * ── 为什么需要它 ─────────────────────────────────────────────────────────
 *
 * 2026-10-15 实测：Windows 上跑 `yarn build`，cargo 报
 *
 *     另一个程序正在使用此文件，进程无法访问。 (os error 32)
 *     warning: build failed, waiting for other jobs to finish...
 *
 * `os error 32` = ERROR_SHARING_VIOLATION。真正的原因不在 cargo：
 * 有一个**正在运行的 bun.exe**（上一次跑过的 ClawDao 实例留下的孤儿进程）
 * 把 `target/x86_64-pc-windows-msvc/release/embedded/agent-server/bin/bun.exe`
 * 打开了，而 **Windows 上正在执行的 exe 是锁死的** —— `tauri build` 往同一个
 * 位置复制资源时就撞上了。
 *
 * 这个报错极其难查，原因是它：
 *   - 出在 cargo 阶段，看起来像"编译失败"，与真实原因毫无关系；
 *   - 出现在**几十分钟之后**（前面的包都打完了）；
 *   - 不指名是谁占着，只说"另一个程序"。
 *
 * 典型的「注释说有个通道 ≠ 通道存在」同族问题：**报错的地方不是出问题的地方**。
 *
 * ── 判据要精确，否则就是误报 ───────────────────────────────────────────
 *
 * 「有进程用了我们的 target/」本身不一定是问题：
 *   - 进程占着 `target/x86_64-.../release/bun.exe`，而我们这一趟只编 arm64
 *     → 写入路径不重叠，**不报**；
 *   - 进程占着本趟**确实要重写**的某个 triple 的 release 目录下的文件
 *     → 一定会失败，**报**。
 *
 * 所以只检查「本次要编的 triple」的 release 目录。这也顺带解释了为什么
 * 「默认打三个包」把它放大了：一次发布里要写 3 个 triple 的 release 目录，
 * 撞上任何一个被占用的都会失败。
 *
 * ── 只在 Windows 上启用 ─────────────────────────────────────────────────
 *
 * POSIX 允许 unlink 一个正在运行的可执行文件（inode 引用计数），
 * 所以 mac / Linux 上这个检查没有意义，硬跑只会拖慢构建。
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

/** 我们要检查的输出根（本脚本只读，不创建）。 */
function releaseDirFor(repoRoot, triple) {
  return path.join(repoRoot, "target", triple, "release") + path.sep;
}

/**
 * 找出「正在占用本次要编的 triple 的构建输出」的进程。
 *
 * @param {object} opts
 * @param {string} opts.repoRoot  仓库根（绝对路径）
 * @param {string[]} opts.triples  本次要编的 target triples
 * @returns {Array<{pid:number, name:string, exePath:string, triple:string}>}
 */
export function findBuildOutputLocks({ repoRoot, triples }) {
  if (process.platform !== "win32") return [];
  const wanted = (triples ?? []).filter(Boolean);
  if (wanted.length === 0) return [];

  // 一条命令拿到全部进程的 exe 路径。`Get-CimInstance Win32_Process` 是
  // 唯一可靠的方式（`wmic` 在新版 Windows 上已移除，`Get-Process` 的
  // Path 属性对非当前用户的进程拿不到）。
  const ps =
    "Get-CimInstance Win32_Process | " +
    "Select-Object ProcessId,Name,ExecutablePath | ConvertTo-Json -Compress";
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", ps],
    { encoding: "utf8", timeout: 30_000, windowsHide: true },
  );
  if (r.status !== 0 || !r.stdout) return []; // 探测失败不该阻断构建

  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return [];
  }
  // 单个进程时 ConvertTo-Json 返回对象而不是数组
  const procs = Array.isArray(parsed) ? parsed : [parsed];

  const hits = [];
  for (const p of procs) {
    const exePath = p?.ExecutablePath;
    if (!exePath || !p?.ProcessId) continue;
    const resolved = path.resolve(exePath);
    for (const triple of wanted) {
      const dir = releaseDirFor(repoRoot, triple);
      if (resolved.toLowerCase().startsWith(dir.toLowerCase())) {
        hits.push({
          pid: p.ProcessId,
          name: p.Name ?? "?",
          exePath: resolved,
          triple,
        });
        break;
      }
    }
  }
  return hits;
}

/**
 * 把锁占用渲染成「用户能照着做」的文案。
 *
 * 措辞要点：说清**谁**占着（PID + 路径 + triple）、**为什么**会撞上
 * （Windows 上正在运行的 exe 锁死）、以及**怎么办**（关掉它）。
 * 不指名 PID 的「另一个程序正在使用此文件」是没有可操作性的。
 */
export function formatBuildLockWarning(locks, triples = []) {
  const lines = [
    `[build-lock] 构建输出正被其他进程占用，本次构建会失败。`,
    ``,
  ];
  for (const l of locks) {
    lines.push(`  • PID ${l.pid}  ${l.name}`);
    lines.push(`      ${l.exePath}`);
    lines.push(`      ↑ 位于 target/${l.triple}/release/ 内`);
  }
  if (triples.length > 1) {
    lines.push(``, `  本次要写这些 triple 的 release 目录：${triples.join(", ")}`);
  }
  lines.push(
    ``,
    `  为什么：Windows 上**正在运行的 exe 是锁死的**。这些进程还在执行`,
    `  构建输出里的二进制（最常见的是上一次跑过的 ClawDao 实例留下的`,
    `  孤儿 agent-server bun 进程），而 tauri build 要往同一个位置复制资源，`,
    `  于是撞上 ERROR_SHARING_VIOLATION —— cargo 只会说「另一个程序正在使用此文件」。`,
    ``,
    `  怎么办（可直接复制）：`,
    ...locks.map((l) => `      taskkill /PID ${l.pid} /F`),
    `    然后重新跑 \`yarn build\``,
    ``,
    `  注意：孤儿进程（父进程已退出）的 bun.exe 不会被自动回收 ——`,
    `  上面的 PID 就是这种情况，只能手动结束。`,
  );
  return lines.join("\n");
}

/** 本次构建会写哪些 triple（供调用方传入判据）。 */
export function triplesOf(packages) {
  return (packages ?? [])
    .filter((p) => p && typeof p === "object")
    .map((p) => p.outerTriple ?? p.triple)
    .filter(Boolean);
}
