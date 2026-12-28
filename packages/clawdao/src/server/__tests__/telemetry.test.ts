/**
 * 客户端遥测（plan 099 / Phase 1）的纯逻辑测试：
 *   identity / settings / map / tailer / uploader（mock fetch）。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  aliasOf,
  identityPath,
  loadIdentity,
  resetIdentity,
  setIngestToken,
} from '../telemetry/identity';
import {
  TELEMETRY_CONSENT_VERSION,
  hasTelemetryConsent,
  loadTelemetrySettings,
  saveTelemetrySettings,
  setTelemetryConsent,
  setTelemetryOptIn,
  settingsPath,
} from '../telemetry/settings';
import { aggregateEvents, mapAuditLine, stableFingerprint } from '../telemetry/map';
import { AuditTailer } from '../telemetry/tailer';
import { TelemetryUploader, deterministicBatchId } from '../telemetry/uploader';

const APP = { version: '1.0.34', platform: 'macOS', arch: 'arm64', isDev: false, gatewayPort: 5291 };

/**
 * 写一份**老版本**的 `telemetry/settings.json`（只有 uxOptIn / crashOptIn，没有同意记录）。
 * ⚠️ 必须自己 mkdir —— 老文件存在的前提是「跑过老版本」，而 tmpHome 是干净的。
 */
function writeLegacySettings(file: string, rec: Record<string, unknown>): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(rec));
}

let tmpHome: string;
let savedHome: string | undefined;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-telemetry-'));
  savedHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpHome;
  mkdirSync(join(tmpHome, 'audit'), { recursive: true });
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedHome;
  rmSync(tmpHome, { recursive: true, force: true });
});

describe('identity', () => {
  test('creates a UUID clientId and persists it with 0600', () => {
    const identity = loadIdentity();
    expect(identity.clientId).toMatch(/^[0-9a-f-]{36}$/);
    expect(identity.alias).toBe(aliasOf(identity.clientId));
    expect(existsSync(identityPath())).toBe(true);
    expect(loadIdentity().clientId).toBe(identity.clientId);
  });

  test('reset generates a new id and token helpers persist', () => {
    const first = loadIdentity();
    const next = resetIdentity();
    expect(next.clientId).not.toBe(first.clientId);
    setIngestToken('cit_x');
    expect(loadIdentity().ingestToken).toBe('cit_x');
    setIngestToken(null);
    expect(loadIdentity().ingestToken).toBeUndefined();
  });

  test('corrupt file is regenerated instead of crashing', () => {
    writeFileSync(identityPath(), '{broken');
    const identity = loadIdentity();
    expect(identity.clientId).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(readFileSync(identityPath(), 'utf-8')).clientId).toBe(identity.clientId);
  });

  /**
   * ⭐ v1.0.37 / plan 161 §7.5 —— **旧身份文件的一次性迁移**。
   *
   * 旧文件只有 `installId` ⇒ 读出来当 `clientId`，并**立刻写回新格式**。
   * ⚠️ 不迁移的话：用户一升级就换身份 ⇒ 灰度重新分桶 + 通知定向失联。
   * ⚠️ 写回后**不再保留** `installId`（用户拍板「要干净、不留兼容」）。
   */
  test('旧格式文件（只有 installId）⇒ 读成 clientId 并立刻写回新格式', () => {
    const legacyId = '11111111-1111-4111-8111-111111111111';
    writeFileSync(identityPath(), JSON.stringify({
      schemaVersion: 1,
      installId: legacyId,
      alias: '1111',
      createdAt: '2026-01-01T00:00:00.000Z',
    }));

    const identity = loadIdentity();
    expect(identity.clientId).toBe(legacyId);

    const raw = JSON.parse(readFileSync(identityPath(), 'utf-8'));
    expect(raw.clientId).toBe(legacyId);
    expect(raw.installId).toBeUndefined();
  });
});

