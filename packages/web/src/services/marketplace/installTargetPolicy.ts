/**
 * installTargetPolicy —— **AI 自选安装目录**的路径策略。
 *
 * v1.0.33 / fix-46
 *
 * ## 为什么需要它
 *
 * 侧写原生安装（`commands/marketplace-install.ts` 的 `installRemoteApp`）目前只校验：
 *   ① 地址是 https；② 目标目录**为空**（不覆盖已有文件）；③ 解压防 zip-slip。
 * ⇒ **目标目录可以是磁盘上任何一个空目录**。
 *
 * ⭐⭐ 而 `~/.clawdao/skills/` 下的技能会被 Pi SDK **自动发现**、
 *   注入 system prompt、并允许其中的脚本被执行 ⇒
 *   「让 LLM 随便往一个目录下载东西」在技能目录里 = **任意代码执行**。
 *
 * ⇒ 所以必须有一条**路径边界**。
 *
 * ## ⭐⭐⭐ 为什么这条策略**只管 AI 自选的目录**，不管市场安装的目录
 *
 * 应用市场 / 应用页的「更改安装目录」允许用户**自选任意父目录**
 * （`pickInstallParentDir`）⇒ 那条路径是**用户自己挑的** ⇒ 不该被策略拦。
 *
 * ⇒ **按来源分治**（判定依据 = 「用户批准过这次安装吗」）：
 *   · 已批准（市场 / 应用页）⇒ 目录随用户，**不拦**；
 *   · AI 自发（聊天里直接给 URL）⇒ 目录必须在**受管根**内 ⇒ **拦**。
 *
 * ⇒ 这就是「用户意图」与「机器边界」的分工：**用户挑的放开，机器猜的收窄**。
 *
 * ## 受管根（= ClawDao 自己管的三个目录）
 *
 * | 根 | 装什么 | 真值来源 |
 * |---|---|---|
 * | `<config home>/skills` | 用户技能（**装 skill 就装这里**） | `userSkillService.ensureDir()`（走后端解析，含 `CLAWDAO_CONFIG_HOME` 覆盖） |
 * | `<config home>/config/skills` | 同上（第二根，SDK 也扫它） | 同上 + `config/skills` |
 * | `<home>/ClawDao/projects` | 应用 | `getDefaultProjectsDir()` |
 *
 * ⚠️ **不硬编码 `~/.clawdao`**：真值一律走后端解析 ⇒ 不会与侧写的
 *   `paths.ts` 漂移（`CLAWDAO_CONFIG_HOME` / `CLAWDAO_HOME` 覆盖也自动跟随）。
 *
 * @module services/marketplace/installTargetPolicy
 */

/** 路径判定结果。 */
export interface InstallTargetVerdict {
  /** 是否允许。 */
  allowed: boolean;
  /** 归一化后的绝对路径（判定与落地都用它，避免写法差异）。 */
  resolvedPath: string;
  /** 拒绝理由（`allowed === false` 时给 LLM 看，必须说清「该装哪」）。 */
  reason?: string;
  /** 命中的受管根。 */
  root?: string;
}

/**
 * 归一化绝对路径：统一分隔符、解析 `.` / `..`、去掉重复斜杠与末尾斜杠。
 *
 * ⚠️ **渲染进程没有 Node 的 `path`** ⇒ 纯字符串实现（可单测、无 DOM 依赖）。
 * ⚠️ Windows 的大小写不敏感在**比较**时处理（见 `isInsideRoot`），
 *   这里保留原始大小写（落地时要用用户看到的那串）。
 */
export function normalizeAbsolutePath(input: string): string {
  if (typeof input !== 'string') return '';
  let p = input.trim().replace(/\\/g, '/');
  if (p.length === 0) return '';
  // 保留盘符，其余按段处理。
  const drive = /^[a-zA-Z]:/.test(p) ? p.slice(0, 2) : '';
  if (drive) p = p.slice(2);
  const leadingSlash = p.startsWith('/');
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      // ⭐ 不能弹到根之外（`/..` = `/`）。
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else if (!leadingSlash) out.push('..');
      continue;
    }
    out.push(seg);
  }
  const body = out.join('/');
  if (drive) return `${drive}/${body}`;
  return leadingSlash ? `/${body}` : body;
}

