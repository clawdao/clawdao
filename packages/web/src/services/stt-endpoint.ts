/**
 * services/stt-endpoint.ts —— 「本地 STT 端点」解析的**唯一真相源**
 * （v1.0.34）。
 *
 * ── 为什么要有这个模块 ──────────────────────────────────────────────────────
 *
 * 修复前，「本地 FunASR 的 URL 从哪来」这件事在**三个地方各写了一份**：
 *   ① `stage/components/ceo-chat.tsx`（CEO 页）
 *   ② `components/SessionPanel/index.tsx`（员工会话页）
 *   ③ `hooks/useResolvedVoiceConfig.ts`（共享 hook，浮窗 + 语音会话共用）
 * 而**「选模型时往设置里写什么 URL」**这件事又另有**两份**：
 *   ④ `components/SettingsPanel/VoiceTab.tsx`（全局语音设置）
 *   ⑤ `stage/components/CharacterSettingsModal.tsx`（**员工级**语音覆盖）
 *
 * ⑤ 与 ④ 的规则**不一致**（同一件事，两个答案）：
 *   ④：`sttLocalUrl: entry.configJson ? undefined : (entry.localUrl || 'http://127.0.0.1:10095')`
 *   ⑤：`sttLocalUrl: entry.localUrl || 'http://127.0.0.1:10095'`
 * ⇒ 实测后果（2026-11-06）：CEO 的员工级覆盖里存着写死的
 *   `http://127.0.0.1:10095`，而**本机没有任何服务在监听 10095**
 *   （FunASR 包已被移走；18010/18020 是 MuseTalk / FeatherTalk，不是 ASR）。
 *
 * ⭐⭐ **更要命的是 ④ 那条规则本身是死路**：
 *   「config.json 型模型 ⇒ 不写死 URL ⇒ 运行时从**运行中的 aigc 实例**解析端口」
 *   —— 但 launcher 型模型（`easyServer.entry === 'launcher'`，FunASR / CosyVoice
 *   都是）的实例 **port 是 `null`**（端口由 launcher 自己定，sidecar 不知道）
 *   ⇒ **运行时拿不到端口** ⇒ 写死的 URL 被抹掉后**没有任何来源能补回来**。
 *
 * ⇒ 本模块把两件事**各收成一份**：
 *   - `sttLocalUrlForEntry(entry)` —— **写**规则（选模型时写什么）
 *   - `resolveSttLocalUrl(input)` —— **读**规则（运行时用哪个 URL）
 *
 * ── 写规则（launcher 型 vs 持久 HTTP 型）──────────────────────────────────
 *
 * | 模型形态 | 端口从哪来 | 写进设置的值 |
 * |---|---|---|
 * | launcher 型（`easyServer.entry === 'launcher'`） | launcher 自己定（FunASR 固定 10095） | **必须写死**（运行时无从解析） |
 * | 持久 HTTP 型（sidecar 分配端口） | 运行中的 aigc 实例的 `port` | **不写死**（运行时解析，避免过期） |
 */

/**
 * ⭐ v1.0.37 / plan 150 —— **写死端口已废除**。
 *
 * 旧规则（v1.0.34）对 launcher 型模型写死 `http://127.0.0.1:10095`，
 * 理由是「launcher 自己定端口，运行时无从解析」。
 * ⭐ 但那个前提**对 FunASR 不成立**：
 *   `ModelTab` 启动它时传的是普通 HTTP 服务
 *   （`entryArgs: ['funasr_http_bridge.py', '--port', '${PORT}']`）
 *   ⇒ **端口是 sidecar 分配的** ⇒ 运行时**有**来源能解析到。
 *
 * 现场（2026-11-25，用户图 1 + 图 3）：
 *   模型日志里服务明明跑在 `http://127.0.0.1:53387`，
 *   前端却去连写死的 `10095` ⇒ 必然报「本地语音识别服务未启动」。
 *
 * ⇒ 现在**永远不写死端口**：只写用户显式配了的 `entry.localUrl`，
 *   其余一律 `undefined` ⇒ 运行时从**活着的实例**解析（见 `resolveSttLocalUrl`）。
 */

/** 本地 STT 的默认端点（**历史遗留**：老版本写死的端口，现已不再作为写规则的产物）。 */
export const DEFAULT_LOCAL_STT_URL = 'http://127.0.0.1:10095';

/** 模型条目的最小形状（只要用得到的那几个字段）。 */
export interface SttModelEntryLike {
  id: string;
  name?: string;
  /** 用户/安装器写下的本地端点（历史上有过，现在基本没有）。 */
  localUrl?: string;
  /** 模型包在磁盘上的目录 ⇒ **桥接**到 aigc 包的关键。 */
  localPath?: string;
  configJson?: { easyServer?: { entry?: string } } | null;
}

/** aigc 模型包的最小形状。 */
export interface AigcPackageLike {
  id: string;
  path: string;
}

/** aigc 运行实例的最小形状。 */
export interface AigcInstanceLike {
  id: string;
  status: string;
  port?: number | null;
}

/**
 * 这个模型是不是 **launcher 型**（端口由 launcher 自己定，sidecar 拿不到）。
 *
 * ⭐ 判据与 `services/modelRunner.ts` 的 `runtimeMode` 判定**同源**
 * （`entry.configJson?.easyServer?.entry === 'launcher'`）。
 */