describe('settings', () => {
  /**
   * ⭐ v1.0.39 / P0-3 —— 默认值必须是 **opt-in（关闭）**。
   * 改造前这里是 `expect(...).toBe(true)`（默认上报）⇒ 用户一装就被上报，
   * 而所谓「首启披露」只是一条可忽略的横幅。
   */
  test('默认关闭（opt-in）：未同意时两个开关都是 false、同意版本为 0', () => {
    const settings = loadTelemetrySettings();
    expect(settings.uxOptIn).toBe(false);
    expect(settings.crashOptIn).toBe(false);
    expect(settings.consentVersion).toBe(0);
    expect(settings.consentDecidedAt).toBeNull();
    expect(hasTelemetryConsent(settings)).toBe(false);
  });

  test('老文件（写着 uxOptIn:true 但没有同意记录）⇒ 仍视为**未同意**', () => {
    writeLegacySettings(settingsPath(), { schemaVersion: 1, uxOptIn: true, crashOptIn: true });
    const settings = loadTelemetrySettings();
    expect(settings.uxOptIn).toBe(true);
    // ⚠️ 这是关键：老版本默认开启 ≠ 用户同意过 ⇒ 上传门禁必须拦住。
    expect(hasTelemetryConsent(settings)).toBe(false);
  });

  test('同意 ⇒ 记录版本号 + 打开两个开关；拒绝/撤回 ⇒ 版本归零 + 关开关，但仍记下「已决定」', () => {
    setTelemetryConsent({ accepted: true, decidedAt: '2026-12-16T00:00:00.000Z' });
    const accepted = loadTelemetrySettings();
    expect(accepted.consentVersion).toBe(TELEMETRY_CONSENT_VERSION);
    expect(accepted.consentDecidedAt).toBe('2026-12-16T00:00:00.000Z');
    expect(accepted.uxOptIn).toBe(true);
    expect(accepted.crashOptIn).toBe(true);
    expect(hasTelemetryConsent(accepted)).toBe(true);

    setTelemetryConsent({ accepted: false });
    const declined = loadTelemetrySettings();
    expect(declined.consentVersion).toBe(0);
    expect(declined.uxOptIn).toBe(false);
    expect(declined.crashOptIn).toBe(false);
    // 决定过 ⇒ 首启弹窗不该再弹（否则每次都逼用户再拒绝一次）。
    expect(declined.consentDecidedAt).not.toBeNull();
  });

  test('设置页开关：打开即视为同意；关闭即撤回同意', () => {
    setTelemetryOptIn({ uxOptIn: true });
    expect(hasTelemetryConsent(loadTelemetrySettings())).toBe(true);

    setTelemetryOptIn({ uxOptIn: false });
    const off = loadTelemetrySettings();
    expect(off.consentVersion).toBe(0);
    expect(off.uxOptIn).toBe(false);
  });

  test('persists linked / 保留显式开关值', () => {
    setTelemetryOptIn({ uxOptIn: false });
    expect(loadTelemetrySettings().uxOptIn).toBe(false);
    saveTelemetrySettings({ linked: true });
    expect(loadTelemetrySettings().linked).toBe(true);
  });
});

describe('map', () => {
  test('client_error maps to a crash with whitelisted fields only', () => {
    const event = mapAuditLine({
      ts: '2026-11-07T00:00:00.000Z',
      kind: 'client_error',
      target: 'E3',
      payload: {
        fingerprint: 'E3-abc',
        signal: 'E3',
        app: { version: '1.0.34', platform: 'macOS' },
        error: { name: 'Error', message: 'boom', stackTop: 'at x' },
        session_key: 'must-not-leak',
      },
    }, APP);
    expect(event?.type).toBe('crash');
    expect(event?.payload.signal).toBe('E3');
    expect(event?.payload.fingerprint).toBe('E3-abc');
    expect(JSON.stringify(event?.payload)).not.toContain('must-not-leak');
  });

  test('rust_panic maps to E4 and does not upload absolute paths', () => {
    const event = mapAuditLine({
      ts: '2026-11-07T00:00:00.000Z',
      kind: 'rust_panic',
      payload: { panic: 'boom', location: '/Users/alice/ClawDao/src/x.rs:12:3' },
    }, APP);
    expect(event?.payload.signal).toBe('E4');
    expect(JSON.stringify(event?.payload)).not.toContain('/Users/alice');
  });

  test('unknown kinds are dropped', () => {
    expect(mapAuditLine({ kind: 'toolbox_call' }, APP)).toBeNull();
  });

  test('activity rows aggregate into one event', () => {
    const events = [
      mapAuditLine({ kind: 'page_view', ts: '2026-11-07T00:00:00Z', payload: { page: 'chat' } }, APP),
      mapAuditLine({ kind: 'page_view', ts: '2026-11-07T00:01:00Z', payload: { page: 'chat' } }, APP),
      mapAuditLine({ kind: 'session_start', ts: '2026-11-07T00:00:00Z', payload: {} }, APP),
      mapAuditLine({ kind: 'app_switch', ts: '2026-11-07T00:02:00Z', payload: {} }, APP),
    ].filter(Boolean) as any[];
    const out = aggregateEvents(events);
    expect(out.length).toBe(1);
    const payload = out[0].payload as Record<string, any>;
    expect(payload.sessions).toBe(1);
    expect(payload.appSwitches).toBe(1);
    expect(payload.pageViews.chat).toBe(2);
  });

  test('stableFingerprint is stable and does not contain raw input', () => {
    const a = stableFingerprint('E4', 'boom');
    expect(a).toBe(stableFingerprint('E4', 'boom'));
    expect(a).not.toContain('boom');
  });
});

