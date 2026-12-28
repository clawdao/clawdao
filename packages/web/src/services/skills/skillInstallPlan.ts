/**
 * skillInstallPlan.ts —— 「从本地文件夹 / 技能包 zip / URL 安装技能」的**纯逻辑**。
 *
 * ## 为什么单独一个零依赖模块
 *
 * 安装技能这件事有两条**必须可单测**的判据，而它们都跟磁盘 / IPC 无关：
 *
 * 1. **技能 id 归一化**：`~/.clawdao/skills/<id>/SKILL.md` 里的 `<id>` 是
 *    Rust/sidecar 的**安全边界**（`validate_skill_id`：只许 `[a-z0-9_-]`、
 *    长度 1..=64、不能以 `.`/`-` 开头）。而用户磁盘上的技能名可能是
 *    `版本发布 Skill` / `My Skill` / `网页抓取` ⇒ 必须有一条确定的归一化规则，
 *    且**归一化后仍要再过一次规则校验**（否则安装直接被后端拒，
 *    用户只看到一句看不懂的英文报错）。
 *
 * 2. **技能根定位**：一个 zip / 仓库里可能有一层外壳目录
 *    （`my-skill-main/SKILL.md`）、也可能有多个技能
 *    （`skills/a/SKILL.md`、`skills/b/SKILL.md`）⇒ 装哪一个、
 *    要剥掉几层前缀，必须是一条**可解释的规则**（最浅者胜；同深度取字典序最小），
 *    而不是「按遍历顺序第一个」。
 *
 * ⭐ 真正的落盘**不在这里** —— 这里只产出「文件清单 + id」，
 *   写盘与刷新注册表统一走 `services/marketplace/installSkillAsset.ts`
 *   （coding-standards §10 单一机制：装盘 + refresh 只有那一份实现）。
 */

import { parseSkillContent } from './parser';

/** 规范布局里的主文件名（Rust/sidecar 写死的就是它）。 */
export const SKILL_MAIN_FILE = 'SKILL.md';

/** `validate_skill_id` 的长度上限。 */
export const MAX_SKILL_ID_LENGTH = 64;

/** 落盘时 `install_user_skill_files` 校验的相对路径长度上限。 */
export const MAX_SKILL_REL_PATH_LENGTH = 512;

/**
 * 技能目录里**一律跳过**的噪音项（与 `gatewayFolderReader` 的名单同一口径）。
 *
 * ⚠️ `.git` 必须跳：`git clone` 出来的 `.git` 目录动辄上百个文件，
 *   全读进来既慢又没意义（技能的运行根本不需要它）。
 */
const SKIP_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '__MACOSX',
  '__pycache__',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'dist',
  'build',
  'target',
  '.venv',
  'venv',
]);

const SKIP_FILE_NAMES = new Set(['.DS_Store', 'Thumbs.db', '.gitkeep']);

/** 技能里可能有用的文本文件扩展名（其余当成二进制 ⇒ 只记录、不安装）。 */
const TEXT_FILE_RE =
  /\.(md|markdown|txt|json|ya?ml|toml|ini|cfg|conf|log|csv|tsv|xml|html|css|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|kt|c|h|cpp|hpp|cs|rb|php|lua|sh|bash|ps1|bat|cmd|sql|env|gitignore)$/i;

/** 一个要落进 `<id>/` 的技能文件（`path` 相对技能根）。 */
export interface SkillSourceFile {
  path: string;
  content: string;
}

/** 从某个来源读出来、等待落盘的技能。 */
export interface SkillInstallPrepared {
  /** 文件清单（路径已相对**技能根**，`SKILL.md` 一定在其中）。 */
  files: SkillSourceFile[];
  /** frontmatter 里的 `name`（没有就用目录名 / 文件名兜底）。 */
  name: string;
  /** frontmatter 里的 `description`（可能为空）。 */
  description: string;
  /** 归一化后的建议 id（用户可在弹窗里改）。 */
  suggestedId: string;
  /** 读到但**没装**的东西（二进制文件、读不动的文件、被裁掉的文件）。 */
  skipped: string[];
  /** 技能根的相对位置（`''` = 来源根目录本身就是技能）。 */
  rootHint: string;
}

/** 名字是否是一个合法的技能 id（镜像 sidecar `validate_skill_id`）。 */
export function isValidSkillId(id: string): boolean {
  if (!id) return false;
  if (id.length > MAX_SKILL_ID_LENGTH) return false;
  // 不能以 `.` / `-` 开头；`_` 开头是合法的（与 Rust 一致）。
  return /^[a-z0-9_][a-z0-9_-]*$/.test(id);
}

