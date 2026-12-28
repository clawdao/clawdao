/**
 * src/shell-timeout-policy.ts — v1.0.39 / plan 190：**命令分类**（纯判据）。
 *
 * ## 为什么单独一个模块
 *
 * `shell-timeout.ts` 负责「**上限怎么算**」（读 env / 取最小 / 注入 Pi）；
 * 本模块负责「**这条命令是几类**」（纯正则判据）。
 * 两者是**不同的功能职责**（coding-standards §1.1）⇒ 拆开各自都在阈值内。
 *
 * ## 分类的用途（为什么值得单独做一层）
 *
 * 真机取证（2026-12-13，解析会话 JSONL 的 `durationMs`）：
 *
 * | 类别 | 真机样本 | 耗时 | 更快的等价做法 |
 * |---|---|---|---|
 * | `scan` | `grep -rn --include=*.md … .`（递归扫网络共享盘） | **300s 撞超时** | `git grep -n` ⇒ **1.7s**（**178 倍**） |
 * | `test` | `node node_modules/vitest/vitest.mjs run`（全量套件） | **2110s** | 只跑受影响文件 ⇒ 秒级 |
 * | `build` | `bun install` / `docker build` / `tsc` | 分钟级 | —— 合法长跑 |
 * | `other` | `git status` / `git push` / `sed -n` | 秒级 | —— |
 *
 * ⭐ 关键判断：**`scan` 这一类没有「合法长跑」的语义** ——
 * 扫得慢不是「任务大」，而是**用错了工具**（该用 `git grep` 却用了 `grep -rn`）
 * ⇒ 给它一个**很短的**上限（默认 90 秒）是最划算的治理：
 * 命令被砍 ⇒ 模型立刻知道「这条走不通」⇒ 换写法，而不是加大 timeout 再等一轮。
 *
 * ## 误判怎么办（降级是安全的）
 *
 * 分类是**启发式**（正则）。误判的后果只有「这一类被套了更紧/更松的上限」：
 * - 误判成 `scan` ⇒ 上限变 90s（长构建被误砍 ⇒ 命令失败，模型能感知并换做法）；
 * - 误判成 `other` ⇒ 退回「默认 + 硬顶」（600s）⇒ **仍然远好于模型自设的 2400s**。
 *
 * ⇒ 两边都不会造成「静默的长等待」⇒ 启发式可接受。
 *
 * @module server/shell-timeout-policy
 */

/** 命令类别。 */
export type ShellCommandClass = 'scan' | 'test' | 'build' | 'other';

/**
 * 各类的**默认上限**（秒）。
 *
 * ⚠️ `other` 不在此表里 —— 它不加分类上限（只受「默认 + 硬顶」约束），
 * 避免用户调大 `CLAWDAO_SHELL_TIMEOUT_SECONDS` 之后 `other` 仍被 300s 卡住。
 */
export const DEFAULT_SHELL_CLASS_TIMEOUT_SECONDS: Record<
  Exclude<ShellCommandClass, 'other'>,
  number
> = {
  /** 全文检索 / 文件遍历 —— 慢就是用错工具了。 */
  scan: 90,
  /** 测试 —— 全量套件是「本可以避免的行为」，但定向测试也可能要几分钟。 */
  test: 600,
  /** 构建 / 安装 —— 合法长跑。 */
  build: 600,
};

/* ── 判据表（顺序敏感：先 scan，再 test，再 build）───────────────────── */

/**
 * `scan` 的判据。
 *
 * ⚠️ 全部要求「命令词后面跟空白或行尾」⇒ 不会把 `--grep=xxx`、`git grep` 的
 * 子串误当成一条扫描命令。
 */
