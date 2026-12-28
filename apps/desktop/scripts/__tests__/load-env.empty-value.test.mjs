#!/usr/bin/env node
/**
 * `load-env.mjs` 的**空值语义**守卫（2026-11-13）。
 *
 * ## 这个守卫钉住什么
 *
 * 「第一个命中的 env 文件即返回」这条规则有个刺：某一层把键写成**空值**
 * （`KEY=`）时，它会**把下层已经填好的真值整个遮蔽掉**。
 *
 * ⭐ 实测踩坑（本轮真实发生）：`.env.local` 里留着
 *   ```
 *   CLAWDAO_QINIU_ACCESS_KEY_ID=
 *   ```
 *   而 `.env.production.local` 里**已经填好了真值** ⇒
 *   七牛云镜像被判「未配置凭据」⇒ **发布只落主力站且不报错**。
 *
 * ⇒ 修法：空值 = 「这一层没给值」⇒ 继续往下一层找（与 `process.env`
 *   的真值判定一致）。
 *
 * ## 为什么用 `loadEnvVarFrom` 而不是 `loadEnvVar`
 *
 * `loadEnvVar` 的搜索根目录是**模块自身位置**推出来的（真实仓库根），
 * 没法在测试里换成临时目录 ⇒ 测不了优先级语义。
 * ⇒ 2026-11-13 把内核抽成可注入的 `loadEnvVarFrom`，
 *   `loadEnvVar` 只是它的一层薄包装。
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/load-env.empty-value.test.mjs
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadEnvVarFrom } from "../lib/load-env.mjs";

const PRODUCTION_FILES = [
  ".env.local",
  ".env.production.local",
  ".env.production",
  ".env",
];

let dir;

function write(file, content) {
  fs.writeFileSync(path.join(dir, file), content, "utf8");
}

function load(key, env = {}) {
  return loadEnvVarFrom({
    keys: [key],
    mode: "production",
    envFileNames: PRODUCTION_FILES,
    searchRoots: [dir],
    env,
  });
}

describe("load-env —— 空值不遮蔽下层（2026-11-13）", () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "load-env-test-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("高优先级文件里的空值 ⇒ 继续往低优先级找（核心语义）", () => {
    write(".env.local", "FOO=\n");
    write(".env.production.local", "FOO=real-value\n");
    assert.strictEqual(
      load("FOO"),
      "real-value",
      "空值必须被当成「这一层没给值」，不能遮蔽下层的真值",
    );
  });

  it("高优先级文件里的非空值仍然优先（正常遮蔽语义不变）", () => {
    write(".env.local", "FOO=local-value\n");
    write(".env.production.local", "FOO=lower-value\n");
    assert.strictEqual(load("FOO"), "local-value");
  });

  it("全部层都空 ⇒ 回落到 process.env", () => {
    write(".env.local", "FOO=\n");
    write(".env.production.local", "FOO=\n");
    assert.strictEqual(load("FOO", { FOO: "from-process-env" }), "from-process-env");
  });

  it("全部层都空且 process.env 也没有 ⇒ undefined", () => {
    write(".env.local", "FOO=\n");
    assert.strictEqual(load("FOO"), undefined);
  });

  it("空值不会让「下一个候选键」被跳过（fallback pattern 仍成立）", () => {
    write(".env.local", "FOO=\n");
    assert.strictEqual(
      loadEnvVarFrom({
        keys: ["FOO", "BAR"],
        mode: "production",
        envFileNames: PRODUCTION_FILES,
        searchRoots: [dir],
        env: { BAR: "bar-fallback" },
      }),
      "bar-fallback",
    );
  });

  it("引号包裹的空串也算空值（`KEY=\"\"`）", () => {
    write(".env.local", 'FOO=""\n');
    write(".env.production.local", "FOO=real\n");
    assert.strictEqual(load("FOO"), "real");
  });

  it("带行尾注释的值**不算空**（load-env 不剥行尾注释 ⇒ 值就是 '# 备注'）", () => {
    // ⚠️ 这是 load-env 的既有语义（值不做行尾注释剥离），
    //   守卫必须复刻它，而不是假设它更聪明。
    write(".env.local", "FOO= # 备注\n");
    write(".env.production.local", "FOO=real\n");
    assert.notStrictEqual(load("FOO"), "real");
  });

  it("同一文件里先空后有值 ⇒ 取后面的非空值", () => {
    write(".env.local", "FOO=\nFOO=second-line\n");
    assert.strictEqual(load("FOO"), "second-line");
  });
});
