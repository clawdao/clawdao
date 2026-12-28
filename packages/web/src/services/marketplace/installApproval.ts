/**
 * installApproval — 「哪些安装是用户点头过的」的唯一登记处
 *
 * v1.0.33 / fix-09
 *
 * ## 为什么需要它
 *
 * 安装动作最终由 **AI 员工**触发（CEO 委派 → 员工调 `install_app` 工具）。
 * 员工是 LLM，它的入参不可信 —— 如果「装到哪个目录」「从哪个 URL 下载」
 * 都由 LLM 自己说了算，那就等于给了它一个任意写文件 + 任意发请求的口子。
 *
 * ⇒ **桌面端才是信任边界**：
 *   1. 用户在「确认安装应用」弹窗里点了「确认安装」；
 *   2. 桌面端把这一对 (url, targetDir) 登记进这里；
 *   3. 之后员工调 `install_app` 时，桥接层拿它的入参来这里比对，
 *      **对不上就拒绝**（并给 LLM 一句人话，让它转告用户）。
 *
 * 与 Rust 侧的路径沙箱是**两道独立的闸门**，不是一回事：
 *   · Rust：保证不会写到 `$HOME` 之外 / 不会解压出 `../` 穿越路径
 *   · 这里：保证**这次安装是用户批准过的那一次**
 */

export interface ApprovedInstall {
  /** 源码地址 */
  url: string;
  /** 目标目录（绝对路径） */
  targetDir: string;
  /** 登记时间（毫秒） */
  at: number;
}

/** 批准记录的最长存活时间：超过 2 小时的批准视为过期。 */
const APPROVAL_TTL_MS = 2 * 60 * 60 * 1000;

/** 最多保留多少条（长会话里不至于无限涨）。 */
const MAX_ENTRIES = 50;

const approved = new Map<string, ApprovedInstall>();

/**
 * 归一化 URL：去空白、去末尾 '/'、去末尾 '.git'、转小写。
 *
 * ⚠️ 为什么要归一化：员工可能把 `https://gitee.com/o/r` 写成
 *   `https://gitee.com/o/r.git` 或 `https://gitee.com/o/r/`。
 *   这些**指向同一个仓库**，不该因为一个后缀差就被判「未授权」。
 */
export function normalizeInstallUrl(url: string): string {
  return (url || '')
    .trim()
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
}

/**
 * 归一化目标目录：统一分隔符、去末尾分隔符、转小写。
 *
 * ⚠️ 转小写是因为 Windows 路径**大小写不敏感**（`C:\Users\YanXing`
 *   和 `c:\users\yanxing` 是同一个目录）；POSIX 上虽然区分，
 *   但这里只是做「同一性判定」，宽松一点不会造成越权（真正的写入
 *   路径仍由 Rust 按原样使用）。
 */
export function normalizeInstallDir(dir: string): string {
  return (dir || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function keyOf(url: string, targetDir: string): string {
  return `${normalizeInstallUrl(url)}\u0000${normalizeInstallDir(targetDir)}`;
}

/**
 * 登记一次「用户已确认的安装」。
 *
 * @param url 源码地址（应用市场给的仓库链接）
 * @param targetDir 目标目录（弹窗里展示给用户、且用户点了确认的那个）
 */
export function approveInstall(url: string, targetDir: string): void {
  if (!url || !targetDir) return;
  const key = keyOf(url, targetDir);
  approved.delete(key);
  approved.set(key, { url, targetDir, at: Date.now() });
  // 容量上限：淘汰最老的
  while (approved.size > MAX_ENTRIES) {
    const oldest = approved.keys().next().value;
    if (!oldest) break;
    approved.delete(oldest);
  }
}

/** 判断这次安装（url + 目标目录）是不是用户批准过的。 */
export function isApprovedInstall(url: string, targetDir: string): boolean {
  return findApprovedInstall(url, targetDir) !== undefined;
}

/**
 * 查到「用户批准过的那次安装」记录。
 *
 * ⭐ 为什么桥接层要用它返回的 `targetDir` 而不是 LLM 传的那个：
 *   LLM 可能把路径写法改一改（`C:\a\b` → `C:/a/b`、多一个空格…），
 *   虽然归一化后是同一个目录，但**真正该写的是用户确认过的那串**。
 *   ⇒ 用登记时的原值下发，落地目录与用户看到的完全一致。
 */
export function findApprovedInstall(
  url: string,
  targetDir: string,
): ApprovedInstall | undefined {
  if (!url || !targetDir) return undefined;
  const entry = approved.get(keyOf(url, targetDir));
  if (!entry) return undefined;
  if (Date.now() - entry.at > APPROVAL_TTL_MS) {
    approved.delete(keyOf(url, targetDir));
    return undefined;
  }
  return entry;
}

/** 测试用：清空登记。 */
export function clearApprovedInstalls(): void {
  approved.clear();
}

/** 测试用：当前登记条数。 */
export function approvedInstallCount(): number {
  return approved.size;
}
