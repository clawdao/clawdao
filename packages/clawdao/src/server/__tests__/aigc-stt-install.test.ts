/**
 * `aigc_install_stt_model` 的守卫 —— plan 150 F5 / plan 151。
 *
 * ⭐ 四件事被钉住：
 *   ① **运行时**：找不到 / 建不起来 ⇒ `{ ok:false, errorCode, error }` + **人话**错误；
 *   ② **幂等**：模型已就位 ⇒ **跳过下载**（不重下 241 MB）；
 *   ③ **桥接脚本**：落位 + 内容对（HTTP 契约不变 ⇒ 前端零改动）；
 *   ④ **ONNX 后端**：桥接脚本用 `funasr_onnx`（不是 torch）且显式 `textnorm="withitn"`
 *      （默认 `woitn` ⇒ **没有标点**，真机实测过）。
 *
 * ⚠️ 本文件**绝不真的下载模型、绝不真的 pip install**：
 *   - 运行时用 `__setSttRuntimeOverrideForTests` 塞一个假的；
 *   - 下载用 `__setModelDownloadOverrideForTests` 换成假的。
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { aigcInstallSttModel } from '../commands/aigc-stt-install';
import { __setSttRuntimeOverrideForTests } from '../stt-runtime';
import {
  __setModelDownloadOverrideForTests,
  sttModelsReady,
  type ModelFileSpec,
} from '../stt-model-download';

/** ⭐ 契约：桥接脚本名。 */
const BRIDGE_SCRIPT = 'funasr_sensevoice_onnx_bridge.py';

/** 写一个「够大」的稀疏文件（不真占磁盘 ⇒ 判据「大小达标」能过）。 */
function writeSparseFile(path: string, bytes: number): void {
  const fd = openSync(path, 'w');
  ftruncateSync(fd, bytes);
  closeSync(fd);
}

/** 造一份「下好了的模型」（每个文件都写到期望大小以上 ⇒ 判为已就位）。 */
function writeReadyModels(root: string): void {
  const sv = join(root, 'sensevoice');
  const vad = join(root, 'vad');
  mkdirSync(sv, { recursive: true });
  mkdirSync(vad, { recursive: true });
  writeSparseFile(join(sv, 'model_quant.onnx'), 200 * 1024 * 1024);
  writeSparseFile(join(sv, 'tokens.json'), 300 * 1024);
  writeSparseFile(join(sv, 'am.mvn'), 10 * 1024);
  writeSparseFile(join(sv, 'config.yaml'), 1024);
  writeSparseFile(join(sv, 'chn_jpn_yue_eng_ko_spectok.bpe.model'), 300 * 1024);
  writeSparseFile(join(vad, 'model_quant.onnx'), 400 * 1024);
  writeSparseFile(join(vad, 'config.yaml'), 1024);
  writeSparseFile(join(vad, 'am.mvn'), 7 * 1024);
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-stt-install-'));
  tempDirs.push(dir);
  return dir;
}

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

beforeEach(() => {
  // 日志写在 appDataDir/logs/models 下 ⇒ 测试期间把它指到临时目录。
  process.env.CLAWDAO_APP_DATA_DIR = makeTempDir();
  // 运行时：塞一个假的「已就绪」。
  __setSttRuntimeOverrideForTests({
    ok: true,
    runtime: { python: '/fake/venv/bin/python', origin: 'self-managed', root: '/fake' },
  });
});

