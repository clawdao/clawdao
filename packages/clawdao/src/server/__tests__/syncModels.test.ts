/**
 * syncModels.test.ts — Plan 037-B models.json config bridge coverage.
 *
 *   - writes providers into models.json per the SDK ProviderConfigSchema
 *   - merges with pre-existing hand-written providers (unknown ids kept)
 *   - removes previously-synced ids absent from the new push
 *     (models.sync-state.json diff)
 *   - hot-reloads via runtime.reloadConfig() so getModel() sees the new
 *     model without a sidecar restart
 *
 * Hermetic: everything runs against a mkdtemp config home with an
 * injected ModelRuntime bound to that temp dir (allowModelNetwork:
 * false) — the real `~/.clawdao/` is never touched.
 *
 * Run with `bun test src/__tests__/syncModels.test.ts` from the
 * agent-server root.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { syncModelsJson } from '../pi-runtime';

let dir: string;
let runtime: ModelRuntime;
let savedPiOffline: string | undefined;

function readModelsJson(): { providers: Record<string, any> } {
  return JSON.parse(readFileSync(join(dir, 'models.json'), 'utf-8'));
}

function readSyncState(): { providers: string[] } {
  return JSON.parse(readFileSync(join(dir, 'models.sync-state.json'), 'utf-8'));
}

beforeAll(async () => {
  savedPiOffline = process.env.PI_OFFLINE;
  process.env.PI_OFFLINE = '1';
  dir = mkdtempSync(join(tmpdir(), 'clawdao-sync-models-'));
  runtime = await ModelRuntime.create({
    authPath: join(dir, 'auth.json'),
    modelsPath: join(dir, 'models.json'),
    allowModelNetwork: false,
  });
});

afterAll(() => {
  if (savedPiOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedPiOffline;
  rmSync(dir, { recursive: true, force: true });
});

describe('syncModelsJson', () => {
  test('writes providers into models.json per the SDK schema + sync-state', async () => {
    const result = await syncModelsJson(
      [
        {
          id: 'custom-p',
          name: 'Custom P',
          baseUrl: 'https://api.example.com/v1',
          api: 'anthropic-messages',
          models: [
            { id: 'm1', name: 'M1', contextWindow: 64_000, maxTokens: 8_192 },
            { id: 'm2', api: 'openai-completions', baseUrl: 'https://alt.example.com/v1' },
          ],
        },
      ],
      { configHome: dir, runtime },
    );
    expect(result.providers).toBe(1);

    const written = readModelsJson();
    const entry = written.providers['custom-p'];
    expect(entry.name).toBe('Custom P');
    expect(entry.baseUrl).toBe('https://api.example.com/v1');
    expect(entry.api).toBe('anthropic-messages');
    // Model-level fields; provider-level api is inherited per model by
    // the bridge (the SDK requires an api per model).
    //
    // ⭐ `input` 是**必须显式写**的字段：留空会被 SDK 的 `modelFromJson`
    //   （`definition.input ?? ["text"]`）伪造成纯文本 ⇒ 用户附的图片被
    //   **静默丢弃**。`custom-p` 不在 pi-ai 内置目录里（无能力元数据）
    //   ⇒ fail-open。见 `pi-chat-utils.resolveSyncedModelInput`。
    expect(entry.models[0]).toEqual({
      id: 'm1',
      name: 'M1',
      api: 'anthropic-messages',
      contextWindow: 64_000,
      maxTokens: 8_192,
      input: ['text', 'image'],
    });
    expect(entry.models[1]).toEqual({
      id: 'm2',
      api: 'openai-completions',
      baseUrl: 'https://alt.example.com/v1',
      input: ['text', 'image'],
    });

    expect(readSyncState().providers).toEqual(['custom-p']);
  });

  test('defaults model api to openai-completions when neither model nor provider sets one', async () => {
    await syncModelsJson(
      [
        {
          id: 'custom-p',
          baseUrl: 'http://localhost:11434/v1',
          models: [{ id: 'llama-3-8b' }],
        },
      ],
      { configHome: dir, runtime },
    );
    const entry = readModelsJson().providers['custom-p'];
    // No provider-level api written (renderer didn't pick a protocol)…
    expect(entry.api).toBeUndefined();
    // …but every model carries the OpenAI-compatible default so the SDK
    // provider-composer doesn't reject the entry.
    expect(entry.models[0].api).toBe('openai-completions');
  });

  test('merges with pre-existing hand-written providers (unknown ids preserved)', async () => {
    // Simulate a user hand-editing models.json alongside the managed set.
    const current = readModelsJson();
    current.providers['hand-written'] = {
      baseUrl: 'http://192.168.1.10:8000/v1',
      models: [{ id: 'h1', api: 'openai-completions' }],
    };
    writeFileSync(join(dir, 'models.json'), JSON.stringify(current, null, 2), 'utf-8');

    await syncModelsJson(
      [
        {
          id: 'custom-p',
          baseUrl: 'http://localhost:11434/v1',
          models: [{ id: 'llama-3-8b' }],
        },
      ],
      { configHome: dir, runtime },
    );

    const written = readModelsJson();
    expect(written.providers['hand-written']).toEqual({
      baseUrl: 'http://192.168.1.10:8000/v1',
      models: [{ id: 'h1', api: 'openai-completions' }],
    });
    expect(written.providers['custom-p']).toBeDefined();
  });

  test('removes previously-synced ids absent from the new push (sync-state diff)', async () => {
    // Last push (tests above) synced 'custom-p'; this push replaces the
    // set with 'other-p' — custom-p must be deleted, hand-written kept.
    await syncModelsJson(
      [
        {
          id: 'other-p',
          baseUrl: 'https://other.example.com/v1',
          models: [{ id: 'o1' }],
        },
      ],
      { configHome: dir, runtime },
    );

    const written = readModelsJson();
    expect(written.providers['custom-p']).toBeUndefined();
    expect(written.providers['other-p']).toBeDefined();
    expect(written.providers['hand-written']).toBeDefined();
    expect(readSyncState().providers).toEqual(['other-p']);
  });

  test('reloadConfig makes the synced model visible via getModel without restart', async () => {
    await syncModelsJson(
      [
        {
          id: 'hot-p',
          name: 'Hot P',
          baseUrl: 'https://hot.example.com/anthropic',
          api: 'anthropic-messages',
          models: [{ id: 'hm-1', contextWindow: 200_000, maxTokens: 16_000 }],
        },
      ],
      { configHome: dir, runtime },
    );

    const model = runtime.getModel('hot-p', 'hm-1');
    expect(model).toBeDefined();
    expect(model?.provider).toBe('hot-p');
    expect(model?.api).toBe('anthropic-messages');
    expect(model?.baseUrl).toBe('https://hot.example.com/anthropic');
    expect(model?.contextWindow).toBe(200_000);
    expect(model?.maxTokens).toBe(16_000);
  });

  test('missing models.json / sync-state on first sync is treated as empty', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'clawdao-sync-fresh-'));
    try {
      expect(existsSync(join(fresh, 'models.json'))).toBe(false);
      const result = await syncModelsJson(
        [{ id: 'p1', baseUrl: 'http://x/v1', models: [{ id: 'a' }] }],
        { configHome: fresh }, // no runtime injected → reload skipped
      );
      expect(result.providers).toBe(1);
      expect(readFileSync(join(fresh, 'models.json'), 'utf-8')).toContain('"p1"');
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});
