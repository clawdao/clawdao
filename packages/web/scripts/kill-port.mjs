#!/usr/bin/env node
/**
 * Cross-platform port killer (BeforeDevCommand pre-step).
 * Kills the process on the Vite dev port **only when it is our own vite**,
 * then exits cleanly.
 * Does NOT start the dev server — that is handled by the caller.
 *
 * ⭐ **只杀自家 vite**（2026-10-23 决策，2026-10-24 补齐 Windows）：
 *   端口 6001 落在 X11 的历史段（6000-6063，XQuartz 的 display :1 = 6001）
 *   ⇒ 「杀端口上的任何占用者」= **dev 杀别人**（把用户的 X11 服务杀掉）。
 *   ⇒ 占用者不是我们的 vite ⇒ 放过 ⇒ Vite 随后因 `strictPort: true` 明确报错
 *     （"Port 6001 is already in use"）⇒ 症状是「起不来」而不是「杀了别人的服务」。
 *
 *   归属判定的实现（列占用者 / 读完整命令行 / 只杀自家的）**只有一份**：
 *   `scripts/lib/port-occupant.mjs` —— Windows 与 POSIX 走同一套逻辑
 *   （⚠ 旧实现的 Windows 分支是**无条件杀**，POSIX 分支才有归属判断 ⇒ 行为分叉）。
 */
import { killPortIfOwned, OWNER_MARKER } from './lib/port-occupant.mjs';

/** dev server 端口（可用第一个命令行参数覆盖 ⇒ 守卫能拿临时端口真跑一遍）。 */
const PORT = Number.parseInt(process.argv[2] ?? '', 10) || 6001;

killPortIfOwned({ port: PORT, marker: OWNER_MARKER, log: (msg) => console.log(msg) });
process.exit(0);
