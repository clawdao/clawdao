#!/usr/bin/env node
/**
 * rm-rf.mjs — 删构建目录，带"整轮重删"重试。
 *
 * 为什么不用 fs.rmSync 自带的 maxRetries：Finder 开着某个目录（release/<ver>/mac-*
 * 尤其常见，那里正是人要去看产物的地方）时会在两次 syscall 之间把 .DS_Store 写回来，
 * 最后一步 rmdir 就 ENOTEMPTY。Node 的 maxRetries 只重试 **rmdir 这一个 syscall**，
 * 不会重新扫目录 —— `.DS_Store` 已经在里面了，重试多少次都是同一个非空目录
 * （2026-09-12 实测：1513ms 跑完 5 次退避，全败）。所以每次失败都要把整棵树重删一遍。
 */
import fs from "node:fs";

const RETRYABLE = new Set(["ENOTEMPTY", "EBUSY", "EPERM"]);
const ATTEMPTS = 5;

/** 同步睡 ms（Atomics.wait 是主线程里唯一不用依赖的睡眠）。 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 删除文件或目录（递归），失败时整轮重删，最多 5 次线性退避（共 ~1.5s）。
 * 重试只对"目录非空/被占用"这类瞬时状态有意义，其他错误原样抛。
 */
export function rmRfSync(target) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.rmSync(target, { recursive: true, force: true });
    } catch (err) {
      if (attempt >= ATTEMPTS || !RETRYABLE.has(err.code)) {
        err.message = `${err.message}\n  ↳ ${target} 反复删不干净：Finder / 预览 / 编辑器还开着这个目录？关掉再重跑`;
        throw err;
      }
      sleepSync(100 * attempt);
    }
  }
}
