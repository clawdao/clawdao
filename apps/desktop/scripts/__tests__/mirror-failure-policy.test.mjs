#!/usr/bin/env node
/**
 * 多镜像**发布失败策略**的守卫（2026-11-13）。
 *
 * ## 这个守卫钉住什么
 *
 * 发布拓扑是「**主力 + 备份**」：
 *   · 主力 = `s3.limschain.com`（七牛云绑定域名）
 *   · 备份 = GitHub Pages（不同基础设施；不生 S3 API）
 *
 * ⇒ 「主镜像失败就中止发布」在**多 S3 镜像**拓扑下是**错的**：
 *   偏偏在主力挂掉的那天发版，整个发布就中止了，备份镜像**根本不会被尝试** ⇒ 备份白设。
 *   （本守卫用两个抽象镜像 `primary-s3` / `backup-s3` 钉住这套语义，与具体厂商无关。）
 *
 * 正确策略（三条，逐条都有用例钉住）：
 *   1. **所有**镜像都没成功 ⇒ 中止（没有任何镜像拿到产物 ⇒ 发布无意义）
 *   2. 至少一个成功、其余失败 ⇒ **告警并继续**（发布成立，但必须喊出来）
 *   3. 「已存在而跳过重传」的镜像**也算成功**（那个镜像上本来就有本次产物）
 *
 * ## 为什么要有「源码级」用例
 *
 * 判定逻辑此前在 `upload-release.mjs` 与 `generate-manifest.mjs` 里**各写了一份**，
 * 而且 `skipped` 的计数口径还**分叉**（一处排除在 usable 之外、一处算进去）。
 * ⇒ 本守卫同时断言：
 *   · 判定**只有一份实现**（`lib/s3-client.mjs` 的 `judgeMirrorUploadOutcome`）
 *   · 两个脚本**都 import 并调用**它
 *   · 两个脚本**都不再自带**一份内联判定（否则又会漂移）
 *
 * ⚠️ 读源码的断言一律**先剥注释再匹配**（`helpers/strip-comments.mjs`），
 *    否则注释里提到的符号名会被当成代码 ⇒ 守卫恒绿、变异直接漏过。
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/mirror-failure-policy.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeMirrorUploadOutcome } from "../lib/s3-client.mjs";
import { stripComments } from "./helpers/strip-comments.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..", "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..", "..");

const readRepo = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

/** 造一个镜像条目（只带判定需要的字段）。 */
const mirror = (label) => ({ config: { label, bucket: label } });

const settled = (value) => ({ status: "fulfilled", value });
const rejected = (reason) => ({ status: "rejected", reason });

describe("judgeMirrorUploadOutcome — 多镜像发布失败策略", () => {
  it("全部成功 ⇒ 不中止，written = 镜像数", () => {
    const v = judgeMirrorUploadOutcome(
      [settled({ ok: true }), settled({ ok: true })],
      [mirror("a"), mirror("b")]
    );
    assert.equal(v.failures.length, 0);
    assert.equal(v.written, 2);
    assert.equal(v.succeeded, 2);
    assert.equal(v.shouldAbort, false);
  });

  it("主力失败 + 备份成功 ⇒ 不中止（这是备份语义的核心）", () => {
    const v = judgeMirrorUploadOutcome(
      [rejected(new Error("connection refused")), settled({ ok: true })],
      [mirror("primary-s3"), mirror("backup-s3")]
    );
    assert.equal(v.shouldAbort, false, "主力挂掉时发布必须继续，备份才有意义");
    assert.equal(v.written, 1);
    assert.equal(v.failures.length, 1);
    assert.equal(v.failures[0].label, "primary-s3");
    assert.deepEqual(v.missing, ["primary-s3"]);
  });

  it("全部失败 ⇒ 中止", () => {
    const v = judgeMirrorUploadOutcome(
      [rejected(new Error("boom")), rejected(new Error("boom2"))],
      [mirror("a"), mirror("b")]
    );
    assert.equal(v.shouldAbort, true);
    assert.equal(v.succeeded, 0);
    assert.equal(v.failures.length, 2);
  });

  it("「已存在而跳过重传」也算成功 ⇒ 不中止（旧实现会误中止）", () => {
    // A 镜像上本次产物**早就存在**（skip-existing 跳过重传），
    // B 镜像挂了 ⇒ 产物确实在 A 上 ⇒ 发布成立，不该中止。
    const v = judgeMirrorUploadOutcome(
      [settled({ ok: true, skipped: true }), rejected(new Error("down"))],
      [mirror("a"), mirror("b")]
    );
    assert.equal(v.shouldAbort, false);
    assert.equal(v.present, 1);
    assert.equal(v.written, 0);
    assert.equal(v.succeeded, 1);
  });

  it("dry-run 视为成功写入（不是 skipped）", () => {
    const v = judgeMirrorUploadOutcome(
      [settled({ ok: true, dryRun: true }), settled({ ok: true, dryRun: true })],
      [mirror("a"), mirror("b")]
    );
    assert.equal(v.written, 2);
    assert.equal(v.present, 0);
    assert.equal(v.shouldAbort, false);
  });

  it("失败信息取 Error.message；非 Error 的 reason 也能兜住", () => {
    const v = judgeMirrorUploadOutcome(
      [rejected(new Error("AccessDenied")), rejected("plain string")],
      [mirror("a"), mirror("b")]
    );
    assert.equal(v.failures[0].message, "AccessDenied");
    assert.equal(v.failures[1].message, "plain string");
  });

  it("rejected 的 label 从 mirrors 数组按位置补回（Promise 不带上下文）", () => {
    const v = judgeMirrorUploadOutcome([rejected(new Error("x"))], [
      { config: { label: "backup-s3", bucket: "ddn-hub" } },
    ]);
    assert.equal(v.failures[0].label, "backup-s3");
  });

  it("没有 label 时回退到 bucket，再回退到序号", () => {
    const v1 = judgeMirrorUploadOutcome([rejected(new Error("x"))], [
      { config: { bucket: "ddn-hub" } },
    ]);
    assert.equal(v1.failures[0].label, "ddn-hub");
    const v2 = judgeMirrorUploadOutcome([rejected(new Error("x"))], []);
    assert.equal(v2.failures[0].label, "#0");
  });

  it("空结果数组 ⇒ 不中止也不报错（无镜像时由上游配置校验负责）", () => {
    const v = judgeMirrorUploadOutcome([], []);
    assert.equal(v.failures.length, 0);
    assert.equal(v.shouldAbort, false);
  });
});

