/**
 * test-utils/sourceFiles —— 静态守卫用的「列出源码文件」。
 *
 * ── 为什么提到公共件 ──────────────────────────────────────────────────────
 *   「扫全仓找某一类调用点」的守卫在本仓已经出现三处
 *   （`utils/__tests__/quotaFormatLayout.test.ts`、
 *    `services/__tests__/legacy-regex-safety.test.ts`、Δ280 的单一入口守卫），
 *   而这份逻辑一旦各处各写一遍，**过滤条件**就会漂 ——
 *   某个守卫忽然开始数自己的测试文件（或反过来漏掉它们）时，
 *   症状是「计数变了」，极难归因。
 *
 * ── ⚠️ 与 `legacy-regex-safety.test.ts` 里那份**刻意不同** ────────────────
 *   那份要**连测试文件一起扫**（它守的是「测试里也不许出现旧 WebKit
 *   不支持的语法」，测试文件正是重灾区）；本守卫扫的是**被守的生产代码**，
 *   把自己也数进去会让「这个符号有且只有一处声明」这类判据必然失败。
 *   ⇒ 两份不是重复，是**两个不同的问题**。那份保持原样（它要的语义不同），
 *     将来若有第三份按「含测试」来查，这里加个 `includeTests` 开关即可，
 *     不要为了消灭重复而把两种语义硬合成一种。
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface ListSourceFilesOptions {
  /** 是否把测试文件（`__tests__/**` 与 `*.test.ts(x)`）也算进来。默认 false。 */
  includeTests?: boolean;
}

/** 递归列出 dir 下的 .ts/.tsx（跳过 `.d.ts`）。 */
export function listSourceFiles(
  dir: string,
  options: ListSourceFilesOptions = {},
  out: string[] = [],
): string[] {
  const includeTests = options.includeTests ?? false;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!includeTests && name === '__tests__') continue;
      listSourceFiles(full, options, out);
    } else if (
      /\.tsx?$/.test(name)
      && !/\.d\.ts$/.test(name)
      && (includeTests || !/\.test\.tsx?$/.test(name))
    ) {
      out.push(full);
    }
  }
  return out;
}
