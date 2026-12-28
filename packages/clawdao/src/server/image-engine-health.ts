/**
 * src/server/image-engine-health.ts —— 图片处理引擎自检（v1.0.39 / plan 189）。
 *
 * ## 为什么需要它
 *
 * 图片进模型之前要先经过 SDK 的图片处理引擎（解码 / 缩放 / 转码，底层是 wasm）。
 * 引擎加载失败时 SDK **不报错**，而是把每张图静默换成一句
 * `[Image omitted: could not be resized below the inline image size limit.]`
 * —— 模型读到这句话会以为「图片太大 / 自己不支持图片」，于是回「看不了图」，
 * 再去缩图、切块、派工，白跑一大圈。
 *
 * 真机事故（2026-12）：安装包里引擎的 wasm 没随产物一起发布 ⇒ 安装包里
 * **所有**图片都被丢弃；而开发模式（非打包）完全正常 ⇒ 单测与本地调试都测不出来。
 *
 * ## 判据
 *
 * 「引擎是否可用」只看一件事：**一张最小的合法图片能不能真的被处理**。
 * 不看模型声明的输入模态（那是另一回事，见 `capability-warning.ts`），
 * 也不看文件是否存在（存在 ≠ 能加载）。
 *
 * ⚠️ SDK 加载引擎失败后会**在进程内永久缓存失败结果** ⇒ 这里的状态同样按
 * 「一次判定、进程内有效」处理（`unknown` 只出现在第一次判定之前）。
 *
 * @module server/image-engine-health
 */

import { deflateSync } from 'node:zlib';
import { resizeImage, type ResizedImage } from '@earendil-works/pi-coding-agent';

/** 引擎状态：`unknown` = 还没判定过。 */
export type ImageEngineStatus = 'unknown' | 'ok' | 'unavailable';

/** 判定用的缩放函数（默认取 SDK 公开导出的 `resizeImage`；测试可注入）。 */
export type ResizeFn = (
  bytes: Uint8Array,
  mimeType: string,
  options?: never,
) => Promise<ResizedImage | null>;

let status: ImageEngineStatus = 'unknown';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(Buffer.from(type, 'ascii'), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * 生成一张 1×1 的不透明 PNG，作为引擎探针。
 * 现场生成（不写死字节）⇒ 不依赖任何外部文件，也不会因为抄错一个字节而误判。
 */
export function buildProbePng(): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, 1); // width
  view.setUint32(4, 1); // height
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  const raw = new Uint8Array([0, 0xff, 0x00, 0x00, 0xff]); // filter byte + RGBA
  const idat = new Uint8Array(deflateSync(raw));
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

/** 用给定的缩放函数判定引擎状态（纯逻辑，不读写模块级缓存）。 */
export async function probeImageEngine(resize: ResizeFn): Promise<ImageEngineStatus> {
  try {
    const result = await resize(buildProbePng(), 'image/png');
    return result ? 'ok' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * 确保引擎状态已判定（进程内只判定一次），返回当前状态。
 * @param force 重新判定（例如测试或排障时）。
 */
export async function ensureImageEngineChecked(force = false): Promise<ImageEngineStatus> {
  if (status !== 'unknown' && !force) return status;
  status = await probeImageEngine(resizeImage as ResizeFn);
  return status;
}

/** 读取当前状态（不触发判定）。 */
export function getImageEngineStatus(): ImageEngineStatus {
  return status;
}

/** 测试注入：直接设置状态。 */
export function setImageEngineStatusForTests(next: ImageEngineStatus): void {
  status = next;
}

/**
 * 引擎不可用、而本轮用户又附了图时，注入提示词的 `<system-warning>` 块。
 * 与 `capability-warning.ts` 的块同一格式契约。
 */
export function buildImageEngineUnavailableWarning(imageCount: number): string {
  return (
    `<system-warning source="clawdao-runtime" level="error">\n` +
    `图片**没有**进入你的上下文：本轮用户附了 ${imageCount} 张图，` +
    `但 ClawDao 的图片处理引擎未加载（当前安装包缺少组件）⇒ 平台把图片换成了占位文字。` +
    `这是**安装包缺陷**：不是图片太大，也不是你不支持图片。\n` +
    `⚠️ 不要用缩图 / 切块 / read 工具 / 其它视觉技能去绕过 —— 它们走同一个引擎，必然失败；` +
    `也不要为此派工或安装环境。\n` +
    `正确做法：直接告诉用户「当前安装包的图片组件缺失，这张图暂时看不了」，` +
    `请用户用文字描述图片内容；其余不依赖图片的部分照常处理，不要假装看到了图。\n` +
    `</system-warning>\n\n`
  );
}
