/**
 * sidecarTimeout.ts — v1.0.33：请求超时的两个公共件。
 *
 * 单独成文件是为了让 `gatewayService.ts`（fetch 通道）和
 * `sidecarPost.ts`（IPC 通道）都能用，而它们之间不产生循环依赖。
 */

/** 超时错误的统一形态：名字不是 AbortError，调用方能区分。 */
export class SidecarTimeoutError extends Error {
  readonly code = 'SIDECAR_TIMEOUT';
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/**
 * 把一个 promise 卡上上限。
 *
 * ⚠️ 为什么必须有上限：WKWebView 的 `fetch` 在**每主机连接池被占满**
 * 时不会报错、不会失败，它只是**排队等一个永远不来的 socket** ——
 * Promise 永远不 settle。没有上限 = 调用方的 await 永远挂着 = UI
 * 上出现「按钮点了没反应」的死界面。
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new SidecarTimeoutError(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
