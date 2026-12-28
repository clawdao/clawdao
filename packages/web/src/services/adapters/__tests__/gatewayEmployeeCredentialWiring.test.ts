/**
 * plan 065 Δ282 —— 员工路的官方网关凭证：**每轮下发、只在内存、默认关**。
 *
 * ── 缺陷（先于守卫存在） ────────────────────────────────────────────────
 *   员工 session 那条路（`promptEmployee` → `resolvePinnedModel`）**一次都不取凭证**：
 *   聊天路有 `resolveChatCall()`，它每次调用都 `_modelRuntime.getAuth(provider)`
 *   （`pi-runtime.ts:2714`），员工路不调。
 *   ⇒ 员工在官方算力下要么 401，要么退回复用 `resolvePinnedModel` path 2
 *   现合成出来的模型（Δ281 已量到：目录里根本没有那个 provider）。
 *
 *   而令牌只有两个「看起来可行」的去处，两个都被否：
 *     · `ModelAuth.headers` 挂到 model 上 → 会被**写进 session JSONL**；
 *     · session 指纹 → 同理由。
 *   ⇒ 剩下唯一的位置是**内存**：SDK 的 `ModelRuntime.setRuntimeApiKey`
 *   （`RuntimeCredentials.overrides`，注释原话 "non-persistent runtime API keys"）。
 *
 * ── ⭐⭐ 本守卫最承重的一条：**必须是「每轮」** ──────────────────────────
 *   `_modelRuntime` 与员工 session 都是**长期缓存**，而令牌随登录变化。
 *   若改成「启动时读一次」或「从上一轮的 options 里带过来」，
 *   用户重新登录后员工会一直拿**旧令牌**发请求 ⇒ 401，
 *   表现为「员工突然不干活」而不是「请重新登录」。
 *   ⇒ 断点在渲染侧那个 `await resolveOfficialGatewayChatApiKey()`：
 *     它在**拼 promptBody 之前**，所以每轮都现取。
 *
 * ── 为什么这些是**静态**守卫 ────────────────────────────────────────────
 *   `promptEmployee` 依赖 MCP 桥 / SessionManager / 几十个子系统，
 *   本仓没有渲染整条员工链的脚手架（与 Δ166 `ModelTab`、Δ164 `App.tsx`
 *   同款理由）。这里能静态钉住的恰恰是**顺序**与**落点**，
 *   而那两件事一旦漂了，行为测试也很难给出「哪一步错了」的信息。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { listSourceFiles } from '../../../test-utils/sourceFiles';

// `__dirname` = apps/desktop/src/services/adapters/__tests__
//   ×3 → apps/desktop/src（渲染侧根）  ×4 → apps/desktop（再进 src-tauri）
const CLIENT = join(__dirname, '..', '..', '..');
const SIDECAR = join(__dirname, '..', '..', '..', '..', '..', 'clawdao', 'src', 'server');
// 「渲染侧 services 根」单独提出来：⑫ 要按它切出 `/llm/officialGateway.ts`
// 这种仓库相对路径去比对白名单，切错根目录会让白名单整体失配。
const CLIENT_SERVICES = join(CLIENT, 'services');

const ADAPTER = readFileSync(join(CLIENT, 'services', 'adapters', 'agent-server.ts'), 'utf8');
const ADAPTER_SRC = stripSourceComments(ADAPTER);
// v1.0.33 / fix-37 —— 「本轮生效的 pin」的推导模块（判据与网关令牌必须同源）。
const PIN_SRC = stripSourceComments(
  readFileSync(join(CLIENT, 'services', 'llm', 'modelPin.ts'), 'utf8'),
);
const RUNTIME_SRC = stripSourceComments(readFileSync(join(SIDECAR, 'pi-runtime.ts'), 'utf8'));
const CRED_SRC = stripSourceComments(readFileSync(join(SIDECAR, 'official-gateway-credential.ts'), 'utf8'));

/** 取 `promptEmployee` 函数体（数括号配平，不靠字符串 search —— Δ272 的教训）。 */
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  expect(start, `找不到 ${name} —— 本组守卫的前提不成立`).toBeGreaterThan(-1);
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`${name} 的括号没配平`);
}

