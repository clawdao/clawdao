/**
 * 「dev / prod 端口分离」守卫（2026-10-23）。
 *
 * ── 这条契约在守什么 ────────────────────────────────────────────────────
 *
 * 用户实测：本机装着**生产版**在跑（sidecar 监听 5291），然后在同一个仓库里
 * `yarn dev:desktop` ⇒ **生产版被杀了**。
 *
 * 根因不是「归属判定写错了」，而是 **dev 与 prod 共用同一个端口**：
 * 两侧都指向 `manifest.ports.default` ⇒ dev 启动时走
 * 「端口被占 ⇒ 清掉占用者」⇒ 而生产实例的 sidecar 也是「ClawDao 自家进程」
 * ⇒ 归属判定**放行** ⇒ **被杀**。
 *
 * ⇒ 根治办法只有一个：**端口分离**（生产 5291 / 开发 5292）。
 *
 * ── 为什么需要这条守卫 ──────────────────────────────────────────────────
 *
 * 端口号在仓库里有**三份载体**（三种语言各读各的）：
 *
 * | 载体 | 谁读它 |
 * |---|---|
 * | `packages/clawdao/manifest.json` 的 `ports` 块 | Rust（运行时解析）、vite.config（代理目标） |
 * | `packages/clawdao/src/shared/gateway-ports.ts` | 前端 / sidecar / CLI |
 * | `apps/desktop/src-tauri/src/gateway_port.rs` | Rust（构建期默认值） |
 *
 * 三份载体**必须逐字一致** —— 任何一处漂移都会让某个形态连到错误的端口
 * （症状是「dev 前端打不开」「CLI 说端口不对」这类极难查的问题）。
 * ⇒ 这条守卫把三处**钉在一起**，任何一处改了而另外两处没改 ⇒ CI 变红。
 *
 * ── 判据清单 ────────────────────────────────────────────────────────────
 *
 *   G1 manifest：`ports.default` = 5291（**冻结**，已发布产物指着它）、
 *      `ports.dev` = 5292、两者**不同**。
 *   G2 TS 常量模块 === manifest。
 *   G3 Rust 常量 === manifest。
 *   G4 前端 / sidecar / CLI 的**代码**里不再出现裸的 `5291`
 *      （只有常量模块里允许 —— 端口只允许有一个「裸数字」的出处）。
 *   G5 vite 代理目标来自 manifest（不是写死的端口）。
 *   G6 Tauri ACL 同时放行**两个** origin（dev / prod 都要能拿到原生能力）。
 *   G7 dev 的「停 gateway」脚本只杀**开发端口** ⇒ 不会误杀生产实例。
 *   G8 sidecar 的 CORS 白名单用**运行时**端口（dev 形态在 5292）。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/__tests__ → scripts → apps/desktop → apps → 仓库根
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

/** 生产端口（**冻结**：已发布的 .app / npm 包 / 安装器 / ACL / 文档都指着它）。 */
const FROZEN_PROD_PORT = 5291;

/** 开发端口（原 toolbox 的平台 dev 端口；toolbox 已删 ⇒ 空出来）。 */
const EXPECTED_DEV_PORT = 5292;

const MANIFEST_PATH = path.join(REPO_ROOT, 'packages', 'clawdao', 'manifest.json');
const TS_PORTS_PATH = path.join(
  REPO_ROOT, 'packages', 'clawdao', 'src', 'shared', 'gateway-ports.ts',
);
const RUST_PORTS_PATH = path.join(
  REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'gateway_port.rs',
);

/**
 * 剥掉 JS / TS / Rust 源码里的注释，**用等长空格替换** ⇒ 偏移与行号不变。
 *
 * 为什么要剥：这些文件的文档注释里**必然**提到 5291 / 5292
 * （解释「为什么是这两个数」）⇒ 不剥就会被自己的说明绊倒 ⇒ 假红。
 * 剥完仍命中 ⇒ 那是代码里真的还写着那个数字 ⇒ 真红。
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += '  ';
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 读文件（不存在就直接炸 —— 守卫不能「文件没了就当通过」）。 */
function read(relPath) {
  const abs = path.join(REPO_ROOT, relPath);
  assert.ok(fs.existsSync(abs), `守卫要求文件存在：${relPath}`);
  return fs.readFileSync(abs, 'utf-8');
}

