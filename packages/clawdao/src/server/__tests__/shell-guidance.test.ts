/**
 * shell-guidance.test.ts — v1.0.34 / fix-56
 *
 * 两件事：
 *   ① 提示词本身冻结关键短语（临时脚本放项目内 / `bun --no-install` /
 *      超时不要原样重试 / 显式传 timeout）—— 改文案必须同步改守卫；
 *   ② 接线：`SHELL_COMMAND_HYGIENE_NOTE` 必须真的拼进 `effSystemPrompt`
 *      （只定义不接线 = 模型永远看不到，本次 bug 的老路）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SHELL_COMMAND_HYGIENE_NOTE } from '../shell-guidance';
import { TEMP_DIR_NAMES, CLEANABLE_MARKER } from '../workspace-hygiene';
import { stripComments } from './helpers/strip-comments';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('SHELL_COMMAND_HYGIENE_NOTE 内容', () => {
  test('四个关键行为准则必须都在（逐字字面量）', () => {
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('scripts/_scratch/');
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('bun --no-install');
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('不要原样重试');
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('timeout');
  });

  test('说明「为什么」而不是只给禁令（/tmp + bun 自动安装）', () => {
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('/tmp');
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('自动安装');
  });

  // ⭐ v1.0.38 / plan 168 W4 —— 中间产物 / 归档提示必须真的在（字面量冻结）。
  test('⭐ plan 168：中间产物白名单 + 可清理标记 + 归档提示都在', () => {
    for (const name of TEMP_DIR_NAMES) {
      expect(SHELL_COMMAND_HYGIENE_NOTE).toContain(`\`${name}/\``);
    }
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain(CLEANABLE_MARKER);
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('自动清理');
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('自动归档');
    expect(SHELL_COMMAND_HYGIENE_NOTE).toContain('projects/<项目名>/outputs/');
  });

  // ⭐ 单一机制：提示词里的目录名必须来自 workspace-hygiene 的同一份常量。
  test('⭐ 提示词与清理器共用同一份白名单（不许各写一份）', () => {
    const src = stripComments(readFileSync(join(SERVER, 'shell-guidance.ts'), 'utf-8'));
    expect(src).toContain("from './workspace-hygiene'");
    // 反向判据：提示词里不许出现写死的白名单数组字面量。
    expect(src).not.toMatch(/TEMP_DIR_NAMES\s*=\s*\[/);
  });
});

describe('接线守卫 —— 提示词必须真的进 system prompt', () => {
  test('pi-runtime 的 effSystemPrompt 拼了 SHELL_COMMAND_HYGIENE_NOTE', () => {
    const src = stripComments(readFileSync(join(SERVER, 'pi-runtime.ts'), 'utf-8'));
    const start = src.indexOf('const effSystemPrompt');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('\n', src.indexOf(';', start));
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body).toContain('SHELL_COMMAND_HYGIENE_NOTE');
    // 两个分支（有 systemPrompt / 无）都要带 —— 单分支漏掉会让某类会话裸奔
    expect(body.split('SHELL_COMMAND_HYGIENE_NOTE').length - 1).toBe(2);
  });
});
