/**
 * services/telemetry/crashReporter.ts —— v1.0.34 / plan 083 / W6-2
 *
 * 「上报出口」—— **一个函数**（plan 083 §4 R-4 的要求）。
 *
 * ⭐ 为什么出口必须收敛成**一个函数**：
 *   061 W4（Sink 抽象）落地时，这里要换成 Sink 的实现 ⇒ **一处改动**，
 *   而不是并行两套通道。
 *
 * ── 上报端点的现状（如实登记 · plan 164 收口后）──────────────────────────
 *   ⚠️ **ddn-hub 侧的崩溃入口早就有了**（plan 099 Phase 1：
 *     `POST /api/v1/public/client/telemetry` 的 `crash` 事件 ⇒ `client_crash_group`），
 *     **不是「地址还没定」**。真相是：
 *
 *   ⭐ **崩溃上报的真实通道 = sidecar 的遥测上传器**（单条通道）：
 *       web 崩溃采集 ⇒ `audit_record`（sidecar 唯一审计写入口）
 *       ⇒ sidecar tailer ⇒ `mapAuditLine` ⇒ `crash` 事件
 *       ⇒ uploader ⇒ ddn-hub `client_crash_group`。
 *       且这条通道**受用户同意位 `crashOptIn` 与遥测闸门约束**。
 *
 *   ⇒ 所以 web 层**不再自己发崩溃**：`CRASH_REPORT_PATH` **故意**保持为空。
 *     （原注释给的理由是「崩溃上报的目标地址尚未确定」—— 那个说法已经过时：
 *       地址早就有了，只是**不该由 web 层直发**：那会变成**第二套出口**，
 *       还会绕过 `crashOptIn` 同意位与 sidecar 的脱敏/白名单。）
 *
 *   ⚠️ 守卫：`packages/web/src/services/telemetry/__tests__/crashReportSingleChannel.guard.test.ts`
 *     —— 谁把它填成「看起来能发」的地址，守卫立刻红并说明正确做法。
 *
 *   · `exportCrashReport()` 生成一份**可直接发出去**的 JSON
 *     （plan 083 §5 P-2 明确认可这条验收路径：「W6-2 只做『生成一份 JSON
 *     让用户手动发』也可以验收」）—— **这条保留**。
 *
 * ── 出站必须走 `proxy_http_request`──────────────────────────────────────
 *   浏览器 `fetch` 会被 CORS 拦（limschain.com 不给我们发 ACAO 头）⇒ 必须走
 *   sidecar 的代理（仓库既有范式：`officialSiteBridge.ts` 的 `proxyFetch`）。
 *
 * @module services/telemetry/crashReporter
 */
import type { CrashBundle } from './crashBundle';

/** 官方站点根地址（与 `officialSiteBridge.ts` 同源）。 */
export const OFFICIAL_SITE_BASE_URL = 'https://limschain.com';

/**
 * ⭐ 崩溃上报端点 —— **空字符串 = 不由 web 层直发**。
 *
 * ⚠️ v1.0.37 / plan 164：**空值是「有意的」，不是「地址还没定」**。
 *   崩溃上报的真实通道是 **sidecar 的遥测上传器**（单条通道，受 `crashOptIn`
 *   同意位约束）⇒ web 层直发会变成**第二套出口**并绕过同意位。
 *   ⇒ 详见文件头注释；守卫：`crashReportSingleChannel.guard.test.ts`。
 */
export const CRASH_REPORT_PATH = '';

/**
 * ⭐ **运行期**使用的端点（默认取上面的常量）。
 *
 * ⚠️ 生产值恒为 `''`（端点待 ddn-hub 确认）⇒ `reportCrash()` 不会瞎发。
 *   这里单独留一个可替换的槽位，只是为了让**守卫能测完整的发送链路**
 *   （plan 083 §3 A5 要求「上报体 == 抽屉展示」逐字相同）
 *   —— 与 `crashCollector` 的 `_setCrashSenderForTests` 同款做法。
 */
let reportPath = CRASH_REPORT_PATH;

/** 测试钩子：替换上报端点（传 `null` 恢复默认）。 */
export function _setCrashReportPathForTests(next: string | null): void {
  reportPath = next ?? CRASH_REPORT_PATH;
}

/**
 * ⭐ **上报端点是否已就绪**（UI 据此决定展示「发送」还是「复制」）。
 *
 * ⚠️ v1.0.34 / plan 091 —— 这个函数存在的理由：
 *   旧实现里「发送给 ClawDao 团队」按钮**永远存在**，而端点未配置时
 *   `reportCrash()` 必然返回「端点未配置」⇒ 用户点一下必然看到一条红色报错
 *   （而且报错文案里还带着内部工程编号「plan 083 §5 P-2」，见 `CrashNoticeHost`）。
 *   ⇒ 端点没就绪就不该给一个**必然失败**的按钮。
 */