/** 从 TS 源码里抠出 `export const <NAME> = <数字>;`。 */
function tsConst(src, name) {
  const m = new RegExp(`export\\s+const\\s+${name}\\s*=\\s*(\\d+)\\s*;`).exec(src);
  assert.ok(m, `TS 常量模块里找不到 ${name}`);
  return Number(m[1]);
}

/**
 * ⭐ 按**契约**定位 sidecar 的 gateway 命令实现模块（而不是写死文件名）。
 *
 * ── 为什么不能写死路径 ────────────────────────────────────────────────
 *   fix-21（v1.0.33）把 `commands/pi-gateway.ts` 改名成 `commands/gateway.ts`，
 *   而本守卫的文件清单里还写着旧名 ⇒ 守卫直接炸在
 *   「守卫要求文件存在：packages/clawdao/src/server/commands/pi-gateway.ts」
 *   ⇒ **代码改名 ⇒ 守卫红**，而代码本身完全没问题。
 *   这就是 plan 076 §3.6.32 记的同款教训：**守卫要依赖「契约」，
 *   不是依赖「实现位置」** —— 位置会随重构搬家，契约不会。
 *
 * ── 契约是什么 ────────────────────────────────────────────────────────
 *   「sidecar 的命令注册表里，`gateway_start` 这条命令由哪个模块提供」。
 *   解析路径：HANDLERS 里 `gateway_start: <ns>.<fn>`
 *              → 找 `import * as <ns> from './<mod>'`
 *              → 模块 = `commands/<mod>.ts`。
 *   改名时这两处会**一起变** ⇒ 守卫自动跟上，不需要人记得改清单。
 *
 * ── 解析不出来怎么办 ───────────────────────────────────────────────────
 *   **抛错**，不返回 null、不跳过该项。
 *   否则守卫会在一个空串上「碰巧通过」= 假绿（plan 076 §3.6.32 的教训）。
 */
function resolveSidecarGatewayCommandModule() {
  const registryRel = 'packages/clawdao/src/server/commands/registry.ts';
  const src = read(registryRel);

  const handler = src.match(/gateway_start:\s*(\w+)\.(\w+)/);
  assert.ok(
    handler,
    `注册表里找不到 gateway_start 的登记（${registryRel}）—— 契约变了，守卫要跟着更新判据`,
  );
  const ns = handler[1];

  const imp = src.match(new RegExp(`import\\s+\\*\\s+as\\s+${ns}\\s+from\\s+'\\./([^']+)'`));
  assert.ok(imp, `注册表里找不到 namespace import「${ns}」（${registryRel}）`);
  const mod = imp[1].replace(/\.ts$/, '');
  return `packages/clawdao/src/server/commands/${mod}.ts`;
}

/** 从 Rust 源码里抠出 `pub const <NAME>: u16 = <数字>;`。 */
function rustConst(src, name) {
  const m = new RegExp(`pub\\s+const\\s+${name}\\s*:\\s*u16\\s*=\\s*(\\d+)\\s*;`).exec(src);
  assert.ok(m, `Rust 常量里找不到 ${name}`);
  return Number(m[1]);
}

