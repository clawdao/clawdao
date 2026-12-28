/**
 * services/chat/artifactDerivation.ts — 「这一轮 agent 产出了哪些文件」的消费者。
 *
 * 背景：Plan 054 §4.3 设计的产物链路只有消费端 —— bus 事件里的
 * `artifactPaths` / `messageId` 全仓没有任何生产者，sidecar 也零产物检测，
 * 所以会话里的产物面板从未出现过（右侧「产物」面板恒空，已于 cc844619 删除）。
 *
 * v1.0.30+ — `msg.artifacts` 字段与 `appendMessageArtifact` reducer 也一并删除
 * （无生产者；bus-event messageId 几乎从不带，appendMessageArtifact 长期 no-op）。
 * 产物展示统一由 `SessionArtifactPill` 从本文件派生路径 + `artifact.slice`
 * 兜底，不再走消息流 inline 渲染。
 *
 * 这里补上生产者，但**不新增数据源**：agent 产出文件这件事，执行记录里
 * 本来就有 —— Pi 原生工具 `write` / `edit` 的参数带 `file_path`
 * （见 SDK dist/core/tools/{write,edit}.js，name 就是 "write"/"edit"）。
 * 而 `ChatMessage.toolCalls` 在实时（useCeoChat 的 SSE tool_call 事件）
 * 和重载（hydrateFromSidecar 从 JSONL 的 toolCall content block 重建）两条
 * 路径上都会被填 —— 所以在这里派生，两条路径天然一致。
 *
 * `bash` 也是主要产出源（实测一次会话 91 次 bash vs 5 次 write），所以下面还
 * 解析**明确的重定向写法**；解析不出的路径一律不产出 —— 宁愿漏，也不指向错文件。
 * 规则见 `extractShellWrittenPaths` 上方的「窄规则」注释。
 */

import type { ArtifactRef, ToolCallEntry } from './types';

/**
 * 会「产出文件」的工具 → 从 args 里取路径的候选字段（按顺序取第一个命中的）。
 * 只列 Pi 原生写文件工具；args 字段名兼容 snake/camel 两种写法。
 * （实测 SDK 的 write/edit 参数就是 `{path, content}` / `{path, edits}`。）
 */
const FILE_OUTPUT_TOOL_FIELDS: Record<string, readonly string[]> = {
  write: ['file_path', 'filePath', 'path'],
  edit: ['file_path', 'filePath', 'path'],
};

/* ── bash 重定向（窄规则） ─────────────────────────────────────────────
 *
 * 2026-09-16 — agent 大量用 `cat > f.md <<'EOF' … EOF` 写文件（实测一次会话
 * 91 次 bash vs 5 次 write），只认 write/edit 会让绝大多数产出没有 chip。
 * 所以解析**明确的**重定向写法：`> p` / `>> p` / `tee p` / `tee -a p`。
 *
 * 刻意不猜的：`2>` / `>&`（stderr、fd 复制）、`/dev/null`、含引号的残余
 * 片段。heredoc 正文先剥掉（正文是数据，里面的 `>` 不是重定向）。
 *
 * ponytail ceiling: 这只是词法解析，不是 shell parser —— 变量拼接
 * （`> $OUT/x.md`）、命令替换、多层引号都会漏。漏了的后果只是「没有 chip」，
 * 不会指向错文件（解析不出的路径我们不产出）。
 */

/** 剥掉 heredoc 正文：`<<'EOF'` 之后到单独一行 `EOF` 之间都不算命令。 */
function stripHeredocBodies(command: string): string {
  const lines = command.split('\n');
  const out: string[] = [];
  let marker: string | null = null;
  for (const line of lines) {
    if (marker) {
      if (line.trim() === marker) marker = null;
      continue;
    }
    out.push(line);
    const m = /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/.exec(line);
    if (m) marker = m[1];
  }
  return out.join('\n');
}

/** ponytail: 把 `'…'` / `"…"` / `` `…` `` 的内容替换成空格（保留长度和换行）。
 *  用来让正则看不到引号内的 `>`，避免 `node -e "console.log(a>b)"` 这种
 *  命令把 `>b` 误识别成重定向目标。escape 序列（`\"` `\\`）算 2 字符。 */