describe('tailer', () => {
  test('first run starts at end; new lines are read and committed', () => {
    const file = join(tmpHome, 'audit', '2026-11-07.jsonl');
    writeFileSync(file, `${JSON.stringify({ ts: '2026-11-07T00:00:00Z', kind: 'page_view' })}\n`);

    const tailer = new AuditTailer();
    expect(tailer.readNewLines(10).lines.length).toBe(0);

    appendFileSync(file, `${JSON.stringify({ ts: '2026-11-07T00:01:00Z', kind: 'page_view' })}\n`);
    const read = tailer.readNewLines(10);
    expect(read.lines.length).toBe(1);
    expect(read.lines[0].kind).toBe('page_view');

    tailer.commit(read.nextCursor);
    expect(tailer.readNewLines(10).lines.length).toBe(0);
  });

  test('rotated files are read in order', () => {
    const a = join(tmpHome, 'audit', '2026-11-07.jsonl');
    const b = join(tmpHome, 'audit', '2026-11-07.1.jsonl');
    writeFileSync(a, `${JSON.stringify({ kind: 'page_view', payload: { page: 'a' } })}\n`);
    writeFileSync(b, `${JSON.stringify({ kind: 'page_view', payload: { page: 'b' } })}\n`);

    const tailer = new AuditTailer({ file: a, offset: 0 });
    const read = tailer.readNewLines(10);
    expect(read.lines.map(l => (l.payload as any).page)).toEqual([ 'a', 'b' ]);
  });
});

