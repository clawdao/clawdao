/**
 * projectInspector 单元测试
 *
 * 覆盖：端口选择（web > frontend > first）、启动命令探测（真实 tmp 目录）、
 * 能力画像（declared / detected / cli 三态）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('../../apps/project/services/projectMeta', () => ({
  readProjectMeta: vi.fn(),
}));

import { readProjectMeta } from '../../apps/project/services/projectMeta';
import {
  pickWebPort,
  detectStartCommand,
  inspectProject,
} from './projectInspector';

const mockReadMeta = readProjectMeta as unknown as ReturnType<typeof vi.fn>;

let tmpDir: string;

beforeEach(() => {
  mockReadMeta.mockReset();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspector-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeFile(rel: string, content: string) {
  const p = path.join(tmpDir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

describe('pickWebPort', () => {
  it('web 优先于 frontend 与其他端口', () => {
    expect(pickWebPort({ web: 5180, dev: 5292 })).toBe(5180);
    expect(pickWebPort({ frontend: 3000, api: 4000 })).toBe(3000);
    expect(pickWebPort({ api: 4000 })).toBe(4000);
  });

  it('无端口或非法值返回 null', () => {
    expect(pickWebPort(undefined)).toBeNull();
    expect(pickWebPort({})).toBeNull();
    expect(pickWebPort({ web: 0 })).toBeNull();
  });
});

describe('detectStartCommand', () => {
  it('scripts/start-all.ts 最优先', async () => {
    writeFile('scripts/start-all.ts', '// start');
    writeFile('package.json', JSON.stringify({ scripts: { dev: 'vite' } }));
    expect(await detectStartCommand(tmpDir)).toEqual(['bun', 'run', 'scripts/start-all.ts']);
  });

  it('package.json scripts.dev（含 bun）→ bun run dev', async () => {
    writeFile('package.json', JSON.stringify({ scripts: { dev: 'bunx vite' } }));
    expect(await detectStartCommand(tmpDir)).toEqual(['bun', 'run', 'dev']);
  });

  it('package.json scripts.dev（非 bun）→ npm run dev', async () => {
    writeFile('package.json', JSON.stringify({ scripts: { dev: 'vite' } }));
    expect(await detectStartCommand(tmpDir)).toEqual(['npm', 'run', 'dev']);
  });

  it('package.json scripts.start（非 bun）→ npm run start', async () => {
    writeFile('package.json', JSON.stringify({ scripts: { start: 'node ./bin/writer.mjs' } }));
    expect(await detectStartCommand(tmpDir)).toEqual(['npm', 'run', 'start']);
  });

  it('yarn.lock 存在 → yarn run dev', async () => {
    writeFile('yarn.lock', '');
    writeFile('package.json', JSON.stringify({ scripts: { dev: 'vite' } }));
    expect(await detectStartCommand(tmpDir)).toEqual(['yarn', 'run', 'dev']);
  });

  it('pnpm-lock.yaml 存在 → pnpm run dev', async () => {
    writeFile('pnpm-lock.yaml', 'lockfileVersion: "9.0"');
    writeFile('package.json', JSON.stringify({ scripts: { dev: 'vite' } }));
    expect(await detectStartCommand(tmpDir)).toEqual(['pnpm', 'run', 'dev']);
  });

  it('Python main.py 兜底', async () => {
    writeFile('main.py', 'print("hi")');
    expect(await detectStartCommand(tmpDir)).toEqual(['python3', 'main.py']);
  });

  it('空目录返回 null', async () => {
    expect(await detectStartCommand(tmpDir)).toBeNull();
  });
});

describe('inspectProject', () => {
  it('manifest 声明 ports + lifecycle → declared + http', async () => {
    mockReadMeta.mockResolvedValue({
      status: 'ok',
      meta: {
        kind: 'app',
        ports: { web: 5180 },
        protocol: { lifecycle: { start: ['bun', 'run', 'dev'], healthEndpoint: '/api/health' } },
      },
    });
    const caps = await inspectProject(tmpDir);
    expect(caps.lifecycle).toBe('declared');
    expect(caps.startCommand).toBe('bun run dev');
    expect(caps.http).toEqual({ port: 5180, healthPath: '/api/health' });
    expect(caps.cli).toBe(false);
  });

  it('lifecycle.start 为字符串时原样使用', async () => {
    mockReadMeta.mockResolvedValue({
      status: 'ok',
      meta: { kind: 'node', protocol: { lifecycle: { start: 'npm start' } } },
    });
    const caps = await inspectProject(tmpDir);
    expect(caps.startCommand).toBe('npm start');
  });

  it('无 manifest 声明但 package.json 有 dev → detected', async () => {
    mockReadMeta.mockResolvedValue({ status: 'absent' });
    writeFile('package.json', JSON.stringify({ scripts: { dev: 'vite' } }));
    const caps = await inspectProject(tmpDir);
    expect(caps.lifecycle).toBe('detected');
    expect(caps.startCommand).toBe('npm run dev');
    expect(caps.http).toBeNull();
    expect(caps.cli).toBe(false);
  });

  it('无 HTTP 且无启动方式 → cli 工具', async () => {
    mockReadMeta.mockResolvedValue({ status: 'absent' });
    const caps = await inspectProject(tmpDir);
    expect(caps.lifecycle).toBe('none');
    expect(caps.cli).toBe(true);
    expect(caps.startCommand).toBeNull();
  });
});
