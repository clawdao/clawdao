/**
 * `install_source_info` + `install_remote_app` 的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/marketplace_install.rs`
 *
 * ⭐ 三个 struct 都带 `#[serde(rename_all = "camelCase")]` ⇒
 *   字段 camelCase（`sourceUrl` / `repoName` / `downloadUrls` /
 *   `supportsArchive` / `targetDir` / `errorCode` / `errorMessage` /
 *   `manualDownloadUrl` / `hasGit` / `isGitRepo`）。
 *
 * ## 安装流程（照搬 Rust 的五步，plan fix-09 的结论）
 *
 * 1. 目标目录非空 ⇒ **明确报错**（不覆盖用户已有文件）
 * 2. 直链 `.zip` ⇒ 直接下载解压
 * 3. 仓库链接 ⇒ `git clone`（本机有 Git 时）
 * 4. clone 失败 / 没装 Git ⇒ **下载源码包 ZIP 解压**
 * 5. 全失败 ⇒ 返回中文错误 + **手动下载链接**
 *
 * ⭐ 第 4 步是 fix-09 的核心：Windows 上常常**既没有 shell 也没有 Git**
 *   ⇒ 不能让 LLM 自己敲 shell ⇒ 必须有「纯下载」这条路。
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'fs';
import { join, resolve as resolvePath } from 'path';

import { extractZipTo } from '../zip';

/* ------------------------------------------------------------------ 类型 */

/** Rust `InstallSourceInfo`（camelCase）。 */
export interface InstallSourceInfo {
  kind: string;
  sourceUrl: string;
  repoName: string;
  downloadUrls: string[];
  supportsArchive: boolean;
}

/** Rust `InstallRemoteAppArgs`（camelCase）。 */
export interface InstallRemoteAppArgs {
  url: string;
  targetDir: string;
}

/** Rust `InstallRemoteAppResult`（camelCase）。 */
export interface InstallRemoteAppResult {
  ok: boolean;
  path: string;
  method: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  manualDownloadUrl: string | null;
  hasGit: boolean;
  isGitRepo: boolean;
  files: string[] | null;
}

/** 源码链接的种类（Rust `SourceKind`）。 */
type SourceKind = 'zip' | 'git';

/** Rust `ParsedSource`。 */
export interface ParsedSource {
  kind: SourceKind;
  host: string;
  base: string;
  repoName: string;
}

/* ------------------------------------------------------------ URL 解析 */

/**
 * 解析源码地址（逐字照搬 Rust `parse_source_url`）。
 *
 * ⭐ 校验链照搬：空 / >2048 字符 / 含控制字符 / 非 https / 缺主机 / 缺路径。
 */
