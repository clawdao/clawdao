/**
 * `__tests__/plan120-freeze-and-stuck.test.ts` —— v1.0.34 / plan 120
 *
 * 「**界面卡死 / 会话卡在进行中**」这一族缺陷的**接线守卫**。
 *
 * ── 真机取证（2026-11-14）────────────────────────────────────────────────
 *
 * | 现象 | 硬证据 |
 * |---|---|
 * | **界面冻结** | `~/.clawdao/audit/2026-11-14.jsonl` ⇒ `client_error` / `E3-19yvc1v` / **React #185**（"Maximum update depth exceeded"）@ 08:08:52 |
 * | **会话永远「进行中 / 处理中…」** | 同日 09:44 用户截图：服务端 `promptEmployee returned success:true` @ 09:42:49（回合**已成功结束**），界面仍在「进行中」 |
 * | **应用崩溃（dev 构建）** | 同日 09:43:43 ⇒ `rust_panic`：`state() called before manage() for tauri_plugin_updater::UpdaterState` |
 * | **右侧文档竖排** | 截图右栏标题「顺道大叔·直播脚本 v9（纯文本版）」**一个汉字一行** |
 *
 * ── 这个守卫盯的是「**接线**」 ───────────────────────────────────────────
 * 行为级断言在 `services/chat/__tests__/liveEffectThrottle.test.ts`；
 * 这里盯的是「那一跳**接上了**吗」——
 * 因为本仓历史上最贵的 bug 形态就是「**中间那一跳没有接线**，
 * 而两侧的测试都绿」（见 `streamingToolChipWiring.test.ts` 的开篇）。
 *
 * ⚠️ **读源码必须先剥注释**（fix-39 的 M5 教训：判据字面量写在守卫自己的
 * 注释里 ⇒ 守卫恒绿、变异直接漏过）⇒ 全部走 `stripSourceComments`
 * （Rust 侧走本文件内的 `stripRustComments`，它额外处理**生命周期**
 * `State<'_, T>` —— 通用剥法会把 `'` 当字符串起点 ⇒ 后面的注释全留）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments as stripComments } from '../test-utils/stripSourceComments';

const SRC_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(__dirname, '../../../..');

function readSrc(rel: string): string {
  return readFileSync(path.join(SRC_ROOT, rel), 'utf8');
}
function readRust(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

/**
 * ⭐ Rust 专用的剥注释（`stripSourceComments` 处理不了生命周期）。
 *
 * 能力边界：`'` 后面**成对**且只含一个字符时是 char 字面量（`'a'`），
 * 否则一律当生命周期（`State<'_, T>`）⇒ 不进字符串态。
 */
function stripRustComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const two = src.slice(i, i + 2);
    if (two === '//') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (two === '/*') {
      const end = src.indexOf('*/', i + 2);
      const body = src.slice(i + 2, end < 0 ? src.length : end);
      out += body.match(/\n/g)?.join('') ?? ' ';
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < src.length) {
        out += src[i];
        if (src[i] === '\\') {
          out += src[i + 1] ?? '';
          i += 2;
          continue;
        }
        if (src[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "'") {
      const m = /^'(\\.|.)'/.exec(src.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

describe('plan 120 · 界面卡死 / 会话卡在进行中 —— 接线守卫', () => {
  it('G1 · ⭐ CEO 实时路径**不得**逐帧 dispatch（那是 React #185 的病根）', () => {
    const src = stripComments(readSrc('stage/hooks/useCeoChat.ts'));
    // 逐帧写法：`dispatch(applyLiveEvent({ id: pendingId, effect }))` 直接出现在 onEvent 里。
    // ⭐ 判据：全文**只允许**节流器内部那一次 applyLiveEvent 写。
    const writes = src.match(/dispatch\(\s*applyLiveEvent\(/g) ?? [];
    expect(writes.length).toBe(1);
    // ⭐ 且那一次必须在节流器的 dispatch 回调里（不是 onEvent 里）。
    expect(src).toMatch(
      /createLiveEffectThrottle\(\{[\s\S]{0,400}?dispatch:\s*\(effect\)\s*=>\s*\{\s*dispatch\(\s*applyLiveEvent\(/,
    );
  });

  it('G2 · CEO 路径必须接上节流器，且 flush 在正文替换**之前**', () => {
    const src = stripComments(readSrc('stage/hooks/useCeoChat.ts'));
    expect(src).toContain('createLiveEffectThrottle');
    expect(src).toContain('liveThrottle.push(effect)');
    // flush 必须在 `updateCeoMessage` 之前（否则尾巴会被追加到最终正文后面）。
    const flushIdx = src.indexOf('liveThrottle.flush()');
    const replaceIdx = src.indexOf('updateCeoMessage({ id: pendingId, content: result.reply })');
    expect(flushIdx).toBeGreaterThan(-1);
    expect(replaceIdx).toBeGreaterThan(-1);
    expect(flushIdx).toBeLessThan(replaceIdx);
  });

  it('G3 · ⭐ CEO 占位用 `beginTurn`（追加语义），**不是** `register`（覆盖语义）', () => {
    const src = stripComments(readSrc('stage/hooks/useCeoChat.ts'));
    // register 会杀掉上一轮的 aborter ⇒ 并发两轮互杀（真机 09:37 / 09:41）。
    expect(src).not.toMatch(/chatTaskRegistry\.register\(/);
    expect(src).toMatch(/chatTaskRegistry\.beginTurn\(\{/);
    expect(src).toContain('chatTaskRegistry.endTurn(cycleSessionId, CEO_MODULE_KEY, pendingId)');
  });

  it('G4 · 服务端回合终态必须是**第二条**收敛通路（`onTurnEnd`）', () => {
    const types = stripComments(readSrc('services/im/ceoSessionEvents.ts'));
    expect(types).toMatch(/onTurnEnd\?:/);

    const service = stripComments(readSrc('stage/services/ceo-chat-service.ts'));
    // 终态分支必须真的调 `onTurnEnd`
    expect(service).toMatch(/session\.turn_end[\s\S]{0,1200}?onTurnEnd\?\.\(/);

    const hook = stripComments(readSrc('stage/hooks/useCeoChat.ts'));
    expect(hook).toContain('onTurnEnd:');
    // 兜底收敛：判据「仍在跑」+ 标空闲 + 结束占位。
    expect(hook).toMatch(
      /onTurnEnd:\s*\(\)\s*=>\s*\{[\s\S]{0,600}?isTurnProcessing\([\s\S]{0,400}?markIdle\([\s\S]{0,400}?endTurn\(/,
    );
  });

  it('G5 · ⭐ Rust：updater 插件**不在场**时不得 panic（哨兵探测）', () => {
    const updater = stripRustComments(
      readRust('apps/desktop/src-tauri/src/commands/updater.rs'),
    );
    // 哨兵探测函数存在
    expect(updater).toContain('fn updater_plugin_present');
    expect(updater).toContain('try_state::<UpdaterPluginMarker>()');
    // ⭐ 三个命令都必须在 `app.updater()` **之前**探测
    //   （`install_app_update` 根本不调 `app.updater()` —— 它只是重启进程 ——
    //    ⇒ 对它只要求「有探测」）。
    const probeCount = (updater.match(/updater_plugin_present\(&app\)/g) ?? []).length;
    expect(probeCount).toBeGreaterThanOrEqual(3);
    for (const cmd of ['check_app_update', 'download_app_update', 'install_app_update']) {
      const idx = updater.indexOf(`pub async fn ${cmd}`);
      expect(idx, `没找到 ${cmd}`).toBeGreaterThan(-1);
      const body = updater.slice(idx, idx + 1600);
      const probeAt = body.indexOf('updater_plugin_present(&app)');
      const updaterAt = body.indexOf('app.updater()');
      expect(probeAt, `${cmd}: 必须有哨兵探测`).toBeGreaterThan(-1);
      if (updaterAt >= 0) {
        expect(probeAt, `${cmd}: 探测必须排在 app.updater() 之前`).toBeLessThan(updaterAt);
      }
    }

    const lib = stripRustComments(readRust('apps/desktop/src-tauri/src/lib.rs'));
    // 哨兵必须与插件**注册在同一处**（否则「探测」与「事实」会脱节）
    const pluginAt = lib.indexOf('tauri_plugin_updater::Builder::new().build()');
    const markerAt = lib.indexOf('.manage(commands::updater::UpdaterPluginMarker)');
    expect(pluginAt).toBeGreaterThan(-1);
    expect(markerAt).toBeGreaterThan(-1);
    expect(markerAt - pluginAt).toBeLessThan(200);
  });

  it('G6 · Rust：`gateway_prompt` 必须有**整体截止**（半开连接不能永久挂住界面）', () => {
    const gateway = stripRustComments(readRust('apps/desktop/src-tauri/src/commands/gateway.rs'));
    expect(gateway).toContain('fn gateway_prompt_deadline()');
    expect(gateway).toMatch(/\.timeout\(gateway_prompt_deadline\(\)\)/);
  });

  it('G7 · 前端：dev 构建**不查更新**（debug 构建没有 updater 插件）', () => {
    const app = stripComments(readSrc('App.tsx'));
    expect(app).toMatch(/const runCheck = useCallback\(async \(\) => \{[\s\S]{0,400}?import\.meta\.env\.DEV/);
  });

  it('G8 · ⭐ 主题 CSS：标题**不得**用 `display: table`（WebKit 会塌成 min-content ⇒ 一字一行）', () => {
    const theme = stripComments(readSrc('components/RichEditor/themeUtils.ts'));
    // default 预设里 h1/h2 的表格化写法 = 真机竖排的病根
    expect(theme).not.toMatch(/display:\s*table/);
    // 换成两个引擎语义一致的写法
    expect(theme).toMatch(/width:\s*fit-content/);
  });

  it('G10 · ⭐ 灰度下载：下载命令必须用**检查时那份**清单，且预期失败必须发 error 事件', () => {
    // ── 真机事故（2026-12-14，v1.0.39）─────────────────────────────────
    //   弹窗卡在「下载中 0%」，控制台 `[Update] download request failed: no update available`。
    //   两个毛病叠在一起：
    //     ① 下载命令自己重查**根清单**（不是灰度那份 per-version 清单）⇒ 永远 Ok(None)；
    //     ② 这类「预期失败」只回 Err、**不发** `app-update://error`
    //        ⇒ 前端（刻意对 Err 静默，只等事件）永远停在 downloading 0%。
    const updater = stripRustComments(
      readRust('apps/desktop/src-tauri/src/commands/updater.rs'),
    );
    const start = updater.indexOf('pub async fn download_app_update');
    expect(start, '没找到 download_app_update').toBeGreaterThan(-1);
    const end = updater.indexOf('pub async fn install_app_update');
    expect(end).toBeGreaterThan(start);
    const body = updater.slice(start, end);

    // ① 接收 manifest_url（与控制面给的检查**同源**）
    expect(body).toMatch(/manifest_url:\s*Option<String>/);
    // ② 端点只能走共用构造器（唯一入口）；不许再自己 `app.updater()`
    expect(body).toContain('lookup::build_updater(&app');
    expect(body).not.toContain('app.updater()');

    // ③ 「预期失败」必须同时发 `app-update://error`
    const helperAt = updater.indexOf('fn fail_update_download');
    expect(helperAt, '缺少 fail_update_download 帮助函数').toBeGreaterThan(-1);
    const helper = updater.slice(helperAt, helperAt + 600);
    expect(helper).toContain('emit(EVT_ERROR');
    // updater init / check failed / 清单里没有可用版本 —— 三条都要走它
    const uses = (body.match(/fail_update_download\(/g) ?? []).length;
    expect(uses, '预期失败路径必须都走 fail_update_download').toBeGreaterThanOrEqual(3);
    // 反例：并发拒绝（已有下载在跑）**不许**发事件（否则会误导用户）
    const inFlightLine =
      body.split('\n').find((line) => line.includes('UPDATE_ALREADY_IN_PROGRESS')) ?? '';
    expect(inFlightLine, '缺少「已有下载在跑」这条并发拒绝').not.toBe('');
    expect(inFlightLine).not.toContain('fail_update_download');
  });

  it('G9 · ⭐ 防空抽：剥注释后仍能找到关键代码（证明剥法没把代码也吃掉）', () => {
    const hook = stripComments(readSrc('stage/hooks/useCeoChat.ts'));
    expect(hook).toContain('const pendingId = `ceo-pending-');
    expect(hook).toContain('projectLiveEvent(evt)');

    const updater = stripRustComments(readRust('apps/desktop/src-tauri/src/commands/updater.rs'));
    expect(updater).toContain('pub async fn check_app_update');
    expect(updater).toContain('pub struct UpdaterPluginMarker');
  });
});