export function isLauncherModel(entry: SttModelEntryLike | null | undefined): boolean {
  return entry?.configJson?.easyServer?.entry === 'launcher';
}

/**
 * ⭐ **写规则**：选一个本地 STT 模型时，`sttLocalUrl` 该写什么。
 *
 * v1.0.37 / plan 150 —— **不再写死端口**：
 *   - 之前 launcher 型会写死 `entry.localUrl || DEFAULT_LOCAL_STT_URL`（10095），
 *     而那个端口**没人监听**（服务跑在 sidecar 现分配的端口上）；
 *   - 现在只写用户**显式**配了的 `entry.localUrl`，其余一律 `undefined`
 *     ⇒ 运行时从活着的实例解析（`resolveSttLocalUrl`）。
 */
export function sttLocalUrlForEntry(
  entry: SttModelEntryLike | null | undefined,
): string | undefined {
  if (!entry) return undefined;
  return entry.localUrl || undefined;
}

/** `resolveSttLocalUrl` 的入参。 */
export interface ResolveSttLocalUrlInput {
  /** 语音识别提供方（`funasr-local` 才需要本地端点）。 */
  provider?: string;
  /** 被选中的模型**条目** id（`state.model.entries` 的 id）。 */
  engineId?: string;
  /** 设置里显式写下的端点（员工级覆盖 / 全局设置）。 */
  explicitUrl?: string;
  /** 模型条目表（`state.model.entries`）。 */
  entries: SttModelEntryLike[];
  /** 运行中的 aigc 实例（`state.aigc.instances`）。 */
  instances: AigcInstanceLike[];
  /** aigc 模型包（`state.aigc.packages`）—— 用来把「条目」桥接到「实例」。 */
  packages?: AigcPackageLike[];
}

/**
 * 实例是不是「有端口可连」。
 *
 * ⭐ v1.0.37 / plan 150 —— 判据从「静态状态」改成「**有没有一个可连的端口**」。
 *
 * 旧判据（`status ∈ {running, ready, running-task}`）在端口修复**之前**是必要的
 * （那时端口恒为 `null`，只能靠状态区分）；但端口修好之后它反而**挡住**了正确路径：
 *   刚启动的实例状态是 `starting` / `activating`，而端口**已经是真端口**
 *   （sidecar 分配后注入进了启动参数）⇒ 旧判据会把它判成「不可用」
 *   ⇒ 前端退回去连写死的 10095 ⇒ 用户看到「服务未启动」。
 *
 * 「这个端口上到底有没有服务在听」属于**运行时**问题 ⇒ 由探活
 * （`services/stt.ts` 的 `pingLocalSTTService`）判定，并据此降级。
 */
function isUsableInstance(inst: AigcInstanceLike | undefined): inst is AigcInstanceLike & { port: number } {
  if (!inst) return false;
  if (inst.port === null || inst.port === undefined || !(inst.port > 0)) return false;
  if (inst.status === 'stopped' || inst.status === 'error' || inst.status === 'stopping') return false;
  return true;
}

/**
 * ⭐ **读规则**：运行时用哪个本地 STT 端点。
 *
 * 顺序（**一份实现**，三处调用点共用）：
 *   1. **运行中的实例端口**（优先）：
 *      a. 实例 id **直接等于** engineId（历史布局）；
 *      b. **桥接**：条目的 `localPath` ⇒ aigc 包的 `path` ⇒ 包的 id ⇒ 实例。
 *         ⭐ 这一步是必需的 —— 条目 id（`local-stt-funasr模型-<ts>`）与
 *         aigc 实例 id（**模型包目录名**）**不是同一套 id**，
 *         只按 engineId 找**永远找不到**。
 *   2. 设置里**显式写下的**端点（员工级覆盖 / 全局设置）。
 *   3. 模型条目自己的 `localUrl`。
 */
export function resolveSttLocalUrl(input: ResolveSttLocalUrlInput): string | undefined {
  const { provider, engineId, explicitUrl, entries, instances, packages } = input;

  if (provider === 'funasr-local' && engineId) {
    // ①a 实例 id 直接命中
    const direct = instances.find((i) => i.id === engineId);
    if (isUsableInstance(direct)) return `http://127.0.0.1:${direct.port}`;

    // ①b 桥接：条目 localPath ⇒ 包 ⇒ 实例
    const entry = entries.find((e) => e.id === engineId);
    const localPath = entry?.localPath;
    if (localPath && packages && packages.length > 0) {
      const pkg =
        packages.find((p) => p.path === localPath) ??
        packages.find((p) => localPath.endsWith(`/${p.id}`) || localPath === p.id);
      if (pkg) {
        const inst = instances.find((i) => i.id === pkg.id);
        if (isUsableInstance(inst)) return `http://127.0.0.1:${inst.port}`;
      }
    }
  }

  // ② 显式设置
  if (explicitUrl) return explicitUrl;

  // ③ 条目自带的 localUrl
  if (engineId) {
    const entry = entries.find((e) => e.id === engineId);
    if (entry?.localUrl) return entry.localUrl;
  }

  return undefined;
}
