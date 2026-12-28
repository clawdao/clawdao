#!/usr/bin/env node
/**
 * rmRfSync —— 删构建目录时躲开 Finder/.DS_Store 竞态。
 *
 * 回归点：Node 自带的 `maxRetries` 只重试 rmdir **那一个 syscall**，不会重扫目录，
 * 所以 .DS_Store 在删到最后又冒出来时，重试多少次都是同一个非空目录（实测 5 次
 * 退避 1513ms 全败）。修法必须是"整轮重删"。
 *
 *   node --test apps/desktop/scripts/__tests__/rm-rf.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { rmRfSync } from "../lib/rm-rf.mjs";

describe("rmRfSync", () => {
  it("有别的进程一直在往里写 .DS_Store 时，重试后仍能删干净", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rm-rf-"));
    for (let i = 0; i < 50; i++) {
      fs.writeFileSync(path.join(dir, `f${i}`), "x".repeat(4096));
    }
    // 扮演 Finder：狂写 .DS_Store 抢在 rmdir 之前，250ms 后收手（真实 Finder
    // 写一次就停；这里写久一点是为了让第一次尝试大概率撞上，逼出重试路径）。
    const writer = spawn(
      process.execPath,
      [
        "-e",
        `const fs=require("fs"),p=process.argv[1],buf="z".repeat(6148);
         setTimeout(()=>process.exit(0), 250);
         const loop=()=>{ try{fs.writeFileSync(p,buf);}catch{} setImmediate(loop); };
         loop();`,
        path.join(dir, ".DS_Store"),
      ],
      { stdio: "ignore" }
    );

    await new Promise((r) => setTimeout(r, 120));
    try {
      rmRfSync(dir);
      assert.equal(fs.existsSync(dir), false, "目录还在 → 没重删干净");
    } finally {
      writer.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