describe("未配置凭据的镜像 —— 第四种状态（既非成功也非失败）", () => {
  const notConfigured = (reason = "missing AK/SK") => ({
    label: "backup-s3",
    ok: false,
    notConfigured: true,
    reason,
  });

  it("未配置的镜像**不算 written**（否则「什么都没发布」会被判成成功）", () => {
    const v = judgeMirrorUploadOutcome(
      [settled({ ok: true }), settled(notConfigured())],
      [mirror("primary-s3"), mirror("backup-s3")]
    );
    assert.equal(v.written, 1, "未配置镜像绝不能计入 written");
    assert.equal(v.notConfigured.length, 1);
    assert.equal(v.notConfigured[0].label, "backup-s3");
    assert.equal(v.succeeded, 1);
  });

  it("主力失败 + 备份未配置 ⇒ **中止**（一个都没成功）", () => {
    const v = judgeMirrorUploadOutcome(
      [rejected(new Error("primary down")), settled(notConfigured())],
      [mirror("primary-s3"), mirror("backup-s3")]
    );
    assert.equal(v.shouldAbort, true, "什么都没发布 ⇒ 必须中止，不能报告成功");
    assert.equal(v.succeeded, 0);
    assert.equal(v.written, 0);
  });

  it("全部未配置 ⇒ 中止（发布者忘了配 AK/SK）", () => {
    const v = judgeMirrorUploadOutcome(
      [settled(notConfigured()), settled(notConfigured())],
      [mirror("a"), mirror("b")]
    );
    assert.equal(v.shouldAbort, true);
    assert.equal(v.succeeded, 0);
    assert.equal(v.notConfigured.length, 2);
  });

  it("未配置**不产生** failures（是有意跳过，不是上传失败）", () => {
    const v = judgeMirrorUploadOutcome([settled(notConfigured())], [mirror("a")]);
    assert.equal(v.failures.length, 0);
    assert.equal(v.notConfigured.length, 1);
  });

  it("missing 同时包含失败与未配置的镜像", () => {
    const v = judgeMirrorUploadOutcome(
      [rejected(new Error("boom")), settled(notConfigured())],
      [mirror("a"), mirror("b")]
    );
    assert.deepEqual(v.missing, ["a", "backup-s3"]);
  });
});

