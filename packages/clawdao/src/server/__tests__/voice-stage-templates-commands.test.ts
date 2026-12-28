/**
 * plan 076 W3 —— **voice clone history** / **stage** / **员工模板文件** 三族的守卫。
 *
 * ⭐ 盯的是四件容易做错的：
 * 1. `VoiceCloneRecord` 是 **camelCase**，但 `created_at` 是 **i64 毫秒**（不是时间串）。
 * 2. `TemplateMeta` 是 **snake_case**（那个 struct **没有** rename_all）⇒ 与别的族相反。
 * 3. ⭐ **舞台没有就自动建**（连带建默认场景，mode = `chat`）⇒ 空库上也要拿得到。
 * 4. ⭐ **模板路径护栏**：空名 / 含 `/` `\` `..` / 逃出目录 ⇒ 一律拒。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  voiceCloneHistoryList,
  voiceCloneHistoryAdd,
  voiceCloneHistoryRemove,
} from '../commands/voice';
import { stageGet, stageUpdate, stageSetMode } from '../commands/stage';
import {
  employeeTemplateWrite,
  employeeTemplateRead,
  localTemplateList,
  templatesDir,
} from '../commands/templates';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
const savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-v3-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  // 模板目录在 **config home**（~/.clawdao）下 ⇒ 也要隔离。
  process.env.CLAWDAO_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'clawdao-cfg-'));
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  rmSync(process.env.CLAWDAO_CONFIG_HOME!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
});

describe('voice clone history', () => {
  test('add → list → remove', () => {
    voiceCloneHistoryAdd({
      record: {
        id: 'v1',
        name: '克隆一',
        refAudioPath: '/a.wav',
        outputPath: '/b.wav',
        language: 'zh',
        similarity: 0.91,
        mos: 4.2,
        snr: 18.5,
        recommendation: '不错',
        createdAt: 1700000000000,
      },
    });
    const list = voiceCloneHistoryList();
    expect(list.length).toBe(1);
    // ⭐ camelCase
    expect(list[0].refAudioPath).toBe('/a.wav');
    expect(list[0].outputPath).toBe('/b.wav');
    // ⭐ created_at 是 **毫秒数**（不是时间串）
    expect(list[0].createdAt).toBe(1700000000000);

    voiceCloneHistoryRemove({ id: 'v1' });
    expect(voiceCloneHistoryList().length).toBe(0);
  });

  test('list 按 createdAt DESC', () => {
    for (const [id, ts] of [['v1', 1000], ['v2', 3000], ['v3', 2000]] as const) {
      voiceCloneHistoryAdd({
        record: {
          id,
          name: id,
          refAudioPath: '',
          outputPath: '',
          language: '',
          similarity: 0,
          mos: 0,
          snr: 0,
          recommendation: '',
          createdAt: ts,
        },
      });
    }
    expect(voiceCloneHistoryList().map((v) => v.id)).toEqual(['v2', 'v3', 'v1']);
  });
});

describe('stage 族', () => {
  test('⭐ 空库上 stage_get 会自动建舞台（连带默认场景）', () => {
    const stage = stageGet();
    expect(stage.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(stage.stageMode).toBe('chat'); // ⭐ Rust 侧的默认值
    expect(stage.activeSceneId).not.toBeNull();
    expect(stage.employeeIds).toEqual([]);
    expect(stage.employeePositions).toEqual({});
    // 第二次拿 ⇒ 同一个舞台（不重复建）
    expect(stageGet().id).toBe(stage.id);
  });

  test('update：没传的字段保留旧值', () => {
    const stage = stageGet();
    const updated = stageUpdate({ employeeIds: ['e1'], employeePositions: { e1: { x: 1 } } });
    expect(updated.employeeIds).toEqual(['e1']);
    expect(updated.employeePositions).toEqual({ e1: { x: 1 } });
    expect(updated.stageMode).toBe('chat'); // 没传 ⇒ 保留
    expect(updated.activeSceneId).toBe(stage.activeSceneId);
  });

  test('set_mode：改模式并保留场景', () => {
    const stage = stageGet();
    const changed = stageSetMode({ mode: 'stage' });
    expect(changed.stageMode).toBe('stage');
    expect(changed.activeSceneId).toBe(stage.activeSceneId);
  });
});

describe('员工模板文件', () => {
  test('write → read → list', () => {
    const path = employeeTemplateWrite({ fileName: 'sales.yaml', contents: 'name: 销售' });
    expect(path.endsWith('sales.yaml')).toBe(true);
    expect(employeeTemplateRead({ path })).toBe('name: 销售');

    const list = localTemplateList();
    expect(list.length).toBe(1);
    expect(list[0].name).toBe('sales.yaml');
    // ⭐ TemplateMeta 是 **snake_case**（那个 struct 没有 rename_all）
    expect(list[0].modified_at_ms).toBeGreaterThan(0);
    expect(list[0].size).toBeGreaterThan(0);
  });

  test('只列 yaml / yml', () => {
    employeeTemplateWrite({ fileName: 'a.yaml', contents: 'x' });
    employeeTemplateWrite({ fileName: 'b.yml', contents: 'x' });
    employeeTemplateWrite({ fileName: 'c.txt', contents: 'x' });
    expect(localTemplateList().map((t) => t.name).sort()).toEqual(['a.yaml', 'b.yml']);
  });

  test('目录不存在 ⇒ list 返回空数组', () => {
    rmSync(templatesDir(), { recursive: true, force: true });
    expect(localTemplateList()).toEqual([]);
  });

  test('⭐ 路径护栏：空名 / 含分隔符 / 含 .. 一律拒', () => {
    expect(() => employeeTemplateWrite({ fileName: '', contents: 'x' })).toThrow(
      /must not be empty/,
    );
    expect(() => employeeTemplateWrite({ fileName: 'a/b.yaml', contents: 'x' })).toThrow(
      /invalid fileName/,
    );
    expect(() => employeeTemplateWrite({ fileName: 'a\\b.yaml', contents: 'x' })).toThrow(
      /invalid fileName/,
    );
    expect(() => employeeTemplateWrite({ fileName: '../etc/passwd', contents: 'x' })).toThrow(
      /invalid fileName/,
    );
  });

  test('⭐ read：路径逃出模板目录 ⇒ 拒', () => {
    const outside = join(mkdtempSync(join(tmpdir(), 'clawdao-out-')), 'secret.txt');
    writeFileSync(outside, 'top secret');
    expect(() => employeeTemplateRead({ path: outside })).toThrow(/escapes template dir/);
  });

  test('read：文件不存在 ⇒ 报错', () => {
    expect(() =>
      employeeTemplateRead({ path: join(templatesDir(), 'nope.yaml') }),
    ).toThrow(/文件不存在/);
  });
});
