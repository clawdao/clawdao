/**
 * onboarding/firstRunGate —— **「这是不是首启」的唯一判定点**（v1.0.33 fix-29）。
 *
 * ## 为什么要有这个模块
 *
 * 修复前，`App.tsx` 里那段首启判定长这样：
 *
 * ```js
 * store.dispatch(fetchOrganizations()).then(() => {
 *   const orgs = store.getState().org.organizations;
 *   if (orgs.length === 0 && savedOrgs.length > 0) { ...同步本地组织... }
 *   if (orgs.length === 0) { setShowOnboarding(true); }   // ← 「创建组织」向导
 * });
 * ```
 *
 * ⭐⭐⭐ 它把**两件完全不同的事**混成了一件事：
 *
 * 1. 「后端明确答复：这个库里没有组织」⇒ 确实该走首启向导；
 * 2. 「**后端没答复**（sidecar 还没起来 / 连接被拒 / 401）」⇒ `organizations` 同样是 `[]`
 *    —— 因为**只有 `fulfilled` 才会写数组**（`store/slices/org.slice.ts:205-212`）。
 *
 * 而 RTK 的 `dispatch(thunk())` 返回的是 thenable，**fulfilled 与 rejected 都会 resolve**
 * （`@reduxjs/toolkit` 的 `Object.assign(promise, {...})`；catch 分支 `return finalAction`）
 * ⇒ 那段 `.then()` **根本没有区分「没有」和「没问到」**。
 *
 * ## 真实故障（用户实测 2026-10-25）
 *
 * 重装后第一次启动 ⇒ 渲染层 mount 时 sidecar 还没 bind（Rust 在后台线程 spawn，
 * 窗口不等它 —— `apps/desktop/src-tauri/src/lib.rs:553`）
 * ⇒ `org_list`（走 gateway HTTP）ECONNREFUSED ⇒ rejected ⇒ `organizations = []`
 * ⇒ **弹「创建组织」向导** ⇒ 用户以为数据丢了。
 * 关掉重开就好 ⇒ 因为第二次 sidecar 已经在了。
 *
 * ⇒ **失败 ≠ 空**。本模块把这条判据固化成代码，而不是靠调用方自觉。
 *
 * ## 判定顺序（**顺序本身也是契约**）
 *
 * 1. `waitForService()` —— 有界等待本地服务就绪。
 *    ⚠️ 它**抛错也必须继续往下走**（服务可能刚好起来了，只是状态查询失败）。
 * 2. `fetchOrgs()` —— **抛错 ⇒ `unavailable`**（⭐ 核心：拉不到 ≠ 没有组织）。
 * 3. 后端有组织 ⇒ `ready`（source = `backend`）。
 * 4. 后端空 + 本地有组织 ⇒ `ready`（source = `local`）—— 本地有就别让人重建。
 * 5. 后端空 + 本地也没有 ⇒ `onboarding`（**真·首启**）。
 *
 * ## 为什么做成「纯函数 + 依赖注入」
 *
 * `App.tsx` 有几百个依赖（Tauri / Redux / 各种 slice）⇒ 直接测它只能写
 * 「读源码做断言」那种静态守卫（弱、且容易和实现漂移）。
 * ⇒ 判定本身抽成纯函数 ⇒ 守卫可以**行为级**地钉住语义
 * （「后端不可达 ⇒ 绝不弹向导」这种断言，静态 grep 是钉不住的）。
 */

/** 组织（结构化子集 —— 只取判定与恢复需要的字段）。 */
export interface FirstRunOrg {
  id: string;
  name: string;
  description?: string;
  logoUrl?: string;
}

/** 判定结果。 */
export type FirstRunDecision =
  /** 有组织 ⇒ 进主界面（`source` 说明组织是从哪来的）。 */
  | { kind: 'ready'; orgs: FirstRunOrg[]; source: 'backend' | 'local' }
  /** ⭐ 真·首启：后端**明确**答复没有组织 ⇒ 弹首启向导。 */
  | { kind: 'onboarding' }
  /**
   * ⭐ 后端**没答复**（sidecar 没起来 / 连接被拒 / 401 / 超时）。
   * ⇒ **绝不弹向导**（那会让用户以为数据丢了，甚至重建组织）⇒ 交给调用方
   *   处理。
   *
   * ⭐ v1.0.33 / fix-33：调用方**不再**显示「服务未就绪」错误页 ——
   *   它在**启动闸门**（`onboarding/serviceGate.ts`）上重试：
   *   服务没起来就继续在欢迎加载页上等（用户实测：启动弹一整页红色报错，
   *   体验像应用坏了）。本判定只负责**如实报出「读不到」**。
   */
  | { kind: 'unavailable'; error: string };

/** 判定所需的依赖（全部由调用方注入 ⇒ 可单测、可换实现）。 */
export interface FirstRunProbeDeps {
  /**
   * 有界等待本地服务就绪。
   *
   * - resolve `true` ⇒ 已就绪；
   * - resolve `false` / **reject** ⇒ 没就绪 —— 但**仍然要往下试一次** `fetchOrgs`。
   */
  waitForService: () => Promise<boolean>;
  /**
   * 拉后端组织列表。
   *
   * ⭐ **reject ⇒ `unavailable`**（不是「没有组织」）。
   */
  fetchOrgs: () => Promise<FirstRunOrg[]>;
  /** 本地兜底组织（localStorage）—— 后端没数据时的恢复来源。 */
  localOrgs: () => FirstRunOrg[];
  /** 错误文案（默认：把异常转成一行人话）。 */
  describeError?: (err: unknown) => string;
}

/** 默认错误文案：把异常压成一行人能看懂的话。 */
export function defaultDescribeError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err.trim();
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/**
 * ⭐ 首启判定。
 *
 * @returns 见 {@link FirstRunDecision}。
 */
export async function probeFirstRun(deps: FirstRunProbeDeps): Promise<FirstRunDecision> {
  const describe = deps.describeError ?? defaultDescribeError;

  // ── 1. 先等本地服务就绪 ────────────────────────────────────────────
  // ⚠️ 这里**不因为失败而提前返回**：状态查询失败 ≠ 服务没起来
  //    （而且服务可能刚好在这一毫秒起来了）⇒ 失败也继续往下问一次。
  try {
    await deps.waitForService();
  } catch {
    // 忽略 —— 下面的 fetchOrgs 是真正的判据。
  }

  // ── 2. 问后端 ─────────────────────────────────────────────────────
  let backendOrgs: FirstRunOrg[];
  try {
    backendOrgs = await deps.fetchOrgs();
  } catch (err) {
    // ⭐⭐⭐ 核心：拉不到 ≠ 没有组织 ⇒ 绝不弹向导。
    return { kind: 'unavailable', error: describe(err) };
  }

  // ── 3. 后端有组织 ⇒ 进主界面 ─────────────────────────────────────
  if (backendOrgs.length > 0) {
    return { kind: 'ready', orgs: backendOrgs, source: 'backend' };
  }

  // ── 4. 后端空 + 本地有组织 ⇒ 恢复本地组织，不弹向导 ──────────────
  // ⭐ 这一条同时修掉了旧实现里的「快照」缺陷：旧代码同步完本地组织之后，
  //   仍然拿**同步前的快照**去判 `length === 0` ⇒ 向导照样弹。
  const localOrgs = deps.localOrgs();
  if (localOrgs.length > 0) {
    return { kind: 'ready', orgs: localOrgs, source: 'local' };
  }

  // ── 5. 真的什么都没有 ⇒ 首启向导 ────────────────────────────────
  return { kind: 'onboarding' };
}
