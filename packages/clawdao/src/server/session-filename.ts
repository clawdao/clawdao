/**
 * src/server/session-filename.ts — CL-3：**会话文件名的跨平台归一 + 可诊断错误**。
 *
 * ## 为什么需要这个模块（真机事故）
 *
 * Windows 机器（`E:\DAO\亿检智能体`）上派工 100% 失败：
 *
 * ```
 * ENOENT: no such file or directory,
 *   open 'E:\DAO\亿检智能体\sessions\employee:cb8d275c-…:05427f20-….jsonl'
 * ```
 *
 * 根因不是「文件被删了」，而是**这个文件名在 Windows 上根本无法创建**：
 * `:` 在 NTFS 上是「盘符分隔符 / 备用数据流（ADS）分隔符」，
 * `employee:xxx` 被解释成「文件 `employee` 的名为 `xxx` 的数据流」
 * ⇒ 基文件不存在 ⇒ `open` 报 ENOENT。
 * 而 POSIX（macOS / Linux）只禁用 `/` 与 NUL ⇒ 同名文件在 mac 上**创建成功**
 * ⇒ 这个 bug 在开发机上永远复现不了。
 *
 * ## 设计：**可逆转义**，不是「换成 `-`」
 *
 * 文件名不只是文件名 —— 它还**反向决定 sessionKey**：
 *
 * ```
 * pi-runtime.listAllSessionsFromDisk():  const key = `clawdao:${fileName}`;
 * ```
 *
 * ⇒ 若把 `:` 直接换成 `-`，`employee-<owner>-<sid>.jsonl` 反解不出
 *   `<owner>` 与 `<sid>` 的边界（uuid 与 `ceo-<ts>-<n>` 本身都含 `-`）⇒
 *   **会话列表里的 key 会变**（前端 / 路由 / 绑定表全按 key 索引）。
 *
 * ⇒ 这里用**百分号转义**（`:` → `%3A`，`%` 自身 → `%25`）：
 *   - 双向可逆 ⇒ key 与文件名严格一一对应，其它代码零改动；
 *   - 只转义**跨平台不安全**的字符，其余字节原样保留（可读性损失最小）；
 *   - Windows 上 `%` 是合法文件名字符 ⇒ 转义结果必然可以落盘。
 *
 * ## 与「老文件名」的关系（**兼容读取，绝不改名**）
 *
 * macOS / Linux 上已经存在大量 `employee:<owner>.jsonl`。
 * 本模块只负责**生成新名字**；老名字的兼容读取在
 * `session-identity.legacySessionFileCandidates()`（canonical 优先，老名字兜底）。
 * ⚠️ 升级**绝不**批量重命名老文件 —— 那是「升级后历史会话全部读不出来」的经典事故。
 *
 * @module server/session-filename
 */

import { createHash } from 'node:crypto';

/** 文件名可移植性问题的种类。 */
export interface FileNameProblem {
  /** `illegal-char`（win32 保留字符）/ `trailing-dot-or-space` / `reserved-name` / `empty`。 */
  kind: 'illegal-char' | 'trailing-dot-or-space' | 'reserved-name' | 'empty';
  /** 人话说明（进错误消息）。 */
  detail: string;
}

/**
 * Windows 上不允许出现在文件名里的字符。
 *
 * `< > : " / \ | ? *` + 全部 C0 控制字符（0x00-0x1F）。
 * ⚠️ `0x7F`（DEL）一并转义：不在 NTFS 禁用表里，但同样没有必要留在文件名中。
 */
const WIN32_ILLEGAL_CHARS = new Set([
  ...'<>:"/\\|?*',
  ...Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)),
  String.fromCharCode(0x7f),
]);

/**
 * Windows 保留设备名（不区分大小写；`CON.jsonl` 同样被拒）。
 *
 * ⚠️ `COM0` / `LPT0` 在部分 Windows 版本也被保留 ⇒ 一并算上。
 */
const WIN32_RESERVED_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'clock$',
  ...Array.from({ length: 10 }, (_, i) => `com${i}`),
  ...Array.from({ length: 10 }, (_, i) => `lpt${i}`),
]);

/** NTFS 单个路径组件的上限（字符数，保守取 200 给 `.jsonl` 与后缀留余量）。 */
const MAX_FILE_NAME_LEN = 200;

