/**
 * `commands/aigc-service-port.ts` —— 「本地模型服务监听哪个端口」的**唯一判定处**
 * （v1.0.37 / plan 150）。
 *
 * ── 为什么需要这个模块 ────────────────────────────────────────────────────
 *
 * 现场（2026-11-25，用户报「启动了本地 FunASR 也切不过去」）：
 *
 * ```
 * 模型服务已启动 (pid 33763, port null)
 * [FunASR Bridge] Port=53387 Model=...
 * [FunASR Bridge] Serving on http://127.0.0.1:53387 (multi-threaded)
 * ```
 *
 * ⇒ 服务**确实起来了**，端口是 **53387**（每次重启换一个，因为是 sidecar 现分配的）。
 *   但前端去连的是 **10095** ⇒ 必然探不通 ⇒ 必然降级到浏览器识别。
 *
 * 根因在 `aigc.ts` 的**一行**：
 *
 * ```js
 * const isLauncher = !!easy;                 // 只要有 easyServer 就当 launcher
 * port: isLauncher ? null : port,            // ⇒ 把 sidecar 自己分配的端口扔了
 * ```
 *
 * ⭐ 而 FunASR **根本不是**那种「自选端口的 launcher」：
 *   `ModelTab` 启动它时传的是**普通 HTTP 服务**
 *   （`entry: '_aienv/bin/python'` + `entryArgs: ['funasr_http_bridge.py', '--port', '${PORT}']`）
 *   ⇒ **端口是 sidecar 分配后注入进参数里的** ⇒ sidecar 本来就知道。
 *
 * ⇒ 所以判据不该是「有没有 `easyServer`」，而该是：
 *
 * | 判据 | 含义 | 端口来源 |
 * |---|---|---|
 * | 参数里**注入了** `${PORT}` | 服务一定监听我们分配的端口 | **已知**（`port`） |
 * | 参数里**没注入** `${PORT}` | 进程自己挑端口（如 AIGCPanel 的 `launcher` 二进制） | **未知** ⇒ 从 stdout 发现 |
 *
 * 本模块把这两件事收成各一份：
 * - `usesPortPlaceholder()` —— **注入判定**（谁决定端口）；
 * - `createServicePortParser()` —— **stdout 发现**（端口未知时的兜底真相）。
 */

/** 端口占位符（sidecar 分配端口后替换进 entry / entryArgs）。 */
export const PORT_PLACEHOLDER = '${PORT}';

/**
 * 端口有没有被**注入**进进程参数？
 *
 * @param entry 可执行文件（未替换占位符的原文）。
 * @param entryArgs 启动参数（未替换占位符的原文）。
 *
 * ⭐ 必须看**替换前**的原文 —— 替换后端口是个裸数字，
 *   拿它跟别的数字比会误判（比如路径里恰好有同样的数字）。
 */
export function usesPortPlaceholder(entry: string, entryArgs: readonly string[]): boolean {
  if (typeof entry === 'string' && entry.includes(PORT_PLACEHOLDER)) return true;
  return entryArgs.some((arg) => typeof arg === 'string' && arg.includes(PORT_PLACEHOLDER));
}

/**
 * 从一行子进程输出里解析出「服务监听的端口」。
 *
 * ⭐ 覆盖三种实际会出现的写法（都不是硬编码某个产品的私有格式）：
 *   - `Port=53387`（桥接脚本自报端口）
 *   - `Serving on http://127.0.0.1:53387`
 *   - `listening on port 53387`
 *
 * ⚠️ 必须**保守**：解析不出来就返回 `null`（宁可不知道，也不要猜错端口 ——
 *   猜错 = 前端连到一个别的服务上 = 更难查）。
 */
const PORT_PATTERNS: readonly RegExp[] = [
  /\bport\s*[=:]\s*(\d{2,5})\b/i,
  /\b(?:serving|listening|running|started|bound)\b[^\n]{0,40}?https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0):(\d{2,5})/i,
  /\b(?:serving|listening)\b[^\n]{0,40}?\bport\s+(\d{2,5})\b/i,
];

/** 解析一行输出里的端口；解析不出来返回 `null`。 */
export function parseServicePort(line: string): number | null {
  if (!line) return null;
  for (const re of PORT_PATTERNS) {
    const m = re.exec(line);
    if (!m) continue;
    const port = Number.parseInt(m[1], 10);
    if (Number.isFinite(port) && port > 0 && port <= 65535) return port;
  }
  return null;
}

/**
 * 行缓冲的 stdout 端口发现器。
 *
 * ⭐ **为什么必须行缓冲**：子进程 stdout 是**分片**到达的，一行可能跨 chunk
 *   （例如 `[FunASR Bridge] Port=53` + `387\n`）⇒ 直接对 chunk 做正则会漏。
 *
 * @param onPort 解析出一个端口时回调（可能被多次调用 ⇒ 调用方需自行去重）。
 * @returns 喂给它的函数：接收 stdout chunk。
 */
export function createServicePortParser(onPort: (port: number) => void): (chunk: string) => void {
  let buffer = '';
  return (chunk: string) => {
    if (!chunk) return;
    buffer += chunk;
    // 最后一段可能是半行 ⇒ 留在 buffer 里等下一片。
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const port = parseServicePort(line);
      if (port !== null) onPort(port);
    }
  };
}
