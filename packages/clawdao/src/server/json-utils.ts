/**
 * json-utils —— 侧写共用的 JSON 解析小工具。
 *
 * ⭐ 为什么不在 `commands/` 下：`commands/` 里的导出函数**都要求被注册进
 * 命令表**（守卫：command-registry-integrity）⇒ 纯工具函数放那儿会被误判成
 * 「导出了但没人用的僵尸命令」⇒ 放 commands/ 之外。
 *
 * @module server/json-utils
 */

/**
 * ⭐ Rust `parse_opt` 的逐字镜像：**空串 ⇒ None**，解析失败 ⇒ None。
 */
export function parseOptJson(raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  const s = String(raw);
  if (s.length === 0) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