describe("判定逻辑只有一份实现（防漂移）", () => {
  const lib = readRepo("apps/desktop/scripts/lib/s3-client.mjs");
  const upload = readRepo("apps/desktop/scripts/upload-release.mjs");
  const manifest = readRepo("apps/desktop/scripts/generate-manifest.mjs");

  it("lib/s3-client.mjs 导出 judgeMirrorUploadOutcome", () => {
    assert.match(
      stripComments(lib),
      /export function judgeMirrorUploadOutcome\s*\(/
    );
  });

  it("upload-release.mjs 与 generate-manifest.mjs 都 import 它", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      const code = stripComments(src);
      assert.match(
        code,
        /import\s*\{[^}]*\bjudgeMirrorUploadOutcome\b[^}]*\}\s*from\s*"\.\/lib\/s3-client\.mjs"/,
        `${name} 必须 import judgeMirrorUploadOutcome`
      );
    }
  });

  it("两个脚本都调用它", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      assert.match(
        stripComments(src),
        /judgeMirrorUploadOutcome\s*\(/,
        `${name} 必须调用 judgeMirrorUploadOutcome`
      );
    }
  });

  it("两个脚本都**没有**自带一份内联判定（应改用 judgeMirrorUploadOutcome）", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      const code = stripComments(src);
      // ⚠️ 判据必须**与接收者无关**：早先写成 `/r\.status === "rejected"/`
      //    时，变异写成 `results[i].status === "rejected"` 就**直接漏过**
      //    （ABAB 变异验证抓到的）。⇒ 改用「字面量本身」作为特征串。
      assert.doesNotMatch(
        code,
        /["']rejected["']/,
        `${name} 里仍出现 "rejected" 字面量 ⇒ 仍在自行消费 allSettled 结果，` +
          `应改用 judgeMirrorUploadOutcome`
      );
      // 中止判定只能**读** verdict，不能在脚本里自己算：
      //   · 所有 `shouldAbort` 都必须带 `.` 前缀（`verdict.shouldAbort`），
      //     一旦出现**裸标识符**（本地 `const shouldAbort = …`）即失败。
      //     ⭐ 不能按「出现次数 == 1」来判 —— 读两处（失败分支 + 全未配置分支）
      //     是合法的。
      assert.match(code, /\.shouldAbort\b/, `${name} 必须读 verdict.shouldAbort`);
      assert.doesNotMatch(
        code,
        /[^.\w]shouldAbort\b/,
        `${name} 里出现了裸的 shouldAbort 标识符 ⇒ 不得本地计算中止判定`
      );
    }
  });

  it("内联判定的特征串只存在于 lib/s3-client.mjs 一处", () => {
    const hits = ["upload-release.mjs", "generate-manifest.mjs"].filter((rel) =>
      /["']rejected["']/.test(
        stripComments(readRepo(`apps/desktop/scripts/${rel}`))
      )
    );
    assert.deepEqual(hits, [], "内联判定必须只存在于 lib/s3-client.mjs");
  });
});

describe("「未配置凭据」与「全局 dry-run」必须区分", () => {
  const upload = readRepo("apps/desktop/scripts/upload-release.mjs");
  const manifest = readRepo("apps/desktop/scripts/generate-manifest.mjs");

  it("两个脚本都有独立的「未配置凭据」分支（`if (m.dryRun)`）", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      assert.match(
        stripComments(src),
        /if\s*\(\s*m\.dryRun\s*\)/,
        `${name} 必须有独立的「该镜像未配置凭据」分支`
      );
    }
  });

  it("未配置分支返回 `ok: false` + `notConfigured: true`（不得算成功）", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      const code = stripComments(src);
      const win = code.match(/[\s\S]{0,600}notConfigured:\s*true/);
      assert.ok(win, `${name} 缺少 notConfigured 分支`);
      assert.match(
        win[0],
        /ok:\s*false/,
        `${name} 的未配置分支必须返回 ok: false，否则会被计入 written`
      );
    }
  });

  it("未配置分支的日志同时给出两种措辞（dry-run 演练 vs 真实发布）", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      const code = stripComments(src);
      assert.match(code, /skip:not-configured/, `${name} 必须给出 skip:not-configured 标记`);
      assert.match(code, /\[dry-run:\$\{label\}\]/, `${name} 必须保留 dry-run 演练措辞`);
    }
  });

  it("全局 --dry-run 下**不**触发中止（演练不该被当成失败）", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      assert.match(
        stripComments(src),
        /shouldAbort\s*&&\s*!dryRun/,
        `${name} 必须在全局 --dry-run 时抑制中止`
      );
    }
  });

  it("发布汇总按**已配置**的镜像数计数（未配置的不算「发布到了」）", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      assert.match(
        stripComments(src),
        /configuredMirrors/,
        `${name} 的汇总必须用 configuredMirrors，不能用 s3Clients.length`
      );
    }
  });

  it("「没有任何镜像配置凭据」⇒ 中止，不报告成功", () => {
    for (const [name, src] of [
      ["upload-release.mjs", upload],
      ["generate-manifest.mjs", manifest],
    ]) {
      assert.match(
        stripComments(src),
        /no mirror is configured with credentials/,
        `${name} 必须在「没有任何镜像配置凭据」时中止`
      );
    }
  });
});
