/**
 * runtimePrefsComputerUse.test.ts —— plan 197 §24
 *
 * 「电脑操控」开关经过 `ChatRuntimePrefs` → 本轮 prefs → sidecar 请求体
 * 的**逐字段**契约：默认不落字段（sidecar 默认剥离），显式关闭必须落
 * `allowComputerUse: false`，显式打开落 `true`。
 */
import { describe, expect, it } from 'vitest';
import {
  resolveTurnRuntimePrefs,
  runtimePrefsBodyFields,
} from '../agent-server-turn-options';

describe('allowComputerUse prefs', () => {
  it('会话级与本轮级都没提 ⇒ 不落字段（sidecar 默认关）', () => {
    const prefs = resolveTurnRuntimePrefs({});
    expect(prefs.allowComputerUse).toBeUndefined();
    expect('allowComputerUse' in runtimePrefsBodyFields(prefs)).toBe(false);
  });

  it('本轮覆盖会话级（true 逐轮生效，不污染下一轮）', () => {
    const on = resolveTurnRuntimePrefs({ allowComputerUse: false }, { allowComputerUse: true });
    expect(on.allowComputerUse).toBe(true);
    expect(runtimePrefsBodyFields(on)).toMatchObject({ allowComputerUse: true });

    const off = resolveTurnRuntimePrefs({ allowComputerUse: false }, undefined);
    expect(off.allowComputerUse).toBe(false);
    expect(runtimePrefsBodyFields(off)).toMatchObject({ allowComputerUse: false });
  });
});
