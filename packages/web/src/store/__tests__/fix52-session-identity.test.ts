/**
 * fix-52 守卫 G8/G9 —— 员工会话身份 + 新建会话的员工选择。
 *
 * 真机（2026-10-31）：
 *   ① 被派工的会话显示「该会话的员工数据缺失，无法发送消息」；
 *   ② 新建会话里明明选了 Alex + 应用，建完仍提示「请选择员工」。
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveSessionCharacterId } from '../sessionSlice';

const WEB_ROOT = resolve(__dirname, '../..');

/** 剥掉注释（静态判据必须先剥 —— 本仓同坑踩过多次）。 */
function stripComments(src: string): string {
  return src
    .split('\n')
    .map((line) => {
      const t = line.trimStart();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
      const m = line.match(/^(.*?)\s+\/\/.*$/);
      return m ? m[1] : line;
    })
    .join('\n');
}

describe('G8 —— sidecar 建的员工会话不再「数据缺失」', () => {
  test('role=employee + ownerId ⇒ characterId = ownerId', () => {
    expect(
      resolveSessionCharacterId({ role: 'employee', ownerId: 'lisa' }, undefined),
    ).toBe('lisa');
  });

  test('本地绑定优先（兼容旧数据）', () => {
    expect(
      resolveSessionCharacterId(
        { role: 'employee', ownerId: 'lisa' },
        { characterId: 'jason' },
      ),
    ).toBe('jason');
  });

  test('CEO 会话 / 无身份 ⇒ null（不许把 CEO 当员工）', () => {
    expect(resolveSessionCharacterId({ role: 'ceo', ownerId: 'ceo' }, undefined)).toBeNull();
    expect(resolveSessionCharacterId({}, undefined)).toBeNull();
  });
});

describe('G9 —— 新建会话选了员工 ⇒ chip 必须显示（静态钉）', () => {
  const src = stripComments(
    readFileSync(resolve(WEB_ROOT, 'components/SessionPanel/index.tsx'), 'utf-8'),
  );

  test('「新建会话」把选中的角色写进 pending（不是只写 ref 就算）', () => {
    expect(src).toContain('pendingDraftCharacterRef.current = charId');
    expect(src).toContain('setDraftCharacterId(pendingDraftCharacterRef.current)');
  });

  test('draft 模式的 chip 用合并后的选择（主员工 + 额外员工）', () => {
    expect(src).toContain('? draftSelectedIds');
    expect(src).toContain('required={!!draftProjectId && draftSelectedIds.length === 0}');
    expect(src).toContain('!!draftProjectId && draftSelectedIds.length === 0 &&');
  });

  test('旧的不触发渲染的 `draftCharacterRef` 已退役', () => {
    expect(src).not.toContain('draftCharacterRef');
  });
});

describe('G8b —— CEO 会话不得被误判成「员工数据缺失」', () => {
  const src = stripComments(
    readFileSync(resolve(WEB_ROOT, 'components/SessionPanel/index.tsx'), 'utf-8'),
  );
  test('sessionEmployeeMissing 的判据显式排除 CEO 会话', () => {
    // 真机：`clawdao:ceo:<sid>` 在 SessionPanel 里也命中旧闸门
    // （没有 characterId / agentIds）⇒ 显示「该会话的员工数据缺失」。
    expect(src).toMatch(/sessionEmployeeMissing[\s\S]{0,400}!isCeoSessionId\(activeSession\.id\)/);
  });
});