describe('dev / prod 端口分离', () => {
  const manifest = JSON.parse(read('packages/clawdao/manifest.json'));

  it('G1 manifest：生产端口冻结为 5291，开发端口是 5292，两者不同', () => {
    assert.equal(
      manifest.ports.default,
      FROZEN_PROD_PORT,
      'manifest.ports.default 变了 —— 已发布的 .app / npm 包 / 安装器 / ACL 都指着它',
    );
    assert.equal(
      manifest.ports.dev,
      EXPECTED_DEV_PORT,
      'manifest.ports.dev 必须与 TS / Rust 常量一致',
    );
    assert.notEqual(
      manifest.ports.dev,
      manifest.ports.default,
      'dev 与 prod 端口相同 ⇒ dev 启动会再次杀掉生产实例',
    );
  });

  it('G2 TS 常量模块 === manifest', () => {
    const src = read('packages/clawdao/src/shared/gateway-ports.ts');
    assert.equal(tsConst(src, 'PROD_GATEWAY_PORT'), manifest.ports.default);
    assert.equal(tsConst(src, 'DEV_GATEWAY_PORT'), manifest.ports.dev);
  });

  it('G3 Rust 常量 === manifest', () => {
    const src = read('apps/desktop/src-tauri/src/gateway_port.rs');
    assert.equal(rustConst(src, 'PROD_GATEWAY_PORT'), manifest.ports.default);
    assert.equal(rustConst(src, 'DEV_GATEWAY_PORT'), manifest.ports.dev);
  });

  it('G4 前端 / sidecar / CLI 的代码里不再出现裸的 5291', () => {
    // ⭐ 端口只允许有**一个**「裸数字」的出处：常量模块。
    const files = [
      'packages/web/src/services/http/gatewayBase.ts',
      'packages/web/src/services/http/gatewayService.ts',
      'packages/web/vite.config.ts',
      'packages/clawdao/src/server/gateway-net.ts',
      'packages/clawdao/src/server/gateway-endpoint.ts',
      'packages/clawdao/src/server/launcher.ts',
      // ⭐ 按契约解析（见 resolveSidecarGatewayCommandModule 的注释）：
      //   写死文件名 ⇒ 一次改名就红，而代码没问题。
      resolveSidecarGatewayCommandModule(),
      'packages/clawdao/src/cli/http.ts',
      'packages/clawdao/src/cli/commands/gateway.ts',
      'packages/clawdao/src/cli/commands/doctor.ts',
      'packages/clawdao/src/cli/commands/misc.ts',
    ];
    for (const rel of files) {
      const code = stripComments(read(rel));
      assert.ok(
        !code.includes(String(FROZEN_PROD_PORT)),
        `${rel} 的代码里写着裸的 ${FROZEN_PROD_PORT} ⇒ 端口会漂移（应从常量/manifest 来）`,
      );
    }
  });

  it('G5 vite 代理目标来自 manifest，不是写死的端口', () => {
    const code = stripComments(read('packages/web/vite.config.ts'));
    assert.ok(
      code.includes('manifest.ports.dev'),
      'vite.config.ts 必须在 dev 形态用 manifest 的 ports.dev',
    );
    assert.ok(
      code.includes('manifest.ports.default'),
      'vite.config.ts 必须在生产形态用 manifest 的 ports.default',
    );
    assert.ok(
      /target:\s*`http:\/\/127\.0\.0\.1:\$\{[^}]+\}`/.test(code),
      'vite 代理目标必须用变量拼（写死端口 ⇒ dev 前端会打生产实例）',
    );
  });

  it('G6 Tauri ACL 同时放行 dev / prod 两个 origin', () => {
    const caps = JSON.parse(read('apps/desktop/src-tauri/capabilities/default.json'));
    const urls = caps.remote?.urls ?? [];
    for (const port of [FROZEN_PROD_PORT, EXPECTED_DEV_PORT]) {
      for (const host of ['127.0.0.1', 'localhost']) {
        const url = `http://${host}:${port}`;
        assert.ok(
          urls.includes(url),
          `capabilities/default.json 的 remote.urls 少了 ${url} ⇒ 该 origin 上的原生能力会被 ACL 拒掉`,
        );
      }
    }
  });

  it('G7 dev 的「停 gateway」脚本只打开发端口', async () => {
    const code = stripComments(read('packages/web/scripts/stop-gateway.mjs'));
    assert.ok(
      !code.includes(String(FROZEN_PROD_PORT)),
      'dev 的 stop 脚本里写着生产端口 ⇒ 会误杀正在跑的生产实例',
    );

    // ⭐ 不只查字符串，**真的把它解析一遍** —— 路径写错 / manifest 挪了位置
    //   时，那个脚本会「安静地打错端口」（甚至打死生产实例）。
    const mod = await import(
      pathToFileURL(path.join(REPO_ROOT, 'packages/web/scripts/stop-gateway.mjs')).href
    );
    assert.equal(
      mod.devGatewayPort(),
      manifest.ports.dev,
      'dev stop 脚本解析出来的端口必须等于 manifest 的 ports.dev',
    );
    assert.notEqual(
      mod.devGatewayPort(),
      manifest.ports.default,
      'dev stop 脚本打到了生产端口 ⇒ 会误杀生产实例',
    );
  });

  it('G8 sidecar 的 CORS 白名单用运行时端口', () => {
    const code = stripComments(read('packages/clawdao/src/server/launcher.ts'));
    assert.ok(
      code.includes('http://127.0.0.1:${PORT}'),
      'CORS 白名单必须含运行时 PORT（dev 形态在 5292，写死就会把自己的请求拦掉）',
    );
  });

  it('G9 .env 模板里给出了两个端口变量（用户可改的入口）', () => {
    for (const rel of ['.env.example', '.env.production']) {
      const text = read(rel);
      for (const name of [
        'CLAWDAO_GATEWAY_PORT',
        'CLAWDAO_GATEWAY_PROD_PORT',
        'CLAWDAO_GATEWAY_DEV_PORT',
      ]) {
        assert.ok(
          text.includes(name),
          `${rel} 里没有 ${name} ⇒ 用户不知道可以在 .env 里改端口`,
        );
      }
    }
  });

  it('G10 三个环境变量名在 Rust / TS / vite 三处一致', () => {
    const rust = read('apps/desktop/src-tauri/src/gateway_port.rs');
    const ts = read('packages/clawdao/src/shared/gateway-ports.ts');
    const vite = read('packages/web/vite.config.ts');
    for (const name of [
      'CLAWDAO_GATEWAY_PORT',
      'CLAWDAO_GATEWAY_PROD_PORT',
      'CLAWDAO_GATEWAY_DEV_PORT',
    ]) {
      assert.ok(rust.includes(name), `Rust 侧缺少 ${name}`);
      assert.ok(ts.includes(name), `TS 侧缺少 ${name}`);
      assert.ok(vite.includes(name), `vite 侧缺少 ${name}`);
    }
  });

  it('G11 vite 用 loadEnv 读 .env（与 Rust 侧同一套文件集合与优先级）', () => {
    const code = stripComments(read('packages/web/vite.config.ts'));
    assert.ok(
      /loadEnv\(\s*mode\s*,/.test(code),
      'vite 必须用 loadEnv 读 .env —— 手写解析会与 Rust 侧的文件集合/优先级漂移',
    );
    assert.ok(
      code.includes('__CLAWDAO_GATEWAY_PORT__'),
      'vite 必须把算出来的端口注入给前端（否则前端首次请求会打错端口）',
    );
  });

  it('G12 Vite dev 端口在所有引用处一致（6001）', () => {
    // ⭐ Vite dev 端口（前端 dev server）在**六处**重复 ⇒ 改一处漏一处
    //   就会让「dev server 起在 A、tauri 等 B、kill 脚本清 C」这种三头不对绪。
    // ⇒ 逐处抽出来，**必须全部相等**。
    const sources = {
      'packages/web/vite.config.ts': /port:\s*(\d+),\s*\n\s*strictPort/,
      'apps/desktop/src-tauri/tauri.conf.json':
        /"devUrl":\s*"http:\/\/127\.0\.0\.1:(\d+)"/,
      'apps/desktop/scripts/dev-server.mjs': /const PORT = (\d+);/,
      // ⚠️ 这两个脚本的端口声明**允许两种写法**（`const PORT = 6001;` 与
      //   `const PORT = Number.parseInt(process.argv[2] ?? '', 10) || 6001;`
      //   —— 后者是为了让守卫能拿临时端口真跑一遍）。
      //   ⇒ 判据抓「**值**」而不是「源码形状」⇒ 写法变了不会假红。
      'packages/web/scripts/kill-port.mjs': /const PORT =[^;]*?(\d{4})\s*;/,
      'packages/web/scripts/kill-port-and-dev.mjs': /const PORT =[^;]*?(\d{4})\s*;/,
      'packages/web/playwright.config.ts': /baseURL:\s*'http:\/\/localhost:(\d+)'/,
    };
    const found = new Map();
    for (const [rel, re] of Object.entries(sources)) {
      const m = re.exec(read(rel));
      assert.ok(m, `${rel} 里没找到 dev 端口（判据失效了？）`);
      found.set(rel, Number(m[1]));
    }
    const values = new Set(found.values());
    assert.equal(
      values.size,
      1,
      `Vite dev 端口在各处分叉了：${[...found]
        .map(([f, v]) => `${f}=${v}`)
        .join(' / ')}`,
    );
    assert.equal([...values][0], 6001, 'Vite dev 端口应为 6001');
  });

  it('G13 sidecar 的 CORS 白名单放行 Vite dev 端口', async () => {
    // ⭐⭐ 2026-11-13 重写 —— 原判据**过时**且与另一条守卫**直接矛盾**：
    //   旧判据 = 「launcher.ts 里必须出现字面量 'http://127.0.0.1:6001'」。
    //   但 2026-11-05 起，「哪些 origin 算自己人」的名单已搬到
    //   `packages/clawdao/src/server/trusted-origins.ts`（`VITE_DEV_ORIGINS`
    //   用模板串 `${DEV_FRONTEND_PORT}` 拼）⇒ launcher.ts 里**本就不该**有
    //   那个字面量 ⇒ 旧判据恒红。
    //   而 `packages/clawdao/src/server/__tests__/trusted-origins.test.ts`
    //   的 G3 恰恰断言 launcher.ts **不含**该字面量（名单只留一份）
    //   ⇒ 两条守卫**互相打架**（一条要求有、一条要求没有）。
    //
    // ⇒ 现在改成**行为级**判据：直接问「名单里到底放不放行那两个 origin」，
    //   不依赖名单写在哪个文件、也不依赖字面量写法 ⇒ 不会因搬家/重构假红。
    //   （Node ≥ 22.18 默认开启类型剥离 ⇒ .ts 可直接 import。）
    const mod = await import(
      pathToFileURL(
        path.join(
          REPO_ROOT,
          'packages',
          'clawdao',
          'src',
          'server',
          'trusted-origins.ts',
        ),
      ).href
    );
    const allowed = mod.buildAllowedOrigins(EXPECTED_DEV_PORT);
    for (const origin of [
      'http://127.0.0.1:6001',
      'http://localhost:6001',
    ]) {
      assert.ok(
        allowed.has(origin),
        `CORS 白名单必须放行 Vite dev 端口的 origin ${origin}（dev 前端在 6001 上）`,
      );
    }
  });

  it('G13b CORS 白名单不在 launcher.ts 里另抄一份（名单只有一份）', () => {
    // 与 `trusted-origins.test.ts` 的 G3 同一不变量：
    // 名单只能住在 trusted-origins.ts ⇒ launcher.ts 只调 buildAllowedOrigins(PORT)。
    const code = stripComments(read('packages/clawdao/src/server/launcher.ts'));
    assert.ok(
      code.includes('buildAllowedOrigins(PORT)'),
      'launcher.ts 必须用 buildAllowedOrigins(PORT) 拿白名单',
    );
    for (const literal of ["'http://127.0.0.1:6001'", '"http://127.0.0.1:6001"']) {
      assert.ok(
        !code.includes(literal),
        `launcher.ts 里不该再出现 ${literal} —— 名单只有一份（在 trusted-origins.ts）`,
      );
    }
  });

  // ⭐⭐ 这条判据是**跨平台**的（2026-10-24 从 POSIX-only 改成两平台都跑）：
  //   旧写法用 `lsof -ti` 查占端口的进程、用 `ps -p` 查进程是否活着 ——
  //   这两个工具在 Windows 上**不存在** ⇒ 用例在 Windows 上恒红 ⇒ 只能 skip。
  //   ⇒ 现在改用**平台无关**的手段：
  //     · 端口有没有被占 ⇒ **试着连一下**（connect 成功 = 有人在听）
  //     · 进程还活着吗 ⇒ `process.kill(pid, 0)`（Windows / POSIX 都支持）
  //   ⇒ Windows 上这条判据**真的在跑**（它正是这次修的那个洞的验收）。
  it('G14 dev 的清场脚本只杀自家 vite，不杀别人的进程', async () => {
    // ⭐⭐ 这是**行为级**判据（不是查字符串）：真起两个进程占端口，
    //   一个命令行里带 'vite'、一个不带 ⇒ 跑清场脚本 ⇒
    //   前者必须被杀（清掉自己的旧 dev 会话），后者必须**活着**。
    //
    //   为什么要这条：端口 6001 落在 X11 的历史段（6000-6063）⇒
    //   **XQuartz 的 display :1 就有正当理由占 6001** ⇒ 原来的
    //   「杀端口上的任何进程」会把**用户的 X11 服务杀掉**
    //   ⇒ 正是本轮要根治的「dev 杀别人」换个形态冒出来。
    //
    //   ⭐ 2026-10-24 之前这条判据在 Windows 上是 skip 的 ⇒ **Windows 的
    //   「无条件杀」分支一直没人发现**（CI 是 Linux）。现在两平台都跑。
    const PORT = 46099;
    const script = path.join(REPO_ROOT, 'packages/web/scripts/kill-port.mjs');
    /** 本用例起过的子进程（无论成败都要清掉 ⇒ 否则父进程退不出）。 */
    const spawned = [];

    /** 起一个占端口的子进程（`marker` 决定它的命令行里有没有 'vite'）。 */
    const spawnHolder = (marker) => {
      const code =
        `require('net').createServer().listen(${PORT}, '127.0.0.1');` +
        `setInterval(() => {}, 1000); // ${marker}`;
      const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
      // ⭐ unref：子进程不该拖住父进程的 event loop（否则用例失败时会挂住整个套件）。
      child.unref();
      spawned.push(child);
      return child;
    };
    /** 端口有没有被占？（**连得上** = 有人在听 ⇒ 两平台通用，不依赖 lsof/netstat。） */
    const isPortBusy = () =>
      new Promise((resolve) => {
        const socket = net.connect({ port: PORT, host: '127.0.0.1' });
        const done = (busy) => {
          socket.destroy();
          resolve(busy);
        };
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
        socket.setTimeout(1000, () => done(false));
      });
    /** 等端口真的被占住。 */
    const waitPortBusy = async () => {
      for (let i = 0; i < 50; i += 1) {
        if (await isPortBusy()) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    /** 进程还活着吗？（`process.kill(pid, 0)` 只探测不发信号 ⇒ Windows / POSIX 都行。） */
    const alive = (child) => {
      try {
        process.kill(child.pid, 0);
        return true;
      } catch (e) {
        // EPERM = 进程在但没权限 ⇒ 算活着；ESRCH = 没了
        return e.code === 'EPERM';
      }
    };

    try {
      // ① 别人的进程（命令行里没有 'vite'）⇒ 必须活下来
      const foreign = spawnHolder('some-other-service');
      assert.ok(await waitPortBusy(), '测试自身失败：端口没被占住');
      execFileSync(process.execPath, [script, String(PORT)], { stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(
        alive(foreign),
        '清场脚本把**别人的**进程杀了 ⇒ 端口选在 X11 历史段（6000-6063）时，' +
          'XQuartz 的 display :1 会被 dev 启动误杀 ⇒ 只能杀自家 vite',
      );
      foreign.kill('SIGKILL');

      // ② 自家的 vite（命令行里带 'vite'）⇒ 必须被杀（否则旧 dev 会话清不掉）
      const own = spawnHolder('vite');
      await waitPortBusy();
      execFileSync(process.execPath, [script, String(PORT)], { stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 500));
      assert.ok(
        !alive(own),
        '清场脚本没杀掉自己的旧 vite ⇒ 残留 dev 会话会让新 dev 起不来',
      );
      own.kill('SIGKILL');
    } finally {
      for (const c of spawned) {
        try {
          c.kill('SIGKILL');
        } catch {
          /* 已经退了 */
        }
      }
    }
  });

  it('G15 dev 的清场逻辑只有一份实现（三处调用方不许各写各的）', () => {
    // ⭐ 为什么要这条：2026-10-23「只杀自家 vite」只做在了 POSIX 分支上，
    //   Windows 分支还留在「无条件杀」；桌面端的 dev-server.mjs 虽然写了
    //   归属判断，却用 `tasklist`（只有映像名、**没有命令行**）⇒ 比对必然失败。
    //   ⇒ **三份拷贝各自漂移**。
    //   ⇒ 现在归属判断收敛到 `packages/web/scripts/lib/port-occupant.mjs`，
    //     这条守卫守住「不许再长出第二份」。
    const impl = 'packages/web/scripts/lib/port-occupant.mjs';
    assert.ok(fs.existsSync(path.join(REPO_ROOT, impl)), `缺少唯一实现 ${impl}`);

    const callers = [
      {
        file: 'packages/web/scripts/kill-port.mjs',
        import: /from '\.\/lib\/port-occupant\.mjs'/,
      },
      {
        file: 'packages/web/scripts/kill-port-and-dev.mjs',
        import: /from '\.\/lib\/port-occupant\.mjs'/,
      },
      {
        file: 'apps/desktop/scripts/dev-server.mjs',
        import: /from '\.\.\/\.\.\/\.\.\/packages\/web\/scripts\/lib\/port-occupant\.mjs'/,
      },
    ];
    for (const { file, import: re } of callers) {
      const code = read(file);
      assert.match(
        code,
        re,
        `${file} 没有 import 唯一实现 ${impl} ⇒ 清场逻辑又出现第二份拷贝`,
      );
      // ⭐ 也不许自己再实现一遍「杀进程」：那三个原始动作出现即分叉
      // ⚠ 断言前必须**剥掉注释** —— 这些词在解释性注释里出现是正常的
      //   （例如「Windows 上 child.kill() 发的是 taskkill」）
      //   ⇒ 只看**可执行部分**。
      const codeOnly = stripComments(code);
      for (const forbidden of ['taskkill', 'lsof -ti', 'tasklist']) {
        assert.ok(
          !codeOnly.includes(forbidden),
          `${file} 里出现了「${forbidden}」⇒ 又自己实现了一遍清场逻辑（应走 ${impl}）`,
        );
      }
    }
  });
});
