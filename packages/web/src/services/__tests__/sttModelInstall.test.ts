/**
 * `services/sttModelInstall.ts` 的守卫 —— plan 150 F5 / plan 151。
 *
 * ⭐ 钉住的是「**结果映射**」这一层契约：
 *   ① sidecar 回 ok ⇒ 判别联合的 `ok:true` 分支**字段齐全**
 *      （`pythonPath` / `modelDir` / `bridgeScript`）⇒ 调用方不必判空；
 *   ② sidecar 回失败 ⇒ **原样透出**人话 error + errorCode；
 *   ③ invoke 抛错 / 回的不是预期形状 ⇒ 也必须给**人话**（不抛给 UI）。
 *
 * sidecar 调用被 mock 掉 ⇒ 这一层不碰网络、不碰文件系统。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../tauri', () => ({ invoke }));

import { installSttModel } from '../sttModelInstall';

beforeEach(() => {
  invoke.mockReset();
});

describe('installSttModel —— 成功', () => {
  it('G1 ⭐ sidecar 回 ok ⇒ 字段齐全 + 一句人话', async () => {
    invoke.mockResolvedValue({
      ok: true,
      pythonPath: '/app/runtimes/stt/venv/bin/python',
      modelDir: '/app/models/stt',
      bridgeScript: '/app/models/stt/bridge/funasr_sensevoice_onnx_bridge.py',
      installedModels: ['iic/SenseVoiceSmall-onnx'],
    });

    const res = await installSttModel();

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('unreachable');
    expect(res.pythonPath).toBe('/app/runtimes/stt/venv/bin/python');
    expect(res.modelDir).toBe('/app/models/stt');
    expect(res.bridgeScript).toBe('/app/models/stt/bridge/funasr_sensevoice_onnx_bridge.py');
    expect(res.installedModels).toEqual(['iic/SenseVoiceSmall-onnx']);
    expect(res.message).toContain('已就绪');
    expect(invoke).toHaveBeenCalledWith('aigc_install_stt_model');
  });

  it('G2 sidecar 没给 installedModels ⇒ 空数组（调用方不必判空）', async () => {
    invoke.mockResolvedValue({
      ok: true,
      pythonPath: '/p/python',
      modelDir: '/p',
      bridgeScript: '/p/bridge.py',
    });
    const res = await installSttModel();
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('unreachable');
    expect(res.installedModels).toEqual([]);
  });
});

describe('installSttModel —— 失败', () => {
  it('G3 ⭐ sidecar 回失败 ⇒ 原样透出人话 error + errorCode', async () => {
    invoke.mockResolvedValue({
      ok: false,
      errorCode: 'runtime_not_found',
      error: '没找到可用的 Python。装一个 Python 3.9+ 之后再点「下载并准备」。',
    });

    const res = await installSttModel();

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.errorCode).toBe('runtime_not_found');
    expect(res.message).toContain('没找到可用的 Python');
  });

  it('G4 invoke 抛错 ⇒ 人话，不把异常抛给 UI', async () => {
    invoke.mockRejectedValue(new Error('sidecar 没起来'));
    const res = await installSttModel();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.message).toContain('本地语音模型准备失败');
    expect(res.message).toContain('sidecar 没起来');
  });

  it('G5 回的不是预期形状 ⇒ 人话兜底', async () => {
    invoke.mockResolvedValue({ webMode: true, available: false, error: 'nope' });
    const res = await installSttModel();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.message.length).toBeGreaterThan(0);
  });

  it('G6 ⭐⭐ 回 ok 但**缺路径** ⇒ 当失败处理（不能返回一个空路径）', async () => {
    invoke.mockResolvedValue({ ok: true });
    const res = await installSttModel();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.errorCode).toBe('install_incomplete');
  });

  it('G7 ⭐⭐ 缺**桥接脚本**路径 ⇒ 也当失败（少一个就起不来）', async () => {
    invoke.mockResolvedValue({ ok: true, pythonPath: '/p/python', modelDir: '/p' });
    const res = await installSttModel();
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.errorCode).toBe('install_incomplete');
  });
});
