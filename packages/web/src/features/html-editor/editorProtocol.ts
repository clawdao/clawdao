/**
 * editorProtocol.ts —— 宿主 ↔ 预览文档的**消息协议**（fix-48）。
 *
 * ## 为什么需要一层协议
 *
 * 预览文档是 sidecar 以**跨源**方式提供的，宿主又用 `sandbox`（**不给**
 * `allow-same-origin`）加载它 ⇒ 预览文档是 **opaque origin** ⇒
 * `postMessage` 的 `event.origin` 在宿主侧收到时**恒为 `"null"`**
 * ⇒ **不能靠 origin 过滤**。
 *
 * ⇒ 改用**随机令牌**做消息真伪校验：
 *   - 宿主生成一个随机 token，随「编辑器脚本」一起 POST 给 sidecar；
 *   - sidecar 把它拼进注入的脚本里；
 *   - 双方收发消息都带这个 token ⇒ **对不上的一律忽略**。
 *
 * ## 消息一览
 *
 * | 方向 | type | 载荷 |
 * |---|---|---|
 * | iframe → 宿主 | `ready` | ——（编辑器已就绪） |
 * | 宿主 → iframe | `request-export` | ——（要一份干净的 HTML） |
 * | iframe → 宿主 | `export-result` | `{ html, source }` |
 * | iframe → 宿主 | `error` | `{ message }` |
 */

/** 消息类型（**两侧共用同一份常量** ⇒ 不会写歪）。 */
export const EDITOR_MESSAGE = {
  /** iframe → 宿主：编辑器已启用完毕。 */
  ready: 'clawdao:editor:ready',
  /** 宿主 → iframe：导出当前文档。 */
  requestExport: 'clawdao:editor:request-export',
  /** iframe → 宿主：导出结果。 */
  exportResult: 'clawdao:editor:export-result',
  /** iframe → 宿主：出错了。 */
  error: 'clawdao:editor:error',
} as const;

export type EditorMessageType = (typeof EDITOR_MESSAGE)[keyof typeof EDITOR_MESSAGE];

/** 导出请求的来源（用于宿主侧区分「用户点了保存」还是「点了编辑器工具条的导出」）。 */
export type EditorExportSource = 'request' | 'toolbar';

/** iframe → 宿主的统一消息形状。 */
export interface EditorInboundMessage {
  type: string;
  /** ⭐ 令牌 —— 宿主必须逐字比对，不符即丢弃。 */
  token?: string;
  /** 导出结果正文（仅 `export-result`）。 */
  html?: string;
  /** 导出来源（仅 `export-result`）。 */
  source?: EditorExportSource;
  /** 错误描述（仅 `error`）。 */
  message?: string;
}
