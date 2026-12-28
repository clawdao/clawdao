/**
 * packages/clawdao/scripts/ci/run-windows-subset.ts —— Windows CI 门禁的**执行器**。
 *
 * ## 为什么不是 workflow 里的一段 bash
 *
 * 第一版就是在 YAML 里用 `mapfile -t FILES < <(...)` 读清单。它有三个坑：
 *   1. **`mapfile` 是 bash 4+** —— macOS 自带的是 bash 3.2（没有 mapfile）
 *      ⇒ 「本地跑同一条命令」这件事直接做不到（实测：静默退化成裸 `bun test`，
 *      跑了全量 2930 条 —— 看起来像跑过了，其实跑的不是那份子集）；
 *   2. Windows 上 checkout 可能带 **CRLF**（`core.autocrlf`）⇒ 带 `\r` 的路径
 *      会让 `bun test` 报「找不到文件」，而看起来像「测试坏了」；
 *   3. 「每个文件必须存在」的校验得在 shell 里手写循环。
 *
 * ⇒ 把「读清单 + 校验 + 执行」放进一个**跑得动在所有平台**的 TS 脚本：
 *   本地与 CI **同一条命令**（`bun run scripts/ci/run-windows-subset.ts`），
 *   清单仍是唯一真值（`scripts/ci/windows-test-subset.txt`）。
 *
 * ## 它做的四件事
 *
 * 1. 逐行读清单（`#` 注释 / 空行 / CRLF 都吃掉）；
 * 2. **每个文件必须真实存在** —— 改名/搬家后忘了同步清单 ⇒ 这里直接非 0 退出
 *    （而不是「静默少跑一个文件」——那与「跑过了」在日志里同形）；
 * 3. 把**本次到底跑哪些文件**逐条打进日志（读日志的人能自己核对）；
 * 4. `bun test <显式文件...>`，**退出码原样传出**（不许吞）。
 *
 * ## ⚠️ 它**不**跑全量
 *
 * `bun test src` 有既有失败（测量时 1 条：命令注册表完整性）⇒ 全量一上 Windows
 * 会让 job **恒红** ⇒ 恒红 = 没有门禁。既有失败的处理见
 * `docs/CL-3-Windows-CI-门禁.md` §3。
 *
 * 用法（在 `packages/clawdao/` 下，本地与 CI 相同）：
 *   bun run scripts/ci/run-windows-subset.ts
 *
 * @module scripts/ci/run-windows-subset
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** `packages/clawdao/` —— 清单里的路径都相对它。 */
const PKG_ROOT = path.resolve(import.meta.dir, '../..');
const MANIFEST = path.join(PKG_ROOT, 'scripts/ci/windows-test-subset.txt');

/**
 * 读清单：去注释、去空行、去 CRLF、去首尾空白。
 *
 * ⚠️ 故意**不 export**：本文件是**可执行脚本**（下面就是主流程）⇒
 *   被 import 就会当场跑测试。想复用解析逻辑请改这个文件，别 import 它。
 */
function readSubsetManifest(manifestPath: string = MANIFEST): string[] {
  return readFileSync(manifestPath, 'utf8')
    .split('\n')
    .map((line) => line.replace(/\r$/, '').replace(/#.*$/, '').trim())
    .filter((line) => line.length > 0);
}

const files = readSubsetManifest();

if (files.length === 0) {
  console.error(`::error::子集清单解析出 0 个文件 —— 清单格式坏了：${MANIFEST}`);
  process.exit(1);
}

const missing = files.filter((rel) => !existsSync(path.join(PKG_ROOT, rel)));
if (missing.length > 0) {
  console.error('::error::清单里这些文件不存在（改名/搬家后忘了同步清单？）：');
  for (const rel of missing) console.error(`  · ${rel}`);
  console.error(`清单位置：${path.relative(process.cwd(), MANIFEST)}`);
  process.exit(1);
}

console.log(`[win-subset] 平台=${process.platform} / bun=${process.versions.bun ?? '?'}`);
console.log(`[win-subset] 清单：${path.relative(process.cwd(), MANIFEST)}`);
console.log(`[win-subset] 本次跑 ${files.length} 个测试文件：`);
for (const rel of files) console.log(`  · ${rel}`);

// ⭐ 退出码**原样传出**：本脚本只做「把清单变成参数 + 校验」，不解释测试结果。
const r = spawnSync('bun', ['test', ...files], { stdio: 'inherit', cwd: PKG_ROOT });
if (r.error) {
  console.error(`[win-subset] 起不来 bun test：${r.error.message}`);
  process.exit(1);
}
process.exit(r.status ?? 1);
