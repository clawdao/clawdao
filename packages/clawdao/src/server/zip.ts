/**
 * `src/zip.ts` —— **零依赖 ZIP 解包**（只读 + 解压到目录）。
 *
 * ## 为什么自己写
 *
 * Rust 侧用 `zip` crate；sidecar 的 `package.json` **没有** zip 依赖
 * ⇒ 不引入新依赖（plan 076 的约束：依赖不乱加）⇒ 这里用
 * Node/Bun 自带的 `zlib.inflateRawSync` 实现一个最小但**正确**的读取器。
 *
 * ## 实现范围
 *
 * - 支持 **store**（method 0）与 **deflate**（method 8）—— 覆盖绝大多数包
 * - 解析 **EOCD**（End of Central Directory）→ 中央目录 → 本地头
 * - 目录项（以 `/` 结尾）自动创建
 * - ⭐ **Zip Slip 防护**：解压目标必须在 `outDir` 之内（否则拒绝整包）
 *
 * ⚠️ 不支持：加密包、ZIP64（>4GB）、多卷 —— 遇到就**明确报错**，
 *   不静默产出半个包。
 */

import { inflateRawSync } from 'zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve as resolvePath, sep } from 'path';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/** 一个 ZIP 条目。 */
export interface ZipEntry {
  name: string;
  /** 压缩后的字节数。 */
  compressedSize: number;
  /** 解压后的字节数。 */
  uncompressedSize: number;
  /** 0 = store，8 = deflate。 */
  method: number;
  /** 本地文件头在 ZIP 里的偏移。 */
  localOffset: number;
  /** 是不是目录（名字以 `/` 结尾）。 */
  isDir: boolean;
}

/** 读出 ZIP 里的全部条目（不解压内容）。 */
export function listZipEntries(buf: Buffer): ZipEntry[] {
  // ⭐ EOCD 在文件尾部（最多 64KB + 22 字节注释）
  let eocd = -1;
  const minStart = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minStart; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) {
    throw new Error('不是有效的 ZIP 包（找不到 EOCD）');
  }
  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || total === 0xffff) {
    throw new Error('不支持 ZIP64 格式的压缩包');
  }

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (buf.readUInt32LE(p) !== CD_SIG) {
      throw new Error('ZIP 中央目录损坏');
    }
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({
      name,
      compressedSize,
      uncompressedSize,
      method,
      localOffset,
      isDir: name.endsWith('/'),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** 解出单个条目的内容。 */
export function readZipEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const lfh = entry.localOffset;
  if (buf.readUInt32LE(lfh) !== LFH_SIG) {
    throw new Error(`ZIP 本地头损坏：${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(lfh + 26);
  const extraLen = buf.readUInt16LE(lfh + 28);
  const dataStart = lfh + 30 + nameLen + extraLen;
  const raw = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) return inflateRawSync(raw);
  throw new Error(`不支持的压缩方式 ${entry.method}（${entry.name}）`);
}

/**
 * 顶层目录名是否就是「仓库名」（或以它为前缀）。
 *
 * ⭐ 照搬 Rust `root_dir_matches_repo`（fix-09 §3.2）：
 *   · `repo` / `repo-main` / `repo-<sha>` ⇒ 是外壳，剥掉
 *   · `src` / `docs` ⇒ **不是**外壳，不能剥
 *     （反例：某个仓库根目录下**只有**一个 `src/` 目录时，
 *      把 `src` 当成外壳剥掉会把源码抽散）
 */
export function rootDirMatchesRepo(root: string, repoName: string): boolean {
  const r = root.toLowerCase();
  const n = repoName.toLowerCase();
  return r === n || r.startsWith(`${n}-`) || r.startsWith(n);
}

/**
 * 判断这个 ZIP 要不要剥掉「仓库名」那一层外壳目录。
 *
 * ⭐ 照搬 Rust `extract_zip` 的第一遍扫描（fix-09 §3.2）：
 *   · 所有条目都在**同一个**顶层目录下（`uniform`）
 *   · 且**没有**根级文件（`has_root_file`）
 *   · 且顶层目录名匹配仓库名
 *   ⇒ 才剥。三个条件缺一不可。
 */
export function shouldStripShellDir(entries: ZipEntry[], repoName: string): boolean {
  let firstRoot: string | null = null;
  let uniform = true;
  let hasRootFile = false;
  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name) continue;
    const slash = name.indexOf('/');
    if (slash === -1) {
      // 根级文件 ⇒ 顶层不是目录，不能剥
      hasRootFile = true;
      continue;
    }
    const first = name.slice(0, slash);
    if (!first) {
      uniform = false;
      continue;
    }
    if (firstRoot === null) firstRoot = first;
    else if (firstRoot !== first) uniform = false;
  }
  return !hasRootFile && uniform && firstRoot !== null && rootDirMatchesRepo(firstRoot, repoName);
}

/**
 * 把 ZIP 解压到 `outDir`。
 *
 * ⭐ **Zip Slip 防护**：任何条目解析后的路径若不在 `outDir` 之内 ⇒
 *   **整包拒绝**（不是跳过那一个文件 —— 恶意包可能有很多个）。
 *
 * ⭐ **外壳目录**（`repoName` 给了才剥）：GitHub / Gitee / GitLab 的源码包
 *   都带一层「仓库名」外壳（`clawdao-limschain-mcp-main/`），
 *   不剥的话应用会被装进 `<target>/clawdao-limschain-mcp-main/` 里，
 *   **比用户确认的目录多一层** ⇒ 应用市场里点开就是空的。
 *   判据见 `shouldStripShellDir`（照搬 Rust `root_dir_matches_repo`）。
 *
 * @param repoName 仓库名。给了才会剥外壳；不给 = 一律不剥（保持旧行为）。
 * @returns 解出来的文件相对路径列表。
 */
export function extractZipTo(buf: Buffer, outDir: string, repoName?: string): string[] {
  const root = resolvePath(outDir);
  const entries = listZipEntries(buf);
  const strip = repoName ? shouldStripShellDir(entries, repoName) : false;
  const written: string[] = [];

  for (const entry of entries) {
    // ⭐ 归一化 + 剥外壳
    const rawName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rawName) continue;
    let rel: string;
    if (strip) {
      const slash = rawName.indexOf('/');
      if (slash === -1) continue; // 顶层条目本身被剥掉
      rel = rawName.slice(slash + 1);
    } else {
      rel = entry.name;
    }
    if (!rel) continue;

    // ⭐ 归一化 + 越界检查
    const target = resolvePath(join(root, rel));
    if (target !== root && !target.startsWith(root + sep)) {
      throw new Error(`压缩包内含越界路径，已拒绝解压：${entry.name}`);
    }
    if (entry.isDir) {
      mkdirSync(target, { recursive: true });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readZipEntry(buf, entry));
    written.push(rel);
  }
  return written;
}

/** 从磁盘读一个 ZIP 并解压。 */
export function extractZipFile(zipPath: string, outDir: string): string[] {
  return extractZipTo(readFileSync(zipPath), outDir);
}