/** 一个稳定的小哈希（djb2 变体）—— 给「全是中文的名字」生成**可复现**的后缀。 */
function stableHash(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36).slice(0, 6).padStart(2, '0');
}

/**
 * 把一个「人类可读的名字」归一化成合法技能 id。
 *
 * 规则（顺序固定 ⇒ 可复现、可单测）：
 * 1. 小写；
 * 2. 非 `[a-z0-9_-]` 的字符段一律折叠成单个 `-`（中文/空格/标点都走这条）；
 * 3. 去掉首尾的 `-` 与 `.`；
 * 4. 截断到 64 字符，并再去一次尾部 `-`（截断可能刚好落在连字符上）；
 * 5. **归一化后为空**（典型：名字全是中文）⇒ `${seed}-${hash6}`，
 *    用**原名的稳定哈希**而不是随机数 ⇒ 同一个名字重复安装得到同一个 id
 *    （否则「已存在同名技能」的判定会时灵时不灵）。
 *
 * ⚠️ 不做拼音转换 —— 仓库里没有 pinyin 依赖，硬写一张表是更差的取舍。
 *   中文名归一化后拿不到可读 id 时，弹窗里会把它预填进**可编辑**的 ID 输入框，
 *   由用户改成自己想要的名字（比悄悄装成 `skill-a1b2c3` 更诚实）。
 */
export function normalizeSkillId(raw: string, seed = 'skill'): string {
  const text = (raw ?? '').trim().toLowerCase();
  let id = text
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '');
  if (id.length > MAX_SKILL_ID_LENGTH) {
    id = id.slice(0, MAX_SKILL_ID_LENGTH).replace(/-+$/, '');
  }
  if (id) return id;
  // 全是中文 / 空串 ⇒ 稳定兜底（绝不返回空串：空 id 会被后端拒）
  return `${normalizeAsciiSeed(seed)}-${stableHash(text || seed)}`;
}