/**
 * `path` 是否在 `root` 之内（**段边界**判定）。
 *
 * ⭐ 比较时**两端都转小写** —— Windows 路径大小写不敏感
 *   （`C:\Users\YanXing` 与 `c:\users\yanxing` 是同一个目录）；
 *   POSIX 上虽然区分，但这里只是做「同一性判定」，宽松一点不会造成越权
 *   （真正的写入路径由侧写按原样使用）。
 */
export function isInsideRoot(path: string, root: string): boolean {
  const p = normalizeAbsolutePath(path).toLowerCase();
  const r = normalizeAbsolutePath(root).toLowerCase();
  if (!r) return false;
  if (p === r) return true;
  const withSlash = r.endsWith('/') ? r : `${r}/`;
  return p.startsWith(withSlash);
}

/**
 * 受管根（异步解析 —— 目录真值在后端）。
 *
 * ⚠️ 任何一根解析失败**都跳过它**（不猜、不硬编码兜底）⇒
 *   少一个根只会让判定更严，不会更松。
 */
export async function managedInstallRoots(): Promise<string[]> {
  const roots: string[] = [];
  const push = (p: string | null | undefined) => {
    const n = normalizeAbsolutePath(p ?? '');
    if (n) roots.push(n);
  };

  // ① 用户技能目录（后端解析 ⇒ 含 CLAWDAO_CONFIG_HOME 覆盖）。
  try {
    const { userSkillService } = await import('../skills/userSkillService');
    push(await userSkillService.ensureDir());
  } catch {
    /* 解析不到就不算根 */
  }
  // ② 第二技能根（`<config home>/config/skills`）—— SDK 也扫它。
  try {
    const { userSkillService } = await import('../skills/userSkillService');
    const skillsDir = await userSkillService.ensureDir();
    const parent = normalizeAbsolutePath(skillsDir).split('/').slice(0, -1).join('/');
    if (parent) push(`${parent}/config/skills`);
  } catch {
    /* 同上 */
  }
  // ③ 应用目录（`<home>/ClawDao/projects`）。
  try {
    const { getDefaultProjectsDir } = await import(
      '../../apps/project/services/projectDiscovery'
    );
    push(await getDefaultProjectsDir());
  } catch {
    /* 同上 */
  }

  return [...new Set(roots)];
}

/**
 * 判定一个（AI 自选的）安装目标目录是否落在受管根内。
 *
 * @param targetDir AI 给的目标目录
 * @param roots 受管根（默认现取；单测可注入）
 */
export async function checkInstallTarget(
  targetDir: string,
  roots?: string[],
): Promise<InstallTargetVerdict> {
  const resolved = normalizeAbsolutePath(targetDir);
  if (!resolved) {
    return { allowed: false, resolvedPath: '', reason: '目标目录为空。' };
  }
  const list = roots ?? (await managedInstallRoots());
  for (const root of list) {
    if (isInsideRoot(resolved, root)) {
      return { allowed: true, resolvedPath: resolved, root };
    }
  }
  return {
    allowed: false,
    resolvedPath: resolved,
    reason:
      '目标目录不在 ClawDao 的受管目录内。' +
      '技能请装到「用户技能目录」下、应用请装到「默认项目目录」下' +
      '（具体路径见上面的目录清单）。',
  };
}

/**
 * 给 LLM 看的一句人话（受管根清单）—— 拒绝时拼进错误信息里。
 *
 * ⭐ 必须说清「该装哪」⇒ 否则模型只会换个目录再试（烧 token）。
 */
export function describeRoots(roots: string[]): string {
  if (roots.length === 0) return '（当前拿不到受管目录清单）';
  return roots.map((r) => `· ${r}/<名字>`).join('\n');
}