/**
 * 把一个「会话 key 的剩余部分」转义成跨平台安全的文件名片段。
 *
 * 转义集：`< > : " / \ | ? *`、C0 控制字符、`0x7F`、以及 `%` 自身。
 *
 * @param raw 例如 `employee:<ownerId>:<sessionId>`
 * @returns 例如 `employee%3A<ownerId>%3A<sessionId>`
 */
export function escapeSessionFileName(raw: string): string {
  if (!raw) return raw;
  let out = '';
  for (const ch of raw) {
    if (ch === '%') {
      // `%` 必须自己也转义 ⇒ 否则 `%3A` 无法与字面量 `%3A` 区分（不是单射）。
      out += '%25';
      continue;
    }
    if (WIN32_ILLEGAL_CHARS.has(ch)) {
      out += `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/** {@link escapeSessionFileName} 的逆运算。 */
export function unescapeSessionFileName(escaped: string): string {
  if (!escaped || !escaped.includes('%')) return escaped;
  return escaped.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/**
 * 归一化一个**完整文件名**（不是路径）⇒ 保证 Windows 上真的能落盘。
 *
 * 处理四件事：
 * 1. 结尾的 `.` / 空格 —— Windows 会**静默去掉**⇒ 写进去和读出来不是同一个名字；
 * 2. 保留设备名（`con` / `nul` / `com1` …）—— 加 `_` 前缀；
 * 3. 空名字 —— 兜底 `_`；
 * 4. 超长 —— 截断 + 8 位 sha256（确定性 ⇒ 同一个 key 永远同一个名字）。
 *
 * ⚠️ 输入应当是**已转义**的名字（{@link escapeSessionFileName}）：
 *   本函数只做「转义之后仍然不合法」的收尾，不做字符替换。
 */
export function normalizeSessionFileName(name: string): string {
  let out = (name ?? '').replace(/[\u0000-\u001f\u007f]/g, '');
  // ① 结尾的点 / 空格（含 `.jsonl` 之后残留的）
  out = out.replace(/[. ]+$/, '');
  if (!out) out = '_';
  // ② 保留设备名：只看**去掉扩展名后**的第一段（`con.jsonl` / `con.txt.jsonl` 都算）
  const stem = out.replace(/\.jsonl$/i, '');
  const head = stem.split('.')[0]!.toLowerCase();
  if (WIN32_RESERVED_NAMES.has(head)) out = `_${out}`;
  // ③ 长度上限（保留 `.jsonl` 后缀 + 8 位摘要）
  if (out.length > MAX_FILE_NAME_LEN) {
    const ext = out.endsWith('.jsonl') ? '.jsonl' : '';
    const keep = out.slice(0, MAX_FILE_NAME_LEN - ext.length - 9);
    out = `${keep}-${shortHash(out)}${ext}`;
  }
  return out;
}

/**
 * 会话文件名：`<sessionKey 去掉 'clawdao:' 前缀>` ⇒ `<转义后的 base>.jsonl`。
 *
 * @example sessionFileNameForLegacyBase('employee:a:b') === 'employee%3Aa%3Ab.jsonl'
 */
export function sessionFileNameForLegacyBase(base: string): string {
  return normalizeSessionFileName(`${escapeSessionFileName(base)}.jsonl`);
}

/** 从会话文件名反解出「key 剩余部分」（`sessionFileNameForLegacyBase` 的逆）。 */
export function legacyBaseFromSessionFileName(fileName: string): string {
  return unescapeSessionFileName((fileName ?? '').replace(/\.jsonl$/i, ''));
}

/** 这个名字里有哪些「跨平台不安全」的问题（空数组 = 干净）。 */
export function fileNameProblems(name: string): FileNameProblem[] {
  const problems: FileNameProblem[] = [];
  if (!name) {
    problems.push({ kind: 'empty', detail: '文件名为空' });
    return problems;
  }
  const bad = [...name].filter((ch) => WIN32_ILLEGAL_CHARS.has(ch));
  if (bad.length > 0) {
    problems.push({
      kind: 'illegal-char',
      detail:
        `含 Windows 禁用字符 ${[...new Set(bad)].map((c) => JSON.stringify(c)).join(' ')}` +
        '（禁用集：< > : " / \\ | ? * 与控制字符）',
    });
  }
  if (/[. ]$/.test(name)) {
    problems.push({ kind: 'trailing-dot-or-space', detail: '结尾是点或空格（Windows 会静默去掉）' });
  }
  const stem = name.replace(/\.[^.]+$/, '');
  const head = stem.split('.')[0]!.toLowerCase();
  if (WIN32_RESERVED_NAMES.has(head)) {
    problems.push({ kind: 'reserved-name', detail: `是 Windows 保留设备名（${head}）` });
  }
  return problems;
}

/** 这个名字在 Windows 上能不能创建（纯字符串判断，不需要 Windows 机器）。 */
export function isWin32SafeFileName(name: string): boolean {
  return fileNameProblems(name).length === 0;
}

/**
 * 落盘错误的种类。
 *
 * ⭐ 为什么要自己分类：裸 `ENOENT` 完全不可诊断 —— 用户与维护者会去查
 * 「文件被删了吗 / 磁盘没挂吗」，而真因是「文件名在该平台非法」。
 */
export type SessionFileErrorCode =
  /** 文件名本身在该平台不可能创建（Windows 保留字符 / 保留名 / 结尾点）。 */
  | 'SESSION_FILE_NAME_NOT_PORTABLE'
  /** 写盘失败（权限 / 磁盘 / 目录不存在 …）。 */
  | 'SESSION_FILE_WRITE_FAILED';

/** 可诊断的会话文件错误。 */
export class SessionFileError extends Error {
  readonly code: SessionFileErrorCode;
  /** 出问题的绝对路径（尽力给出）。 */
  readonly file?: string;
  /** 平台。 */
  readonly platform: NodeJS.Platform;
  /** 底层错误码（`ENOENT` / `EACCES` …）。 */
  readonly causeCode?: string;
  /** 排查建议（人话）。 */
  readonly hint?: string;

  constructor(
    code: SessionFileErrorCode,
    message: string,
    opts: {
      file?: string;
      platform?: NodeJS.Platform;
      causeCode?: string;
      hint?: string;
      cause?: unknown;
    } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'SessionFileError';
    this.code = code;
    this.file = opts.file;
    this.platform = opts.platform ?? process.platform;
    this.causeCode = opts.causeCode;
    this.hint = opts.hint;
  }
}

/**
 * 把一个落盘异常包装成**可诊断**的 `SessionFileError`。
 *
 * 消息里必须一次讲清四件事：**路径 / 平台 / 底层错误码 / 该平台的禁用规则**，
 * 并给出下一步动作 —— 这样用户不必把这句话贴回来问「这是什么意思」。
 */
export function describeSessionWriteError(file: string, err: unknown): SessionFileError {
  const causeCode =
    typeof (err as NodeJS.ErrnoException)?.code === 'string'
      ? (err as NodeJS.ErrnoException).code
      : undefined;
  const baseName = file.split(/[\\/]/).pop() ?? file;
  const problems = fileNameProblems(baseName);
  const platform = process.platform;
  const lines: string[] = [];
  lines.push(`会话文件写入失败（${causeCode ?? 'unknown'}）：${file}`);
  lines.push(`  平台：${platform}`);
  if (problems.length > 0) {
    lines.push(`  文件名问题：${problems.map((p) => p.detail).join('；')}`);
    lines.push(
      '  说明：这不是「文件被删了 / 磁盘没挂」，而是**文件名本身在该平台无法创建**' +
        '（Windows 上 `:` 表示备用数据流，`< > : " / \\ | ? *`、结尾点/空格、' +
        'CON/PRN/AUX/NUL/COM1-9/LPT1-9 都是非法的）。',
    );
    lines.push(
      '  下一步：请用承载该会话的版本（≥ 修复版）重新打开会话；' +
        '若这是自己拼出来的路径，请改用 `session-filename.ts` 的 ' +
        '`sessionFileNameForLegacyBase()` 生成文件名。',
    );
  } else {
    lines.push(`  文件名本身合法 ⇒ 属于 IO 层错误（权限 / 磁盘空间 / 目录被删）。`);
    lines.push(`  底层错误：${err instanceof Error ? err.message : String(err)}`);
  }
  return new SessionFileError(
    problems.length > 0 ? 'SESSION_FILE_NAME_NOT_PORTABLE' : 'SESSION_FILE_WRITE_FAILED',
    lines.join('\n'),
    { file, platform, causeCode, cause: err },
  );
}

/** 8 位确定性摘要（截断超长文件名用）。 */
function shortHash(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 8);
}