export function parseSourceUrl(raw: string): ParsedSource {
  const url = raw.trim();
  if (url.length === 0) {
    throw new Error('下载地址为空');
  }
  if (url.length > 2048) {
    throw new Error('下载地址过长（超过 2048 字符）');
  }
  if ([...url].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) {
    throw new Error('下载地址包含非法控制字符');
  }
  if (!url.startsWith('https://')) {
    if (url.startsWith('http://')) {
      throw new Error('只支持 https:// 链接（明文 http 不安全，主流代码托管也早已强制 https）');
    }
    if (url.includes('://')) {
      throw new Error('只支持 https:// 链接，不支持其它协议');
    }
    throw new Error('不是合法的 https:// 链接');
  }

  const rest = url.slice('https://'.length);
  const withoutTail = rest.split(/[?#]/)[0] ?? '';
  const hostEnd = withoutTail.indexOf('/');
  const host = (
    hostEnd === -1 ? withoutTail : withoutTail.slice(0, hostEnd)
  ).toLowerCase();
  if (host.length === 0) {
    throw new Error('链接缺少主机名');
  }

  const path = (hostEnd === -1 ? '' : withoutTail.slice(hostEnd)).replace(/^\/+|\/+$/g, '');
  if (path.length === 0) {
    throw new Error('链接缺少仓库路径');
  }

  const segs = path.split('/').filter((s) => s.length > 0);
  const last = segs.length > 0 ? segs[segs.length - 1] : '';

  // ① 直链 ZIP
  if (last.toLowerCase().endsWith('.zip')) {
    const dot = last.lastIndexOf('.');
    const repoName = dot > 0 ? last.slice(0, dot) : last;
    return {
      kind: 'zip',
      host,
      base: `https://${withoutTail.replace(/\/+$/, '')}`,
      repoName,
    };
  }

  // ② git 仓库
  if (segs.length < 2) {
    throw new Error('无法识别仓库地址（需要形如 https://host/拥有者/仓库 的两段路径）');
  }
  const repo = segs.pop() ?? '';
  const repoName = repo.endsWith('.git') ? repo.slice(0, -4) : repo;
  if (repoName.length === 0) {
    throw new Error('无法识别仓库名');
  }
  const owner = segs.join('/');
  return {
    kind: 'git',
    host,
    base: `https://${host}/${owner}/${repoName}`,
    repoName,
  };
}

/** 推导源码包直链候选（逐字照搬 Rust `archive_candidates`）。 */
export function archiveCandidates(src: ParsedSource): string[] {
  if (src.kind === 'zip') return [src.base];
  const branches = ['main', 'master'];
  switch (src.host) {
    case 'gitee.com':
      return branches.map((b) => `${src.base}/repository/archive/${b}.zip`);
    case 'github.com':
      return branches.map((b) => `${src.base}/archive/refs/heads/${b}.zip`);
    case 'gitlab.com':
      return branches.map((b) => `${src.base}/-/archive/${b}/${src.repoName}-${b}.zip`);
    default:
      return [];
  }
}

/** 探测默认分支（照搬 Rust `default_branch_candidates`；失败返回空）。 */
async function defaultBranchCandidates(src: ParsedSource): Promise<string[]> {
  if (src.kind !== 'git') return [];
  try {
    const resp = await fetch(`https://${src.host}/${src.repoName}/-/raw/HEAD/.gitattributes`, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(4000),
    });
    if (resp.ok) {
      const finalUrl = resp.url;
      const m = /\/raw\/([^/]+)\//.exec(finalUrl);
      if (m && m[1] !== 'HEAD') return [m[1]];
    }
  } catch {
    /* 探测失败 ⇒ 用 main/master 兜底 */
  }
  return [];
}

/* ------------------------------------------------------------ 命令实现 */

/**
 * `install_source_info` —— 告诉前端「这个链接能怎么下载」。
 *
 * ⭐ 确认弹窗用它渲染「下载链接」⇒ 直链列表第一个是「推荐」。
 */
export async function installSourceInfo(args: Record<string, unknown>): Promise<InstallSourceInfo> {
  const url = String(args.url ?? '');
  let src: ParsedSource;
  try {
    src = parseSourceUrl(url);
  } catch (err) {
    return {
      kind: 'unknown',
      sourceUrl: url,
      repoName: '',
      downloadUrls: [],
      supportsArchive: false,
    };
  }
  let candidates = archiveCandidates(src);
  // 已知托管：补上默认分支（可能不是 main/master）
  const branches = await defaultBranchCandidates(src);
  for (const branch of branches) {
    const extra = archiveCandidatesForBranch(src, branch);
    for (let i = 0; i < extra.length; i += 1) {
      if (!candidates.includes(extra[i])) {
        candidates.splice(i, 0, extra[i]);
        break;
      }
    }
  }
  return {
    kind: src.kind,
    sourceUrl: src.base,
    repoName: src.repoName,
    downloadUrls: candidates,
    supportsArchive: candidates.length > 0,
  };
}

/** 指定分支的归档候选（照搬 Rust `archive_candidates_for_branch`）。 */
function archiveCandidatesForBranch(src: ParsedSource, branch: string): string[] {
  switch (src.host) {
    case 'gitee.com':
      return [`${src.base}/repository/archive/${branch}.zip`];
    case 'github.com':
      return [`${src.base}/archive/refs/heads/${branch}.zip`];
    case 'gitlab.com':
      return [`${src.base}/-/archive/${branch}/${src.repoName}-${branch}.zip`];
    default:
      return [];
  }
}

/** 本机有没有 Git（照搬 Rust `git_available`）。 */
/**
 * ⭐⭐ **测试缝**：让「本机有没有 Git」可注入。
 *
 * ⭐ 为什么必须有（2026-10-22 实测发现 A20 缺一个可本地验的判据）：
 *   fix-09 的**核心**是「Windows 上常常既没有 shell 也没有 Git
 *   ⇒ 必须有『纯下载』这条路」⇒ 而这条**成功**路径此前**没有任何测试**
 *   （只测了错误路径：目标目录非空 / 非法 URL / 无直链可用）
 *   ⇒ ⇒ **无 Git 的兜底能不能真的装上，仓库里没有任何东西在保证**。
 *   ⇒ 有了这个缝 ⇒ 就能在**任何机器**（不需要 Windows、不需要卸 Git）
 *   离线复现「无 Git」⇒ 断言兜底真的能装出来。
 */
let gitAvailableOverride: boolean | null = null;

/** 测试用：钉死「有没有 Git」（`null` = 恢复真实探测）。 */
export function __setGitAvailableForTests(value: boolean | null): void {
  gitAvailableOverride = value;
}

export function gitAvailable(): boolean {
  if (gitAvailableOverride !== null) return gitAvailableOverride;
  try {
    const r = spawnSync('git', ['--version'], { timeout: 5000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

/** 目标目录是否为空（Rust：非空 ⇒ 明确报错，不覆盖用户已有文件）。 */
function dirIsEmpty(dir: string): boolean {
  if (!existsSync(dir)) return true;
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/**
 * `install_remote_app` —— 从仓库链接或直链安装一个应用。
 *
 * ⭐ 五步流程（照搬 Rust）：
 *   ① 目标目录非空 ⇒ 报错
 *   ② 直链 zip ⇒ 下载解压
 *   ③ 仓库链接 + 有 Git ⇒ `git clone`
 *   ④ clone 失败 / 没 Git ⇒ **下载源码包 ZIP 解压**
 *   ⑤ 全失败 ⇒ 中文错误 + 手动下载链接
 */
export async function installRemoteApp(
  args: Record<string, unknown>,
): Promise<InstallRemoteAppResult> {
  // ⭐⭐ Rust 侧签名是 `install_remote_app(args: InstallRemoteAppArgs)`
  //   —— **单个 struct 参数、参数名就叫 `args`**
  //   ⇒ Tauri v2 会把它放在 `{ args: { url, targetDir } }` 里
  //   （前端 `services/bus/installAppBridge.ts` 就是这么调的）。
  // ⭐ 这条是**守卫抓出来的**：第一版我按 `args.url` 读，
  //   参数契约守卫报「sidecar 读 args.url，但前端没传这个键」。
  const payload = (args.args ?? {}) as InstallRemoteAppArgs;
  const url = String(payload.url ?? '');
  const targetDir = String(payload.targetDir ?? '');
  const hasGit = gitAvailable();

  const fail = (
    errorCode: string,
    errorMessage: string,
    manual = url,
    path = targetDir,
  ): InstallRemoteAppResult => ({
    ok: false,
    path,
    method: null,
    errorCode,
    errorMessage,
    manualDownloadUrl: manual,
    hasGit,
    isGitRepo: false,
    files: null,
  });

  // ① 解析地址
  let src: ParsedSource;
  try {
    src = parseSourceUrl(url);
  } catch (err) {
    return fail(
      'INVALID_SOURCE_URL',
      `无法识别下载地址：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ② 目标目录必须为空
  if (targetDir.length === 0) {
    return fail('INVALID_TARGET_DIR', '目标目录不能为空');
  }
  const absTarget = resolvePath(targetDir);
  if (!dirIsEmpty(absTarget)) {
    return fail('TARGET_NOT_EMPTY', `目标目录不是空目录，已拒绝覆盖：${absTarget}`);
  }

  // ③ 直链 ZIP ⇒ 直接下载解压
  if (src.kind === 'zip') {
    try {
      const files = await downloadAndExtract(src.base, absTarget, src.repoName);
      return {
        ok: true,
        path: absTarget,
        method: 'archive',
        errorCode: null,
        errorMessage: null,
        manualDownloadUrl: null,
        hasGit,
        isGitRepo: false,
        files,
      };
    } catch (err) {
      return fail(
        'ARCHIVE_DOWNLOAD_FAILED',
        `下载压缩包失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ④ 仓库链接 ⇒ 先试 git clone
  if (hasGit) {
    const r = spawnSync(
      'git',
      ['clone', '--depth', '1', src.base, absTarget],
      { timeout: 180_000, encoding: 'utf8' },
    );
    if (r.status === 0) {
      return {
        ok: true,
        path: absTarget,
        method: 'git',
        errorCode: null,
        errorMessage: null,
        manualDownloadUrl: null,
        hasGit,
        isGitRepo: existsSync(join(absTarget, '.git')),
        files: existsSync(absTarget) ? readdirSync(absTarget) : [],
      };
    }
    // clone 失败 ⇒ 清掉残留，再走归档
    try {
      rmSync(absTarget, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  // ⑤ 没 Git / clone 失败 ⇒ 下载源码包 ZIP
  const candidates = archiveCandidates(src);
  if (candidates.length === 0) {
    return fail(
      'NO_ARCHIVE_AVAILABLE',
      hasGit
        ? `git clone 失败，且该托管没有可推导的源码包直链：${src.base}`
        : `本机未安装 Git，且该托管没有可推导的源码包直链：${src.base}`,
    );
  }
  let lastErr = '';
  const attemptErrors: string[] = [];
  for (const candidate of candidates) {
    try {
      const files = await downloadAndExtract(candidate, absTarget, src.repoName);
      return {
        ok: true,
        path: absTarget,
        method: 'archive',
        errorCode: null,
        errorMessage: null,
        manualDownloadUrl: null,
        hasGit,
        isGitRepo: false,
        files,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      // ⭐ 记下**每个**候选各自的失败原因：只留最后一个会让真正的首因消失
      //   （实测 2026-10-22：main.zip 因 UA 问题拿到 HTML 而解析失败，
      //   master.zip 是 404 ⇒ 旧代码只报 "HTTP 404"，把首因盖掉了）。
      attemptErrors.push(`${candidate} → ${lastErr}`);
    }
  }
  const detail = attemptErrors.length > 0 ? attemptErrors.join('；') : lastErr;
  return fail(
    'ARCHIVE_DOWNLOAD_FAILED',
    `下载源码包失败：${detail}。请手动下载后解压到目标目录。`,
  );
}

/**
 * ⭐ 下载源码包时的 User-Agent。
 *
 * ⚠️ **为什么 UA 里要带 "curl"**（照搬 Rust `INSTALL_USER_AGENT`，实测，别随手删）：
 *   Gitee 的压缩包路由（`/repository/archive/{branch}.zip`）对不同 UA 的行为**不同**：
 *   · UA 含 `curl` / `wget` → 302 到带签名的文件直链 ⇒ 真的拿到 ZIP
 *   · 其它 UA（浏览器 UA、`Bun/1.4.2`…）→ 200 + 一个 **HTML 下载页**
 *     （实测 2026-10-22：Gitee 回 `content-type: text/html`、46970 字节、
 *      首字节 `3c21444f` = `<!DO`）
 *   ⇒ 纯 HTTP 下载器如果不自称「命令行下载器」，**永远拿不到 ZIP**。
 *   带 "curl" 只是让服务端把我们识别成「命令行下载器」——本程序确实是下载器。
 *   GitHub / GitLab 不挑 UA，这个写法对它们无副作用。
 *
 * ⚠️ **这条是被 plan 076 W3 的 Rust→TS 移植漏掉的**：Rust 侧有
 *   `const INSTALL_USER_AGENT: &str = "ClawDao/1.0 (curl-compatible archive downloader)";`，
 *   TS 侧的 `fetch` 最初**没带任何 UA** ⇒ fix-09 的「没装 Git ⇒ 下载源码包」
 *   这条兜底路在 sidecar 形态下**实测失败**（2026-10-22 实测：
 *   `ARCHIVE_DOWNLOAD_FAILED` / "下载源码包失败：HTTP 404"）。
 */
const INSTALL_USER_AGENT = 'ClawDao/1.0 (curl-compatible archive downloader)';

/**
 * ⭐⭐ **测试缝**：让「下载源码包」可注入。
 *
 * ⭐ 为什么必须有：fix-09 的兜底路径要**离线**测
 *   ⇒ 否则就只能靠「真去 GitHub 下 zip」⇒ 测不了、也不该在单测里依赖网络。
 */
let downloadOverride: ((url: string, outDir: string) => Promise<string[]>) | null = null;

/** 测试用：替换下载实现（`null` = 恢复真实实现）。 */
export function __setDownloadOverrideForTests(
  fn: ((url: string, outDir: string) => Promise<string[]>) | null,
): void {
  downloadOverride = fn;
}

/** 测试用：一次性清掉所有注入（避免测试之间互相污染）。 */
export function __resetInstallOverridesForTests(): void {
  gitAvailableOverride = null;
  downloadOverride = null;
}

/**
 * 下载一个 zip 并解压到目标目录。
 *
 * ⭐ `repoName` 传下去是为了让解压器**剥掉「仓库名」外壳目录**
 *   （GitHub `owner-repo-<sha>/`、Gitee `repo-main/`、GitLab `repo-<branch>/`）——
 *   不剥的话应用会落在 `<target>/<repo>-main/` 里，**比用户确认的目录多一层**。
 *   判据见 `zip.ts` 的 `shouldStripShellDir`（照搬 Rust `root_dir_matches_repo`）。
 */
async function downloadAndExtract(
  url: string,
  outDir: string,
  repoName?: string,
): Promise<string[]> {
  // ⭐ 测试缝优先（离线测 fix-09 的兜底路径）；真实路径带上 UA（Gitee 认这个）
  if (downloadOverride) return downloadOverride(url, outDir);
  const resp = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
    headers: { 'User-Agent': INSTALL_USER_AGENT },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  mkdirSync(outDir, { recursive: true });
  return extractZipTo(buf, outDir, repoName);
}