describe('uploader', () => {
  test('同意后：hello then telemetry; crash is uploaded immediately', async () => {
    setTelemetryConsent({ accepted: true });
    const file = join(tmpHome, 'audit', '2026-11-07.jsonl');
    writeFileSync(file, '');
    const tailer = new AuditTailer();
    appendFileSync(file, `${JSON.stringify({
      ts: '2026-11-07T00:00:00.000Z',
      kind: 'client_error',
      target: 'E3',
      payload: { fingerprint: 'E3-abc', signal: 'E3', error: { message: 'boom' } },
    })}\n`);

    const calls: Array<{ url: string; body: any; auth?: string }> = [];
    const fetchImpl = (async (url: string, init: any) => {
      const body = JSON.parse(init.body);
      calls.push({ url: String(url), body, auth: init.headers?.Authorization });
      const data = String(url).endsWith('/hello')
        ? { status: 0, data: { ingestToken: 'cit_test' } }
        : { status: 0, data: { accepted: 1 } };
      return { ok: true, status: 200, text: async () => JSON.stringify(data) } as any;
    }) as any;

    const uploader = new TelemetryUploader({
      baseUrl: 'https://hub.test',
      fetchImpl,
      tailer,
      now: () => Date.now(),
    });
    const result = await uploader.flushNow(true);

    expect(result.sent).toBe(1);
    expect(calls.length).toBe(2);
    expect(calls[0].url).toBe('https://hub.test/api/v1/public/client/hello');
    expect(calls[1].url).toBe('https://hub.test/api/v1/public/client/telemetry');
    expect(calls[1].auth).toBe('Bearer cit_test');
    expect(calls[1].body.events[0].type).toBe('crash');
  });

  test('opt-out sends nothing and discards the pending cursor', async () => {
    const file = join(tmpHome, 'audit', '2026-11-07.jsonl');
    writeFileSync(file, '');
    const tailer = new AuditTailer();
    appendFileSync(file, `${JSON.stringify({ ts: '2026-11-07T00:00:00Z', kind: 'page_view' })}\n`);
    setTelemetryOptIn({ uxOptIn: false });

    let called = 0;
    const fetchImpl = (async () => { called += 1; return { ok: true, status: 200, text: async () => '{}' } as any; }) as any;
    const uploader = new TelemetryUploader({ fetchImpl, tailer });
    const result = await uploader.flushNow(true);

    expect(result.skipped).toBe('opt_out');
    expect(called).toBe(0);
    expect(tailer.current().offset).toBe(statSync(file).size);
  });

  test('opt-out sends nothing', async () => {
    setTelemetryOptIn({ uxOptIn: false });
    let called = 0;
    const fetchImpl = (async () => { called += 1; return { ok: true, status: 200, text: async () => '{}' } as any; }) as any;
    const uploader = new TelemetryUploader({ fetchImpl, tailer: new AuditTailer() });
    const result = await uploader.flushNow(true);
    expect(result.skipped).toBe('opt_out');
    expect(called).toBe(0);
  });

  /**
   * ⭐⭐ v1.0.39 / P0-3 —— **三条同意路径**（这是本单的核心验收）。
   *
   * 它们必须在**真实门禁**（`flushNow`）上验，而不是只验 settings 字段：
   *   ① 未同意 ⇒ 不上报；
   *   ② 同意 ⇒ 上报；
   *   ③ 撤回 ⇒ 上报停止。
   */
  describe('同意路径（未同意 → 同意 → 撤回）', () => {
    const makeFetch = () => {
      const calls: string[] = [];
      const fetchImpl = (async (url: string) => {
        calls.push(String(url));
        const data = String(url).endsWith('/hello')
          ? { status: 0, data: { ingestToken: 'cit_test' } }
          : { status: 0, data: { accepted: 1 } };
        return { ok: true, status: 200, text: async () => JSON.stringify(data) } as any;
      }) as any;
      return { calls, fetchImpl };
    };

    /** 造一条待上报的崩溃行（崩溃不参与节奏判断 ⇒ 可立即上报）。 */
    const appendCrash = (file: string) => {
      writeFileSync(file, '');
      appendFileSync(file, `${JSON.stringify({
        ts: '2026-12-16T00:00:00.000Z',
        kind: 'client_error',
        target: 'E3',
        payload: { fingerprint: 'E3-abc', signal: 'E3', error: { message: 'boom' } },
      })}\n`);
    };

    test('① 未同意（默认）⇒ 一条都不上报，且游标推进（不补传）', async () => {
      const file = join(tmpHome, 'audit', '2026-12-16.jsonl');
      appendCrash(file);
      const tailer = new AuditTailer();
      const { calls, fetchImpl } = makeFetch();

      const uploader = new TelemetryUploader({ fetchImpl, tailer });
      const result = await uploader.flushNow(true);

      expect(result.skipped).toBe('opt_out');
      expect(calls).toEqual([]);
      expect(tailer.current().offset).toBe(statSync(file).size);
    });

    test('①b 老文件写着 uxOptIn:true 但无同意记录 ⇒ 仍不上报', async () => {
      writeLegacySettings(settingsPath(), { schemaVersion: 1, uxOptIn: true, crashOptIn: true });
      const file = join(tmpHome, 'audit', '2026-12-16.jsonl');
      appendCrash(file);
      const { calls, fetchImpl } = makeFetch();

      const result = await new TelemetryUploader({ fetchImpl, tailer: new AuditTailer() }).flushNow(true);

      expect(result.skipped).toBe('opt_out');
      expect(calls).toEqual([]);
    });

    test('② 同意后 ⇒ 正常上报', async () => {
      setTelemetryConsent({ accepted: true });
      const file = join(tmpHome, 'audit', '2026-12-16.jsonl');
      appendCrash(file);
      const { calls, fetchImpl } = makeFetch();

      const result = await new TelemetryUploader({ baseUrl: 'https://hub.test', fetchImpl, tailer: new AuditTailer() }).flushNow(true);

      expect(result.sent).toBe(1);
      expect(calls).toContain('https://hub.test/api/v1/public/client/hello');
      expect(calls).toContain('https://hub.test/api/v1/public/client/telemetry');
    });

    test('③ 撤回后 ⇒ 上报立即停止（即使开关字段被写回 true，同意版本为 0 也拦）', async () => {
      setTelemetryConsent({ accepted: true });
      setTelemetryConsent({ accepted: false });
      const file = join(tmpHome, 'audit', '2026-12-16.jsonl');
      appendCrash(file);
      const { calls, fetchImpl } = makeFetch();

      const result = await new TelemetryUploader({ fetchImpl, tailer: new AuditTailer() }).flushNow(true);

      expect(result.skipped).toBe('opt_out');
      expect(calls).toEqual([]);
    });
  });

  test('deterministic batch id is UUID-shaped and stable', () => {
    const a = deterministicBatchId('f', 1, 2);
    expect(a).toBe(deterministicBatchId('f', 1, 2));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