afterEach(() => {
  __setSttRuntimeOverrideForTests(null);
  __setModelDownloadOverrideForTests(null);
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('aigc_install_stt_model —— 运行时', () => {
  test('⭐⭐ 运行时不可用 ⇒ 人话错误 + 机器可读的 errorCode', async () => {
    __setSttRuntimeOverrideForTests({
      ok: false,
      errorCode: 'runtime_not_found',
      error: '没找到可用的 Python。装一个 Python 3.9+ 之后再试。',
    });
    const res = await aigcInstallSttModel({ modelRoot: makeTempDir() });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('runtime_not_found');
    expect(res.error).toContain('Python');
    expect(res.pythonPath).toBeUndefined();
  });

  test('⭐⭐⭐ 运行时建不起来 ⇒ errorCode 是 bootstrap_failed（不是 not_found）', async () => {
    __setSttRuntimeOverrideForTests({
      ok: false,
      errorCode: 'runtime_bootstrap_failed',
      error: '本地语音运行环境准备失败：pip 超时',
    });
    const res = await aigcInstallSttModel({ modelRoot: makeTempDir() });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('runtime_bootstrap_failed');
    expect(res.error).toContain('pip 超时');
  });
});

describe('aigc_install_stt_model —— 幂等', () => {
  test('⭐⭐⭐ 模型已就位 ⇒ **不下载** + 桥接脚本落位', async () => {
    const root = makeTempDir();
    writeReadyModels(root);

    let downloadCalls = 0;
    __setModelDownloadOverrideForTests(async (_specs: ModelFileSpec[], _dir: string) => {
      downloadCalls++;
      return { ok: true };
    });

    const res = await aigcInstallSttModel({ modelRoot: root });

    expect(res.ok).toBe(true);
    expect(downloadCalls).toBe(0); // ⭐ 没下
    expect(existsSync(join(root, 'bridge', BRIDGE_SCRIPT))).toBe(true);
  });

  test('⭐ 模型没就位 ⇒ 会下载（并把两个目录分开落）', async () => {
    const root = makeTempDir();
    const dirs: string[] = [];
    __setModelDownloadOverrideForTests(async (_specs: ModelFileSpec[], dir: string) => {
      dirs.push(dir);
      return { ok: true };
    });

    const res = await aigcInstallSttModel({ modelRoot: root });

    expect(res.ok).toBe(true);
    expect(dirs.length).toBe(2);
    // ⚠️ 同名文件（model_quant.onnx / config.yaml）必须分到两个目录
    expect(new Set(dirs).size).toBe(2);
  });

  test('⭐ 下载失败 ⇒ errorCode=download_failed + 人话原因', async () => {
    const root = makeTempDir();
    __setModelDownloadOverrideForTests(async () => ({
      ok: false,
      error: '下载 iic/SenseVoiceSmall-onnx/model_quant.onnx 失败：HTTP 502',
    }));

    const res = await aigcInstallSttModel({ modelRoot: root });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('download_failed');
    expect(res.error).toContain('HTTP 502');
  });
});

describe('aigc_install_stt_model —— 桥接脚本', () => {
  test('⭐⭐ 内容与既有 HTTP 契约一致（前端零改动）', async () => {
    const root = makeTempDir();
    writeReadyModels(root);
    __setModelDownloadOverrideForTests(async () => ({ ok: true }));

    const res = await aigcInstallSttModel({ modelRoot: root });
    expect(res.ok).toBe(true);

    const source = await Bun.file(join(root, 'bridge', BRIDGE_SCRIPT)).text();
    expect(source).toContain('"/asr"');
    expect(source).toContain('"status": "ok"');
    expect(source).toContain('--port');
    expect(source).toContain('--model-dir');
  });

  test('⭐⭐⭐ 用 ONNX 后端（不是 torch）+ 显式 textnorm="withitn"（标点守卫）', async () => {
    const root = makeTempDir();
    writeReadyModels(root);
    __setModelDownloadOverrideForTests(async () => ({ ok: true }));

    await aigcInstallSttModel({ modelRoot: root });
    const source = await Bun.file(join(root, 'bridge', BRIDGE_SCRIPT)).text();

    // ⭐ ONNX 后端
    expect(source).toContain('from funasr_onnx import SenseVoiceSmall');
    expect(source).not.toContain('from funasr import AutoModel');
    // ⭐ 标点：默认的 woitn 没有标点 ⇒ 必须显式 withitn
    expect(source).toContain('textnorm="withitn"');
  });

  test('⭐ 返回值带齐前端要用的三个路径', async () => {
    const root = makeTempDir();
    writeReadyModels(root);
    __setModelDownloadOverrideForTests(async () => ({ ok: true }));

    const res = await aigcInstallSttModel({ modelRoot: root });

    expect(res.ok).toBe(true);
    expect(res.pythonPath).toBe('/fake/venv/bin/python');
    expect(res.modelDir).toBe(root);
    expect(res.bridgeScript).toBe(join(root, 'bridge', BRIDGE_SCRIPT));
    expect(res.installedModels).toContain('iic/SenseVoiceSmall-onnx');
  });
});

describe('sttModelsReady —— 「下全了没」判据', () => {
  test('⭐⭐ 目录非空但文件**残缺** ⇒ 不算就绪（plan 150 §1.5 B 的坑）', () => {
    const root = makeTempDir();
    const sv = join(root, 'sensevoice');
    mkdirSync(sv, { recursive: true });
    // 非空，但 model_quant.onnx 只有 1 字节（中断的形态）
    writeFileSync(join(sv, 'model_quant.onnx'), 'x');
    writeFileSync(join(sv, 'tokens.json'), 'x');
    writeFileSync(join(sv, 'am.mvn'), 'x');
    writeFileSync(join(sv, 'config.yaml'), 'x');
    writeFileSync(join(sv, 'chn_jpn_yue_eng_ko_spectok.bpe.model'), 'x');

    expect(sttModelsReady(join(root, 'sensevoice'), join(root, 'vad'))).toBe(false);
  });

  test('⭐⭐ 文件都达标 ⇒ 就绪', () => {
    const root = makeTempDir();
    writeReadyModels(root);
    expect(sttModelsReady(join(root, 'sensevoice'), join(root, 'vad'))).toBe(true);
  });
});