/**
 * ⭐⭐⭐ v1.0.33 / fix-43 —— 取**真正建 session 的那个函数**的函数体。
 *
 * ## 为什么不能按名字找
 *
 * fix-43 把 `promptEmployee` 拆成了两层：
 *
 * ```
 * promptEmployee        ← 外壳（结算护栏：请求必须结算）
 *   └─ promptEmployeeInner  ← 真正干活的那个（取凭证 → 建 session → 跑回合）
 * ```
 *
 * ⇒ 按名字找 `promptEmployee` 会找到**外壳**（里面当然没有
 * `applyGatewayCredential`）⇒ 守卫**假红**。
 *
 * ## 那怎么找才稳
 *
 * ⭐ 按**内容**找：真正建 session 的函数必然**调用**
 * `await getOrCreateEmployeeSession(` ⇒ 回溯到它所属的函数声明 ⇒ 取函数体。
 * ⇒ 这样**函数改名也不破**（守卫守的是「取凭证在建 session 之前」这件事，
 * 不是某个函数名）。
 */
function functionBodyContaining(src: string, marker: string): string {
  const at = src.indexOf(marker);
  expect(at, `找不到 ${marker} —— 本组守卫的前提不成立`).toBeGreaterThan(-1);
  const fnStart = src.lastIndexOf('function ', at);
  expect(fnStart, `找不到包含 ${marker} 的函数声明`).toBeGreaterThan(-1);
  const open = src.indexOf('{', fnStart);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`包含 ${marker} 的函数括号没配平`);
}

/** 真正建 session 的那个函数体（= 员工路的实现体）。 */
function employeeTurnBody(): string {
  // ⭐ 标记必须是**调用点**（`await getOrCreateEmployeeSession(`）
  //   而不是函数名本身 —— 否则会命中它自己的**声明**
  //   ⇒ 取到「建 session 的那个函数」而不是「用它的那个函数」。
  return functionBodyContaining(RUNTIME_SRC, 'await getOrCreateEmployeeSession(');
}

describe('Δ282 前提自证：工具本身有效', () => {
  it('① 剥注释有效，且两个源文件都读得到', () => {
    const fixture = '// setRuntimeApiKey 出现在注释里\nconst x = 1;';
    expect(stripSourceComments(fixture).includes('setRuntimeApiKey')).toBe(false);
    expect(ADAPTER_SRC.length).toBeGreaterThan(1000);
    expect(RUNTIME_SRC.length).toBeGreaterThan(1000);
  });

  it('② 员工路的函数体抽得出来（后面所有顺序判据都建立在它上面）', () => {
    const body = employeeTurnBody();
    expect(body).toContain('applyGatewayCredential');
    expect(
      CRED_SRC.includes('setRuntimeApiKey'),
      'gateway-employee-credential 里没有 setRuntimeApiKey —— 机制换了吗？',
    ).toBe(true);
  });
});