function stripQuotedStrings(command: string): string {
  let out = '';
  let i = 0;
  while (i < command.length) {
    const c = command[i];
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      let j = i + 1;
      while (j < command.length && command[j] !== quote) {
        if (command[j] === '\\' && j + 1 < command.length) j++;
        j++;
      }
      const span = Math.min(j + 1, command.length) - i;
      out += ' '.repeat(span);
      i += span;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * 旧版 WKWebView（Safari < 16.4，多数无法升级 macOS 的 Intel Mac）不支持
 * lookbehind `(?<!…)`：正则字面量会在**模块解析时**抛
 * `SyntaxError: Invalid regular expression: invalid group specifier name`，
 * 导致引用本模块的 lazy chunk 整体加载失败并掉进 GlobalErrorBoundary。
 * 所以这里不用 lookbehind —— 匹配到 `>` 后手动看它前一个字符，
 * 排除 `2>`（stderr 重定向）/ `&>`（fd 复制）这两类非产物重定向。
 */
function isFdRedirectPrefix(prev: string | undefined): boolean {
  return prev !== undefined && /[\d&]/.test(prev);
}

/** ponytail: 仅接受「看起来像文件路径」的字符串。
 *  - 必须含 `/` 或 `.`（拒裸命令名 `chmod`/`tee`/`sed` 等：2026-09-17
 *    `sed ... > $(...) chmod +x` 模式里，stripQuotedStrings 把 `$(...)`
 *    剥成空格后 `>` 后面跟着 `chmod` —— 它能过前两关，但纯命令名不是文件）
 *  - 拒绝 shell/JS/Python 表达式符号（`{` `}` `[` `]` `(` `)` `!` `#` 等）
 *  - 拒绝纯数字、含变量/引号/反斜杠的残余
 *  这层防御是为了不让 `node -e "console.log(...>r.text...)"` 这种字符串里的
 *  `> foo` 误识别成重定向目标。 */
/** 从一条 bash 命令里抽出「被写入的文件路径」(0..n 个，按出现顺序)。 */
export function extractShellWrittenPaths(command: string): string[] {
  // 两轮 regex：
  //   1) 原命令上抓「引号包住的重定向目标」 —— 引号天然界定边界，允许空格
  //      （如 `> "/app/带空格 的文件.md"` —— 2026-09-17 测试期望行为）
  //   2) 剥掉引号字符串 + heredoc 体的命令上抓「裸路径」 —— 避免
  //      `node -e "console.log(a>r.text)"` 里的 `>r.text` 被误识别
  //      （2026-09-17 user 报告的 popover 显示 `v.version`/`console.log` 的根因）
  const found: string[] = [];
  const push = (p: string | undefined, allowSpace: boolean) => {
    if (!p) return;
    const clean = p.replace(/^["']|["']$/g, '');
    if (!clean || /["'`$\\]/.test(clean)) return;
    if (clean === '/dev/null' || clean === '/dev/stderr' || clean === '/dev/stdout') return;
    if (/[{}()\[\]!#?*<>|;&,]/.test(clean)) return;
    if (/^\d+$/.test(clean)) return;
    // ponytail: 用 Unicode property 兼容 CJK 文件名（`/app/带空格 的文件.md`）
    const ok = allowSpace
      ? /^[\p{L}\p{N}._\/\- ]+$/u.test(clean)
      : /^[\p{L}\p{N}._\/-]+$/u.test(clean);
    if (!ok) return;
    // ponytail: 必须含 `/` 或 `.` —— 拒裸命令名 `chmod`/`tee`/`sed` 等
    if (!/[\/.]/.test(clean)) return;
    if (!found.includes(clean)) found.push(clean);
  };
  // 1) 引号包住的重定向目标（旧版 WKWebView 不支持 lookbehind，见 isFdRedirectPrefix）
  for (const m of command.matchAll(/(>>?)\s*"([^"]+)"|(>>?)\s*'([^']+)'/g)) {
    if (isFdRedirectPrefix(command[m.index - 1])) continue;
    push(m[2] ?? m[4], true);
  }
  for (const m of command.matchAll(
    /(?:^|[;&|\s])tee\s+(?:-a\s+)?"([^"]+)"|(?:^|[;&|\s])tee\s+(?:-a\s+)?'([^']+)'/g,
  )) {
    push(m[1] ?? m[2], true);
  }
  // 2) 裸路径（命令剥过引号 + heredoc，正则看不到 `>` 在 JS 代码里）
  const cmd = stripQuotedStrings(stripHeredocBodies(command));
  for (const m of cmd.matchAll(/(>>?)\s*([^\s;&|<>()]+)/g)) {
    if (isFdRedirectPrefix(cmd[m.index - 1])) continue;
    push(m[2], false);
  }
  for (const m of cmd.matchAll(/(?:^|[;&|\s])tee\s+(?:-a\s+)?([^\s;&|<>()]+)/g)) {
    push(m[1], false);
  }
  return found;
}

/** 一条 bash 命令产出的产物 ref。命令里没有明确重定向 → []。 */
function artifactsFromBashCall(call: ToolCallEntry): ArtifactRef[] {
  const args = call.args;
  if (!args || typeof args !== 'object') return [];
  const command = (args as Record<string, unknown>)['command'];
  if (typeof command !== 'string' || !command) return [];
  return extractShellWrittenPaths(command).map((p) => ({
    artifactId: p,
    kind: artifactKindFromPath(p),
  }));
}

/** 扩展名 → 产物 kind（决定 SessionArtifactPill 胶囊里 chip 的视觉分组）。 */
const EXT_TO_KIND: ReadonlyArray<readonly [RegExp, ArtifactRef['kind']]> = [
  [/\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i, 'image'],
  [/\.svg$/i, 'svg'],
  [/\.(mp3|wav|m4a|ogg|flac|aac)$/i, 'audio'],
  [/\.(mp4|mov|webm|mkv|avi)$/i, 'video'],
  [/\.html?$/i, 'html'],
  [/\.mdx?$/i, 'markdown'],
  [
    /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|rb|php|c|cc|cpp|h|hpp|css|scss|less|json|ya?ml|toml|sh|bash|zsh|sql)$/i,
    'code',
  ],
];

export function artifactKindFromPath(path: string): ArtifactRef['kind'] {
  for (const [re, kind] of EXT_TO_KIND) {
    if (re.test(path)) return kind;
  }
  return 'file';
}

/** 从一条 tool call 的 args 里取写文件路径；不是写文件工具 / 取不到 → null。 */
function writtenPathOf(call: ToolCallEntry): string | null {
  const fields = FILE_OUTPUT_TOOL_FIELDS[String(call.name ?? '').toLowerCase()];
  if (!fields) return null;
  const args = call.args;
  if (!args || typeof args !== 'object') return null;
  for (const field of fields) {
    const v = (args as Record<string, unknown>)[field];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/**
 * 派生一条消息产出的产物引用。
 *
 * 规则：
 *   - 只认 write / edit 且 `status === 'done'`（running 时文件可能还没落盘，
 *     error 的调用没产出东西）
 *   - 同一条消息里同一个路径只留一次（write 后再 edit 不重复出 chip）
 *   - 顺序 = 工具调用顺序（渲染顺序稳定）
 */
export function deriveArtifactsFromToolCalls(
  toolCalls: ToolCallEntry[] | undefined,
): ArtifactRef[] {
  if (!toolCalls || toolCalls.length === 0) return [];
  const out: ArtifactRef[] = [];
  const seen = new Set<string>();
  const add = (path: string) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    out.push({ artifactId: path, kind: artifactKindFromPath(path) });
  };
  for (const call of toolCalls) {
    if (call.status !== 'done') continue;
    const viaTool = writtenPathOf(call);
    if (viaTool) {
      add(viaTool);
      continue;
    }
    // `bash`：只在命令里有明确重定向时才认（见 extractShellWrittenPaths）。
    if (String(call.name ?? '').toLowerCase() === 'bash') {
      for (const ref of artifactsFromBashCall(call)) add(ref.artifactId);
    }
  }
  return out;
}
