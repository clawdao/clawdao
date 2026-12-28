/**
 * audioUtils.ts
 *
 * 共享音频工具：从文件/WAV 数据中解析时长，格式化显示。
 */

/**
 * 从 WAV 文件二进制数据中解析时长（秒）。
 * WAV 头格式（44 字节）：
 *   offset 22 (2B): channels
 *   offset 24 (4B): sampleRate
 *   offset 34 (2B): bitsPerSample
 *   offset 40 (4B): data chunk size
 */
export function getWavDurationFromBytes(wavData: Uint8Array): number {
  if (wavData.length < 44) return 0;
  const view = new DataView(wavData.buffer, wavData.byteOffset, wavData.byteLength);
  const sampleRate = view.getUint32(24, true);
  const channels = view.getUint16(22, true);
  const bitsPerSample = view.getUint16(34, true);
  const dataSize = view.getUint32(40, true);
  if (sampleRate === 0 || channels === 0 || bitsPerSample === 0) return 0;
  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  if (bytesPerSecond === 0) return 0;
  return dataSize / bytesPerSecond;
}

/**
 * 通过 Audio 元素读取本地文件的实际时长（秒）。
 * 适用于已保存到本地的任意音频文件（WAV / MP3 / OGG / M4A 等）。
 */
export async function getFileDurationFromPath(filePath: string): Promise<number> {
  try {
    const { readFileToBlobUrl, revokeBlobUrl } = await import('./fileBlobUrl');
    const url = await readFileToBlobUrl(filePath);
    return new Promise<number>((resolve) => {
      const audio = new Audio(url);
      const cleanup = () => {
        audio.removeEventListener('loadedmetadata', onMeta);
        audio.removeEventListener('error', onErr);
        revokeBlobUrl(url);
      };
      const onMeta = () => {
        const dur = audio.duration;
        cleanup();
        // Audio.duration may be Infinity for streaming; clamp to 0
        resolve(Number.isFinite(dur) && dur > 0 ? dur : 0);
      };
      const onErr = () => {
        cleanup();
        resolve(0);
      };
      audio.addEventListener('loadedmetadata', onMeta, { once: true });
      audio.addEventListener('error', onErr, { once: true });
      // Force loading
      audio.load();
      // Timeout safeguard (10s)
      setTimeout(() => {
        cleanup();
        resolve(0);
      }, 10_000);
    });
  } catch {
    return 0;
  }
}

/**
 * 格式化时长为可读字符串。
 * 若 duration <= 0，返回 '未知'。
 */
export function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '未知';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}

/**
 * 与 VoiceSelector 兼容的格式化风格（原始版本保留 0 显示）。
 */
export function formatDurationRaw(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}
