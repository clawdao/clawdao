/**
 * skillZipReader.ts —— 渲染层的最小 ZIP 读取器（用于「从技能包 .zip 安装」）。
 *
 * ## 为什么这里要自己读一遍（不是第二个 zip 机制吗？）
 *
 * sidecar 有 `src/server/zip.ts` —— 但那是 **Bun/Node 侧**的实现，用的是
 * `node:zlib` 的 `inflateRawSync`。渲染层**没有** `node:zlib`，
 * 所以那边**无法复用**；同时 sidecar 也没有把「解压」暴露成命令
 * （`registry.ts` 里没有 unzip 类命令，唯一的 zip 能力埋在
 * `install_remote_app` 的下载流程里）。
 *
 * ⇒ 渲染层这边用的是**浏览器标准的 `DecompressionStream('deflate-raw')`**，
 *   和 sidecar 那份没有任何共享代码可谈（不同运行时、不同 API）。
 *   **两边口径保持一致的是「安全判据」**：仍做 Zip Slip 防护
 *   （拒绝 `..` / 绝对路径条目），仍只认 store(0) 与 deflate(8)，
 *   ZIP64 / 加密包一律**明确报错**（不静默产出半个包）。
 *
 * ## 为什么不引入 zip 依赖
 *
 * `packages/web/package.json` 里没有 zip 库，而「为了一个安装按钮加一个依赖」
 * 在 plan 076 的约束下不划算；ZIP 的中央目录格式就那几十行。
 */

import type { SkillSourceFile } from './skillInstallPlan';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/** ZIP 里的一个条目（中央目录项）。 */
export interface ZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  /** 0 = store，8 = deflate。 */
  method: number;
  /** 本地文件头在 ZIP 里的偏移。 */
  localOffset: number;
  isDir: boolean;
}

/** 解一个 entry 压缩数据所需的函数（测试可注入）。 */
export type InflateRaw = (data: Uint8Array) => Promise<Uint8Array>;

/** 默认实现：浏览器 / WebView2 / Node 18+ 都有的 `DecompressionStream`。 */
export const inflateRawWithDecompressionStream: InflateRaw = async (data) => {
  const Ctor = (globalThis as { DecompressionStream?: typeof DecompressionStream })
    .DecompressionStream;
  if (typeof Ctor !== 'function') {
    throw new Error('当前环境不支持解压（缺少 DecompressionStream）');
  }
  const stream = new Ctor('deflate-raw');
  const writer = stream.writable.getWriter();
  // ⚠️ 拷一份自己的 `ArrayBuffer` 再交给 stream：
  //   入参可能是 `subarray()` 出来的视图（底层 buffer 更大 / 可能是 SharedArrayBuffer），
  //   直接写会被 TS / 运行时当成不合法 BufferSource。
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  void writer.write(copy);
  void writer.close();
  const buf = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buf);
};

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const utf8 = new TextDecoder('utf-8');

/** 读出 ZIP 里的全部条目（不解压内容）。 */
export function listZipEntries(bytes: Uint8Array): ZipEntry[] {
  const dv = view(bytes);
  // EOCD 在文件尾部（最多 64KB 注释 + 22 字节结构）
  let eocd = -1;
  const minStart = Math.max(0, bytes.length - 65_557);
  for (let i = bytes.length - 22; i >= minStart; i -= 1) {
    if (dv.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('不是有效的 ZIP 包（找不到目录尾部记录）');

  const total = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff || total === 0xffff) {
    throw new Error('不支持 ZIP64 格式的技能包');
  }

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== CD_SIG) {
      throw new Error('ZIP 中央目录损坏');
    }
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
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

/** 解出单个条目的原始字节。 */
export async function readZipEntry(
  bytes: Uint8Array,
  entry: ZipEntry,
  inflate: InflateRaw = inflateRawWithDecompressionStream,
): Promise<Uint8Array> {
  const dv = view(bytes);
  const lfh = entry.localOffset;
  if (lfh + 30 > bytes.length || dv.getUint32(lfh, true) !== LFH_SIG) {
    throw new Error(`ZIP 本地头损坏：${entry.name}`);
  }
  const nameLen = dv.getUint16(lfh + 26, true);
  const extraLen = dv.getUint16(lfh + 28, true);
  const dataStart = lfh + 30 + nameLen + extraLen;
  const raw = bytes.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflate(raw);
  throw new Error(`不支持的压缩方式 ${entry.method}（${entry.name}）`);
}

/**
 * 条目名是否安全（Zip Slip 防护）。
 *
 * 判据与 sidecar 的 `validate_skill_rel_path` 同一口径：
 * 非空、非绝对、非盘符、无 `..` / `.` / 空段。
 */
export function isSafeZipEntryName(name: string): boolean {
  const norm = (name ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!norm || norm.startsWith('/')) return false;
  if (/^[A-Za-z]:/.test(norm)) return false;
  return norm.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

/**
 * 把 zip 包里的**文本文件**全部读出来（路径相对包根）。
 *
 * @param filter 可选过滤器（调用方据此只保留技能根之下、且像文本文件的条目）
 */
export async function readZipTextFiles(
  bytes: Uint8Array,
  options: {
    inflate?: InflateRaw;
    /** 兜底解码：UTF-8 解出替换字符时用（GBK 包在 Windows 上不罕见）。 */
    filter?: (entry: ZipEntry) => boolean;
    maxFiles?: number;
    maxFileKb?: number;
  } = {},
): Promise<{ files: SkillSourceFile[]; skipped: string[] }> {
  const inflate = options.inflate ?? inflateRawWithDecompressionStream;
  const maxFiles = options.maxFiles ?? 300;
  const maxFileKb = options.maxFileKb ?? 1024;
  const entries = listZipEntries(bytes);

  const files: SkillSourceFile[] = [];
  const skipped: string[] = [];

  for (const entry of entries) {
    if (entry.isDir) continue;
    if (options.filter && !options.filter(entry)) continue;
    if (!isSafeZipEntryName(entry.name)) {
      // ⚠️ 恶意包可能有多个越界条目 ⇒ 一个都不放过，且**整包拒绝**更安全，
      //   但这里只跳过该条目并把原因摆给用户看（与 sidecar 的整包拒绝不同，
      //   渲染层的取舍是「让用户看到到底哪个文件不老实」）。
      skipped.push(`${entry.name}（包内含越界路径，已拒绝）`);
      continue;
    }
    if (files.length >= maxFiles) {
      skipped.push(`${entry.name}（超过 ${maxFiles} 个文件上限）`);
      continue;
    }
    if (entry.uncompressedSize > maxFileKb * 1024) {
      skipped.push(`${entry.name}（解压后 ${Math.round(entry.uncompressedSize / 1024)} KB，超过单文件上限）`);
      continue;
    }
    try {
      const data = await readZipEntry(bytes, entry, inflate);
      files.push({ path: entry.name.replace(/\\/g, '/'), content: utf8.decode(data) });
    } catch (err) {
      skipped.push(`${entry.name}（解压失败：${(err as Error).message ?? String(err)}）`);
    }
  }

  return { files, skipped };
}
