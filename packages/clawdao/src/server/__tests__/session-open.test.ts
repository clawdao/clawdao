/**
 * session-open.test.ts —— plan 196 / P2-8（pi-ai 1.3.0 → 1.10.0）
 *
 * ## 守的是什么
 *
 * pi-coding-agent **1.8.0** 的破坏性变更：
 * `SessionManager.open(path)` 不传 `sessionDir` 时，`/new` `/fork` `/clone`
 * 产生的新会话落到 **session header 里 cwd 的默认目录**
 * （`~/.pi/agent/sessions/--<encoded-cwd>--`），而**不是**被打开文件所在文件夹。
 *
 * ClawDao 的会话 id ↔ 文件映射只认 `~/ClawDao/sessions/**`
 * ⇒ 不修的话 `forkSession()` 返回的 key 在 ClawDao 侧**找不到文件**
 * ⇒ 前端「分叉成功」点进去 404，而日志里一句错都没有。
 *
 * ## 两条判据
 *
 *   ① **行为**：分叉出来的文件必须落在**源文件所在目录**
 *      （用真 SDK + 真文件系统跑，不是源码形状断言）；
 *   ② **单一机制**：`src/server/**` 里除 `session-open.ts` 外，
 *      不许再出现第二个 `SessionManager.open(` 调用点
 *      （剥注释后扫；否则下一次上游改语义又会有漏网的调用点）。
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';

import { openSessionFile } from '../session-open';
import { stripComments } from './helpers/strip-comments';

const SERVER_DIR = resolve(import.meta.dir, '..');

describe('session-open · 分叉落点', () => {
  test('⭐ 分叉出来的新会话必须落在**源文件所在目录**（不是 cwd 的默认目录）', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-session-open-'));
    try {
      // 模拟 ClawDao 的布局：会话在 sessions/ceo/ 子目录下，而 header.cwd 是项目目录。
      const sessionDir = join(root, 'sessions');
      const ceoDir = join(sessionDir, 'ceo');
      const projectCwd = join(root, 'some-project');
      const created = SessionManager.create(projectCwd, ceoDir);
      created.appendMessage({
        role: 'user',
        content: [{ type: 'text', text: 'hello' }],
      } as never);
      const sourceFile = (created as unknown as { sessionFile: string }).sessionFile;
      expect(existsSync(sourceFile)).toBe(true);

      const leafId = created.getLeafId();
      expect(leafId, '前提：会话里必须有一条消息（否则没有可分叉的叶子）').toBeTruthy();

      const manager = openSessionFile(sourceFile);
      const forked = manager.createBranchedSession(String(leafId));

      expect(forked, '前提：分叉必须真的产生新文件').toBeTruthy();
      expect(
        resolve(forked!).startsWith(resolve(ceoDir) + '/') ||
          resolve(forked!).startsWith(resolve(ceoDir) + '\\'),
        `分叉文件跑到了源目录之外：${forked}\n  源目录：${ceoDir}\n` +
          '  ⇒ 上游 ≥1.8.0 的默认行为回来了：ClawDao 侧 getSessionFile(key) 找不到它。',
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('⭐⭐ 反向自证：不传 sessionDir 时（1.10.0 的新默认）分叉**确实**会跑出源目录', () => {
    // ⚠️ 这条是上面那条的「牙齿」：如果上游哪天把默认改回「源文件所在目录」，
    //   上面那条会恒真，而本条会红 ⇒ 提醒我们 `openSessionFile` 可以简化。
    //   （它现在红/绿都是**事实登记**，不是断言失败。）
    const root = mkdtempSync(join(tmpdir(), 'clawdao-session-open-neg-'));
    try {
      const ceoDir = join(root, 'sessions', 'ceo');
      const projectCwd = join(root, 'some-project');
      const created = SessionManager.create(projectCwd, ceoDir);
      created.appendMessage({
        role: 'user',
        content: [{ type: 'text', text: 'hello' }],
      } as never);
      const sourceFile = (created as unknown as { sessionFile: string }).sessionFile;
      const leafId = created.getLeafId();

      const manager = SessionManager.open(sourceFile); // ← 故意**不**传 sessionDir
      const forked = manager.createBranchedSession(String(leafId));

      const inSourceDir = forked
        ? resolve(forked).startsWith(resolve(ceoDir))
        : false;
      // 事实登记：1.10.0 下应当为 false（跑出去了）。
      expect({ forkedOutsideSourceDir: forked ? !inSourceDir : null }).toEqual({
        forkedOutsideSourceDir: true,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('session-open · 单一机制', () => {
  test('⚠️ 破坏点：src/server 下除 session-open.ts 外不许再有 SessionManager.open( 调用点', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          walk(full);
        } else if (entry.name.endsWith('.ts')) {
          if (entry.name === 'session-open.ts') continue;
          const stripped = stripComments(readFileSync(full, 'utf-8'));
          if (/SessionManager\.open\s*\(/.test(stripped)) {
            offenders.push(full.slice(SERVER_DIR.length + 1));
          }
        }
      }
    };
    walk(SERVER_DIR);

    expect(offenders).toEqual([]);
  });
});
