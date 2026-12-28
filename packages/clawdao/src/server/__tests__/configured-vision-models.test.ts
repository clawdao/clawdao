/**
 * configured-vision-models.test.ts —— 「本机已配密钥 + 声明能读图」的模型清单。
 *
 * 用户批注 #4 要的是「用已有密钥直调视觉模型，而不是当最后兜底」。
 * 「直调」要能落地，前提是**说得出调哪个** ⇒ 本模块从两份已有配置里
 * 挑出来（`models.json` 的 `input` + `auth.json` 的 provider 凭据）。
 *
 * ⚠️ 零模型名硬编码：判据只看「声明含 image」+「provider 有凭据」。
 * ⚠️ 读不到就返回 `[]`（这条信息只用于把提示写具体，不该让回合失败）。
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeProviderKey,
  readConfiguredVisionModels,
  selectConfiguredVisionModels,
  selectSpeechOnlyProviders,
} from '../configured-vision-models';

describe('normalizeProviderKey —— 同一个 provider 的不同写法归一', () => {
  test('大小写 / 括号 / 下划线 / 短横都被抹平', () => {
    expect(normalizeProviderKey('MiniMax(CN)')).toBe('minimaxcn');
    expect(normalizeProviderKey('minimax-cn')).toBe('minimaxcn');
    expect(normalizeProviderKey('minimax_cn')).toBe('minimaxcn');
    expect(normalizeProviderKey('')).toBe('');
  });
});

describe('selectConfiguredVisionModels —— 纯函数判据', () => {
  const modelsJson = {
    providers: {
      'minimax-cn': {
        models: [
          { id: 'vision-ok', input: ['text', 'image'] },
          { id: 'text-only', input: ['text'] },
          { id: 'no-input' },
        ],
      },
      deepseek: { models: [{ id: 'ds-vision', input: ['text', 'image'] }] },
      other: { models: [{ id: 'orphan-vision', input: ['text', 'image'] }] },
    },
  };

  test('⭐ 只挑「声明含 image」且「provider 有凭据」的', () => {
    const out = selectConfiguredVisionModels(
      modelsJson,
      new Set([normalizeProviderKey('minimax-cn'), normalizeProviderKey('deepseek')]),
    );
    expect(out).toEqual([
      { provider: 'minimax-cn', id: 'vision-ok' },
      { provider: 'deepseek', id: 'ds-vision' },
    ]);
  });

  test('provider 没凭据 ⇒ 不列（没密钥就谈不上「直调」）', () => {
    const out = selectConfiguredVisionModels(modelsJson, new Set([]));
    expect(out).toEqual([]);
  });

  test('声明纯文本 / 没声明 ⇒ 不列（不许把纯文本模型当视觉模型推出去）', () => {
    const out = selectConfiguredVisionModels(
      modelsJson,
      new Set([normalizeProviderKey('minimax-cn')]),
    );
    expect(out.map((m) => m.id)).toEqual(['vision-ok']);
  });

  test('脏数据不炸（null / 非对象 / 缺字段）', () => {
    expect(selectConfiguredVisionModels(null, new Set(['x']))).toEqual([]);
    expect(selectConfiguredVisionModels({ providers: null }, new Set(['x']))).toEqual([]);
    expect(
      selectConfiguredVisionModels(
        { providers: { x: { models: [null, 42, { id: 3 }] } } },
        new Set(['x']),
      ),
    ).toEqual([]);
  });

  test('excludeProviders ⇒ 整个 provider 不列（语音识别条目不是视觉模型）', () => {
    const json = {
      providers: {
        'minimax-cn': { models: [{ id: 'vision-ok', input: ['text', 'image'] }] },
        funasr: { models: [{ id: 'asr', input: ['text', 'image'] }] },
      },
    };
    const creds = new Set([normalizeProviderKey('minimax-cn'), 'funasr']);
    expect(selectConfiguredVisionModels(json, creds).map((m) => `${m.provider}/${m.id}`)).toEqual([
      'minimax-cn/vision-ok',
      'funasr/asr',
    ]);
    expect(selectConfiguredVisionModels(json, creds, new Set(['funasr'])).map((m) => m.id)).toEqual([
      'vision-ok',
    ]);
  });
});

describe('selectSpeechOnlyProviders —— 从别名表识别「纯语音识别」的 provider', () => {
  test('条目 id 全是 local-stt- 前缀 ⇒ 排除；混合的 provider 不排除', () => {
    const out = selectSpeechOnlyProviders({
      providers: {
        funasr: { entryIds: ['local-stt-funasr模型-1794147338835'] },
        sensevoice: { entryIds: ['local-stt-sensevoice'] },
        'minimax-cn': { entryIds: ['api-llm-minimax-(cn)-1794460061762'] },
        mixed: { entryIds: ['local-stt-x', 'api-llm-y'] },
        noEntryIds: { names: ['n'] },
      },
    });
    expect([...out].sort()).toEqual(['funasr', 'sensevoice']);
  });

  test('别名表缺失 / 脏数据 ⇒ 空集（不排除任何 provider）', () => {
    expect(selectSpeechOnlyProviders(undefined).size).toBe(0);
    expect(selectSpeechOnlyProviders({ providers: null }).size).toBe(0);
    expect(selectSpeechOnlyProviders({ providers: { x: { entryIds: 'local-stt-a' } } }).size).toBe(0);
    expect(selectSpeechOnlyProviders({ providers: { x: { entryIds: [] } } }).size).toBe(0);
  });
});

describe('readConfiguredVisionModels —— 读真实配置（临时目录）', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'clawdao-vision-models-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('⭐ models.json + auth.json 都存在 ⇒ 列出可直调的视觉模型', () => {
    writeFileSync(
      join(dir, 'models.json'),
      JSON.stringify({
        providers: {
          'minimax-cn': { models: [{ id: 'vision-ok', input: ['text', 'image'] }] },
        },
      }),
    );
    writeFileSync(
      join(dir, 'auth.json'),
      JSON.stringify({ 'MiniMax (CN)': { type: 'api_key', key: 'k' } }),
    );
    expect(readConfiguredVisionModels(dir)).toEqual([
      { provider: 'minimax-cn', id: 'vision-ok' },
    ]);
  });

  test('auth.json 缺失 ⇒ 空清单（不是崩溃）', () => {
    const empty = mkdtempSync(join(tmpdir(), 'clawdao-vision-models-empty-'));
    writeFileSync(
      join(empty, 'models.json'),
      JSON.stringify({ providers: { p: { models: [{ id: 'v', input: ['image'] }] } } }),
    );
    expect(readConfiguredVisionModels(empty)).toEqual([]);
    rmSync(empty, { recursive: true, force: true });
  });

  test('非法 JSON ⇒ 空清单（fail-soft）', () => {
    const bad = mkdtempSync(join(tmpdir(), 'clawdao-vision-models-bad-'));
    writeFileSync(join(bad, 'models.json'), '{ not json');
    writeFileSync(join(bad, 'auth.json'), JSON.stringify({ p: { key: 'k' } }));
    expect(readConfiguredVisionModels(bad)).toEqual([]);
    rmSync(bad, { recursive: true, force: true });
  });

  test('⭐ 真机复现：语音识别条目被 fail-open 标成含 image ⇒ 仍不列入视觉模型', () => {
    const dir2 = mkdtempSync(join(tmpdir(), 'clawdao-vision-models-stt-'));
    try {
      writeFileSync(
        join(dir2, 'models.json'),
        JSON.stringify({
          providers: {
            'minimax-cn': { models: [{ id: 'm-flash', input: ['text', 'image'] }] },
            funasr: { models: [{ id: 'asr', input: ['text', 'image'] }] },
            sensevoicesmall: { models: [{ id: 'SenseVoiceSmall', input: ['text', 'image'] }] },
          },
        }),
      );
      writeFileSync(
        join(dir2, 'auth.json'),
        JSON.stringify({ 'minimax-cn': { type: 'api_key', key: 'k' }, funasr: { key: 'k' }, sensevoicesmall: { key: 'k' } }),
      );
      // 没有别名表时（旧版本 sidecar / 手写目录）：维持旧行为，不排除。
      expect(readConfiguredVisionModels(dir2).map((m) => `${m.provider}/${m.id}`)).toEqual([
        'minimax-cn/m-flash',
        'funasr/asr',
        'sensevoicesmall/SenseVoiceSmall',
      ]);
      writeFileSync(
        join(dir2, 'models.aliases.json'),
        JSON.stringify({
          providers: {
            'minimax-cn': { entryIds: ['api-llm-minimax-(cn)-1794460061762'] },
            funasr: { entryIds: ['local-stt-funasr模型-1794147338835'] },
            sensevoicesmall: { entryIds: ['local-stt-sensevoice'] },
          },
        }),
      );
      expect(readConfiguredVisionModels(dir2)).toEqual([{ provider: 'minimax-cn', id: 'm-flash' }]);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});