describe('Δ282 员工路必须每轮取凭证', () => {
  it('③ promptEmployee 必须调 applyGatewayCredential', () => {
    expect(
      employeeTurnBody().includes('applyGatewayCredential('),
      'promptEmployee 没有下发凭证 ⇒ 员工路仍然一次都不取（401 / 退回复用合成模型）',
    ).toBe(true);
  });

  it('④ ⭐ 下发必须发生在建 session **之前**（首轮就要有凭证）', () => {
    const body = employeeTurnBody();
    const applyAt = body.indexOf('applyGatewayCredential(');
    const createAt = body.indexOf('getOrCreateEmployeeSession(');
    expect(applyAt, '没找到下发点').toBeGreaterThan(-1);
    expect(createAt, '没找到建 session 点').toBeGreaterThan(-1);
    expect(
      applyAt < createAt,
      `下发在第 ${applyAt} 字符、建 session 在第 ${createAt} 字符 —— `
      + 'session 首次创建时就会用 runtime 解析 auth，'
      + '放在之后 ⇒ **首轮**仍然没有凭证（表现为「第一次总失败，第二次才正常」）',
    ).toBe(true);
  });

  it('⑤ EmployeePromptRequest 必须声明 apiKey（请求契约的一部分）', () => {
    expect(
      /interface EmployeePromptRequest \{[\s\S]*?\bapiKey\?: string;/.test(RUNTIME_SRC),
      'EmployeePromptRequest 没有 apiKey 字段 ⇒ 渲染侧发过来的令牌无人接收',
    ).toBe(true);
  });
});

describe('Δ282 令牌只在内存；闸门 2026-10-11 起默认开（跟随请求）', () => {
  it('⑥ 侧车不得把令牌写进 auth.json', () => {
    // 真正的落盘点是 `writeAuthJson`。判据问「令牌有没有走到那个函数」，
    // 而不是「文件里有没有出现过 apiKey 字样」——后者会被注释与常量喂饱。
    expect(
      /writeAuthJson\([^)]*req\.apiKey/.test(RUNTIME_SRC),
      '令牌被写进了 auth.json ⇒ 出现第二份凭证保管方式（ADR-045）',
    ).toBe(false);
    expect(
      /sessionFingerprint\([^)]*apiKey/.test(RUNTIME_SRC),
      '令牌进了 session 指纹 ⇒ 会被写进 session JSONL（ADR-045 §2.1）',
    ).toBe(false);
  });

  it('⑦ ⭐ 闸门语义已翻转（2026-10-11）：默认开 + 请求级判据，env 只作紧急止血', () => {
    // 翻转前的默认关**挡住了产品功能**：用户在界面上打开开关、令牌也随请求下发了，
    // 却因为这个闸门到不了 runtime ⇒ `No API key found for ddn-official`
    // ＋一条误导性的 `/login` 指引。plan 065 把它写成验收前置，但它不是产品说明，
    // 也没有任何界面告诉用户 ⇒ 打包版用户永远开不了官方算力。
    //
    // 现在判据的第一顺位是**本轮请求的 provider**，env 退化为紧急止血。
    expect(
      /env\.CLAWDAO_GATEWAY_EMPLOYEE_CREDENTIAL/.test(CRED_SRC) ||
      /process\.env\[GATEWAY_EMPLOYEE_CREDENTIAL_ENV\]/.test(CRED_SRC),
      '闸门 env 的名字变了 —— 渲染侧/运维文档要跟着改，先确认是不是有意的',
    ).toBe(true);

    expect(
      /if \(raw === undefined\) return true;/.test(CRED_SRC),
      'env 不设时必须**默认开**（默认关 = 打包版用户永远开不了官方算力，见文件头论证）',
    ).toBe(true);

    expect(
      /providerId !== OFFICIAL_GATEWAY_PROVIDER_ID\) return 'skipped'/.test(CRED_SRC),
      '闸门必须先判**本轮 provider** —— 「用户开没开开关」只有这条事实知道',
    ).toBe(true);

    // 反向自证：必须真的存在「显式关闭」的取值，否则「紧急止血」是空话。
    // ⚠️ 判据钉**三个关闭取值**而不是某一句源码形状 ——
    //   实现写成 `return !(...)` 还是 `if(...) return false;` 是写法差异，
    //   钉写法会让一次纯重构变成假阳性（Δ190 同款教训）。
    const offValues = ['0', 'false', 'off'].filter((v) => CRED_SRC.includes(`'${v}'`));
    expect(
      { offValues },
      '没有显式关闭的取值 ⇒ env 变成装饰，出事时无法不改代码就止血',
    ).toEqual({ offValues: ['0', 'false', 'off'] });
  });

  it('⑦b ⭐ 调用点必须把 req.modelProvider 传下去（否则请求级判据恒为 skipped）', () => {
    // 这是本次修复的承重接线：闸门改成请求级之后，不传 providerId
    // 就等于「永远 skipped」——功能又变回静默失效，而且更难发现。
    expect(
      /applyGatewayCredential\([\s\S]{0,220}?req\.apiKey,[\s\S]{0,80}?req\.modelProvider,/.test(RUNTIME_SRC),
      'pi-runtime 调用 applyGatewayCredential 时没有传 req.modelProvider ⇒ 闸门恒 skipped',
    ).toBe(true);
  });

  it('⑧ 令牌为空时必须**清掉上一轮**的，而不是什么都不做', () => {
    // ⚠️ 判据问的是「**调用**」，不是「出现过这个名字」——
    //   `RuntimeCredentialSink` 接口里也声明了 `removeRuntimeApiKey`，
    //   首版写 `/removeRuntimeApiKey/` 于是**接口声明**把这条判据喂饱了：
    //   把真正的调用删掉，守卫照样全绿（变异 M3 实测）。
    //   ⇒ 必须带调用形状 `runtime.removeRuntimeApiKey(`。
    //   同族：Δ272「同名两个东西让 grep 给出假安全感」。
    const calls = (CRED_SRC.match(/runtime\.removeRuntimeApiKey\(/g) ?? []).length;
    const decls = (CRED_SRC.match(/removeRuntimeApiKey\(/g) ?? []).length;
    expect(
      decls,
      '连接口声明里都找不到 removeRuntimeApiKey —— 机制换了吗？先确认再改判据',
    ).toBeGreaterThan(0);
    expect(
      calls,
      `没有对 runtime.removeRuntimeApiKey( 的调用（声明 ${decls} 处、调用 ${calls} 处）`
      + '⇒ 空令牌时会静默沿用**上一轮的令牌**发请求，'
      + '401 表现为「员工突然不干活」而不是「请重新登录」',
    ).toBeGreaterThan(0);
  });
});

describe('Δ282 渲染侧：每轮现取，且只在网关时取', () => {
  it('⑨ ⭐ 取令牌必须在拼 promptBody **之前**（options 是上一轮构造的）', () => {
    const takeAt = ADAPTER_SRC.indexOf('resolveOfficialGatewayChatApiKey()');
    const bodyAt = ADAPTER_SRC.indexOf('const promptBody = JSON.stringify(');
    expect(takeAt, '渲染侧没有取令牌').toBeGreaterThan(-1);
    expect(bodyAt, '没找到 promptBody').toBeGreaterThan(-1);
    expect(
      takeAt < bodyAt,
      '取令牌在 promptBody 之后 ⇒ 发出去的是上一轮的值，「每轮重取」这个承重性质没了',
    ).toBe(true);
  });

  it('⑩ 只在 provider 是官方网关时取（其它 provider 的 key 在 auth.json）', () => {
    expect(
      /modelProvider === OFFICIAL_GATEWAY_PROVIDER_ID[\s\S]{0,200}resolveOfficialGatewayChatApiKey/.test(ADAPTER_SRC),
      '取令牌没有被 provider 判断包住 ⇒ 每次员工调用都去读一次 DDN 会话，'
      + '而且把「别人的 key 也走这条路」的语义留在了代码里',
    ).toBe(true);
  });

  it('⑩b ⭐ 判据必须用**本轮生效的 pin**（不能只看会话创建时捕获的那个）', () => {
    // v1.0.33 / fix-37 —— 派工路的模型是**按轮**下发的
    // （员工换了模型 / 老板换了模型 ⇒ sidecar 每轮 re-pin）。
    // ⇒ 「这一轮走不走网关」必须由**这一轮**的 pin 决定。
    //
    // 若仍拿会话创建时捕获的那个来判断 ⇒ 会出现
    // 「pin 指向网关、令牌却没带」⇒ 401，
    // 症状是「员工突然不干活」而不是「请重新登录」（最难查的一类）。
    //
    // 判据钉的是**同源**这件事（不钉具体写法）：
    //   ① 发给 sidecar 的 pin 与判网关用的 provider **必须是同一个标识符**；
    //   ② 那个标识符必须来自 `effectiveModelPin(...)`（本轮 ?? 会话级）。
    const cmp = /([A-Za-z_$][\w$]*)\s*===\s*OFFICIAL_GATEWAY_PROVIDER_ID/.exec(ADAPTER_SRC);
    expect(
      cmp,
      '没有拿 provider 与 OFFICIAL_GATEWAY_PROVIDER_ID 比较 ⇒ 取令牌没有被 provider 判断包住',
    ).toBeTruthy();
    const cmpVar = cmp![1];

    const bodyPin = /\.\.\.\(([A-Za-z_$][\w$]*)\s*&&\s*([A-Za-z_$][\w$]*)\s*\?/.exec(ADAPTER_SRC);
    expect(bodyPin, '没找到发给 sidecar 的 pin 展开').toBeTruthy();
    expect(
      bodyPin![1],
      `判网关用的 ${cmpVar} 与发给 sidecar 的 pin（${bodyPin![1]}）不是同一个 ⇒ `
      + 'pin 与令牌不同源（pin 指网关、令牌没带 ⇒ 401，表现为「员工突然不干活」）',
    ).toBe(cmpVar);

    expect(
      new RegExp(`const\\s*\\{[^}]*\\b${cmpVar}\\b[^}]*\\}\\s*=\\s*effectiveModelPin\\(`).test(ADAPTER_SRC),
      `比较用的 ${cmpVar} 不是 effectiveModelPin(...) 推导出来的 `
      + '⇒ 判据仍按会话创建时的模型走（换模型后不同源）',
    ).toBe(true);

    // 「本轮 ?? 会话级」这个语义本体在 modelPin.ts（另有行为级守卫）。
    expect(
      /modelProvider:\s*turn\?\.modelProvider\s*\?\?\s*session\.modelProvider/.test(PIN_SRC),
      'effectiveModelPin 不是「本轮 ?? 会话级」⇒ 本轮的 pin 不会生效',
    ).toBe(true);
  });

  it('⑪ ⭐ 跨仓 provider id 必须一致（sidecar 与渲染侧各写一份，靠这条比对）', () => {
    const sidecarIds = (CRED_SRC.match(/OFFICIAL_GATEWAY_PROVIDER_ID = '([^']+)'/) ?? [])[1];
    const clientIds = (stripSourceComments(
      readFileSync(join(CLIENT, 'services', 'llm', 'officialGateway.ts'), 'utf8'),
    ).match(/OFFICIAL_GATEWAY_PROVIDER_ID = '([^']+)'/) ?? [])[1];
    expect(sidecarIds, 'sidecar 侧没解析出 provider id').toBeTruthy();
    expect(
      sidecarIds,
      `两侧 id 不一致：sidecar '${sidecarIds}' vs 渲染侧 '${clientIds}' `
      + '⇒ 下发的令牌挂在一个没人用的 provider 上，症状是「凭证已下发但仍是 401」',
    ).toBe(clientIds);
  });
});

describe('Δ282 不得出现第二套令牌来源', () => {
  it('⑫ 全仓只有一处从 accountBridge 取会话令牌（渲染侧）', () => {
    // 找所有「读 token」的调用点：必须是 `resolveOfficialGatewayChatApiKey`
    // 或 `getDdnHubSessionToken`，且后者只允许出现在 gateway 服务层。
    const users = listSourceFiles(CLIENT_SERVICES)
      // 为什么换成 path.relative + split(sep)：Windows 上
      // f.replace(join(CLIENT,'services'), '') 得到的是反斜杠前缀
      // （'\llm\officialGateway.ts'），而下面 allowed 用的是 POSIX 字面量，
      // endsWith 恒不匹配 ⇒ 白名单形同虚设，任何文件读令牌都会被判成 offender。
      .map((f) => ({
        f: `/${relative(CLIENT_SERVICES, f).split(sep).join('/')}`,
        src: stripSourceComments(readFileSync(f, 'utf8')),
      }))
      .filter(({ src }) => /getDdnHubSessionToken|getSessionToken/.test(src));
    const allowed = ['/llm/officialGateway.ts', '/accountBridge.ts'];
    const offenders = users
      .map(({ f }) => f)
      .filter((f) => !allowed.some((a) => f.endsWith(a)));
    expect(
      offenders,
      `这些文件自己读会话令牌：${JSON.stringify(offenders)} —— `
      + '令牌只应有一处保管/读取方式（ADR-045），第二处必然与第一处漂',
    ).toEqual([]);
  });
});