const SCAN_PATTERNS: RegExp[] = [
  /(?:^|[\s|;&(\/])(?:grep|egrep|fgrep|rg|ripgrep)(?:\s|$)/,
  /(?:^|[\s|;&(\/])find(?:\s|$)/,
  /(?:^|[\s|;&(\/])fd(?:\s|$)/,
  /get-childitem(?:\s|$)[^\n]*-recurse/i,
  /\bgci(?:\s|$)[^\n]*-recurse/i,
  /select-string(?:\s|$)[^\n]*-recurse/i,
];

/** `test` 的判据。 */
const TEST_PATTERNS: RegExp[] = [
  /(?:^|[\s|;&(\/])vitest(?:\s|$)/,
  /(?:^|[\s|;&(\/])jest(?:\s|$)/,
  /(?:\s|\/)vitest\/vitest\.mjs/,
  /(?:^|[\s|;&(\/])pytest(?:\s|$)/,
  /(?:\s|\/)playwright(?:\s|$)/,
  /(?:^|[\s|;&(\/])(?:bun|npm|yarn|pnpm)(?:\s+\S+)*\s+(?:run\s+)?test(?:\s|$)/,
  /(?:^|[\s|;&(\/])go\s+test(?:\s|$)/,
  /(?:^|[\s|;&(\/])cargo\s+test(?:\s|$)/,
  /--\s+test(?:\s|$)/,
];

/** `build` 的判据。 */
const BUILD_PATTERNS: RegExp[] = [
  /(?:^|[\s|;&(\/])tsc(?:\s|$)/,
  /(?:^|[\s|;&(\/])cargo\s+build(?:\s|$)/,
  /(?:^|[\s|;&(\/])docker\s+build(?:\s|$)/,
  /(?:^|[\s|;&(\/])(?:npm|yarn|pnpm)(?:\s+\S+)*\s+(?:run\s+)?build(?:\s|$)/,
  /(?:^|[\s|;&(\/])(?:npm|yarn|pnpm|bun)\s+(?:i|install|add)(?:\s|$)/,
  /(?:^|[\s|;&(\/])(?:make|cmake)(?:\s|$)/,
];

/**
 * ⭐ **「等价的快做法」** —— 命中它们 ⇒ 该段**不算扫描**。
 *
 * ## 为什么必须显式排除（真机取证）
 *
 * 真机上模型的两次检索：
 *
 * | 写法 | 耗时 | 判定 |
 * |---|---|---|
 * | `grep -rn --include=… .` | **300s 撞超时** | `scan` ⇒ 90s 上限 |
 * | `git grep -n -E … -- ":(exclude)node_modules"` | **1.7s** | ⇒ **不该**被套 90s |
 *
 * ⇒ `git grep` 里也有一个 `grep` 子串 ⇒ 不排除就会被误判成扫描 ⇒
 * 上限从 300s 收紧到 90s 本来是好事，但**判据错了就是错的**（会教模型「git grep 也不行」）。
 */
const FAST_EQUIVALENT_PATTERNS: RegExp[] = [
  /(?:^|[\s|;&(])git\s+grep(?:\s|$)/,
  /(?:^|[\s|;&(])git\s+ls-files(?:\s|$)/,
  /(?:^|[\s|;&(])git\s+ls-tree(?:\s|$)/,
];

/**
 * 把一条命令切成**段**，并标注它是不是「根命令」。
 *
 * ## 为什么要标 `isRoot`
 *
 * 管道里的 `grep -v node_modules` 是**过滤器**（读 stdin，秒级），
 * 不是**扫描器**（遍历目录，慢）⇒ 两者不能同等对待。
 * 真机原句：
 *
 *     grep -rn --include=*.md … . 2>/dev/null | grep -v node_modules | grep -v '^./docs/…'
 *
 * ⇒ 只有**根命令**那一段参与扫描判定。
 *
 * ## 切分规则
 *
 * - 根分隔符（各自独立成根命令）：换行、`;`、`&&`、`||`
 * - 管道分隔符（首个是根，其余是过滤器）：`|`
 */
function splitCommandSegments(command: string): Array<{ text: string; isRoot: boolean }> {
  const out: Array<{ text: string; isRoot: boolean }> = [];
  for (const root of command.split(/\r?\n|;|&&|\|\|/)) {
    const parts = root.split('|');
    parts.forEach((part, index) => {
      const text = part.trim();
      if (text.length > 0) out.push({ text, isRoot: index === 0 });
    });
  }
  return out;
}

/**
 * ⭐ **命令分类**（纯函数）。
 *
 * ## 语义
 *
 * 返回命令**最像的那一类**；判不出来 ⇒ `'other'`。
 * 顺序：`scan` → `test` → `build` → `other`（**先命中先赢**）。
 *
 * ## 为什么先命中先赢
 *
 * 真实命令常常一段里同时出现多个特征（例如 `cd X && grep -rn … | grep -v x`）
 * ⇒ 遍历所有段，取**第一个命中任何类别**的段的类别。
 * `scan` 排最前是因为它**最容易被误判成无害**（`grep` 出现在参数里），
 * 而它的上限最紧 ⇒ 宁可误伤成 `scan`（命令失败、模型能感知），
 * 也不要误判成 `other`（静默地跑满 600s）。
 *
 * @param command 原始命令字符串
 */
export function classifyShellCommand(command: string): ShellCommandClass {
  const segments = splitCommandSegments(command);
  if (segments.length === 0) return 'other';
  const roots = segments.filter((s) => s.isRoot);
  for (const segment of roots) {
    if (FAST_EQUIVALENT_PATTERNS.some((re) => re.test(segment.text))) continue;
    if (SCAN_PATTERNS.some((re) => re.test(segment.text))) return 'scan';
  }
  for (const segment of segments) {
    if (TEST_PATTERNS.some((re) => re.test(segment.text))) return 'test';
  }
  for (const segment of segments) {
    if (BUILD_PATTERNS.some((re) => re.test(segment.text))) return 'build';
  }
  return 'other';
}