export function isCrashReportConfigured(): boolean {
  return !!reportPath;
}

/** 上报结果。 */
export interface CrashReportResult {
  ok: boolean;
  /** 失败原因（人话）。 */
  reason?: string;
  /** 服务端回执（成功时）。 */
  response?: unknown;
}

/**
 * ⭐ **上报体**（与详情抽屉展示的内容**逐字相同** —— plan 083 §3 A5）。
 *
 * ⚠️ 这里**不做二次加工**：上报什么，用户在抽屉里看到的就是什么。
 */
export function buildCrashReportJson(bundle: CrashBundle): string {
  return JSON.stringify(bundle, null, 2);
}

/**
 * ⭐ **上报出口**（唯一）。
 *
 * ⚠️ 失败**只 `console.warn`、不重试、不再弹**（plan 083 §3 B3）。
 */
export async function reportCrash(bundle: CrashBundle): Promise<CrashReportResult> {
  if (!reportPath) {
    // eslint-disable-next-line no-console
    console.warn('[crash] 上报端点未配置 ⇒ 跳过自动上报（可用导出 JSON 手动发送）');
    // ⚠️ v1.0.34 / plan 091 —— **失败原因会原样显示给用户**
    //   （`CrashNoticeHost` 的 toast）⇒ 这里**不能**出现内部工程编号
    //   （旧文案「plan 083 §5 P-2 待 ddn-hub 确认」对用户毫无意义）。
    //   内部细节留在注释里。
    return { ok: false, reason: '端点未配置（自动上报暂未开放）' };
  }
  try {
    // ⭐⭐⭐ v1.0.34 / plan 119 —— 改走**账号服务的唯一出口**
    //   （`services/http/accountFetch.ts`）：它内部走 sidecar 代理
    //   ⇒ 绕开 limschain.com 的 CORS 预检 ⇒ 出网的是 sidecar（服务器）。
    //   ⭐ **动态 import**：崩溃路径上模块可能还没加载完 ⇒ 静态 import 会把
    //   整条依赖链拉进首屏（而这条链路在真崩溃时可能已经不可用）。
    const { accountFetch } = await import('../http/accountFetch');
    const result = await accountFetch({
      url: `${OFFICIAL_SITE_BASE_URL}${reportPath}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.parse(buildCrashReportJson(bundle)),
    });
    if (!result.ok) {
      // eslint-disable-next-line no-console
      console.warn('[crash] 上报失败 HTTP', result.status);
      return { ok: false, reason: result.error ?? `HTTP ${result.status}` };
    }
    return { ok: true, response: (result.json ?? null) as never };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[crash] 上报失败:', err);
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * ⭐ **手动导出**：把 bundle 存成文件（用户自己发出去）。
 *
 * ⚠️ 浏览器形态下没有「存文件」的统一接口 ⇒ 用 Blob + `<a download>`。
 */
export function exportCrashReport(bundle: CrashBundle, filename?: string): boolean {
  try {
    const json = buildCrashReportJson(bundle);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename ?? `clawdao-crash-${bundle.signal}-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[crash] 导出失败:', err);
    return false;
  }
}

/**
 * ⭐ **复制到剪贴板**（v1.0.34 / plan 091）。
 *
 * ## 为什么需要它
 *
 * 上报端点待 ddn-hub 确认（plan 083 §5 P-2）⇒ 自动上报**今天还不可用**。
 *   但用户的崩溃报告是**有价值的数据**（用户已经愿意帮我们 debug 了），
 *   而「点一下按钮必失败 + 一条看不懂的报错」是最糟的体验。
 *   ⇒ 端点未就绪时给出**一条今天就能用的路**：复制 JSON ⇒ 用户粘贴给我们。
 *
 * ## 两条实现路径（都要有）
 *
 *   ① `navigator.clipboard.writeText` —— 现代路径，但 Tauri webview
 *      （`tauri://localhost`）里不一定可用。
 *   ② `textarea + document.execCommand('copy')` —— 老路径兜底。
 *
 * ⚠️ 两条都失败时返回 `false`（调用方要如实告诉用户「复制失败，请用导出 JSON」）。
 */
export async function copyCrashReport(bundle: CrashBundle): Promise<boolean> {
  const json = buildCrashReportJson(bundle);
  // ① 现代路径
  try {
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clip && typeof clip.writeText === 'function') {
      await clip.writeText(json);
      return true;
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[crash] 剪贴板 API 失败，回退到 execCommand:', err);
  }
  // ② 老路径兜底
  try {
    const ta = document.createElement('textarea');
    ta.value = json;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[crash] 复制失败:', err);
    return false;
  }
}