function normalizeAsciiSeed(seed: string): string {
  const id = (seed ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return id || 'skill';
}

/** 路径归一化：反斜杠转 `/`、去掉 `./` 与开头的 `/`。 */
export function normalizeRelPath(path: string): string {
  return (path ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

/** 该条目是不是可以跳过的噪音（`.git` / `node_modules` / `__MACOSX` / `.DS_Store` …）。 */
export function isNoisePath(path: string): boolean {
  const norm = normalizeRelPath(path);
  if (!norm) return true;
  const segments = norm.split('/').filter(Boolean);
  if (segments.some((seg) => SKIP_DIR_NAMES.has(seg))) return true;
  const base = segments[segments.length - 1] ?? '';
  if (SKIP_FILE_NAMES.has(base)) return true;
  // macOS 打出来的 zip 里每个文件都有一个 `._xxx` 影子条目
  if (base.startsWith('._')) return true;
  return false;
}

/** 该相对路径看起来是不是文本文件（拿不到扩展名的按文本处理）。 */
export function looksLikeTextFile(path: string): boolean {
  const base = normalizeRelPath(path).split('/').pop() ?? '';
  if (!base) return false;
  if (!base.includes('.')) return true; // Dockerfile / Makefile 之类
  return TEXT_FILE_RE.test(base);
}

/**
 * 从一份「相对路径清单」里定位**技能根**（返回 `''` 表示根目录本身就是技能）。
 *
 * 判据（固定，不依赖遍历顺序）：
 * 1. 先剔掉噪音项（`.git/…` / `__MACOSX/…` / `.DS_Store`）；
 * 2. 只看 **basename === `SKILL.md`** 的条目；
 * 3. 最浅者胜（`SKILL.md` 在根 ⇒ 直接 `''`）；
 * 4. 同深度取**字典序最小**的根 —— 让「多技能包」的选择可复现。
 *
 * @returns 技能根的相对路径（不含结尾 `/`），没有 `SKILL.md` ⇒ `null`
 */
export function pickSkillRoot(paths: string[]): string | null {
  let best: string | null = null;
  let bestDepth = Number.POSITIVE_INFINITY;
  for (const raw of paths) {
    if (isNoisePath(raw)) continue;
    const norm = normalizeRelPath(raw);
    const segments = norm.split('/');
    const base = segments.pop() ?? '';
    if (base !== SKILL_MAIN_FILE) continue;
    const root = segments.join('/');
    const depth = root ? segments.length : 0;
    if (depth < bestDepth || (depth === bestDepth && (best === null || root < best))) {
      best = root;
      bestDepth = depth;
    }
  }
  return best;
}

/**
 * 把「相对来源根的路径」映射成「相对技能根的路径」。
 *
 * 不在该根之下的条目返回 `null`（调用方丢弃 —— 例如多技能包里另一个技能的文件）。
 */
export function relativeToRoot(path: string, root: string): string | null {
  const norm = normalizeRelPath(path);
  if (!root) return norm;
  const prefix = `${normalizeRelPath(root)}/`;
  if (!norm.startsWith(prefix)) return null;
  const rel = norm.slice(prefix.length);
  return rel || null;
}

/** 文件清单里是否真的有可用的 `SKILL.md` 正文。 */
export function hasMainSkillFile(files: SkillSourceFile[]): boolean {
  return files.some((f) => f.path === SKILL_MAIN_FILE && f.content.trim().length > 0);
}

/** 相对路径是否满足 `validate_skill_rel_path`（非空 / ≤512 / 非绝对 / 无 `.`、`..` 段）。 */
export function isSafeSkillRelPath(path: string): boolean {
  // ⚠️ 绝对性必须看**原始串**：`normalizeRelPath` 会把开头的 `/` 剥掉
  //   （那是为了把 `./a/b` 映射成 `a/b`），拿归一化后的串判「是不是绝对路径」
  //   会恒为 false ⇒ `/etc/passwd` 就溜过去了。
  const raw = (path ?? '').replace(/\\/g, '/');
  if (raw.startsWith('/')) return false;
  if (/^[A-Za-z]:/.test(raw)) return false;
  const norm = normalizeRelPath(raw);
  if (!norm || norm.length > MAX_SKILL_REL_PATH_LENGTH) return false;
  return norm.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

/**
 * 组装最终要落盘的文件清单：保留 `SKILL.md` 在最前、剔掉不安全 / 重复的路径。
 *
 * ⚠️ 后端**也会**再校验一次（前端校验过不等于安全属性）——
 *   这里做只是为了给用户一句人话提示，而不是最后一道防线。
 */
export function sanitizeSkillFiles(files: SkillSourceFile[]): {
  files: SkillSourceFile[];
  rejected: string[];
} {
  const seen = new Set<string>();
  const kept: SkillSourceFile[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    const path = normalizeRelPath(file.path);
    if (!isSafeSkillRelPath(path)) {
      rejected.push(file.path);
      continue;
    }
    if (seen.has(path)) {
      rejected.push(file.path);
      continue;
    }
    seen.add(path);
    kept.push({ path, content: file.content });
  }
  kept.sort((a, b) => {
    if (a.path === SKILL_MAIN_FILE) return -1;
    if (b.path === SKILL_MAIN_FILE) return 1;
    return a.path.localeCompare(b.path);
  });
  return { files: kept, rejected };
}

/** 技能的自述信息（读 frontmatter 得来）。 */
export interface SkillMeta {
  name: string;
  description: string;
}

/**
 * 读 `SKILL.md` 的 `name` / `description`。
 *
 * ⭐ **不新写一个 frontmatter 解析器** —— 统一走仓库既有的
 *   `services/skills/parser.ts`（`parseSkillContent`，js-yaml）那份实现。
 *   这里只做两件它不管的事：
 *   1. **CRLF → LF**：Windows 上写的 `SKILL.md` 十有八九是 CRLF，
 *      而那份解析器的正则硬要求 `\n` ⇒ 不归一化就静默拿不到 frontmatter
 *      （表现为「明明写了 name，装出来却是文件名」）。
 *   2. 补一个结尾换行（正则要求闭合 `---` 之后还有 `\n`）。
 */
export function readSkillMeta(content: string, fallbackName: string): SkillMeta {
  const text = (content ?? '').replace(/\r\n?/g, '\n');
  const normalized = text.endsWith('\n') ? text : `${text}\n`;
  try {
    const parsed = parseSkillContent(fallbackName, normalized);
    return {
      name: (parsed.metadata.name || fallbackName).trim() || fallbackName,
      description: (parsed.metadata.description || '').trim(),
    };
  } catch {
    // frontmatter 写坏了不该让整个安装挂掉 —— 退化成「用文件名当名字」。
    return { name: fallbackName, description: '' };
  }
}

/** 同名冲突的提示文案（`覆盖` / `取消` 由 UI 出，这里只给事实）。 */
export function skillConflictText(id: string): string {
  return `已存在同名技能「${id}」。继续安装会覆盖它现在的内容。`;
}
