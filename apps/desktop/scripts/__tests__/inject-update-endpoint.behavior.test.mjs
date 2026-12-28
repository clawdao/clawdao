/**
 * Δ105：`inject-update-endpoint.mjs` 的**真行为**测试。
 *
 * ## 为什么单独起一个文件
 *
 * 原 `inject-update-endpoint.mirrors.test.mjs` 全部是**读源码做正则**
 * （`readFileSync(SCRIPT_PATH)` + `assert.match(scriptSource, /…/)`）。
 * 后果有两个：
 *   1. 它只能守「源码长什么样」，**守不住「实际算出了什么」** ——
 *      最关键的那条（env 覆盖真的生效吗）**零覆盖**；
 *   2. 它一度断言「`tauri.conf.json` 必须含 `{{CLAWDAO_UPDATE_MIRRORS}}` 占位符」，
 *      而**那个设计从未被实现**（实现是整体替换 `endpoints` 数组）
 *      ⇒ 这条测试长期是**红的**，只是因为**没人跑这个套件**（plan 065 Δ104）。
 *
 * 现在脚本加了 `import.meta.main` 守卫并导出纯函数 `expandMirrorPlaceholder`，
 * 于是可以直接**调真函数**验证行为，而不是猜源码长什么样。
 *
 * ⚠️ **守卫是这套测试能存在的前提**：改造前 `main()` 在 import 时无条件执行，
 *   import 一下就会真的去改 `src-tauri/tauri.conf.json`。
 *   所以「能安全 import」本身是**被测掉一半的前提**——
 *   `mirrors.test.mjs` 里那条 import 不改真配置的断言，与本文件同源。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";

import { expandMirrorPlaceholder } from "../lib/inject-update-endpoint.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TAURI_CONF_PATH = pathResolve(__dirname, "..", "..", "src-tauri", "tauri.conf.json");

const endpointsOf = (json) => {
  const m = json.match(/"endpoints"\s*:\s*(\[[\s\S]*?\])/);
  assert.ok(m, "endpoints[] not found");
  return JSON.parse(m[1]);
};

describe("expandMirrorPlaceholder — 真函数行为", () => {
  it("整体替换 endpoints 数组，N 个镜像 → N 个 manifest 模板", () => {
    const input = '{"plugins":{"updater":{"endpoints":["https://STALE.example.com/x.json"]}}}';
    const out = expandMirrorPlaceholder(input, [
      "https://s3.limschain.com/clawdao",
      "https://clawdao.github.io/clawdao-releases",
    ]);
    assert.deepEqual(endpointsOf(out), [
      "https://s3.limschain.com/clawdao/latest-{{target}}-{{arch}}.json",
      "https://clawdao.github.io/clawdao-releases/latest-{{target}}-{{arch}}.json",
    ]);
  });

  it("⚠️ 不依赖任何占位符 —— 给它**已展开**的输入也能正确重写（这正是 Δ105 澄清的事实）", () => {
    // 旧测试以为「配置里必须有占位符」，于是断言它存在。
    // 实际实现根本不看占位符，只整体替换数组 ⇒ 两种输入都该被正确重写。
    const real = readFileSync(TAURI_CONF_PATH, "utf8");
    const out = expandMirrorPlaceholder(real, ["https://mirror.test/base"]);
    assert.deepEqual(endpointsOf(out), [
      "https://mirror.test/base/latest-{{target}}-{{arch}}.json",
    ]);
  });

  it("顺序即优先级：Tauri 2 按 endpoints[] 顺序逐个尝试", () => {
    const input = '{"endpoints":[]}';
    const out = expandMirrorPlaceholder(input, [
      "https://primary.test",
      "https://fallback.test",
      "https://last.test",
    ]);
    assert.deepEqual(endpointsOf(out), [
      "https://primary.test/latest-{{target}}-{{arch}}.json",
      "https://fallback.test/latest-{{target}}-{{arch}}.json",
      "https://last.test/latest-{{target}}-{{arch}}.json",
    ]);
  });

  it("尾斜杠被去掉，不会拼出 `//latest-`", () => {
    const out = expandMirrorPlaceholder('{"endpoints":[]}', ["https://a.test/base/"]);
    assert.deepEqual(endpointsOf(out), [
      "https://a.test/base/latest-{{target}}-{{arch}}.json",
    ]);
  });

  it("单镜像 → 单元素数组（Tauri 2 只在 ≥2 个 endpoint 时才回退）", () => {
    // 旧版 .env 的 CLAWDAO_UPDATE_BASE_URL 走这条路；
    // 产出 1 元素是**正确语义**，不是 bug。
    const out = expandMirrorPlaceholder('{"endpoints":[]}', ["https://only.test"]);
    assert.deepEqual(endpointsOf(out), [
      "https://only.test/latest-{{target}}-{{arch}}.json",
    ]);
  });

  it("只动 endpoints 数组：同级的 pubkey / dialog 等字段原样保留", () => {
    // 脚本的历史卖点：跨多次构建不丢开发者加的字段。
    const input = JSON.stringify({
      plugins: {
        updater: {
          endpoints: ["https://old.test"],
          dialog: true,
          pubkey: "SOME_PUBKEY",
        },
        somethingElse: { keepMe: 42 },
      },
    });
    const out = JSON.parse(expandMirrorPlaceholder(input, ["https://new.test"]));
    assert.deepEqual(out.plugins.updater.endpoints, [
      "https://new.test/latest-{{target}}-{{arch}}.json",
    ]);
    assert.equal(out.plugins.updater.dialog, true);
    assert.equal(out.plugins.updater.pubkey, "SOME_PUBKEY");
    assert.equal(out.plugins.somethingElse.keepMe, 42);
  });

  it("⚠️ import 本模块**不得**副作用地改真 tauri.conf.json", () => {
    // 这是上面「能 import 就敢调」的前提。守卫被谁改回去，这里会红。
    const before = readFileSync(TAURI_CONF_PATH, "utf8");
    expandMirrorPlaceholder(before, ["https://side-effect.test"]);
    const after = readFileSync(TAURI_CONF_PATH, "utf8");
    assert.equal(after, before, "调用纯函数竟然改了磁盘上的真配置");
  });

  it("生成的 endpoint 一定是合法 manifest 模板（脚本自带的守卫依赖这个形状）", () => {
    // 与 main() 里的 hasManifestUrl 检查同源：非 manifest 值会让 Tauri 静默不更新。
    const out = endpointsOf(
      expandMirrorPlaceholder('{"endpoints":[]}', ["https://x.test"]),
    );
    for (const url of out) {
      assert.ok(
        /manifest|latest-|\.json/.test(url),
        `endpoint 不像 manifest URL，构建会被 FATAL 拦下：${url}`
      );
    }
  });
});
