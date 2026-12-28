/**
 * `services/modelPackage.ts` 的守卫 —— plan 150 F5 / plan 151。
 *
 * ⭐ 钉住两件事：
 *   ① **既有 FunASR 包**（自带 `config.json`，里面是 launcher 形态的 `easyServer`）
 *      ⇒ 仍然走「桥接脚本 + `${PORT}`」契约（别回归）；
 *   ② ⭐ **条目显式声明了带 `${PORT}` 的 `easyServer`**（ClawDao 自管运行时）
 *      ⇒ **尊重这份声明**（入口是自管 venv 里的 python 绝对路径）。
 *
 * ⭐ 这条②是 plan 151 的关键：SenseVoice 的运行时是 ClawDao 自己建的
 *   ⇒ 入口不是 `_aienv/bin/python` ⇒ 覆盖它就起不来。
 */
import { describe, expect, it } from 'vitest';

import { toModelPackage, resolveBridgeScript } from '../modelPackage';
import type { ModelEntry } from '../llm';

function entry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'local-stt-funasr模型-1',
    name: 'FunASR模型',
    title: 'FunASR模型',
    version: '1.1.0',
    type: 'stt',
    category: 'local',
    models: ['paraformer'],
    defaultModel: 'paraformer',
    functions: ['asr'],
    enabled: true,
    localPath: '/models/ddn-hub-funasr-osx-arm64-v1.1.0',
    configJson: { name: 'server-funasr', functions: ['asr'] },
    ...overrides,
  } as ModelEntry;
}

describe('toModelPackage —— 既有 FunASR 包', () => {
  it('⭐① 不带 ${PORT} 的 easyServer ⇒ 用「桥接脚本 + ${PORT}」契约', () => {
    const pkg = toModelPackage(
      entry({
        configJson: {
          name: 'server-funasr',
          functions: ['asr'],
          // ⭐ 既有包自带的是 launcher 形态（参数是 ${CONFIG}，不是 ${PORT}）
          easyServer: {
            entry: 'launcher',
            entryArgs: ['-u', '-m', 'aigcpanelrun', '${CONFIG}'],
          },
        },
      }),
    );

    expect(pkg).not.toBeNull();
    expect(pkg!.config.easyServer?.entry).toBe('_aienv/bin/python');
    expect(pkg!.config.easyServer?.entryArgs).toContain('${PORT}');
  });

  it('⭐ 默认桥接脚本是 paraformer 那份（funasr_http_bridge.py）', () => {
    expect(resolveBridgeScript(entry())).toBe('funasr_http_bridge.py');
  });
});

describe('toModelPackage —— 自管运行时（plan 151）', () => {
  it('⭐⭐ 条目显式声明带 ${PORT} 的 easyServer ⇒ 尊重它（别覆盖）', () => {
    const declared = {
      entry: '/app/runtimes/stt/venv/bin/python',
      entryArgs: [
        '/app/models/stt/bridge/funasr_sensevoice_onnx_bridge.py',
        '--model-dir',
        '/app/models/stt/sensevoice',
        '--port',
        '${PORT}',
      ],
      envs: [],
    };
    const pkg = toModelPackage(
      entry({
        id: 'local-stt-sensevoice',
        name: 'SenseVoiceSmall',
        configJson: {
          name: 'local-stt-sensevoice',
          functions: ['asr'],
          bridgeScript: 'funasr_sensevoice_onnx_bridge.py',
          easyServer: declared,
        },
      }),
    );

    expect(pkg).not.toBeNull();
    expect(pkg!.config.easyServer?.entry).toBe(declared.entry);
    expect(pkg!.config.easyServer?.entryArgs).toEqual(declared.entryArgs);
    // ⚠️ 最关键：端口占位符**必须还在** ⇒ F1 的端口归属判据才成立。
    expect(pkg!.config.easyServer?.entryArgs?.join(' ')).toContain('${PORT}');
  });

  it('⭐⭐⭐ 没有 configJson / localPath ⇒ 不能当模型包启动', () => {
    expect(toModelPackage(entry({ configJson: undefined }))).toBeNull();
    expect(toModelPackage(entry({ localPath: undefined }))).toBeNull();
  });
});
