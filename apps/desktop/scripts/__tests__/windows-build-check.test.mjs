#!/usr/bin/env node
/**
 * `windows-build-check.yml` 的守卫（plan 076 A14/A20）。
 *
 * ⭐⭐⭐ **为什么 workflow 也要有守卫**：
 *   这个 workflow 是 A14/A20 的**唯一自动化判据** ⇒ 它自己坏了，
 *   「A14 通过」就变成一句空话（而它还**报喜不报忧**：job 红了也没人看）。
 *   ⇒ 守三件最容易坏、且坏了会**静默失效**的事：
 *
 *   ① **构建命令必须是根 `yarn build`** —— 直接调 workspace 的
 *      `build:win:all` 会**漏掉前端构建** ⇒ Tauri 找不到 `frontendDist`
 *      ⇒ 构建失败（不是我们要验的东西）⇒ 判据会**测错对象**。
 *   ② **不能有发布动作** —— S3 上传 / manifest 签名 / 镜像推送
 *      ⇒ 那是**对外可见**的发布 ⇒ 与「只构建不发布」的定位冲突。
 *   ③ **选项里不能有 `universal`** —— `win-target.mjs` 只认 `x64`/`arm64`；
 *      `universal` 要先有另外两个的产物 ⇒ 单独传会被判 `badArch` **直接抛错**。
 *
 *   node --test apps/desktop/scripts/__tests__/windows-build-check.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// ⭐ 本文件在 apps/desktop/scripts/__tests__/ ⇒ 到仓库根要 **4** 级
//   （__tests__ → scripts → desktop → apps → 根）
const WORKFLOW = path.resolve(__dirname, "..", "..", "..", "..", ".github", "workflows", "windows-build-check.yml");

/**
 * 剥掉 YAML 注释（只去「行首」或「空白后」的 `#` ⇒ 不动引号里的内容）。
 *
 * ⭐ 为什么要剥：守卫文件自己的注释里会**提到**被禁用的字符串
 *   （例如「直接调 `build:win:all` 会漏掉前端构建」）⇒
 *   不剥注释 ⇒ 负向断言**必然误报** ⇒ 守卫会变成「永远红」或「被人注释掉」。
 */
function stripYamlComments(src) {
  return src
    .split("\n")
    .map((line) => {
      const t = line.trimStart();
      if (t.startsWith("#")) return "";
      // 只在「空白 + #」处截断（YAML 里行内的 # 只有这样才是注释）
      const m = line.match(/^(.*?)\s+#.*$/);
      return m ? m[1] : line;
    })
    .join("\n");
}

describe("windows-build-check.yml 守卫（A14/A20 的唯一自动化判据）", () => {
  const raw = fs.readFileSync(WORKFLOW, "utf-8");
  const code = stripYamlComments(raw);

  it("① ⭐ 构建步骤用的是根 `yarn build`（含前端构建），不是 workspace 的 build:win:*", () => {
    assert.match(code, /run: yarn build\s*$/m);
    // 负向：不能出现直接调 workspace 脚本的形式（那会漏掉前端构建）
    assert.doesNotMatch(code, /run: yarn workspace @clawdao\/desktop run build:win:/);
  });

  it("② ⭐ 没有发布动作（不碰 S3 / 不签名 manifest / 不推镜像）", () => {
    for (const forbidden of [
      "upload-release",
      "publish-clawdao-releases",
      "generate-manifest",
      "create-github-app-token",
    ]) {
      assert.ok(
        !code.includes(forbidden),
        `workflow 里不应出现发布动作：${forbidden}`,
      );
    }
    // ⭐ 但**必须**有 Actions artifact 上传（产物要能拿到）
    assert.match(code, /actions\/upload-artifact@v4/);
  });

  it("③ ⭐ arch 选项里没有 universal（它不能单独打，会被判 badArch 抛错）", () => {
    assert.match(code, /options: \[all, x64, arm64\]/);
    // 而 env 传的是 `CLAWDAO_BUILD_WIN_TARGET`（win-target.mjs 的文档化 opt-in）
    assert.match(code, /CLAWDAO_BUILD_WIN_TARGET/);
  });

  it("④ ⭐ 产物断言步骤在（缺 .msi 就红 ⇒ 这就是 A14 的判据）", () => {
    assert.match(code, /verify-win-artifacts\.mjs/);
    assert.match(code, /Assert Windows artifacts \(A14\)/);
  });

  it("⑤ 触发方式含手动 dispatch 与对 dev 的 PR", () => {
    assert.match(code, /workflow_dispatch:/);
    assert.match(code, /pull_request:/);
    assert.match(code, /branches: \[dev\]/);
  });

  it("⑥ ⭐ 不依赖任何 secret（keyless build ⇒ 任何人都能跑）", () => {
    // 断言里不得出现 secrets.*
    assert.doesNotMatch(code, /secrets\./);
  });

  it("⑦ ⭐ 守卫**自证**：合成的坏 workflow 会被判负（否则这条是空判据）", () => {
    const bad = stripYamlComments(
      [
        "steps:",
        "  - name: Build",
        "    run: yarn workspace @clawdao/desktop run build:win:all",
      ].join("\n"),
    );
    // 负向判据必须能抓到「漏掉前端构建」那种写法
    const badHasWorkspaceCall = /run: yarn workspace @clawdao\/desktop run build:win:/.test(bad);
    assert.equal(badHasWorkspaceCall, true, "自证失败：负向判据抓不到那种写法");
    // 而注释里提到它不应误报
    const onlyComment = stripYamlComments(
      ["# 直接调 build:win:all 会漏掉前端构建", "run: yarn build"].join("\n"),
    );
    assert.doesNotMatch(onlyComment, /run: yarn workspace @clawdao\/desktop run build:win:/);
  });
});
